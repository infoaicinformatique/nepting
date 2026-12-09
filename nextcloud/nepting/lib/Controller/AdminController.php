<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\BackofficeClient;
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
	public function save(string $backofficeUrl = '', string $apiKey = '', array $rules = []): JSONResponse {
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
		$data = $check->getData();
		$data['rules'] = $clean;
		$data['userNames'] = $this->userNames($clean);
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
		]);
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
