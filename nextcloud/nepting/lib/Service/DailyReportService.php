<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCA\Nepting\Controller\WorkspaceController;
use OCP\IConfig;
use OCP\IURLGenerator;
use OCP\IUser;
use OCP\IUserManager;
use OCP\Mail\IMailer;
use Psr\Log\LoggerInterface;

/**
 * Rapport quotidien par e-mail : a chaque collaborateur valide par
 * l'administrateur, a l'adresse qu'il a saisie pour lui (a defaut celle du
 * profil), la ventilation "favori" de SES commercants (droits de
 * l'app : AccessService), envoyee par la messagerie de Nextcloud (reglages
 * de base, serveur SMTP). Les journaux ne portent que des compteurs.
 */
class DailyReportService {
	public function __construct(
		private SettingsService $settings,
		private AccessService $access,
		private BackofficeClient $backoffice,
		private IUserManager $userManager,
		private IMailer $mailer,
		private IURLGenerator $url,
		private LoggerInterface $logger,
		private IConfig $config,
	) {
	}

	/**
	 * Envoi aux destinataires valides ($uids : seulement ceux-la, ceux dont
	 * l'heure d'envoi est venue).
	 *
	 * @param list<string>|null $uids
	 * @return array{sent: int, skipped: int, failed: int}
	 */
	public function sendAll(\DateTimeImmutable $now, ?array $uids = null): array {
		$stats = ['sent' => 0, 'skipped' => 0, 'failed' => 0];
		$emails = $this->settings->getReportEmails();
		$recipients = $this->settings->getReportRecipients();
		if ($uids !== null) {
			$recipients = array_values(array_intersect($recipients, $uids));
		}
		foreach ($recipients as $uid) {
			$user = $this->userManager->get($uid);
			$result = $user === null ? 'utilisateur introuvable'
				: $this->sendTo($user, $now, $emails[$uid] ?? null, $this->settings->getReportAttachmentsFor($uid));
			if ($result === true) {
				$stats['sent']++;
			} elseif (str_starts_with($result, 'echec')) {
				$stats['failed']++;
			} else {
				$stats['skipped']++;
				$this->logger->info('Rapport Nepting non envoye', ['app' => 'nepting', 'uid' => $uid, 'raison' => $result]);
			}
		}
		$this->logger->info('Rapport Nepting quotidien', ['app' => 'nepting'] + $stats);
		return $stats;
	}

