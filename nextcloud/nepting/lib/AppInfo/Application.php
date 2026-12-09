<?php

declare(strict_types=1);

namespace OCA\Nepting\AppInfo;

use OCA\Nepting\Service\AccessService;
use OCP\AppFramework\App;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;
use OCP\INavigationManager;
use OCP\IURLGenerator;
use OCP\IUserSession;

class Application extends App implements IBootstrap {
	public const APP_ID = 'nepting';

	public function __construct() {
		parent::__construct(self::APP_ID);
	}

	public function register(IRegistrationContext $context): void {
	}

	public function boot(IBootContext $context): void {
		$context->injectFn(function (INavigationManager $nav, IUserSession $session,
			IURLGenerator $url, AccessService $access): void {
			// L'entree de menu n'apparait que pour qui a au moins un commercant
			// attribue (ou un administrateur) : les autres utilisateurs du
			// Nextcloud ne savent meme pas que l'app existe.
			$user = $session->getUser();
			if ($user === null || !$access->hasAccess($user)) {
				return;
			}
			$nav->add(fn () => [
				'id' => self::APP_ID,
				'order' => 60,
				'href' => $url->linkToRoute('nepting.page.index'),
				'icon' => $url->imagePath(self::APP_ID, 'app.svg'),
				'name' => 'Nepting TPE',
			]);
		});
	}
}
