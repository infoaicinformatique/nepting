<?php

declare(strict_types=1);

namespace OCA\Nepting\BackgroundJob;

use OCA\Nepting\Service\DailyReportService;
use OCA\Nepting\Service\ReportBuilder;
use OCA\Nepting\Service\SettingsService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\BackgroundJob\IJob;
use OCP\BackgroundJob\TimedJob;

/**
 * Rapport quotidien, a l'heure d'envoi reglee par l'administrateur (heure de
 * Paris, 06:30 par defaut). Avant, l'heure etait figee a 06:30 ; desormais
 * elle suit le reglage, qui tombe forcement apres la tranche horaire
 * rapportee (ReportBuilder::sendAllowed) : la tranche est alors complete.
 *
 * Nextcloud n'offre pas d'heure fixe : la tache passe toutes les 5 minutes
 * (cron de Nextcloud, AIO compris) et n'envoie qu'au premier passage a
 * partir de 06:30, une fois par jour. Le jour est note AVANT l'envoi : un
 * envoi interrompu n'est pas rejoue (pas de doublon dans les boites).
 */
class DailyReportJob extends TimedJob {
	public function __construct(
		ITimeFactory $time,
		private SettingsService $settings,
		private DailyReportService $reports,
	) {
		parent::__construct($time);
		$this->setInterval(300);
		$this->setTimeSensitivity(IJob::TIME_SENSITIVE);
	}

	protected function run($argument): void {
		if (!$this->settings->isReportEnabled()) {
			return;
		}
		$now = $this->time->getDateTime('now', new \DateTimeZone(ReportBuilder::TIMEZONE));
		$now = \DateTimeImmutable::createFromInterface($now);
		$today = $now->format('Y-m-d');
		$sendAt = $this->settings->getReportWindow()['send'];
		if ($now->format('H:i') < $sendAt || $this->settings->getReportLastDate() === $today) {
			return;
		}
		$this->settings->setReportLastDate($today);
		$this->reports->sendAll($now);
	}
}
