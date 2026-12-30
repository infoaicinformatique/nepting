<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCA\Nepting\AppInfo\Application;
use OCP\IConfig;

/**
 * Reglages de l'app, stockes dans la configuration de Nextcloud :
 * adresse du backoffice, cle de service (NEXTCLOUD_API_KEY du backoffice) et
 * attribution des commercants aux groupes et utilisateurs.
 */
class SettingsService {
	public function __construct(
		private IConfig $config,
	) {
	}

	public function getBackofficeUrl(): string {
		return rtrim($this->config->getAppValue(Application::APP_ID, 'backoffice_url', ''), '/');
	}

	public function setBackofficeUrl(string $url): void {
		$this->config->setAppValue(Application::APP_ID, 'backoffice_url', rtrim(trim($url), '/'));
	}

	public function getApiKey(): string {
		return $this->config->getAppValue(Application::APP_ID, 'api_key', '');
	}

	public function setApiKey(string $key): void {
		$this->config->setAppValue(Application::APP_ID, 'api_key', trim($key));
	}

	/**
	 * Regles d'acces : une par commercant.
	 *
	 * @return list<array{merchant: string, label: string, groups: list<string>, users: list<string>}>
	 */
	public function getRules(): array {
		$raw = $this->config->getAppValue(Application::APP_ID, 'rules', '[]');
		$rules = json_decode($raw, true);
		return is_array($rules) ? array_values($rules) : [];
	}

	/**
	 * @param list<array{merchant: string, label: string, groups: list<string>, users: list<string>}> $rules
	 */
	public function setRules(array $rules): void {
		$this->config->setAppValue(Application::APP_ID, 'rules', json_encode(array_values($rules)));
	}

	// --- Rapport quotidien par e-mail ---

	// Plus de report_enabled (interrupteur general de l'administrateur) :
	// chaque utilisateur gere son abonnement. La cle peut subsister en base,
	// elle n'est plus lue.

	/**
	 * Collaborateurs valides pour le rapport (identifiants Nextcloud).
	 *
	 * @return list<string>
	 */
	public function getReportRecipients(): array {
		$list = json_decode($this->config->getAppValue(Application::APP_ID, 'report_recipients', '[]'), true);
		return is_array($list) ? array_values(array_filter($list, 'is_string')) : [];
	}

	/**
	 * @param list<string> $uids
	 */
	public function setReportRecipients(array $uids): void {
		$this->config->setAppValue(Application::APP_ID, 'report_recipients', json_encode(array_values($uids)));
	}

	/**
	 * Adresses de reception saisies par l'administrateur, par utilisateur
	 * (uid -> e-mail). Absente : l'adresse du profil Nextcloud.
	 *
	 * @return array<string, string>
	 */
	public function getReportEmails(): array {
		$map = json_decode($this->config->getAppValue(Application::APP_ID, 'report_emails', '{}'), true);
		if (!is_array($map)) {
			return [];
		}
		// Un uid numerique devient une cle entiere au decodage : il est
		// garde (PHP retrouve la meme cle avec la chaine "123").
		$out = [];
		foreach ($map as $k => $v) {
			if (is_string($v) && $v !== '') {
				$out[(string)$k] = $v;
			}
		}
		return $out;
	}

	/**
	 * @param array<string, string> $map
	 */
	public function setReportEmails(array $map): void {
		$this->config->setAppValue(Application::APP_ID, 'report_emails', json_encode((object)$map));
	}

	/**
	 * Pieces jointes du rapport par utilisateur : PDF et Excel (CSV), toutes
	 * deux par defaut. Seuls les choix differents du defaut sont stockes.
	 *
	 * @return array<string, array{pdf: bool, csv: bool}>
	 */
	public function getReportAttachments(): array {
		$map = json_decode($this->config->getAppValue(Application::APP_ID, 'report_attachments', '{}'), true);
		$out = [];
		foreach (is_array($map) ? $map : [] as $uid => $a) {
			if (is_array($a)) {
				$out[(string)$uid] = ['pdf' => ($a['pdf'] ?? true) !== false, 'csv' => ($a['csv'] ?? true) !== false];
			}
		}
		return $out;
	}

	/** @return array{pdf: bool, csv: bool} */
	public function getReportAttachmentsFor(string $uid): array {
		return $this->getReportAttachments()[$uid] ?? ['pdf' => true, 'csv' => true];
	}

	/**
	 * @param array<string, array{pdf: bool, csv: bool}> $map
	 */
	public function setReportAttachments(array $map): void {
		$keep = array_filter($map, fn ($a) => !$a['pdf'] || !$a['csv']);
		$this->config->setAppValue(Application::APP_ID, 'report_attachments', json_encode((object)$keep));
	}

	/**
	 * Tranche horaire du rapport (commune a tous les commercants) et heure
	 * d'envoi, HH:MM heure de Paris. Par defaut 06:30 -> 06:30, envoi 06:30 :
	 * le fonctionnement d'avant le reglage.
	 *
	 * @return array{start: string, end: string, send: string}
	 */
	public function getReportWindow(): array {
		$w = json_decode($this->config->getAppValue(Application::APP_ID, 'report_window', '{}'), true);
		$out = [];
		foreach (['start', 'end', 'send'] as $k) {
			$out[$k] = is_array($w) && ReportBuilder::isTime($w[$k] ?? null) ? $w[$k] : ReportBuilder::DEFAULT_TIME;
		}
		return $out;
	}

