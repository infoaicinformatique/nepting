<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

/**
 * Contenu du rapport quotidien : la vue "favori" de la rubrique Ventilations
 * (par commercant, service de 06:30 la veille a 06:30, CB / Visa /
 * Mastercard et Amex fusionnes), recalculee cote serveur a partir de
 * /api/stats/breakdown.
 *
 * Aucune dependance a Nextcloud : la periode, les fusions et le rendu se
 * verifient en PHP seul (voir scripts/report-check.php). Les fusions et les
 * libelles reprennent BD_FAVORITE et contractLabel() de app.js : les garder
 * alignes.
 */
class ReportBuilder {
	public const TIMEZONE = 'Europe/Paris';

	/** Fusions du favori (BD_FAVORITE dans app.js). */
	public const MERGES = [
		['name' => 'CB / Visa / Mastercard', 'schemes' => ['CB', 'VISA', 'MASTERCARD'], 'modes' => ['CONTACT', 'SANS_CONTACT']],
		['name' => 'Amex', 'schemes' => ['AMEX', 'AMERICAN_EXPRESS'], 'modes' => ['CONTACT', 'SANS_CONTACT']],
	];

	/**
	 * Teintes des lignes fusionnees, comme la Ventilation (BD_TONES et
	 * l'impression de style.css) : Amex en bleu, CB / Visa / Mastercard en
	 * vert. Couleurs fixes (fond clair) : un e-mail n'a pas de theme.
	 */
	public const TONES = [
		'CB / Visa / Mastercard' => ['bg' => '#ddf5dd', 'fg' => '#0a7a0a'],
		'Amex' => ['bg' => '#dbe9ff', 'fg' => '#1c5cab'],
	];

	private const MODES = ['SANS_CONTACT' => 'sans contact', 'CONTACT' => 'contact', 'PISTE' => 'piste',
		'SAISIE' => 'saisie manuelle', 'CHEQUE' => 'chèque'];

	private const SUMS = ['count', 'accepted', 'refused', 'debit', 'refund', 'net', 'tips'];

	/**
	 * Periode du favori a l'instant $now : de 06:30 la veille a 06:29 le
	 * jour meme (bornes a la minute, incluses, comme le bouton favori). A
	 * 06:30, heure d'envoi du rapport, ce service de la veille est complet.
	 *
	 * @return array{from: string, to: string, start: \DateTimeImmutable, end: \DateTimeImmutable}
	 */
	public static function period(\DateTimeImmutable $now): array {
		$day = $now->setTimezone(new \DateTimeZone(self::TIMEZONE))->setTime(6, 30);
		$start = $day->modify('-1 day');
		return [
			'from' => $start->format('Ymd') . '0630',
			'to' => $day->format('Ymd') . '0629',
			'start' => $start,
			'end' => $day,
		];
	}

	public static function contractLabel(?string $c): string {
		if ($c === null || $c === '') {
			return 'Type inconnu';
		}
		$parts = explode('/', $c, 2);
		$name = str_replace('_', ' ', $parts[0] !== '' ? $parts[0] : 'Carte');
		$mode = $parts[1] ?? '';
		if ($mode === '') {
			return $name . ' (mode inconnu)';
		}
		return $name . ' ' . (self::MODES[$mode] ?? strtolower(str_replace('_', ' ', $mode)));
	}

	/** Nom de la fusion contenant le type de paiement, ou null. */
	public static function mergeName(?string $c): ?string {
		$parts = explode('/', (string)$c, 2);
		foreach (self::MERGES as $m) {
			if (in_array($parts[0], $m['schemes'], true) && in_array($parts[1] ?? '', $m['modes'], true)) {
				return $m['name'];
			}
		}
		return null;
	}

