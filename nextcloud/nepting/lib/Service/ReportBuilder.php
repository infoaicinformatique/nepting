<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

/**
 * Contenu du rapport quotidien : la vue "favori" de la rubrique Ventilations
 * (par commercant, sur la tranche horaire reglee par l'administrateur,
 * 06:30 la veille a 06:30 par defaut, fusions du favori du
 * destinataire, par defaut CB / Visa / Mastercard et Amex), recalculee cote
 * serveur a partir de /api/stats/breakdown.
 *
 * Aucune dependance a Nextcloud : la periode, les fusions et le rendu se
 * verifient en PHP seul (voir scripts/report-check.php). Les fusions et les
 * libelles reprennent BD_FAVORITE et contractLabel() de app.js : les garder
 * alignes.
 */
class ReportBuilder {
	public const TIMEZONE = 'Europe/Paris';

	/** Fusions du favori par defaut (BD_FAVORITE dans app.js). */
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

	public const DEFAULT_TIME = '06:30';

	/**
	 * Derniere tranche horaire COMPLETE a l'instant $now : elle finit a la
	 * plus recente occurrence de $end (heure de Paris) au plus tard $now et
	 * commence a $start, la veille si $start >= $end (tranche a cheval sur
	 * minuit ; $start = $end : 24 h). Bornes a la minute, incluses (fin a
	 * $end - 1 min), comme le bouton favori.
	 *
	 * Avant, la tranche etait figee (06:30 la veille -> 06:29) et prise le
	 * jour meme quelle que soit l'heure : avant 06:30 elle n'etait pas finie.
	 * Desormais l'administrateur la regle, et une tranche en cours n'est
	 * jamais rapportee. Calcul en heure murale (setTime) : une tranche de
	 * 06:30 a 06:30 le reste au changement d'heure.
	 *
	 * @return array{from: string, to: string, start: \DateTimeImmutable, end: \DateTimeImmutable}
	 */
	public static function period(\DateTimeImmutable $now, string $start = self::DEFAULT_TIME,
		string $end = self::DEFAULT_TIME): array {
		[$sh, $sm] = self::hm($start);
		[$eh, $em] = self::hm($end);
		$local = $now->setTimezone(new \DateTimeZone(self::TIMEZONE));
		$endAt = $local->setTime($eh, $em);
		if ($endAt > $local) {
			$endAt = $endAt->modify('-1 day');
		}
		$startAt = $endAt->setTime($sh, $sm);
		if ($sh * 60 + $sm >= $eh * 60 + $em) {
			$startAt = $endAt->modify('-1 day')->setTime($sh, $sm);
		}
		return [
			'from' => $startAt->format('YmdHi'),
			'to' => $endAt->modify('-1 minute')->format('YmdHi'),
			'start' => $startAt,
			'end' => $endAt,
		];
	}

	/**
	 * Periode d'ensemble d'un rapport a plusieurs tranches (une par
	 * commercant) : du debut le plus ancien a la fin la plus recente, pour
	 * l'objet, l'entete et le nom des pieces jointes. mixed : les tranches
	 * different, chaque commercant affiche alors la sienne (windowLabel).
	 *
	 * @param list<array{from: string, to: string, start: \DateTimeImmutable, end: \DateTimeImmutable}> $periods
	 * @return array{from: string, to: string, start: \DateTimeImmutable, end: \DateTimeImmutable, mixed: bool}
	 */
	public static function envelope(array $periods): array {
		$out = $periods[0];
		foreach ($periods as $p) {
			if ($p['start'] < $out['start']) {
				$out['start'] = $p['start'];
				$out['from'] = $p['from'];
			}
			if ($p['end'] > $out['end']) {
				$out['end'] = $p['end'];
				$out['to'] = $p['to'];
			}
		}
		$out['mixed'] = count(array_unique(array_map(fn ($p) => $p['from'] . '-' . $p['to'], $periods))) > 1;
		return $out;
	}

