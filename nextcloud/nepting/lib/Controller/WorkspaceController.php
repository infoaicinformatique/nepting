<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IConfig;
use OCP\IRequest;
use OCP\IUser;
use OCP\IUserSession;

/**
 * Espaces de travail de l'utilisateur connecte : selections nommees de
 * commercants et de TPE, rangees dans ses preferences Nextcloud (elles le
 * suivent d'un poste a l'autre). Un espace ne donne aucun droit : le
 * backoffice le croise avec le perimetre calcule par AccessService.
 * Meme contrat JSON que /api/workspaces du dashboard autonome.
 */
class WorkspaceController extends Controller {
	private const KEY = 'workspaces';
	private const MERGES_KEY = 'contract_merges';
	public const FAVORITE_MERGES_KEY = 'favorite_merges';
	// Marque ou mode tels que le backoffice les ecrit (PAYMENT_TYPE) : jamais
	// de '/', separateur du type. '' = absent (mode inconnu).
	private const RULE_TOKEN_RE = '/^[^,\/\s\x00-\x1f]{0,40}$/u';
	private const PREFS_KEY = 'view_preferences';
	private const WS_ID_RE = '/^[0-9A-Za-z_-]{0,64}$/';
	private const MAX_WORKSPACES = 50;
	private const MAX_ITEMS = 200;
	private const MAX_NAME = 60;
	private const MERCHANT_RE = '/^[0-9A-Za-z_-]{1,64}$/';
	// Numeros de serie parfois masques ("000*****279") : tout sauf
	// separateurs et caracteres de controle.
	private const TERMINAL_RE = '/^[^,\s\x00-\x1f]{1,64}$/u';

	public function __construct(
		IRequest $request,
		private IUserSession $userSession,
		private AccessService $access,
		private IConfig $config,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	#[NoAdminRequired]
	public function index(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		return new JSONResponse(['workspaces' => array_values($this->load($user))]);
	}

	/**
	 * @param mixed $merchants
	 * @param mixed $terminals
	 */
	#[NoAdminRequired]
	public function create(string $name = '', $merchants = [], $terminals = []): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$list = $this->load($user);
		if (count($list) >= self::MAX_WORKSPACES) {
			return $this->error(self::MAX_WORKSPACES . ' espaces maximum');
		}
		$ws = $this->normalize($name, $merchants, $terminals);
		if (is_string($ws)) {
			return $this->error($ws);
		}
		$ws = ['id' => bin2hex(random_bytes(6))] + $ws;
		$list[] = $ws;
		$this->save($user, $list);
		return new JSONResponse($ws, Http::STATUS_CREATED);
	}

