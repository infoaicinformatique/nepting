<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

/**
 * Alertes techniques du backoffice relayees par e-mail : calcul des
 * changements d'etat et contenu du message, sans dependance a Nextcloud
 * (verifie par scripts/report-check.php).
 *
 * Avant, les alertes du backoffice (cle API refusee, sauvegarde, disque...)
 * ne partaient que vers ALERT_WEBHOOK_URL, jamais configure : le 09/12/2026,
 * une cle API changee a fait refuser toutes les notifications Nepting
 * pendant plus d'un jour sans que personne ne soit prevenu.
 */
class AlertBuilder {
	/** Echecs consecutifs (passages de 5 min) avant l'alerte "injoignable". */
	public const UNREACHABLE_AFTER = 2;

	public const UNREACHABLE = [
		'key' => 'backoffice',
		'title' => 'Backoffice injoignable',
		'message' => 'Nextcloud ne parvient plus a lire le backoffice Nepting (adresse, cle de service '
			. 'NEXTCLOUD_API_KEY ou conteneur arrete). Ses propres alertes ne peuvent plus etre relayees.',
	];

	/**
	 * Compare les alertes notifiees aux alertes en cours.
	 *
	 * @param array<string, array{title: string, message: string}> $notified alertes deja signalees
	 * @param list<array<string, mixed>>|null $alerts alertes du backoffice, null si illisible
	 * @param int $failures echecs consecutifs de lecture, celui-ci compris
	 * @return array{state: array<string, array{title: string, message: string}>, fired: list<array{key: string, title: string, message: string}>, resolved: list<array{key: string, title: string, message: string}>}
	 */
	public static function transitions(array $notified, ?array $alerts, int $failures): array {
		$current = [];
		if ($alerts === null) {
			// Backoffice illisible : ses alertes restent en l'etat (ni levees
			// ni nouvelles), seule l'alerte "injoignable" peut changer.
			foreach ($notified as $key => $a) {
				if ($key !== self::UNREACHABLE['key']) {
					$current[$key] = $a;
				}
			}
			if ($failures >= self::UNREACHABLE_AFTER || isset($notified[self::UNREACHABLE['key']])) {
				$current[self::UNREACHABLE['key']] = ['title' => self::UNREACHABLE['title'],
					'message' => self::UNREACHABLE['message']];
			}
		} else {
			foreach ($alerts as $a) {
				$key = (string)($a['key'] ?? '');
				if ($key === '' || $key === self::UNREACHABLE['key']) {
					continue;
				}
				$current[$key] = ['title' => (string)($a['title'] ?? $key), 'message' => (string)($a['message'] ?? '')];
			}
		}
		$fired = [];
		$resolved = [];
		foreach ($current as $key => $a) {
			if (!isset($notified[$key])) {
				$fired[] = ['key' => $key] + $a;
			}
		}
		foreach ($notified as $key => $a) {
			if (!isset($current[$key])) {
				$resolved[] = ['key' => $key] + $a;
			}
		}
		return ['state' => $current, 'fired' => $fired, 'resolved' => $resolved];
	}

	/** @param list<array{key: string, title: string, message: string}> $fired */
	public static function subject(array $fired, array $resolved): string {
		$titles = fn (array $l) => implode(', ', array_column($l, 'title'));
		return $fired
			? '[Nepting] Alerte : ' . $titles($fired)
			: '[Nepting] Retour à la normale : ' . $titles($resolved);
	}

	public static function text(array $fired, array $resolved, string $link): string {
		$out = '';
		foreach ($fired as $a) {
			$out .= 'ALERTE - ' . $a['title'] . "\n" . $a['message'] . "\n\n";
		}
		foreach ($resolved as $a) {
			$out .= 'Retour à la normale - ' . $a['title'] . "\n\n";
		}
		return $out . ($link !== '' ? 'Tableau de bord : ' . $link . "\n" : '')
			. "\nMessage automatique de l'app Nepting TPE (administrateurs Nextcloud).\n";
	}

	public static function html(array $fired, array $resolved, string $link): string {
		$e = fn ($s) => htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
		$h = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;max-width:700px">';
		foreach ($fired as $a) {
			$h .= '<div style="border-left:4px solid #c62828;padding:8px 12px;margin:0 0 12px;background:#fdecea">'
				. '<strong style="color:#c62828">Alerte : ' . $e($a['title']) . '</strong><br>' . $e($a['message']) . '</div>';
		}
		foreach ($resolved as $a) {
			$h .= '<div style="border-left:4px solid #2e7d32;padding:8px 12px;margin:0 0 12px;background:#e8f5e9">'
				. '<strong style="color:#2e7d32">Retour à la normale : ' . $e($a['title']) . '</strong></div>';
		}
		if ($link !== '') {
			$h .= '<p><a href="' . $e($link) . '" style="color:#0082c9">Ouvrir le tableau de bord Nepting TPE</a></p>';
		}
		return $h . '<p style="color:#999;font-size:11px">Message automatique de l\'app Nepting TPE, '
			. 'envoyé aux administrateurs de Nextcloud.</p></div>';
	}
}
