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
		return $this->request('GET', $path, $query, null, $merchants, $uid, null, $url, $key);
	}

	/**
	 * Ecriture (POST / DELETE) sur l'API du backoffice : seules les remarques
	 * sur une transaction y sont acceptees. Le nom affiche de l'utilisateur
	 * part encode (rawurlencode) : un en-tete HTTP ne porte pas d'UTF-8 fiable.
	 *
	 * @param list<string>|null $merchants perimetre (null = tous)
	 * @param array<string, mixed>|null $payload corps JSON
	 * @return array{status: int, body: string, type: string, disposition: string}
	 */
	public function send(string $method, string $path, ?array $payload, ?array $merchants,
		string $uid, string $displayName): array {
		return $this->request($method, $path, '', $payload, $merchants, $uid, $displayName);
	}

	/**
	 * @param list<string>|null $merchants
	 * @param array<string, mixed>|null $payload
	 * @return array{status: int, body: string, type: string, disposition: string}
	 */
	private function request(string $method, string $path, string $query, ?array $payload,
		?array $merchants, string $uid, ?string $displayName,
		?string $url = null, ?string $key = null): array {
		$base = $url ?? $this->settings->getBackofficeUrl();
		$key = $key ?? $this->settings->getApiKey();
		$target = $base . '/api/' . ltrim($path, '/') . ($query !== '' ? '?' . $query : '');
		$headers = [
			'Authorization' => 'Bearer ' . $key,
			'X-Nepting-Merchants' => $merchants === null ? '*' : implode(',', $merchants),
			'X-Nepting-User' => $uid,
			'Accept' => 'application/json',
		];
		if ($displayName !== null && $displayName !== '') {
			$headers['X-Nepting-User-Name'] = rawurlencode($displayName);
		}
		$options = [
			'headers' => $headers,
			'timeout' => 20,
			'http_errors' => false,
			// Le backoffice est souvent joint par le reseau interne
			// (http://nepting:3055) : Nextcloud refuse sinon les adresses
			// locales. L'adresse n'est reglable que par un administrateur.
			'nextcloud' => ['allow_local_address' => true],
		];
		if ($payload !== null) {
			$options['headers']['Content-Type'] = 'application/json';
			$options['body'] = json_encode($payload);
		}
		try {
			$client = $this->clientService->newClient();
			$response = match ($method) {
				'POST' => $client->post($target, $options),
				'DELETE' => $client->delete($target, $options),
				default => $client->get($target, $options),
			};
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
