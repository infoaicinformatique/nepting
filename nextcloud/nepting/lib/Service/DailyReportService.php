<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCA\Nepting\AppInfo\Application;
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
		// Contenu choisi par l'utilisateur : tous ses etablissements, ou
		// seulement certains profils (espaces de travail) et etablissements,
		// eventuellement presentes en sections par profil. Le filtre de
		// profil (?wsm= / ?wst=) se pose par-dessus son perimetre, comme
		// dans l'app : il ne donne aucun droit.
		$content = self::content($this->config, $uid);
		$profiles = [];
		foreach (WorkspaceController::storedWorkspaces($this->config, $uid) as $w) {
			$profiles[$w['id']] = $w;
		}
		$view = null;
		$sections = [];
		if ($content['mode'] === 'select') {
			$chosen = array_values(array_filter(array_map(fn ($id) => $profiles[$id] ?? null, $content['profiles'])));
			$wsm = $content['merchants'];
			$wst = [];
			foreach ($chosen as $w) {
				$wsm = array_merge($wsm, $w['merchants']);
				$wst = array_merge($wst, $w['terminals']);
			}
			$wsm = array_values(array_unique($wsm));
			$wst = array_values(array_unique($wst));
			if ($wsm === [] && $wst === []) {
				return 'aucun profil ni etablissement choisi';
			}
			$view = ['wsm' => $wsm, 'wst' => $wst];
			if ($content['byProfile']) {
				foreach ($chosen as $w) {
					// Profil vide : sans filtre, la lecture rendrait tout.
					if ($w['merchants'] !== [] || $w['terminals'] !== []) {
						$sections[] = ['name' => $w['name'], 'view' => ['wsm' => $w['merchants'], 'wst' => $w['terminals']]];
					}
				}
				if ($content['merchants'] !== []) {
					$sections[] = ['name' => 'Établissements choisis', 'view' => ['wsm' => $content['merchants'], 'wst' => []]];
				}
			}
		}
		$windowOf = [];
		$data = $this->fetch($batches, $view, $uid, $windowOf);
		if (is_string($data)) {
			return $data;
		}
		$period = ReportBuilder::envelope(array_column($batches, 'period'));
		// Fusions du favori du destinataire, comme a son ecran (defaut si
		// jamais reglees).
		$merges = WorkspaceController::storedFavoriteMerges($this->config, $uid);
		$report = ReportBuilder::build($data, $merges);
		$parts = [];
		foreach ($sections as $sec) {
			$part = $this->fetch($batches, $sec['view'], $uid, $windowOf);
			if (is_string($part)) {
				return $part;
			}
			$parts[] = ['name' => $sec['name']] + ReportBuilder::build($part, $merges);
		}
		// Tranches differentes : chaque commercant porte la sienne.
		$label = function (array &$groups) use ($batches, $windowOf): void {
			if (count($batches) > 1) {
				foreach ($groups as &$g) {
					if (isset($windowOf[$g['key']])) {
						$g['window'] = ReportBuilder::windowLabel($windowOf[$g['key']]);
					}
				}
			}
		};
		$label($report['groups']);
		foreach ($parts as &$part) {
			$label($part['groups']);
		}
		unset($part);
		if ($parts !== []) {
			// Sections par profil ; le total general reste celui de
			// l'ensemble, sans compter deux fois un etablissement present
			// dans deux profils.
			$report['sections'] = $parts;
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

	/**
	 * Lit la ventilation, une requete par tranche distincte, filtre de
	 * profil eventuel en plus. Lignes reunies, totaux additionnes ; note la
	 * periode de chaque commercant dans $windowOf.
	 *
	 * @param array<string, array{period: array, merchants: list<string>|null}> $batches
	 * @param array{wsm: list<string>, wst: list<string>}|null $view
	 * @param array<string, array> $windowOf
	 * @return array{rows: list<array>, totals: array<string, int>}|string
	 */
	private function fetch(array $batches, ?array $view, string $uid, array &$windowOf): array|string {
		$data = ['rows' => [], 'totals' => []];
		foreach ($batches as $batch) {
			$p = $batch['period'];
			$params = ['by' => 'merchant', 'split' => 'contract', 'from' => $p['from'], 'to' => $p['to']];
			if ($view !== null) {
				$params['wsm'] = implode(',', $view['wsm']);
				$params['wst'] = implode(',', $view['wst']);
			}
			$result = $this->backoffice->get('stats/breakdown', http_build_query($params), $batch['merchants'], $uid);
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
		return $data;
	}

	/**
	 * Contenu du rapport choisi par l'utilisateur (preference
	 * report_content) : mode "all" (tous ses etablissements) ou "select"
	 * (profils et etablissements coches), byProfile = sections par profil.
	 *
	 * @return array{mode: string, profiles: list<string>, merchants: list<string>, byProfile: bool}
	 */
	public static function content(IConfig $config, string $uid): array {
		$c = json_decode($config->getUserValue($uid, Application::APP_ID, 'report_content', ''), true);
		$list = fn ($v) => array_values(array_unique(array_map('strval', array_filter(is_array($v) ? $v : [], 'is_scalar'))));
		return [
			'mode' => is_array($c) && ($c['mode'] ?? '') === 'select' ? 'select' : 'all',
			'profiles' => $list($c['profiles'] ?? []),
			'merchants' => $list($c['merchants'] ?? []),
			'byProfile' => is_array($c) && ($c['byProfile'] ?? false) === true,
		];
	}
}