	/**
	 * Lignes de /api/stats/breakdown?by=merchant&split=contract -> groupes
	 * par commercant, contrats fusionnes, tries par net decroissant.
	 *
	 * @param array{rows?: array<int, array<string, mixed>>, totals?: array<string, mixed>} $data
	 * @return array{groups: list<array<string, mixed>>, totals: array<string, int>}
	 */
	public static function build(array $data): array {
		$groups = [];
		foreach ($data['rows'] ?? [] as $r) {
			$key = (string)($r['key'] ?? '');
			if (!isset($groups[$key])) {
				$groups[$key] = ['key' => $key, 'label' => (string)($r['label'] ?? $key),
					'detail' => (string)($r['detail'] ?? ''), 'lines' => [], 'sub' => self::zero()];
			}
			$merge = self::mergeName($r['contract'] ?? null);
			$name = $merge ?? self::contractLabel($r['contract'] ?? null);
			$g = &$groups[$key];
			if (!isset($g['lines'][$name])) {
				$g['lines'][$name] = ['label' => $name, 'parts' => [], 'merged' => $merge !== null] + self::zero();
			}
			$line = &$g['lines'][$name];
			foreach (self::SUMS as $f) {
				$line[$f] += (int)($r[$f] ?? 0);
				$g['sub'][$f] += (int)($r[$f] ?? 0);
			}
			if ($merge !== null) {
				$line['parts'][] = self::contractLabel($r['contract'] ?? null);
			}
			unset($line, $g);
		}
		$byNet = fn ($a, $b) => [$b['net'], $b['count']] <=> [$a['net'], $a['count']];
		foreach ($groups as &$g) {
			$g['lines'] = array_values($g['lines']);
			usort($g['lines'], $byNet);
			foreach ($g['lines'] as &$l) {
				sort($l['parts']);
			}
			unset($l);
		}
		unset($g);
		$groups = array_values($groups);
		usort($groups, fn ($a, $b) => [$b['sub']['net'], $b['sub']['count']] <=> [$a['sub']['net'], $a['sub']['count']]);
		$totals = self::zero();
		foreach (self::SUMS as $f) {
			$totals[$f] = (int)($data['totals'][$f] ?? 0);
		}
		return ['groups' => $groups, 'totals' => $totals];
	}

	/** @return array<string, int> */
	private static function zero(): array {
		return array_fill_keys(self::SUMS, 0);
	}

	public static function euros(int $cents): string {
		$s = number_format(abs($cents) / 100, 2, ',', "\u{202F}");
		return ($cents < 0 ? '-' : '') . $s . "\u{00A0}€";
	}

	public static function subject(array $period): string {
		return 'Nepting TPE – ventilation du ' . $period['start']->format('d/m') . ' 06:30 au '
			. $period['end']->format('d/m') . ' 06:30';
	}