	/**
	 * @param string|null $email adresse saisie par l'administrateur ; null ou
	 *                           vide : celle du profil Nextcloud
	 * @param array{pdf: bool, csv: bool} $attach pieces jointes choisies par
	 *                                            l'administrateur pour lui
	 * @return true|string true si envoye, sinon la raison (en francais).
	 */
	public function sendTo(IUser $user, \DateTimeImmutable $now, ?string $email = null,
		array $attach = ['pdf' => true, 'csv' => true]): bool|string {
		if (!$this->backoffice->isConfigured()) {
			return 'backoffice non configure';
		}
		if ($email === null || $email === '') {
			$email = $user->getEMailAddress();
		}
		if ($email === null || $email === '') {
			return 'pas d\'adresse e-mail (ni saisie, ni dans le profil Nextcloud)';
		}
		// Droits relus a chaque envoi : un collaborateur retire d'un
		// commercant ne recoit plus ses chiffres des le lendemain.
		$merchants = $this->access->merchantsFor($user);
		if ($merchants !== null && count($merchants) === 0) {
			return 'aucun commercant attribue';
		}
		// Une tranche par commercant (celle de l'utilisateur, sinon celle de
		// l'administrateur), chacune la derniere terminee a l'instant de
		// l'envoi. Les commercants de meme tranche sont lus ensemble : une
		// lecture du backoffice par tranche distincte, puis un seul rapport.
		$uid = $user->getUID();
		$plan = $this->settings->getReportUserPlans()[$uid] ?? null;
		$admin = $this->settings->getReportWindow();
		$ids = $merchants;
		if ($ids === null && $plan !== null) {
			// Administrateur avec des tranches a lui : il faut la liste de
			// ses commercants (tous) pour les repartir.
			$list = $this->backoffice->get('merchants', '', null, $uid);
			$decoded = $list['status'] === 200 ? json_decode($list['body'], true) : null;
			if (is_array($decoded)) {
				$ids = array_values(array_filter(array_map(fn ($m) => (string)($m['merchant_id'] ?? ''), $decoded)));
			}
		}
		$batches = [];
		if ($ids === null) {
			// Tous les commercants, tranche de l'administrateur : une lecture.
			$p = ReportBuilder::period($now, $admin['start'], $admin['end']);
			$batches[$p['from'] . '-' . $p['to']] = ['period' => $p, 'merchants' => null];
		} else {
			foreach ($ids as $mid) {
				$w = $this->settings->getReportMerchantWindow($uid, $mid);
				$p = ReportBuilder::period($now, $w['start'], $w['end']);
				$k = $p['from'] . '-' . $p['to'];
				$batches[$k] ??= ['period' => $p, 'merchants' => []];
				$batches[$k]['merchants'][] = $mid;
			}
		}
		$data = ['rows' => [], 'totals' => []];
		$windowOf = [];
		foreach ($batches as $batch) {
			$p = $batch['period'];
			$query = http_build_query(['by' => 'merchant', 'split' => 'contract', 'from' => $p['from'], 'to' => $p['to']]);
			$result = $this->backoffice->get('stats/breakdown', $query, $batch['merchants'], $uid);
			$part = json_decode($result['body'], true);
			if ($result['status'] !== 200 || !is_array($part)) {
				$this->logger->warning('Rapport Nepting : backoffice en erreur',
					['app' => 'nepting', 'uid' => $uid, 'status' => $result['status']]);
				return 'echec : backoffice HTTP ' . $result['status'];
			}
			foreach ($part['rows'] ?? [] as $row) {
				$data['rows'][] = $row;
				$windowOf[(string)($row['key'] ?? '')] = $p;
			}
			foreach ($part['totals'] ?? [] as $f => $v) {
				$data['totals'][$f] = ($data['totals'][$f] ?? 0) + (int)$v;
			}
		}
		$period = ReportBuilder::envelope(array_column($batches, 'period'));
		// Fusions du favori du destinataire, comme a son ecran (defaut si
		// jamais reglees).
		$report = ReportBuilder::build($data, WorkspaceController::storedFavoriteMerges($this->config, $uid));
		// Tranches differentes : chaque commercant porte la sienne.
		if (count($batches) > 1) {
			foreach ($report['groups'] as &$g) {
				if (isset($windowOf[$g['key']])) {
					$g['window'] = ReportBuilder::windowLabel($windowOf[$g['key']]);
				}
			}
			unset($g);
		}
		$name = $user->getDisplayName();
		$link = $this->url->linkToRouteAbsolute('nepting.page.index');
		try {
			$message = $this->mailer->createMessage();
			$message->setTo([$email => $name]);
			$message->setSubject(ReportBuilder::subject($period));
			$message->setHtmlBody(ReportBuilder::html($report, $period, $name, $link));
			$message->setPlainBody(ReportBuilder::text($report, $period, $name, $link));
			// Le meme contenu en pieces jointes, aux formats des exports PDF
			// et CSV de la Ventilation : a classer ou a retraiter sans
			// recopier le courriel. Chacune peut etre retiree par
			// destinataire (reglages : colonnes PDF et Excel).
			if ($attach['pdf'] ?? true) {
				$message->attach($this->mailer->createAttachment(ReportBuilder::pdf($report, $period, $now),
					ReportBuilder::fileName($period, 'pdf'), 'application/pdf'));
			}
			if ($attach['csv'] ?? true) {
				$message->attach($this->mailer->createAttachment(ReportBuilder::csv($report),
					ReportBuilder::fileName($period, 'csv'), 'text/csv; charset=utf-8'));
			}
			$failed = $this->mailer->send($message);
			if ($failed) {
				return 'echec : adresse refusee par le serveur de messagerie';
			}
		} catch (\Throwable $e) {
			$this->logger->warning('Rapport Nepting : envoi impossible',
				['app' => 'nepting', 'uid' => $user->getUID(), 'exception' => $e]);
			return 'echec : ' . $e->getMessage();
		}
		return true;
	}
}
