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
		$raw = $this->config->getUserValue($user->getUID(), Application::APP_ID, self::KEY, '[]');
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
