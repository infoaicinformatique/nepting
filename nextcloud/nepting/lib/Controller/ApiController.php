<?php

declare(strict_types=1);

namespace OCA\Nepting\Controller;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCA\Nepting\Service\BackofficeClient;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\DataDisplayResponse;
use OCP\AppFramework\Http\JSONResponse;
use OCP\AppFramework\Http\Response;
use OCP\IRequest;
use OCP\IUserSession;

/**
 * Relais des lectures du dashboard vers le backoffice, avec le perimetre de
 * l'utilisateur connecte. Le backoffice applique sa propre liste blanche ;
 * celle-ci la double pour ne rien relayer d'inattendu.
 */
class ApiController extends Controller {
	private const ALLOWED_PATHS = [
		'#^transactions(/export|/[^/]+)?$#',
		'#^sessions(/\d+(/transactions)?)?$#',
		'#^stats(/(daily|schemes|terminals|breakdown(/transactions)?))?$#',
		'#^filters$#',
		'#^merchants(/[^/]+/info)?$#',
		'#^terminals/[^/]+$#',
	];

	public function __construct(
		IRequest $request,
		private IUserSession $userSession,
		private AccessService $access,
		private BackofficeClient $backoffice,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	// Lecture seule : pas de jeton CSRF exige, ce qui permet aussi l'export
	// CSV par simple navigation (window.location).
	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function proxy(string $path): Response {
		$user = $this->userSession->getUser();
		if ($user === null) {
			return new JSONResponse(['error' => 'Non authentifie'], Http::STATUS_UNAUTHORIZED);
		}
		$merchants = $this->access->merchantsFor($user);
		if ($merchants !== null && count($merchants) === 0) {
			return new JSONResponse(['error' => 'Aucun commercant attribue'], Http::STATUS_FORBIDDEN);
		}
		$allowed = false;
		foreach (self::ALLOWED_PATHS as $re) {
			$allowed = $allowed || preg_match($re, $path) === 1;
		}
		if (!$allowed) {
			return new JSONResponse(['error' => 'Introuvable'], Http::STATUS_NOT_FOUND);
		}

		// Requete reconstruite (decodage puis reencodage) plutot que recopiee.
		parse_str((string)($this->request->server['QUERY_STRING'] ?? ''), $params);
		$query = http_build_query($params);

		$result = $this->backoffice->get(
			implode('/', array_map('rawurlencode', explode('/', $path))),
			$query, $merchants, $user->getUID());

		$headers = ['Content-Type' => $result['type']];
		if ($result['disposition'] !== '') {
			$headers['Content-Disposition'] = $result['disposition'];
		}
		$response = new DataDisplayResponse($result['body'], $result['status'], $headers);
		$response->cacheFor(0);
		return $response;
	}
}
