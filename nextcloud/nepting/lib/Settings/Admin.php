<?php

declare(strict_types=1);

namespace OCA\Nepting\Settings;

use OCA\Nepting\AppInfo\Application;
use OCA\Nepting\Service\SettingsService;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IGroupManager;
use OCP\IURLGenerator;
use OCP\Settings\ISettings;
use OCP\Util;

class Admin implements ISettings {
	public function __construct(
		private SettingsService $settings,
		private IGroupManager $groupManager,
		private IURLGenerator $url,
	) {
	}

	public function getForm(): TemplateResponse {
		Util::addScript(Application::APP_ID, 'admin');
		Util::addStyle(Application::APP_ID, 'admin');
		// Suggestions de saisie : les groupes connus de Nextcloud, LDAP compris,
		// avec leur nom affiche (un groupe LDAP a souvent un identifiant
		// illisible). Filtres cote navigateur des la premiere lettre.
		$groups = array_map(fn ($g) => ['id' => $g->getGID(), 'name' => $g->getDisplayName()],
			$this->groupManager->search('', 500));
		usort($groups, fn ($a, $b) => strcasecmp($a['name'], $b['name']));
		return new TemplateResponse(Application::APP_ID, 'admin', [
			'backofficeUrl' => $this->settings->getBackofficeUrl(),
			'hasKey' => $this->settings->getApiKey() !== '',
			'groups' => json_encode($groups, JSON_UNESCAPED_UNICODE),
			'merchantsUrl' => $this->url->linkToRoute('nepting.admin.merchants'),
			'usersUrl' => $this->url->linkToRoute('nepting.admin.users'),
			'saveUrl' => $this->url->linkToRoute('nepting.admin.save'),
			'reportTestUrl' => $this->url->linkToRoute('nepting.admin.reportTest'),
		]);
	}

	public function getSection(): string {
		return Application::APP_ID;
	}

	public function getPriority(): int {
		return 10;
	}
}
