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
}
