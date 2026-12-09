<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCP\Http\Client\IClientService;
use Psr\Log\LoggerInterface;

/**
 * Appels au backoffice Nepting, toujours cote serveur : la cle de service ne
 * quitte jamais Nextcloud.
 */
class BackofficeClient {
	public function __construct(
		private IClientService $clientService,
		private SettingsService $settings,
		private LoggerInterface $logger,
	) {
	}

	public function isConfigured(): bool {
		return $this->settings->getBackofficeUrl() !== '' && $this->settings->getApiKey() !== '';
	}

	/**
	 * GET sur l'API du backoffice.
	 *
	 * @param list<string>|null $merchants perimetre (null = tous)
	 * @return array{status: int, body: string, type: string, disposition: string}
	 */
	public function get(string $path, string $query, ?array $merchants, string $uid,
		?string $url = null, ?string $key = null): array {
		$base = $url ?? $this->settings->getBackofficeUrl();
		$key = $key ?? $this->settings->getApiKey();
		$target = $base . '/api/' . ltrim($path, '/') . ($query !== '' ? '?' . $query : '');
		try {
			$response = $this->clientService->newClient()->get($target, [
				'headers' => [
					'Authorization' => 'Bearer ' . $key,
					'X-Nepting-Merchants' => $merchants === null ? '*' : implode(',', $merchants),
					'X-Nepting-User' => $uid,
					'Accept' => 'application/json',
				],
				'timeout' => 20,
				'http_errors' => false,
				// Le backoffice est souvent joint par le reseau interne
				// (http://nepting:3055) : Nextcloud refuse sinon les adresses
				// locales. L'adresse n'est reglable que par un administrateur.
				'nextcloud' => ['allow_local_address' => true],
			]);
			return [
				'status' => $response->getStatusCode(),
				'body' => (string)$response->getBody(),
				'type' => $response->getHeader('Content-Type') ?: 'application/json',
				'disposition' => $response->getHeader('Content-Disposition'),
			];
		} catch (\Throwable $e) {
			$this->logger->warning('Backoffice Nepting injoignable', ['app' => 'nepting', 'exception' => $e]);
			return [
				'status' => 502,
				'body' => json_encode(['error' => 'Backoffice Nepting injoignable']),
				'type' => 'application/json',
				'disposition' => '',
			];
		}
	}
}
