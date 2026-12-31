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
 * une tranche horaire par commercant et une seule heure d'envoi, apres
 * toutes ses tranches (a defaut celles de l'administrateur).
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
		bool $custom = false, string $send = '', array $windows = [], string $content = 'all',
		array $profiles = [], array $selected = [], bool $byProfile = false): JSONResponse {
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
		// Tranches personnelles : une par commercant et une seule heure
		// d'envoi, qui doit tomber apres la fin de TOUTES les tranches
		// (memes regles que celle de l'administrateur). Un commercant sans
		// tranche saisie garde celle de l'administrateur, verifiee aussi.
		$plan = null;
		if ($custom) {
			if (!ReportBuilder::isTime($send)) {
				return new JSONResponse(['error' => "Heure d'envoi invalide (HH:MM)"], Http::STATUS_BAD_REQUEST);
			}
			$admin = $this->settings->getReportWindow();
			$plan = ['send' => $send, 'merchants' => []];
			foreach ($this->merchantList($user) as $m) {
				$w = $windows[$m['id']] ?? null;
				if ($w !== null) {
					$w = ['start' => (string)($w['start'] ?? ''), 'end' => (string)($w['end'] ?? '')];
					if (!ReportBuilder::isTime($w['start']) || !ReportBuilder::isTime($w['end'])) {
						return new JSONResponse(['error' => $m['label'] . ' : heure de tranche invalide (HH:MM)'],
							Http::STATUS_BAD_REQUEST);
					}
					$plan['merchants'][$m['id']] = $w;
				}
				$check = $w ?? ['start' => $admin['start'], 'end' => $admin['end']];
				if (!ReportBuilder::sendAllowed($check['start'], $check['end'], $send)) {
					return new JSONResponse(['error' => $m['label'] . " : l'envoi ($send) doit avoir lieu après la fin "
						. "de la tranche ({$check['end']}) et avant son début ({$check['start']})"], Http::STATUS_BAD_REQUEST);
				}
			}
		}
		// Contenu du rapport : tous les etablissements, ou une selection de
		// profils (ses espaces de travail) et d'etablissements (enseignes).
		// Seuls ses propres profils et etablissements sont retenus.
		$choice = ['mode' => 'all', 'profiles' => [], 'merchants' => [], 'byProfile' => false];
		if ($content === 'select') {
			$ownProfiles = array_column(WorkspaceController::storedWorkspaces($this->config, $uid), 'id');
			$ownMerchants = array_column($this->merchantList($user), 'id');
			$pick = fn (array $v, array $own) => array_values(array_intersect($own, array_map('strval', array_filter($v, 'is_scalar'))));
			$choice = ['mode' => 'select', 'profiles' => $pick($profiles, $ownProfiles),
				'merchants' => $pick($selected, $ownMerchants), 'byProfile' => $byProfile];
			if ($choice['profiles'] === [] && $choice['merchants'] === []) {
				return new JSONResponse(['error' => 'Cochez au moins un profil ou un établissement'], Http::STATUS_BAD_REQUEST);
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
		$this->settings->setReportUserPlan($uid, $plan);
		$this->config->setUserValue($uid, Application::APP_ID, 'report_content', json_encode($choice, JSON_UNESCAPED_UNICODE));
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
			'send' => $this->settings->getReportSendFor($uid),
			'defaultWindow' => $this->settings->getReportWindow(),
			// Tranche de chaque commercant de l'utilisateur (la sienne ou
			// celle de l'administrateur).
			'merchantWindows' => array_map(fn ($m) => $m + $this->settings->getReportMerchantWindow($uid, $m['id']),
				$this->merchantList($user)),
			// Fusions par defaut, pour l'editeur de la page personnelle (pas
			// de troisieme copie de BD_FAVORITE cote navigateur).
			'defaultMerges' => ReportBuilder::MERGES,
			'custom' => isset($this->settings->getReportUserPlans()[$uid]),
			'receives' => in_array($uid, $this->settings->getReportRecipients(), true),
			'email' => $this->settings->getReportEmails()[$uid] ?? '',
			'profileEmail' => (string)($user->getEMailAddress() ?? ''),
			'pdf' => $attach['pdf'],
			'csv' => $attach['csv'],
			'merchants' => $merchants === null ? null : count($merchants),
			// Contenu choisi et profils proposes (espaces de travail crees
			// dans l'app, avec leur nombre d'etablissements et de TPE).
			'content' => DailyReportService::content($this->config, $uid),
			'profiles' => array_map(fn ($w) => ['id' => $w['id'], 'name' => $w['name'],
				'merchants' => count($w['merchants']), 'terminals' => count($w['terminals'])],
				WorkspaceController::storedWorkspaces($this->config, $uid)),
		];
	}

	/**
	 * Commercants de l'utilisateur, avec le libelle des regles d'acces
	 * (Administration > Nepting TPE), tries par libelle. Administrateur :
	 * tous les commercants qui ont une regle.
	 *
	 * @return list<array{id: string, label: string}>
	 */
	private function merchantList(IUser $user): array {
		$mine = $this->access->merchantsFor($user);
		$out = [];
		foreach ($this->settings->getRules() as $rule) {
			$id = (string)($rule['merchant'] ?? '');
			if ($id === '' || isset($out[$id]) || ($mine !== null && !in_array($id, $mine, true))) {
				continue;
			}
			$label = trim((string)($rule['label'] ?? ''));
			$out[$id] = ['id' => $id, 'label' => $label !== '' ? $label : $id];
		}
		$out = array_values($out);
		usort($out, fn ($a, $b) => strcasecmp($a['label'], $b['label']));
		return $out;
	}

	private function allowedUser(): ?IUser {
		$user = $this->userSession->getUser();
		return ($user !== null && $this->access->hasAccess($user)) ? $user : null;
	}
}
