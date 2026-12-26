<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCA\Nepting\Service\BackofficeClient;
use OCA\Nepting\Service\DailyReportService;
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
		// Des la premiere lettre (avant : deux), limite a 20 reponses.
		if ($search === '') {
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
		bool $reportEnabled = false, array $reportRecipients = []): JSONResponse {
		$url = rtrim(trim($backofficeUrl), '/');
		if (!preg_match('~^https?://[^\s/?#]+(:\d+)?(/[^\s?#]*)?$~', $url)) {
			return new JSONResponse(['error' => 'Adresse du backoffice invalide (http:// ou https://)'],
				Http::STATUS_BAD_REQUEST);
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
		$result = $this->reports->sendTo($user, new \DateTimeImmutable('now'));
		if ($result !== true) {
			return new JSONResponse(['error' => 'Aperçu non envoyé : ' . $result], Http::STATUS_BAD_GATEWAY);
		}
		return new JSONResponse(['sent' => $user->getEMailAddress()]);
	}

	/**
	 * Etat du rapport pour l'interface : destinataires avec nom, presence
	 * d'une adresse e-mail et nombre de commercants accessibles (null =
	 * administrateur, tous), pour signaler qui ne recevra rien.
	 *
	 * @return array{enabled: bool, lastDate: string, recipients: list<array<string, mixed>>}
	 */
	private function reportState(): array {
		$out = [];
		foreach ($this->settings->getReportRecipients() as $uid) {
			$user = $this->userManager->get($uid);
			if ($user === null) {
				continue;
			}
			$merchants = $this->access->merchantsFor($user);
			$out[] = [
				'id' => $uid,
				'name' => $user->getDisplayName(),
				'email' => (string)($user->getEMailAddress() ?? '') !== '',
				'merchants' => $merchants === null ? null : count($merchants),
			];
		}
		return ['enabled' => $this->settings->isReportEnabled(),
			'lastDate' => $this->settings->getReportLastDate(), 'recipients' => $out];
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