	/**
	 * @param array{start: string, end: string, send: string} $window
	 */
	public function setReportWindow(array $window): void {
		$this->config->setAppValue(Application::APP_ID, 'report_window',
			json_encode(['start' => $window['start'], 'end' => $window['end'], 'send' => $window['send']]));
	}

	/**
	 * Plans d'envoi des utilisateurs (parametres personnels), uid ->
	 * {send, base, merchants} : une heure d'envoi unique par jour et une
	 * tranche par commercant (merchants : id -> {start, end}). base :
	 * tranche commune heritee de l'app 1.4.23 (une seule tranche pour tous
	 * les commercants), relue telle quelle. Avant, la tranche etait la meme
	 * pour tous les commercants de l'utilisateur ; desormais chacun a la
	 * sienne, et l'envoi part en une fois, apres la fin de toutes.
	 * Les heures mal formees sont ignorees (tranche par defaut).
	 *
	 * @return array<string, array{send: string, base: array{start: string, end: string}|null, merchants: array<string, array{start: string, end: string}>}>
	 */
	public function getReportUserPlans(): array {
		$map = json_decode($this->config->getAppValue(Application::APP_ID, 'report_windows', '{}'), true);
		$pair = fn ($w) => is_array($w) && ReportBuilder::isTime($w['start'] ?? null) && ReportBuilder::isTime($w['end'] ?? null)
			? ['start' => $w['start'], 'end' => $w['end']] : null;
		$out = [];
		foreach (is_array($map) ? $map : [] as $uid => $p) {
			if (!is_array($p) || !ReportBuilder::isTime($p['send'] ?? null)) {
				continue;
			}
			$merchants = [];
			foreach (is_array($p['merchants'] ?? null) ? $p['merchants'] : [] as $mid => $w) {
				if (($w = $pair($w)) !== null) {
					$merchants[(string)$mid] = $w;
				}
			}
			// Format 1.4.23 : {start, end, send} a plat.
			$base = $pair(is_array($p['base'] ?? null) ? $p['base'] : $p);
			$out[(string)$uid] = ['send' => $p['send'], 'base' => $base, 'merchants' => $merchants];
		}
		return $out;
	}

	/**
	 * @param array{send: string, merchants: array<string, array{start: string, end: string}>}|null $plan
	 *        null : tranche et heure d'envoi par defaut (administrateur)
	 */
	public function setReportUserPlan(string $uid, ?array $plan): void {
		$map = $this->getReportUserPlans();
		unset($map[$uid]);
		if ($plan !== null) {
			$map[$uid] = ['send' => $plan['send'], 'base' => null, 'merchants' => (object)$plan['merchants']];
		}
		$this->config->setAppValue(Application::APP_ID, 'report_windows', json_encode((object)$map));
	}

	/** Heure d'envoi de l'utilisateur : la sienne, sinon celle de l'administrateur. */
	public function getReportSendFor(string $uid): string {
		return $this->getReportUserPlans()[$uid]['send'] ?? $this->getReportWindow()['send'];
	}

	/**
	 * Tranche d'un commercant pour l'utilisateur : la sienne pour ce
	 * commercant, sinon sa tranche commune (1.4.23), sinon celle de
	 * l'administrateur.
	 *
	 * @return array{start: string, end: string}
	 */
	public function getReportMerchantWindow(string $uid, string $merchant): array {
		$plan = $this->getReportUserPlans()[$uid] ?? null;
		$admin = $this->getReportWindow();
		return $plan['merchants'][$merchant] ?? $plan['base'] ?? ['start' => $admin['start'], 'end' => $admin['end']];
	}

	/**
	 * Dernier jour d'envoi par utilisateur (uid -> AAAA-MM-JJ). Avant, un
	 * seul jour pour tous (report_last_date) ; desormais chacun a son heure.
	 * null tant que la cle n'a jamais ete ecrite (app tout juste mise a
	 * jour) : la tache reprend alors le jour commun, pour ne pas renvoyer
	 * le rapport deja parti ce jour-la.
	 *
	 * @return array<string, string>|null
	 */
	public function getReportLastDates(): ?array {
		$raw = $this->config->getAppValue(Application::APP_ID, 'report_last_dates', '');
		if ($raw === '') {
			return null;
		}
		$map = json_decode($raw, true);
		$out = [];
		foreach (is_array($map) ? $map : [] as $uid => $day) {
			if (is_string($day)) {
				$out[(string)$uid] = $day;
			}
		}
		return $out;
	}

	/**
	 * @param list<string> $uids
	 */
	public function markReportSent(array $uids, string $day): void {
		$map = $this->getReportLastDates() ?? [];
		foreach ($uids as $uid) {
			$map[$uid] = $day;
		}
		$this->config->setAppValue(Application::APP_ID, 'report_last_dates', json_encode((object)$map));
		$this->setReportLastDate($day);
	}

	/** Dernier jour d'envoi, tous destinataires confondus (AAAA-MM-JJ, heure de Paris). */
	public function getReportLastDate(): string {
		return $this->config->getAppValue(Application::APP_ID, 'report_last_date', '');
	}

	public function setReportLastDate(string $day): void {
		$this->config->setAppValue(Application::APP_ID, 'report_last_date', $day);
	}
}
