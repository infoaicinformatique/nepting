<?php

declare(strict_types=1);

namespace OCA\Nepting\BackgroundJob;

use OCA\Nepting\Service\AlertService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;

/**
 * Alertes techniques du backoffice par e-mail, toutes les 5 minutes (cron de
 * Nextcloud) : voir AlertService.
 */
class AlertJob extends TimedJob {
	public function __construct(
		ITimeFactory $time,
		private AlertService $alerts,
	) {
		parent::__construct($time);
		$this->setInterval(300);
		$this->setTimeSensitivity(IJob::TIME_SENSITIVE);
	}

	protected function run($argument): void {
		$this->alerts->check();
	}
}