	/**
	 * @param mixed $merchants
	 * @param mixed $terminals
	 */
	#[NoAdminRequired]
	public function update(string $id, string $name = '', $merchants = [], $terminals = []): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$ws = $this->normalize($name, $merchants, $terminals);
		if (is_string($ws)) {
			return $this->error($ws);
		}
		$list = $this->load($user);
		foreach ($list as $i => $existing) {
			if ($existing['id'] === $id) {
				$list[$i] = ['id' => $id] + $ws;
				$this->save($user, $list);
				return new JSONResponse($list[$i]);
			}
		}
		return new JSONResponse(['error' => 'Espace introuvable'], Http::STATUS_NOT_FOUND);
	}

	#[NoAdminRequired]
	public function destroy(string $id): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$list = $this->load($user);
		$kept = array_values(array_filter($list, fn ($w) => $w['id'] !== $id));
		if (count($kept) === count($list)) {
			return new JSONResponse(['error' => 'Espace introuvable'], Http::STATUS_NOT_FOUND);
		}
		$this->save($user, $kept);
		return new JSONResponse(['success' => true]);
	}

	// --- Fusions de contrats (rubrique Ventilations) ---
	// Meme contrat que GET/PUT /api/contract-merges du dashboard autonome :
	// {merges: [{name, contracts: [...]}]}. Purement d'affichage.

	#[NoAdminRequired]
	public function merges(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$raw = $this->config->getUserValue($user->getUID(), Application::APP_ID, self::MERGES_KEY, '[]');
		$list = json_decode($raw, true);
		return new JSONResponse(['merges' => is_array($list) ? array_values($list) : []]);
	}

	/**
	 * @param mixed $merges
	 */
	#[NoAdminRequired]
	public function saveMerges($merges = null): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$clean = $this->normalizeMerges($merges);
		if (is_string($clean)) {
			return $this->error($clean);
		}
		$this->config->setUserValue($user->getUID(), Application::APP_ID, self::MERGES_KEY,
			json_encode($clean, JSON_UNESCAPED_UNICODE));
		return new JSONResponse(['merges' => $clean]);
	}

	/**
	 * @param mixed $merges
	 * @return array<int, array{name: string, contracts: string[]}>|string message d'erreur
	 */
	private function normalizeMerges($merges) {
		if (!is_array($merges)) {
			return 'Liste de fusions attendue';
		}
		if (count($merges) > self::MAX_WORKSPACES) {
			return self::MAX_WORKSPACES . ' fusions maximum';
		}
		$seen = [];
		$out = [];
		foreach ($merges as $m) {
			$name = is_array($m) && is_string($m['name'] ?? null) ? trim((string)preg_replace('/\s+/u', ' ', $m['name'])) : '';
			if ($name === '') {
				return 'Nom de fusion requis';
			}
			if (mb_strlen($name) > self::MAX_NAME) {
				return 'Nom trop long (' . self::MAX_NAME . ' caracteres maximum)';
			}
			$items = is_array($m['contracts'] ?? null) ? $m['contracts'] : [];
			// '' designe les transactions sans contrat : fusionnable aussi.
			$items = array_values(array_unique(array_map(fn ($x) => is_scalar($x) ? trim((string)$x) : '', $items)));
			if (count($items) < 2) {
				return '« ' . $name . ' » : choisir au moins deux contrats';
			}
			if (count($items) > self::MAX_WORKSPACES) {
				return self::MAX_WORKSPACES . ' contrats maximum par fusion';
			}
			foreach ($items as $c) {
				if ($c !== '' && preg_match(self::TERMINAL_RE, $c) !== 1) {
					return 'Numero de contrat invalide';
				}
				if (isset($seen[$c])) {
					return 'Le contrat ' . ($c === '' ? 'Sans contrat' : $c) . ' est dans deux fusions';
				}
				$seen[$c] = true;
			}
			$out[] = ['name' => $name, 'contracts' => $items];
		}
		return $out;
	}

	// --- Fusions du favori ---
	// Meme contrat que GET/PUT /api/favorite-merges du dashboard autonome :
	// {merges: [{name, schemes: [...], modes: [...]}] | null}. null = regles
	// par defaut (BD_FAVORITE d'app.js, ReportBuilder::MERGES) ; {reset: true}
	// y revient. Le rapport quotidien de l'utilisateur applique les memes.

	#[NoAdminRequired]
	public function favoriteMerges(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		return new JSONResponse(['merges' => self::storedFavoriteMerges($this->config, $user->getUID())]);
	}

	/**
	 * @param mixed $merges
	 * @param mixed $reset
	 */
	#[NoAdminRequired]
	public function saveFavoriteMerges($merges = null, $reset = false): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		if ($reset === true) {
			$this->config->deleteUserValue($user->getUID(), Application::APP_ID, self::FAVORITE_MERGES_KEY);
			return new JSONResponse(['merges' => null]);
		}
		$clean = $this->normalizeFavoriteMerges($merges);
		if (is_string($clean)) {
			return $this->error($clean);
		}
		$this->config->setUserValue($user->getUID(), Application::APP_ID, self::FAVORITE_MERGES_KEY,
			json_encode($clean, JSON_UNESCAPED_UNICODE));
		return new JSONResponse(['merges' => $clean]);
	}

	/**
	 * Regles enregistrees par l'utilisateur, null s'il n'a rien regle.
	 * Partage avec DailyReportService.
	 *
	 * @return list<array{name: string, schemes: string[], modes: string[]}>|null
	 */
	public static function storedFavoriteMerges(IConfig $config, string $uid): ?array {
		$raw = $config->getUserValue($uid, Application::APP_ID, self::FAVORITE_MERGES_KEY, '');
		$list = $raw === '' ? null : json_decode($raw, true);
		if (!is_array($list)) {
			return null;
		}
		$out = [];
		foreach ($list as $m) {
			if (is_array($m) && is_string($m['name'] ?? null) && is_array($m['schemes'] ?? null) && is_array($m['modes'] ?? null)) {
				$out[] = [
					'name' => $m['name'],
					'schemes' => array_values(array_filter($m['schemes'], 'is_string')),
					'modes' => array_values(array_filter($m['modes'], 'is_string')),
				];
			}
		}
		return $out;
	}

	/**
	 * @param mixed $merges
	 * @return list<array{name: string, schemes: string[], modes: string[]}>|string message d'erreur
	 */
	private function normalizeFavoriteMerges($merges) {
		if (!is_array($merges)) {
			return 'Liste de fusions attendue';
		}
		if (count($merges) > self::MAX_WORKSPACES) {
			return self::MAX_WORKSPACES . ' fusions maximum';
		}
		$seen = [];
		$out = [];
		foreach ($merges as $m) {
			$name = is_array($m) && is_string($m['name'] ?? null) ? trim((string)preg_replace('/\s+/u', ' ', $m['name'])) : '';
			if ($name === '') {
				return 'Nom de fusion requis';
			}
			if (mb_strlen($name) > self::MAX_NAME) {
				return 'Nom trop long (' . self::MAX_NAME . ' caracteres maximum)';
			}
			$lists = [];
			foreach (['schemes' => 'une marque', 'modes' => 'un mode de lecture'] as $field => $what) {
				$items = is_array($m[$field] ?? null) ? $m[$field] : [];
				$items = array_values(array_unique(array_map(fn ($x) => is_scalar($x) ? strtoupper(trim((string)$x)) : '', $items)));
				if ($items === []) {
					return '« ' . $name . ' » : choisir au moins ' . $what;
				}
				if (count($items) > self::MAX_WORKSPACES) {
					return self::MAX_WORKSPACES . ' valeurs maximum par fusion';
				}
				foreach ($items as $x) {
					if (preg_match(self::RULE_TOKEN_RE, $x) !== 1) {
						return 'Marque ou mode invalide';
					}
				}
				$lists[$field] = $items;
			}
			// Un type de paiement dans deux fusions : la premiere l'emporterait
			// sans que l'utilisateur le voie.
			foreach ($lists['schemes'] as $sc) {
				foreach ($lists['modes'] as $mo) {
					$key = $sc . '/' . $mo;
					if (isset($seen[$key])) {
						return '« ' . $name . ' » et « ' . $seen[$key] . ' » couvrent tous deux ' . $key;
					}
					$seen[$key] = $name;
				}
			}
			$out[] = ['name' => $name, 'schemes' => $lists['schemes'], 'modes' => $lists['modes']];
		}
		return $out;
	}

	// --- Preferences d'affichage ---
	// Filtre global Commercant / Terminal et espace de travail, retrouves a
	// chaque connexion de l'utilisateur, quel que soit son poste. Meme
	// contrat que GET/PUT /api/view-preferences du dashboard autonome :
	// {workspace, merchants: [...], terminals: [...]}. Aucun droit : le client
	// ignore ce qui est sorti du perimetre, le backoffice filtre de toute facon.

	#[NoAdminRequired]
	public function preferences(): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$raw = $this->config->getUserValue($user->getUID(), Application::APP_ID, self::PREFS_KEY, '{}');
		$prefs = json_decode($raw, true);
		return new JSONResponse(is_array($prefs) && $prefs !== [] ? $prefs : new \stdClass());
	}

	/**
	 * @param mixed $workspace
	 * @param mixed $merchants
	 * @param mixed $terminals
	 * @param mixed $terminal choix unique des versions avant 1.4.18
	 */
	#[NoAdminRequired]
	public function savePreferences($workspace = '', $merchants = [], $terminals = null, $terminal = ''): JSONResponse {
		$user = $this->allowedUser();
		if ($user === null) {
			return $this->forbidden();
		}
		$workspace = is_scalar($workspace) ? trim((string)$workspace) : '';
		if (preg_match(self::WS_ID_RE, $workspace) !== 1) {
			return $this->error('Espace de travail invalide');
		}
		$list = is_array($merchants) ? $merchants : [];
		$list = array_values(array_unique(array_filter(
			array_map(fn ($x) => is_scalar($x) ? trim((string)$x) : '', $list), fn ($x) => $x !== '')));
		if (count($list) > self::MAX_ITEMS) {
			return $this->error(self::MAX_ITEMS . ' elements maximum');
		}
		foreach ($list as $m) {
			if (preg_match(self::MERCHANT_RE, $m) !== 1) {
				return $this->error('Identifiant de commercant invalide');
			}
		}
		if (!is_array($terminals)) {
			$terminals = is_scalar($terminal) && trim((string)$terminal) !== '' ? [$terminal] : [];
		}
		$tpes = array_values(array_unique(array_filter(
			array_map(fn ($x) => is_scalar($x) ? trim((string)$x) : '', $terminals), fn ($x) => $x !== '')));
		if (count($tpes) > self::MAX_ITEMS) {
			return $this->error(self::MAX_ITEMS . ' elements maximum');
		}
		foreach ($tpes as $t) {
			if (preg_match(self::TERMINAL_RE, $t) !== 1) {
				return $this->error('Identifiant de terminal invalide');
			}
		}
		$prefs = ['workspace' => $workspace, 'merchants' => $list, 'terminals' => $tpes];
		$this->config->setUserValue($user->getUID(), Application::APP_ID, self::PREFS_KEY,
			json_encode($prefs, JSON_UNESCAPED_UNICODE));
		return new JSONResponse($prefs);
	}

	private function allowedUser(): ?IUser {
		$user = $this->userSession->getUser();
		return ($user !== null && $this->access->hasAccess($user)) ? $user : null;
	}

	private function forbidden(): JSONResponse {
		return new JSONResponse(['error' => 'Aucun commercant attribue'], Http::STATUS_FORBIDDEN);
	}

	private function error(string $message): JSONResponse {
		return new JSONResponse(['error' => $message], Http::STATUS_BAD_REQUEST);
	}

	/**
	 * @return array<int, array{id: string, name: string, merchants: string[], terminals: string[]}>
	 */
	private function load(IUser $user): array {
		return self::storedWorkspaces($this->config, $user->getUID());
	}

	/**
	 * Profils (espaces de travail) de l'utilisateur, tries par nom. Partage
	 * avec le rapport quotidien, qui peut se limiter a certains profils et
	 * les presenter en sections.
	 *
	 * @return array<int, array{id: string, name: string, merchants: string[], terminals: string[]}>
	 */
	public static function storedWorkspaces(IConfig $config, string $uid): array {
		$raw = $config->getUserValue($uid, Application::APP_ID, self::KEY, '[]');
		$list = json_decode($raw, true);
		if (!is_array($list)) {
			return [];
		}
		$out = [];
		foreach ($list as $w) {
			if (is_array($w) && isset($w['id'], $w['name']) && is_string($w['id']) && is_string($w['name'])) {
				$out[] = [
					'id' => $w['id'],
					'name' => $w['name'],
					'merchants' => array_values(array_filter((array)($w['merchants'] ?? []), 'is_string')),
					'terminals' => array_values(array_filter((array)($w['terminals'] ?? []), 'is_string')),
				];
			}
		}
		usort($out, fn ($a, $b) => strcasecmp($a['name'], $b['name']));
		return $out;
	}

	private function save(IUser $user, array $list): void {
		$this->config->setUserValue($user->getUID(), Application::APP_ID, self::KEY,
			json_encode(array_values($list), JSON_UNESCAPED_UNICODE));
	}

	/**
	 * @param mixed $merchants
	 * @param mixed $terminals
	 * @return array{name: string, merchants: string[], terminals: string[]}|string message d'erreur
	 */
	private function normalize(string $name, $merchants, $terminals) {
		$name = trim((string)preg_replace('/\s+/u', ' ', $name));
		if ($name === '') {
			return 'Nom requis';
		}
		if (mb_strlen($name) > self::MAX_NAME) {
			return 'Nom trop long (' . self::MAX_NAME . ' caracteres maximum)';
		}
		$clean = function ($v): array {
			$items = is_array($v) ? $v : [];
			$items = array_map(fn ($x) => is_scalar($x) ? trim((string)$x) : '', $items);
			return array_values(array_unique(array_filter($items, fn ($x) => $x !== '')));
		};
		$m = $clean($merchants);
		$t = $clean($terminals);
		if ($m === [] && $t === []) {
			return 'Choisir au moins un commercant ou un terminal';
		}
		if (count($m) > self::MAX_ITEMS || count($t) > self::MAX_ITEMS) {
			return self::MAX_ITEMS . ' elements maximum';
		}
		foreach ($m as $x) {
			if (preg_match(self::MERCHANT_RE, $x) !== 1) {
				return 'Identifiant de commercant invalide';
			}
		}
		foreach ($t as $x) {
			if (preg_match(self::TERMINAL_RE, $x) !== 1) {
				return 'Identifiant de terminal invalide';
			}
		}
		return ['name' => $name, 'merchants' => $m, 'terminals' => $t];
	}
}