	/**
	 * Parties du rapport a afficher : ses sections par profil s'il en a
	 * (nom, commercants, total du profil), sinon un seul bloc sans nom.
	 * Le total general reste $report['totals'] (un etablissement present
	 * dans deux profils n'y compte qu'une fois).
	 *
	 * @return list<array{name: string|null, groups: list<array<string, mixed>>, totals: array<string, int>|null}>
	 */
	public static function parts(array $report): array {
		if (!empty($report['sections'])) {
			return array_map(fn ($s) => ['name' => (string)$s['name'], 'groups' => $s['groups'], 'totals' => $s['totals']],
				$report['sections']);
		}
		return [['name' => null, 'groups' => $report['groups'], 'totals' => null]];
	}

	/** Tranche d'un commercant, en clair : "29/12 10:00 – 29/12 23:00" (tiret present en WinAnsi, pour le PDF). */
	public static function windowLabel(array $period): string {
		return $period['start']->format('d/m H:i') . ' – ' . $period['end']->format('d/m H:i');
	}

	/** Heure HH:MM valide (00:00 a 23:59). */
	public static function isTime(mixed $v): bool {
		return is_string($v) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $v) === 1;
	}

	/**
	 * L'envoi doit tomber APRES la tranche, avant la suivante : dans
	 * l'intervalle [fin, debut) (circulaire sur 24 h). Une tranche de 24 h
	 * (debut = fin) n'a pas d'intervalle : tout horaire convient, le rapport
	 * couvre la tranche terminee au dernier passage de la fin.
	 */
	public static function sendAllowed(string $start, string $end, string $send): bool {
		$m = fn (string $t) => self::hm($t)[0] * 60 + self::hm($t)[1];
		[$s, $e, $x] = [$m($start), $m($end), $m($send)];
		if ($s === $e) {
			return true;
		}
		return (($x - $e + 1440) % 1440) < (($s - $e + 1440) % 1440);
	}

	/** @return array{int, int} */
	private static function hm(string $t): array {
		if (!self::isTime($t)) {
			$t = self::DEFAULT_TIME;
		}
		return [(int)substr($t, 0, 2), (int)substr($t, 3, 2)];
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

	/**
	 * Nom de la fusion contenant le type de paiement, ou null.
	 *
	 * @param list<array{name: string, schemes: string[], modes: string[]}>|null $merges null = MERGES
	 */
	public static function mergeName(?string $c, ?array $merges = null): ?string {
		$parts = explode('/', (string)$c, 2);
		foreach ($merges ?? self::MERGES as $m) {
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
	 * @param list<array{name: string, schemes: string[], modes: string[]}>|null $merges fusions du
	 *        favori du destinataire, null = MERGES
	 * @return array{groups: list<array<string, mixed>>, totals: array<string, int>}
	 */
	public static function build(array $data, ?array $merges = null): array {
		$groups = [];
		foreach ($data['rows'] ?? [] as $r) {
			$key = (string)($r['key'] ?? '');
			if (!isset($groups[$key])) {
				$groups[$key] = ['key' => $key, 'label' => (string)($r['label'] ?? $key),
					'detail' => (string)($r['detail'] ?? ''), 'lines' => [], 'sub' => self::zero()];
			}
			$merge = self::mergeName($r['contract'] ?? null, $merges);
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
		return 'Nepting TPE – ventilation du ' . $period['start']->format('d/m H:i') . ' au '
			. $period['end']->format('d/m H:i');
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
			. $e($period['end']->format('d/m/Y H:i')) . ' (heure de Paris)'
			. (!empty($period['mixed']) ? ', une tranche par établissement' : '') . ' · par commerçant · '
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
			foreach (self::parts($report) as $part) {
			// Section par profil : bandeau au nom du profil, total du profil.
			if ($part['name'] !== null) {
				$h .= '<tr><td colspan="7" style="padding:18px 8px 8px;font-weight:700;font-size:16px;color:#fff;background:#0082c9">Profil : '
					. $e($part['name']) . '</td></tr>';
				$first = true;
				if (!$part['groups']) {
					$h .= '<tr><td colspan="7" style="' . $tdl . ';color:#555">Aucune transaction sur la période.</td></tr>';
				}
			}
			foreach ($part['groups'] as $g) {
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
					. (isset($g['window']) ? ' <span style="font-weight:400;color:#0082c9;font-size:12px">· '
						. $e($g['window']) . '</span>' : '')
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
			if ($part['name'] !== null) {
				$h .= '<tr><td style="' . $tdl . ';font-weight:700;background:#e3f1fa;border-top:2px solid #0082c9">Total profil '
					. $e($part['name']) . '</td>' . $fig($part['totals'], ';font-weight:700;background:#e3f1fa;border-top:2px solid #0082c9') . '</tr>'
					. '<tr><td colspan="7" style="height:18px;padding:0;border:0;line-height:18px">&nbsp;</td></tr>';
			}
			}
			$h .= '<tr><td style="' . $tdl . ';font-weight:700;border-top:3px solid #444">'
				. (!empty($report['sections']) ? 'Total général' : 'Total') . '</td>'
				. $fig($t, ';font-weight:700;border-top:3px solid #444') . '</tr></table>';
		}
		if ($link !== '') {
			$h .= '<p style="margin:20px 0 0"><a href="' . $e($link) . '" style="color:#0082c9">Ouvrir le tableau de bord Nepting TPE</a></p>';
		}
		$h .= '<p style="margin:16px 0 0;color:#999;font-size:11px">Envoi automatique quotidien, réglable dans vos '
			. 'Paramètres personnels Nextcloud &gt; Nepting TPE.</p></div>';
		return $h;
	}

	/** Version texte (clients sans HTML). */
	public static function text(array $report, array $period, string $name, string $link): string {
		$t = $report['totals'];
		$out = 'Ventilation du service du ' . $period['start']->format('d/m/Y H:i') . ' au '
			. $period['end']->format('d/m/Y H:i') . ' (heure de Paris)'
			. (!empty($period['mixed']) ? ', une tranche par établissement' : '') . "\n"
			. "Par commerçant, CB / Visa / Mastercard et Amex fusionnés.\n\n"
			. 'Bonjour ' . $name . ",\n\nTotal : " . self::euros($t['net']) . ' net, ' . $t['count'] . ' transaction(s), '
			. $t['refused'] . " refusée(s)\n";
		if (!$report['groups']) {
			$out .= "\nAucune transaction sur la période.\n";
		}
		foreach (self::parts($report) as $part) {
		if ($part['name'] !== null) {
			$out .= "\n=== Profil : " . $part['name'] . " ===\n";
		}
		foreach ($part['groups'] as $g) {
			$out .= "\n" . $g['label'] . ($g['detail'] !== '' && $g['detail'] !== $g['label'] ? ' (' . $g['detail'] . ')' : '')
				. (isset($g['window']) ? ' - ' . $g['window'] : '') . "\n";
			foreach ($g['lines'] as $l) {
				$out .= '  - ' . $l['label'] . ' : ' . $l['count'] . ' trans., net ' . self::euros($l['net'])
					. ($l['tips'] ? ', pourboires ' . self::euros($l['tips']) : '') . "\n";
			}
			$out .= '  Sous-total : ' . $g['sub']['count'] . ' trans., net ' . self::euros($g['sub']['net']) . "\n";
		}
		if ($part['name'] !== null) {
			$out .= 'Total profil ' . $part['name'] . ' : ' . $part['totals']['count'] . ' trans., net '
				. self::euros($part['totals']['net']) . "\n";
		}
		}
		return $out . ($link !== '' ? "\nTableau de bord : " . $link . "\n" : '');
	}

	/** Nom des pieces jointes, comme les exports de la Ventilation. */
	public static function fileName(array $period, string $ext): string {
		return 'ventilation-contrats-merchant-' . $period['from'] . '-' . $period['to'] . '.' . $ext;
	}

	private static function partsLabel(array $l): string {
		return $l['label'] . ($l['merged'] && $l['parts'] ? ' (' . implode(' + ', $l['parts']) . ')' : '');
	}

	/**
	 * CSV joint au rapport : meme format que l'export CSV de la Ventilation
	 * par ID commercant (exportBreakdown() d'app.js) : BOM UTF-8, ";",
	 * virgule decimale, une ligne par contrat, sous-total par commercant,
	 * total. Avant, le rapport n'existait que dans le corps du courriel.
	 */
	public static function csv(array $report): string {
		$cell = function ($v): string {
			$t = (string)$v;
			return preg_match('/[";\n\r]/', $t) ? '"' . str_replace('"', '""', $t) . '"' : $t;
		};
		$eu = fn (int $c): string => str_replace('.', ',', number_format($c / 100, 2, '.', ''));
		$nums = fn (array $r): array => [$r['count'], $r['accepted'], $r['refused'], $eu($r['debit']),
			$eu($r['refund']), $eu($r['net']), $eu($r['tips'])];
		// Sections par profil : colonne Profil en tete, comme l'export de la
		// Ventilation par profil > commercant.
		$byProfile = !empty($report['sections']);
		$pre = fn (?string $p): array => $byProfile ? [(string)$p] : [];
		$lines = [array_merge($pre('Profil'), ['Commerçant', 'Identifiant', 'Contrat', 'Transactions', 'Acceptees', 'Refusees',
			'Encaissements', 'Remboursements', 'Net', 'Pourboires'])];
		foreach (self::parts($report) as $part) {
			foreach ($part['groups'] as $g) {
				foreach ($g['lines'] as $l) {
					$lines[] = array_merge($pre($part['name']), [$g['label'], $g['key'], self::partsLabel($l)], $nums($l));
				}
				// Tranche propre au commercant : rappelee sur son sous-total, les
				// colonnes restent celles de l'export de la Ventilation.
				$lines[] = array_merge($pre($part['name']), [$g['label'], $g['key'],
					'Sous-total' . (isset($g['window']) ? ' (' . $g['window'] . ')' : '')], $nums($g['sub']));
			}
			if ($part['name'] !== null) {
				$lines[] = array_merge([$part['name'], 'Total profil', '', ''], $nums($part['totals']));
			}
		}
		$lines[] = array_merge($pre($byProfile ? 'Total général' : null), $byProfile ? ['', '', ''] : ['Total', '', ''],
			$nums($report['totals']));
		return "\u{FEFF}" . implode("\r\n", array_map(fn ($l) => implode(';', array_map($cell, $l)), $lines)) . "\r\n";
	}

	// --- PDF : portage de buildPdf() d'app.js (memes mesures, memes
	// teintes, memes blocs insecables), sans bibliotheque. Garder aligne. ---

	private const WIN_ANSI_EXTRA = ['€' => 0x80, '‚' => 0x82, '„' => 0x84, '…' => 0x85, '‘' => 0x91, '’' => 0x92,
		'“' => 0x93, '”' => 0x94, '•' => 0x95, '–' => 0x96, '—' => 0x97, 'œ' => 0x9C, 'Œ' => 0x8C, 'Ÿ' => 0x9F,
		"\u{202F}" => 0x20, "\u{00A0}" => 0x20];

	private const HELV_W = [' ' => 278, "\u{202F}" => 278, "\u{00A0}" => 278, ',' => 278, '.' => 278, '-' => 333, '/' => 278, ':' => 278, '(' => 333,
		')' => 333, '€' => 556, '#' => 556, '°' => 400, 'i' => 222, 'l' => 222, 'j' => 222, 't' => 278, 'f' => 278,
		'r' => 333, 'I' => 278, 'm' => 833, 'w' => 722, 'M' => 833, 'W' => 944];

	private const PDF_TINTS = ['Amex' => '0.86 0.92 1', 'CB / Visa / Mastercard' => '0.87 0.96 0.87'];

	/** UTF-8 -> chaine PDF WinAnsi echappee ; tout autre caractere devient "?". */
	private static function pdfEncode(string $s): string {
		$out = '';
		foreach (mb_str_split($s) as $ch) {
			$code = mb_ord($ch, 'UTF-8');
			if (isset(self::WIN_ANSI_EXTRA[$ch])) {
				$out .= chr(self::WIN_ANSI_EXTRA[$ch]);
			} elseif (($code >= 0x20 && $code < 0x7F) || ($code >= 0xA0 && $code <= 0xFF)) {
				$out .= chr($code);
			} else {
				$out .= '?';
			}
		}
		return strtr($out, ['\\' => '\\\\', '(' => '\\(', ')' => '\\)']);
	}

	private static function textWidth(string $s, float $size, bool $bold): float {
		$w = 0;
		foreach (mb_str_split($s) as $ch) {
			$w += self::HELV_W[$ch] ?? (ctype_digit($ch) ? 556 : (preg_match('/^[A-Z]$/', $ch) ? 667 : 556));
		}
		return $w * $size / 1000 * ($bold ? 1.05 : 1);
	}

	private static function fitText(string $s, float $width, float $size, bool $bold): string {
		if (self::textWidth($s, $size, $bold) <= $width) {
			return $s;
		}
		while (mb_strlen($s) > 1 && self::textWidth($s . '…', $size, $bold) > $width) {
			$s = mb_substr($s, 0, -1);
		}
		return $s . '…';
	}

	/**
	 * PDF joint au rapport : meme mise en page que l'export PDF de la
	 * Ventilation par ID commercant (A4 paysage, entete de tableau repete,
	 * commercant en bloc insecable, teintes des fusions, sous-totaux grises,
	 * total sous un trait epais, pied "page x/y").
	 */
	public static function pdf(array $report, array $period, ?\DateTimeImmutable $now = null): string {
		$W = 842; $H = 595; $M = 36; $SIZE = 8; $ROW = 13; $gap = 6;
		$f = fn (float $v): string => number_format($v, 2, '.', '');
		// Comme formatAmount() d'app.js : milliers separes (espace en PDF).
		$amount = fn (int $c): string => ($c < 0 ? '-' : '') . number_format(abs($c) / 100, 2, ',', "\u{202F}") . ' €';
		$nums = fn (array $r): array => [(string)$r['count'], (string)$r['accepted'], (string)$r['refused'],
			$amount($r['debit']), $r['refund'] ? $amount($r['refund']) : '-', $amount($r['net']),
			$r['tips'] ? $amount($r['tips']) : '-'];
		$columns = [['label' => 'Contrat', 'width' => 340, 'right' => false]];
		foreach (['Trans.', 'Acceptées', 'Refusées', 'Encaissements', 'Rembours.', 'Net', 'Pourboires'] as $l) {
			$columns[] = ['label' => $l, 'width' => $l === 'Trans.' ? 40 : (mb_strlen($l) > 9 ? 66 : 54), 'right' => true];
		}

		// Lignes, comme exportBreakdownPdf() pour un seul niveau (commercant).
		$rows = [];
		$anyMerged = false;
		foreach (self::parts($report) as $part) {
		if ($part['name'] !== null) {
			if ($rows) {
				$rows[] = ['spacer' => true];
			}
			$rows[] = ['span' => 'Profil : ' . $part['name'], 'bold' => true, 'rule' => count($rows) > 0, 'fill' => true, 'keep' => 3];
		}
		foreach ($part['groups'] as $i => $g) {
			if ($i || ($part['name'] === null && $rows)) {
				$rows[] = ['spacer' => true];
			}
			$ident = $g['key'] === '' || $g['key'] === $g['label'] ? '' : '  ·  ' . $g['key'];
			$rows[] = ['span' => ($g['label'] !== '' ? $g['label'] : '—') . $ident
				. ($g['detail'] !== '' && $g['detail'] !== $g['key'] ? '  ·  ' . $g['detail'] : '')
				. (isset($g['window']) ? '  ·  ' . $g['window'] : ''),
				'bold' => true, 'rule' => count($rows) > 0, 'keep' => 2 + count($g['lines'])];
			foreach ($g['lines'] as $l) {
				$anyMerged = $anyMerged || $l['merged'];
				$rows[] = ['cells' => array_merge(['   ' . self::partsLabel($l)], $nums($l)),
					'tint' => $l['merged'] ? (self::PDF_TINTS[$l['label']] ?? null) : null];
			}
			$rows[] = ['cells' => array_merge(['Sous-total'], $nums($g['sub'])), 'bold' => true, 'fill' => true];
		}
		if ($part['name'] !== null) {
			$rows[] = ['cells' => array_merge(['Total profil ' . $part['name']], $nums($part['totals'])), 'bold' => true, 'fill' => true, 'rule' => true];
		}
		}
		if ($rows) {
			$rows[] = ['cells' => array_merge([!empty($report['sections']) ? 'Total général' : 'Total'], $nums($report['totals'])), 'bold' => true, 'fill' => true, 'rule' => true];
		}
		$t = $report['totals'];
		$lines = ['Ventilation par contrat, ' . (!empty($report['sections']) ? 'par profil, ' : '') . 'par ID commerçant (favori)' . ($anyMerged ? ' · fusions appliquées' : ''),
			'Période : ' . $period['start']->format('d/m/Y H:i') . ' – ' . $period['end']->format('d/m/Y H:i')
				. (!empty($period['mixed']) ? ' (une tranche par établissement)' : ''),
			$t['count'] . ' transaction' . ($t['count'] !== 1 ? 's' : '') . ' · net ' . $amount($t['net'])];
		$now = ($now ?? new \DateTimeImmutable('now'))->setTimezone(new \DateTimeZone(self::TIMEZONE));
		$footer = 'Nepting TPE · édité le ' . $now->format('d/m/Y H:i:s');

		$tableWidth = array_sum(array_column($columns, 'width')) + $gap * (count($columns) - 1);
		$scale = min(1, ($W - 2 * $M) / $tableWidth);
		$xs = [];
		$x = $M;
		foreach ($columns as $c) {
			$xs[] = $x;
			$x += $c['width'] * $scale + $gap * $scale;
		}
		$pages = [];
		$ops = [];
		$y = 0.0;
		$txt = function (string $font, float $size, float $tx, float $ty, string $s) use (&$ops, $f): void {
			$ops[] = 'BT /' . $font . ' ' . $size . ' Tf ' . $f($tx) . ' ' . $f($ty) . ' Td (' . self::pdfEncode($s) . ') Tj ET';
		};
		$cellText = function (array $c, int $i, float $ty, string $s, bool $bold) use ($txt, $xs, $scale, $SIZE): void {
			$cw = $c['width'] * $scale;
			$v = self::fitText($s, $cw, $SIZE, $bold);
			$tx = $c['right'] ? $xs[$i] + $cw - self::textWidth($v, $SIZE, $bold) : $xs[$i];
			$txt($bold ? 'F2' : 'F1', $SIZE, $tx, $ty, $v);
		};
		$band = function (string $color) use (&$ops, &$y, $f, $M, $W, $ROW): void {
			array_push($ops, $color, $M . ' ' . $f($y - 4) . ' ' . $f($W - 2 * $M) . ' ' . $ROW . ' re f', '0 g');
		};
		$header = function () use (&$y, $band, $columns, $cellText, $ROW): void {
			$band('0.95 g');
			foreach ($columns as $i => $c) {
				$cellText($c, $i, $y, $c['label'], true);
			}
			$y -= $ROW;
		};
		$newPage = function (bool $first) use (&$ops, &$pages, &$y, $txt, $header, $lines, $H, $M): void {
			if ($ops) {
				$pages[] = $ops;
			}
			$ops = [];
			$y = (float)($H - $M);
			if ($first) {
				$txt('F2', 13, $M, $y - 4, 'Ventilation');
				$y -= 22;
				foreach ($lines as $l) {
					$txt('F1', 9, $M, $y, $l);
					$y -= 13;
				}
				$y -= 6;
			}
			$header();
		};
		$newPage(true);
		if (!$rows) {
			$txt('F1', $SIZE, $M, $y, 'Aucune transaction sur la période.');
		}
		$LIMIT = $M + 24;
		$PAGE_TOP = $H - $M - $ROW;
		$fits = fn (float $top, int $k): bool => $top - ($k - 1) * $ROW >= $LIMIT;
		foreach ($rows as $idx => $row) {
			if (!empty($row['spacer'])) {
				$k = $rows[$idx + 1]['keep'] ?? 1;
				if (!$fits($y - $ROW, $k) && $fits($PAGE_TOP, $k)) {
					$newPage(false);
				} else {
					$y -= $ROW;
				}
				continue;
			}
			$keep = $row['keep'] ?? 0;
			if ($keep && $y < $PAGE_TOP && !$fits($y, $keep) && $fits($PAGE_TOP, $keep)) {
				$newPage(false);
			}
			if ($y < $LIMIT) {
				$newPage(false);
			}
			$atTop = $y >= $PAGE_TOP;
			$bold = !empty($row['bold']);
			if (!empty($row['fill'])) {
				$band('0.95 g');
			}
			if (!empty($row['tint'])) {
				$band($row['tint'] . ' rg');
			}
			if (!empty($row['rule']) && !$atTop) {
				array_push($ops, '0.2 G 1.6 w', $M . ' ' . $f($y + $ROW - 4) . ' m ' . ($W - $M) . ' ' . $f($y + $ROW - 4) . ' l S', '0 G');
			}
			if (isset($row['span'])) {
				$txt($bold ? 'F2' : 'F1', $SIZE, $M, $y, self::fitText($row['span'], $W - 2 * $M, $SIZE, $bold));
			} else {
				foreach ($columns as $i => $c) {
					$cellText($c, $i, $y, $row['cells'][$i], $bold);
				}
			}
			array_push($ops, '0.85 G 0.4 w', $M . ' ' . $f($y - 4) . ' m ' . ($W - $M) . ' ' . $f($y - 4) . ' l S', '0 G');
			$y -= $ROW;
		}
		$pages[] = $ops;

		// Objets : 1 catalogue, 2 pages, 3-4 polices, puis page + contenu.
		$objs = [];
		$kids = [];
		$n = count($pages);
		foreach ($pages as $i => $p) {
			$p[] = 'BT /F1 7 Tf ' . $M . ' 20 Td (' . self::pdfEncode($footer . ' · page ' . ($i + 1) . '/' . $n) . ') Tj ET';
			$content = implode("\n", $p);
			$pageId = 5 + $i * 2;
			$kids[] = $pageId . ' 0 R';
			$objs[$pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' . $W . ' ' . $H . '] '
				. '/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' . ($pageId + 1) . ' 0 R >>';
			$objs[$pageId + 1] = '<< /Length ' . strlen($content) . " >>\nstream\n" . $content . "\nendstream";
		}
		$objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
		$objs[2] = '<< /Type /Pages /Kids [' . implode(' ', $kids) . '] /Count ' . $n . ' >>';
		$objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
		$objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
		ksort($objs);
		$out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
		$offsets = [];
		foreach ($objs as $id => $body) {
			$offsets[$id] = strlen($out);
			$out .= $id . " 0 obj\n" . $body . "\nendobj\n";
		}
		$xref = strlen($out);
		$size = count($objs) + 1;
		$out .= "xref\n0 " . $size . "\n0000000000 65535 f \n";
		foreach ($offsets as $o) {
			$out .= str_pad((string)$o, 10, '0', STR_PAD_LEFT) . " 00000 n \n";
		}
		return $out . "trailer\n<< /Size " . $size . " /Root 1 0 R >>\nstartxref\n" . $xref . "\n%%EOF\n";
	}
}
