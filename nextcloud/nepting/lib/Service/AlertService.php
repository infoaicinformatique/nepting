<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCA\Nepting\AppInfo\Application;
use OCP\IConfig;
use OCP\IGroupManager;
use OCP\IURLGenerator;
use OCP\Mail\IMailer;
use Psr\Log\LoggerInterface;

/**
 * Relaie par e-mail aux administrateurs de Nextcloud les alertes du
 * backoffice (/api/monitoring/alerts), a chaque declenchement et a chaque
 * retour a la normale, plus l'alerte "backoffice injoignable" calculee ici.
 * Desactivable : occ config:app:set nepting alert_enabled --value=no
 */
class AlertService {
	public function __construct(
		private IConfig $config,
		private BackofficeClient $backoffice,
		private IGroupManager $groups,
		private IMailer $mailer,
		private IURLGenerator $url,
		private LoggerInterface $logger,
	) {
	}

	public function check(): void {
		if ($this->config->getAppValue(Application::APP_ID, 'alert_enabled', 'yes') !== 'yes'
			|| !$this->backoffice->isConfigured()) {
			return;
		}
		$result = $this->backoffice->get('monitoring/alerts', '', null, 'nextcloud-alertes');
		$data = json_decode($result['body'], true);
		$alerts = $result['status'] === 200 && is_array($data) && is_array($data['alerts'] ?? null)
			? array_values($data['alerts']) : null;
		$failures = $alerts === null ? (int)$this->config->getAppValue(Application::APP_ID, 'alert_failures', '0') + 1 : 0;
		$this->config->setAppValue(Application::APP_ID, 'alert_failures', (string)$failures);

		$notified = json_decode($this->config->getAppValue(Application::APP_ID, 'alert_state', '{}'), true);
		$t = AlertBuilder::transitions(is_array($notified) ? $notified : [], $alerts, $failures);
		if (!$t['fired'] && !$t['resolved']) {
			return;
		}
		// Etat memorise seulement si l'envoi a reussi : sinon, nouvel essai au
		// passage suivant (comme les alertes webhook du backoffice).
		if ($this->send($t['fired'], $t['resolved'])) {
			$this->config->setAppValue(Application::APP_ID, 'alert_state', json_encode($t['state']));
		}
	}

	private function send(array $fired, array $resolved): bool {
		$to = [];
		$admins = $this->groups->get('admin');
		foreach ($admins === null ? [] : $admins->getUsers() as $user) {
			$email = $user->getEMailAddress();
			if ($email !== null && $email !== '' && $user->isEnabled()) {
				$to[$email] = $user->getDisplayName();
			}
		}
		$keys = implode(',', array_merge(array_column($fired, 'key'), array_column($resolved, 'key')));
		if (!$to) {
			$this->logger->warning('Alerte Nepting non envoyee : aucun administrateur avec e-mail',
				['app' => 'nepting', 'alertes' => $keys]);
			return false;
		}
		$link = $this->url->linkToRouteAbsolute('nepting.page.index');
		try {
			$message = $this->mailer->createMessage();
			$message->setTo($to);
			$message->setSubject(AlertBuilder::subject($fired, $resolved));
			$message->setHtmlBody(AlertBuilder::html($fired, $resolved, $link));
			$message->setPlainBody(AlertBuilder::text($fired, $resolved, $link));
			$failed = $this->mailer->send($message);
			if ($failed) {
				$this->logger->warning('Alerte Nepting : adresses refusees', ['app' => 'nepting', 'refusees' => count($failed)]);
			}
		} catch (\Throwable $e) {
			$this->logger->error('Alerte Nepting : envoi impossible', ['app' => 'nepting', 'exception' => $e]);
			return false;
		}
		$this->logger->info('Alerte Nepting envoyee', ['app' => 'nepting', 'alertes' => $keys, 'destinataires' => count($to)]);
		return true;
	}
}
