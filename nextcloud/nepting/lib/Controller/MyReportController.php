<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCA\Nepting\Service\DailyReportService;
use OCA\Nepting\Service\ReportBuilder;
use OCA\Nepting\Service\SettingsService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IConfig;
use OCP\IRequest;
use OCP\IUser;
use OCP\IUserSession;

/**
 * Rapport quotidien regle par l'utilisateur lui-meme (parametres
 * personnels) : s'abonner ou non, adresse de reception, pieces jointes,
 * et sa propre tranche horaire avec son heure d'envoi (a defaut celle de
 * l'administrateur).
 * Il ne touche que SA ligne des reglages (report_recipients,
 * report_emails, report_attachments), les memes que le tableau de
 * l'administrateur, qui garde la vue d'ensemble et la tranche par defaut.
 * Le contenu reste limite a ses commercants (AccessService, relu a
 * chaque envoi).
 */
class MyReportController extends Controller {
	// Apercu : un envoi par minute au plus, la messagerie n'est pas un jouet.
	private const TEST_DELAY = 60;

	public function __construct(
		IRequest $request,
		private IUserSession $userSession,
		private AccessService $access,
		private SettingsService $settings,
		private DailyReportService $reports,
		private IConfig $config,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	#[NoAdminRequired]
	public function show(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return new JSONResponse(['error' => 'Accès refusé'], Http::STATUS_FORBIDDEN);
		}
		return new JSONResponse($this->state($user));
	}

	#[NoAdminRequired]
	public function save(bool $receives = false, string $email = '', bool $pdf = true, bool $csv = true,
		bool $custom = false, string $start = '', string $end = '', string $send = ''): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return new JSONResponse(['error' => 'Accès refusé'], Http::STATUS_FORBIDDEN);
		}
		$uid = $user->getUID();
		$email = trim($email);
		if ($email !== '' && (mb_strlen($email) > 254 || filter_var($email, FILTER_VALIDATE_EMAIL) === false)) {
			return new JSONResponse(['error' => 'Adresse e-mail invalide'], Http::STATUS_BAD_REQUEST);
		}
		if ($receives && $email === '' && (string)($user->getEMailAddress() ?? '') === '') {
			return new JSONResponse(['error' => 'Saisissez une adresse : votre profil Nextcloud n\'en a pas'],
				Http::STATUS_BAD_REQUEST);
		}
		// Tranche personnelle : memes regles que celle de l'administrateur.
		if ($custom) {
			foreach (['début' => $start, 'fin' => $end, 'envoi' => $send] as $name => $t) {
				if (!ReportBuilder::isTime($t)) {
					return new JSONResponse(['error' => "Heure de $name invalide (HH:MM)"], Http::STATUS_BAD_REQUEST);
				}
			}
			if (!ReportBuilder::sendAllowed($start, $end, $send)) {
				return new JSONResponse(['error' => "L'envoi ($send) doit avoir lieu après la fin de la tranche ($end) "
					. "et avant son début ($start)"], Http::STATUS_BAD_REQUEST);
			}
		}
		// Relecture juste avant l'ecriture : seule la ligne de l'utilisateur
		// change, celles des autres restent telles qu'enregistrees.
		$recipients = array_values(array_filter($this->settings->getReportRecipients(), fn ($u) => $u !== $uid));
		if ($receives) {
			$recipients[] = $uid;
		}
		$this->settings->setReportRecipients($recipients);
		$emails = $this->settings->getReportEmails();
		unset($emails[$uid]);
		if ($email !== '') {
			$emails[$uid] = $email;
		}
		$this->settings->setReportEmails($emails);
		$attachments = $this->settings->getReportAttachments();
		$attachments[$uid] = ['pdf' => $pdf, 'csv' => $csv];
		$this->settings->setReportAttachments($attachments);
		$this->settings->setReportUserWindow($uid, $custom ? ['start' => $start, 'end' => $end, 'send' => $send] : null);
		return new JSONResponse($this->state($user));
	}

	#[NoAdminRequired]
	public function test(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return new JSONResponse(['error' => 'Accès refusé'], Http::STATUS_FORBIDDEN);
		}
		$uid = $user->getUID();
		$last = (int)$this->config->getUserValue($uid, Application::APP_ID, 'report_test_at', '0');
		if (time() - $last < self::TEST_DELAY) {
			return new JSONResponse(['error' => 'Patientez une minute entre deux aperçus'], Http::STATUS_TOO_MANY_REQUESTS);
		}
		$this->config->setUserValue($uid, Application::APP_ID, 'report_test_at', (string)time());
		$email = $this->settings->getReportEmails()[$uid] ?? null;
		$result = $this->reports->sendTo($user, new \DateTimeImmutable('now'), $email,
			$this->settings->getReportAttachmentsFor($uid));
		if ($result !== true) {
			return new JSONResponse(['error' => 'Aperçu non envoyé : ' . $result], Http::STATUS_BAD_GATEWAY);
		}
		return new JSONResponse(['sent' => $email ?? $user->getEMailAddress()]);
	}

	/** @return array<string, mixed> */
	private function state(IUser $user): array {
		$uid = $user->getUID();
		$merchants = $this->access->merchantsFor($user);
		$attach = $this->settings->getReportAttachmentsFor($uid);
		return [
			'enabled' => $this->settings->isReportEnabled(),
			'window' => $this->settings->getReportWindowFor($uid),
			'defaultWindow' => $this->settings->getReportWindow(),
			// Fusions par defaut, pour l'editeur de la page personnelle (pas
			// de troisieme copie de BD_FAVORITE cote navigateur).
			'defaultMerges' => ReportBuilder::MERGES,
			'custom' => isset($this->settings->getReportUserWindows()[$uid]),
			'receives' => in_array($uid, $this->settings->getReportRecipients(), true),
			'email' => $this->settings->getReportEmails()[$uid] ?? '',
			'profileEmail' => (string)($user->getEMailAddress() ?? ''),
			'pdf' => $attach['pdf'],
			'csv' => $attach['csv'],
			'merchants' => $merchants === null ? null : count($merchants),
		];
	}

	private function allowedUser(): ?IUser {
		$user = $this->userSession->getUser();
		return ($user !== null && $this->access->hasAccess($user)) ? $user : null;
	}
}