	/**
	 * Courriel HTML (styles en ligne : les clients de messagerie ignorent
	 * les feuilles de style). Toute donnee du backoffice passe par esc().
	 *
	 * @param array{groups: list<array<string, mixed>>, totals: array<string, int>} $report
	 */
	public static function html(array $report, array $period, string $name, string $link): string {
		$e = fn ($s) => htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
		$th = 'padding:6px 8px;text-align:right;font-weight:600;color:#555;border-bottom:2px solid #ddd;font-size:12px';
		$td = 'padding:5px 8px;text-align:right;border-bottom:1px solid #eee;white-space:nowrap';
		$tdl = 'padding:5px 8px;text-align:left;border-bottom:1px solid #eee';
		$fig = function (array $r, string $style) use ($td): string {
			return '<td style="' . $td . $style . '">' . $r['count'] . '</td>'
				. '<td style="' . $td . $style . ($r['refused'] ? ';color:#c62828' : '') . '">' . $r['refused'] . '</td>'
				. '<td style="' . $td . $style . '">' . self::euros($r['debit']) . '</td>'
				. '<td style="' . $td . $style . '">' . ($r['refund'] ? self::euros($r['refund']) : '-') . '</td>'
				. '<td style="' . $td . $style . ';font-weight:600">' . self::euros($r['net']) . '</td>'
				. '<td style="' . $td . $style . '">' . ($r['tips'] ? self::euros($r['tips']) : '-') . '</td>';
		};
		$h = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;max-width:900px">';
		$h .= '<h2 style="margin:0 0 4px;font-size:20px">Ventilation du service</h2>';
		$h .= '<p style="margin:0 0 4px;color:#555">Du ' . $e($period['start']->format('d/m/Y H:i')) . ' au '
			. $e($period['end']->format('d/m/Y H:i')) . ' (heure de Paris) · par commerçant · '
			. 'CB / Visa / Mastercard et Amex fusionnés</p>';
		$h .= '<p style="margin:0 0 16px;color:#555">Bonjour ' . $e($name) . ', voici la ventilation des établissements '
			. 'auxquels vous avez accès.</p>';
		$t = $report['totals'];
		$h .= '<p style="margin:0 0 16px;font-size:16px"><strong>' . self::euros($t['net']) . '</strong> net · '
			. $t['count'] . ' transaction' . ($t['count'] > 1 ? 's' : '')
			. ($t['refused'] ? ' · <span style="color:#c62828">' . $t['refused'] . ' refusée' . ($t['refused'] > 1 ? 's' : '') . '</span>' : '')
			. ($t['tips'] ? ' · pourboires ' . self::euros($t['tips']) : '') . '</p>';
		if (!$report['groups']) {
			$h .= '<p style="color:#555">Aucune transaction sur la période.</p>';
		} else {
			$h .= '<table role="presentation" cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;font-size:13px">';
			$h .= '<tr><th style="' . $th . ';text-align:left">Contrat</th><th style="' . $th . '">Trans.</th>'
				. '<th style="' . $th . '">Refusées</th><th style="' . $th . '">Débits</th><th style="' . $th . '">Rembours.</th>'
				. '<th style="' . $th . '">Net</th><th style="' . $th . '">Pourboires</th></tr>';
			$first = true;
			foreach ($report['groups'] as $g) {
				// Ligne vide puis trait epais entre deux commercants (lisible
				// aussi imprime).
				if (!$first) {
					$h .= '<tr><td colspan="7" style="height:18px;padding:0;border:0;line-height:18px">&nbsp;</td></tr>';
				}
				// Trait epais entre deux commercants (lisible aussi imprime).
				$h .= '<tr><td colspan="7" style="padding:14px 8px 6px;font-weight:700;font-size:14px;border-bottom:1px solid #ccc'
					. ($first ? '' : ';border-top:3px solid #444') . '">'
					. $e($g['label']) . ($g['detail'] !== '' && $g['detail'] !== $g['label']
						? ' <span style="font-weight:400;color:#777;font-size:12px">' . $e($g['detail']) . '</span>' : '')
					. '</td></tr>';
				foreach ($g['lines'] as $l) {
					// Teinte sur toute la ligne (fond), libelle dans la couleur foncee.
					$tone = $l['merged'] ? (self::TONES[$l['label']] ?? null) : null;
					$bg = $tone ? ';background:' . $tone['bg'] : '';
					$h .= '<tr><td style="' . $tdl . $bg . ($tone ? ';color:' . $tone['fg'] . ';font-weight:600' : '') . '">' . $e($l['label'])
						. ($l['merged'] ? '<br><span style="color:#666;font-weight:400;font-size:11px">' . $e(implode(' + ', $l['parts'])) . '</span>' : '')
						. '</td>' . $fig($l, $bg) . '</tr>';
				}
				$h .= '<tr><td style="' . $tdl . ';font-weight:600;background:#f6f6f6">Sous-total</td>' . $fig($g['sub'], ';background:#f6f6f6') . '</tr>';
				$first = false;
			}
			$h .= '<tr><td style="' . $tdl . ';font-weight:700;border-top:3px solid #444">Total</td>'
				. $fig($t, ';font-weight:700;border-top:3px solid #444') . '</tr></table>';
		}
		if ($link !== '') {
			$h .= '<p style="margin:20px 0 0"><a href="' . $e($link) . '" style="color:#0082c9">Ouvrir le tableau de bord Nepting TPE</a></p>';
		}
		$h .= '<p style="margin:16px 0 0;color:#999;font-size:11px">Envoi automatique quotidien, paramétré par '
			. 'l\'administrateur de Nextcloud.</p></div>';
		return $h;
	}

	/** Version texte (clients sans HTML). */
	public static function text(array $report, array $period, string $name, string $link): string {
		$t = $report['totals'];
		$out = 'Ventilation du service du ' . $period['start']->format('d/m/Y H:i') . ' au '
			. $period['end']->format('d/m/Y H:i') . " (heure de Paris)\n"
			. "Par commerçant, CB / Visa / Mastercard et Amex fusionnés.\n\n"
			. 'Bonjour ' . $name . ",\n\nTotal : " . self::euros($t['net']) . ' net, ' . $t['count'] . ' transaction(s), '
			. $t['refused'] . " refusée(s)\n";
		if (!$report['groups']) {
			$out .= "\nAucune transaction sur la période.\n";
		}
		foreach ($report['groups'] as $g) {
			$out .= "\n" . $g['label'] . ($g['detail'] !== '' && $g['detail'] !== $g['label'] ? ' (' . $g['detail'] . ')' : '') . "\n";
			foreach ($g['lines'] as $l) {
				$out .= '  - ' . $l['label'] . ' : ' . $l['count'] . ' trans., net ' . self::euros($l['net'])
					. ($l['tips'] ? ', pourboires ' . self::euros($l['tips']) : '') . "\n";
			}
			$out .= '  Sous-total : ' . $g['sub']['count'] . ' trans., net ' . self::euros($g['sub']['net']) . "\n";
		}
		return $out . ($link !== '' ? "\nTableau de bord : " . $link . "\n" : '');
	}
}
