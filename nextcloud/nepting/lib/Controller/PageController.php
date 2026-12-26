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
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\IUserSession;
use OCP\Util;

class PageController extends Controller {
	public function __construct(
		IRequest $request,
		private IUserSession $userSession,
		private AccessService $access,
		private BackofficeClient $backoffice,
		private IURLGenerator $url,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		$user = $this->userSession->getUser();
		if ($user === null || !$this->access->hasAccess($user)) {
			$response = new TemplateResponse(Application::APP_ID, 'message', [
				'title' => 'Accès non autorisé',
				'text' => 'Aucun commerçant ne vous est attribué. Contactez votre administrateur.',
			]);
			$response->setStatus(Http::STATUS_FORBIDDEN);
			return $response;
		}
		if (!$this->backoffice->isConfigured()) {
			return new TemplateResponse(Application::APP_ID, 'message', [
				'title' => 'Application non configurée',
				'text' => 'Renseignez l\'adresse et la clé du backoffice dans Paramètres d\'administration > Nepting TPE.',
			]);
		}

		Util::addStyle(Application::APP_ID, 'nepting');
		Util::addScript(Application::APP_ID, 'chart.umd.min');
		Util::addScript(Application::APP_ID, 'app');
		return new TemplateResponse(Application::APP_ID, 'main', [
			'apiBase' => $this->url->linkToRoute('nepting.page.index') . 'api',
			'workspacesUrl' => $this->url->linkToRoute('nepting.workspace.index'),
			'mergesUrl' => $this->url->linkToRoute('nepting.workspace.merges'),
			'favoriteMergesUrl' => $this->url->linkToRoute('nepting.workspace.favoriteMerges'),
			'prefsUrl' => $this->url->linkToRoute('nepting.workspace.preferences'),
		]);
	}
}
