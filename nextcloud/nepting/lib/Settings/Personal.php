<?php

declare(strict_types=1);

namespace OCA\Nepting\Settings;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\AccessService;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IURLGenerator;
use OCP\IUserSession;
use OCP\Settings\ISettings;
use OCP\Util;

/**
 * Parametres personnels > Nepting TPE : "Mon rapport quotidien". Avant,
 * seul l'administrateur choisissait qui recevait le rapport, a quelle
 * adresse et avec quelles pieces jointes ; desormais chaque utilisateur
 * qui a acces a l'app le regle lui-meme, pour SES commercants. Un
 * utilisateur sans acces voit un message, jamais le formulaire.
 */
class Personal implements ISettings {
	public function __construct(
		private IUserSession $userSession,
		private AccessService $access,
		private IURLGenerator $url,
	) {
	}

	public function getForm(): TemplateResponse {
		$user = $this->userSession->getUser();
		if ($user === null || !$this->access->hasAccess($user)) {
			return new TemplateResponse(Application::APP_ID, 'personal-none', []);
		}
		Util::addScript(Application::APP_ID, 'personal');
		Util::addStyle(Application::APP_ID, 'personal');
		return new TemplateResponse(Application::APP_ID, 'personal', [
			'stateUrl' => $this->url->linkToRoute('nepting.my_report.show'),
			'testUrl' => $this->url->linkToRoute('nepting.my_report.test'),
			// Fusions du favori : celles de l'app (WorkspaceController), lues
			// aussi par le rapport quotidien.
			'mergesUrl' => $this->url->linkToRoute('nepting.workspace.favoriteMerges'),
		]);
	}

	public function getSection(): string {
		return Application::APP_ID;
	}

	public function getPriority(): int {
		return 10;
	}
}
