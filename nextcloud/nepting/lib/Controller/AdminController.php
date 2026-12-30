<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCA\Nepting\Service\BackofficeClient;
use OCA\Nepting\Service\DailyReportService;
use OCA\Nepting\Service\ReportBuilder;
use OCA\Nepting\Service\SettingsService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IGroupManager;
use OCP\IRequest;
use OCP\IUserManager;
use OCP\IUserSession;

/**
 * Reglages (administrateurs uniquement : aucune methode n'est marquee
 * NoAdminRequired).
 */
class AdminController extends Controller {
	public function __construct(
		IRequest $request,
		private SettingsService $settings,
		private BackofficeClient $backoffice,
		private IGroupManager $groupManager,
		private IUserManager $userManager,
		private IUserSession $userSession,
		private AccessService $access,
		private DailyReportService $reports,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	/**
	 * Commercants declares dans le backoffice, avec leurs regles d'acces.
	 */
	public function merchants(): JSONResponse {
		if (!$this->backoffice->isConfigured()) {
			return new JSONResponse(['error' => 'Backoffice non configure'], Http::STATUS_CONFLICT);
		}
		return $this->merchantsResponse(null, null);
	}

	/**
	 * Recherche d'utilisateurs par nom affiche, login ou e-mail. Avec LDAP,
	 * l'identifiant Nextcloud est souvent un UUID interne (B853B562-...) :
	 * avant, l'administrateur devait le saisir a la main ; desormais il
	 * cherche la personne par son nom et l'identifiant est enregistre.
	 */
	public function users(string $search = ''): JSONResponse {
		$search = trim($search);
		if (mb_strlen($search) < 2) {
			return new JSONResponse(['users' => []]);
		}
		$out = [];
		foreach ($this->userManager->searchDisplayName($search, 20) as $user) {
			$out[] = ['id' => $user->getUID(), 'name' => $user->getDisplayName()];
		}
		return new JSONResponse(['users' => $out]);
	}

	/**
	 * @param array<int, array<string, mixed>> $rules
	 */
	public function save(string $backofficeUrl = '', string $apiKey = '', array $rules = [],
		bool $reportEnabled = false, array $reportRecipients = [], string $reportStart = ReportBuilder::DEFAULT_TIME,
		string $reportEnd = ReportBuilder::DEFAULT_TIME, string $reportSend = ReportBuilder::DEFAULT_TIME,
		array $reportEmails = [], array $reportAttachments = []): JSONResponse {
		$url = rtrim(trim($backofficeUrl), '/');
		if (!preg_match('~^https?://[^\s/?#]+(:\d+)?(/[^\s?#]*)?$~', $url)) {
			return new JSONResponse(['error' => 'Adresse du backoffice invalide (http:// ou https://)'],
				Http::STATUS_BAD_REQUEST);
		}
		// Tranche horaire et heure d'envoi verifiees avant toute ecriture :
		// un envoi pendant la tranche rapporterait une journee incomplete.
		foreach (['début' => $reportStart, 'fin' => $reportEnd, 'envoi' => $reportSend] as $name => $t) {
			if (!ReportBuilder::isTime($t)) {
				return new JSONResponse(['error' => "Rapport : heure de $name invalide (HH:MM)"], Http::STATUS_BAD_REQUEST);
			}
		}
		if (!ReportBuilder::sendAllowed($reportStart, $reportEnd, $reportSend)) {
			return new JSONResponse(['error' => "Rapport : l'envoi ($reportSend) doit avoir lieu après la fin de la tranche "
				. "($reportEnd) et avant son début ($reportStart)"], Http::STATUS_BAD_REQUEST);
		}
		$emails = [];
		foreach ($reportEmails as $uid => $email) {
			$uid = trim((string)$uid);
			$email = trim((string)$email);
			if ($uid === '' || $email === '' || !$this->userManager->userExists($uid)) {
				continue;
			}
			if (mb_strlen($email) > 254 || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
				$who = $this->userManager->getDisplayName($uid) ?? $uid;
				return new JSONResponse(['error' => "Rapport : adresse e-mail invalide pour $who"], Http::STATUS_BAD_REQUEST);
			}
			$emails[$uid] = $email;
		}
		// Champ vide : la cle enregistree est conservee (elle n'est jamais
		// renvoyee au navigateur).
		$key = trim($apiKey) !== '' ? trim($apiKey) : $this->settings->getApiKey();
		if ($key === '') {
			return new JSONResponse(['error' => 'Cle de service requise'], Http::STATUS_BAD_REQUEST);
		}

		$clean = [];
		$unknown = ['groups' => [], 'users' => []];
		foreach ($rules as $rule) {
			$merchant = trim((string)($rule['merchant'] ?? ''));
			if ($merchant === '' || !preg_match('/^[0-9A-Za-z_-]{1,64}$/', $merchant)) {
				continue;
			}
			$groups = $this->cleanList($rule['groups'] ?? []);
			$users = $this->cleanList($rule['users'] ?? []);
			foreach ($groups as $g) {
				if (!$this->groupManager->groupExists($g)) {
					$unknown['groups'][] = $g;
				}
			}
			foreach ($users as $u) {
				if (!$this->userManager->userExists($u)) {
					$unknown['users'][] = $u;
				}
			}
			$clean[] = [
				'merchant' => $merchant,
				'label' => mb_substr(trim((string)($rule['label'] ?? '')), 0, 100),
				'groups' => $groups,
				'users' => $users,
			];
		}

		// Connexion verifiee avant d'enregistrer : une adresse ou une cle
		// erronee ne remplace pas une configuration qui fonctionne.
		$check = $this->merchantsResponse($url, $key);
		if ($check->getStatus() !== Http::STATUS_OK) {
			return $check;
		}
		$this->settings->setBackofficeUrl($url);
		$this->settings->setApiKey($key);
		$this->settings->setRules($clean);
		// Rapport quotidien : seuls des comptes existants sont retenus.
		$recipients = array_values(array_filter($this->cleanList($reportRecipients),
			fn ($uid) => $this->userManager->userExists($uid)));
		$this->settings->setReportRecipients($recipients);
		$this->settings->setReportEmails($emails);
		// Pieces jointes par destinataire (PDF, Excel) ; absent = les deux.
		$attachments = [];
		foreach ($reportAttachments as $uid => $a) {
			$uid = trim((string)$uid);
			if ($uid !== '' && is_array($a) && $this->userManager->userExists($uid)) {
				$attachments[$uid] = ['pdf' => ($a['pdf'] ?? true) !== false, 'csv' => ($a['csv'] ?? true) !== false];
			}
		}
		$this->settings->setReportAttachments($attachments);
		$this->settings->setReportWindow(['start' => $reportStart, 'end' => $reportEnd, 'send' => $reportSend]);
		$this->settings->setReportEnabled($reportEnabled);
		$data = $check->getData();
		$data['rules'] = $clean;
		$data['userNames'] = $this->userNames($clean);
		$data['report'] = $this->reportState();
		$data['unknown'] = [
			'groups' => array_values(array_unique($unknown['groups'])),
			'users' => array_values(array_unique($unknown['users'])),
		];
		return new JSONResponse($data);
	}

	private function merchantsResponse(?string $url, ?string $key): JSONResponse {
		$uid = $this->userSession->getUser()?->getUID() ?? '';
		$result = $this->backoffice->get('merchants', '', null, $uid, $url, $key);
		if ($result['status'] !== 200) {
			$detail = json_decode($result['body'], true)['error'] ?? ('HTTP ' . $result['status']);
			return new JSONResponse(['error' => 'Backoffice : ' . $detail], Http::STATUS_BAD_GATEWAY);
		}
		$rules = $this->settings->getRules();
		return new JSONResponse([
			'merchants' => json_decode($result['body'], true) ?: [],
			'rules' => $rules,
			'userNames' => $this->userNames($rules),
			'report' => $this->reportState(),
		]);
	}

	/**
	 * Apercu du rapport quotidien, envoye tout de suite a l'administrateur
	 * connecte (ses droits : tous les commercants).
	 */
	public function reportTest(): JSONResponse {
		$user = $this->userSession->getUser();
		if ($user === null) {
			return new JSONResponse(['error' => 'Session expiree'], Http::STATUS_UNAUTHORIZED);
		}
		// Adresse saisie pour l'administrateur dans le tableau, sinon profil.
		$email = $this->settings->getReportEmails()[$user->getUID()] ?? null;
		$result = $this->reports->sendTo($user, new \DateTimeImmutable('now'), $email,
			$this->settings->getReportAttachmentsFor($user->getUID()));
		if ($result !== true) {
			return new JSONResponse(['error' => 'Aperçu non envoyé : ' . $result], Http::STATUS_BAD_GATEWAY);
		}
		return new JSONResponse(['sent' => $email ?? $user->getEMailAddress()]);
	}

	/**
	 * Etat du rapport pour l'interface : tranche horaire, et chaque
	 * utilisateur qui a acces a l'app (membres des groupes attribues,
	 * utilisateurs attribues, administrateurs) avec son adresse de profil,
	 * l'adresse saisie pour lui, s'il recoit le rapport et le nombre de
	 * commercants qu'il voit (null = administrateur, tous). Avant, il
	 * fallait chercher chaque destinataire par son nom ; desormais la liste
	 * est celle des personnes qui ont acces, a cocher.
	 *
	 * @return array{enabled: bool, lastDate: string, window: array<string, string>, users: list<array<string, mixed>>}
	 */
	private function reportState(): array {
		$recipients = $this->settings->getReportRecipients();
		$emails = $this->settings->getReportEmails();
		$attachments = $this->settings->getReportAttachments();
		$windows = $this->settings->getReportUserWindows();
		$out = [];
		foreach ($this->reportCandidates($recipients) as $user) {
			$uid = $user->getUID();
			$merchants = $this->access->merchantsFor($user);
			$out[] = [
				'id' => $uid,
				'name' => $user->getDisplayName(),
				'profileEmail' => (string)($user->getEMailAddress() ?? ''),
				'email' => $emails[$uid] ?? '',
				'receives' => in_array($uid, $recipients, true),
				'pdf' => $attachments[$uid]['pdf'] ?? true,
				'csv' => $attachments[$uid]['csv'] ?? true,
				'window' => $windows[$uid] ?? null,
				'merchants' => $merchants === null ? null : count($merchants),
			];
		}
		usort($out, fn ($a, $b) => strcasecmp($a['name'], $b['name']));
		return ['enabled' => $this->settings->isReportEnabled(),
			'lastDate' => $this->settings->getReportLastDate(),
			'window' => $this->settings->getReportWindow(), 'users' => $out];
	}

	/**
	 * Utilisateurs qui ont acces a l'app, plus les destinataires deja
	 * enregistres (meme s'ils ont perdu leurs droits : l'administrateur doit
	 * les voir pour les decocher). 500 au plus.
	 *
	 * @param list<string> $recipients
	 * @return list<\OCP\IUser>
	 */
	private function reportCandidates(array $recipients): array {
		$users = [];
		$add = function ($user) use (&$users) {
			if ($user !== null && count($users) < 500) {
				$users[$user->getUID()] = $user;
			}
		};
		$groups = ['admin'];
		foreach ($this->settings->getRules() as $rule) {
			$groups = array_merge($groups, $rule['groups'] ?? []);
			foreach ($rule['users'] ?? [] as $uid) {
				$add($this->userManager->get($uid));
			}
		}
		foreach (array_unique($groups) as $gid) {
			foreach ($this->groupManager->get($gid)?->getUsers() ?? [] as $user) {
				$add($user);
			}
		}
		foreach ($recipients as $uid) {
			$add($this->userManager->get($uid));
		}
		return array_values($users);
	}

	/**
	 * @return list<string>
	 */
	private function cleanList(mixed $value): array {
		if (is_string($value)) {
			$value = explode(',', $value);
		}
		if (!is_array($value)) {
			return [];
		}
		$out = [];
		foreach ($value as $v) {
			$v = trim((string)$v);
			if ($v !== '') {
				$out[] = mb_substr($v, 0, 100);
			}
		}
		return array_values(array_unique($out));
	}

	/**
	 * Noms affiches des utilisateurs cites dans les regles : l'interface
	 * montre "Jean Dupont", pas l'UUID LDAP.
	 *
	 * @param array<int, array{users?: string[]}> $rules
	 * @return array<string, string>
	 */
	private function userNames(array $rules): array {
		$names = [];
		foreach ($rules as $rule) {
			foreach ($rule['users'] ?? [] as $uid) {
				if (!isset($names[$uid])) {
					$names[$uid] = $this->userManager->getDisplayName($uid) ?? $uid;
				}
			}
		}
		return $names;
	}
}
