<?php
// Verification du rapport quotidien de l'app Nextcloud (ReportBuilder), en
// PHP seul : periode du favori, fusions, sommes, echappement.
//   php scripts/report-check.php            -> verifications
//   php scripts/report-check.php rep.json out.html -> rendu d'une vraie
//      reponse de /api/stats/breakdown?by=merchant&split=contract
declare(strict_types=1);
require __DIR__ . '/../nextcloud/nepting/lib/Service/ReportBuilder.php';
require __DIR__ . '/../nextcloud/nepting/lib/Service/AlertBuilder.php';
use OCA\Nepting\Service\ReportBuilder as RB;
use OCA\Nepting\Service\AlertBuilder as AB;

$fail = 0;
function check(string $label, bool $ok, string $detail = ''): void {
	global $fail;
	if (!$ok) $fail++;
	echo ($ok ? 'OK    ' : 'ECHEC ') . $label . ($detail !== '' ? ' -> ' . $detail : '') . "\n";
}

if (isset($argv[1])) {
	$p = RB::period(new DateTimeImmutable('now'));
	$r = RB::build(json_decode(file_get_contents($argv[1]), true));
	file_put_contents($argv[2], RB::html($r, $p, 'Test', 'https://exemple/apps/nepting/'));
	// Pieces jointes a cote du HTML : out.html -> out.pdf, out.csv.
	$base = preg_replace('/\.html$/', '', $argv[2]);
	file_put_contents($base . '.pdf', RB::pdf($r, $p));
	file_put_contents($base . '.csv', RB::csv($r));
	echo RB::subject($p) . "\n" . RB::text($r, $p, 'Test', '');
	exit(0);
}

// Periode : a 06:30 a Paris (heure d'envoi, hiver comme ete), service de la veille.
$p = RB::period(new DateTimeImmutable('2026-12-09 06:30', new DateTimeZone('Europe/Paris')));
check('periode hiver : 08/12 06:30 -> 09/12 06:29', $p['from'] === '202612080630' && $p['to'] === '202612090629', $p['from'] . ' ' . $p['to']);
$p2 = RB::period(new DateTimeImmutable('2026-07-01 04:31', new DateTimeZone('UTC')));
check('periode ete, horloge UTC : jour de Paris', $p2['from'] === '202606300630' && $p2['to'] === '202607010629', $p2['from'] . ' ' . $p2['to']);
$p3 = RB::period(new DateTimeImmutable('2026-03-01 06:30', new DateTimeZone('Europe/Paris')));
check('changement de mois', $p3['from'] === '202602280630');

// Tranche reglee par l'administrateur : derniere tranche COMPLETE.
$paris = new DateTimeZone('Europe/Paris');
$t = RB::period(new DateTimeImmutable('2026-12-09 05:00', $paris));
check('avant la fin (05:00) : tranche de la veille, pas celle en cours', $t['from'] === '202612070630' && $t['to'] === '202612080629', $t['from'] . ' ' . $t['to']);
$t = RB::period(new DateTimeImmutable('2026-12-09 23:30', $paris), '10:00', '23:00');
check('tranche dans la journee (10:00-23:00, envoi 23:30)', $t['from'] === '202612091000' && $t['to'] === '202612092259', $t['from'] . ' ' . $t['to']);
$t = RB::period(new DateTimeImmutable('2026-12-09 08:00', $paris), '18:00', '05:00');
check('tranche a cheval sur minuit (18:00-05:00, envoi 08:00)', $t['from'] === '202612081800' && $t['to'] === '202612090459', $t['from'] . ' ' . $t['to']);
$t = RB::period(new DateTimeImmutable('2026-03-29 06:30', $paris));
check('changement d\'heure : 06:30 -> 06:30 en heure murale', $t['from'] === '202603280630' && $t['to'] === '202603290629', $t['from'] . ' ' . $t['to']);
check('objet avec la tranche', RB::subject(RB::period(new DateTimeImmutable('2026-12-09 23:30', $paris), '10:00', '23:00'))
	=== 'Nepting TPE – ventilation du 09/12 10:00 au 09/12 23:00');
check('envoi apres la tranche accepte', RB::sendAllowed('10:00', '23:00', '23:00') && RB::sendAllowed('10:00', '23:00', '07:00')
	&& RB::sendAllowed('18:00', '05:00', '08:00') && RB::sendAllowed('06:30', '06:30', '09:00'));
check('envoi pendant la tranche refuse', !RB::sendAllowed('10:00', '23:00', '12:00') && !RB::sendAllowed('10:00', '23:00', '10:00')
	&& !RB::sendAllowed('18:00', '05:00', '02:00') && !RB::sendAllowed('18:00', '05:00', '18:30'));
$pa = RB::period(new DateTimeImmutable('2026-12-31 23:35', new DateTimeZone('Europe/Paris')), '10:00', '23:00');
$pb = RB::period(new DateTimeImmutable('2026-12-31 23:35', new DateTimeZone('Europe/Paris')));
$env = RB::envelope([$pa, $pb]);
check('periode d ensemble de plusieurs tranches', $env['from'] === '202612300630' && $env['to'] === '202612312259' && $env['mixed'] === true
	&& RB::envelope([$pb])['mixed'] === false);
check('libelle de tranche (tiret WinAnsi)', RB::windowLabel($pa) === '31/12 10:00 – 31/12 23:00');
check('heure HH:MM', RB::isTime('00:00') && RB::isTime('23:59') && !RB::isTime('24:00') && !RB::isTime('6:30') && !RB::isTime(null));

check('libelle contrat', RB::contractLabel('CB/SANS_CONTACT') === 'CB sans contact' && RB::contractLabel('AMERICAN_EXPRESS/CONTACT') === 'AMERICAN EXPRESS contact'
	&& RB::contractLabel('CB') === 'CB (mode inconnu)' && RB::contractLabel(null) === 'Type inconnu');
check('fusions du favori', RB::mergeName('VISA/CONTACT') === 'CB / Visa / Mastercard' && RB::mergeName('AMEX/SANS_CONTACT') === 'Amex'
	&& RB::mergeName('CB/PISTE') === null && RB::mergeName('CB') === null);

$row = fn ($key, $label, $c, $count, $net, $extra = []) => array_merge(['key' => $key, 'label' => $label, 'detail' => $key,
	'contract' => $c, 'count' => $count, 'accepted' => $count, 'refused' => 0, 'debit' => $net, 'refund' => 0, 'net' => $net, 'tips' => 0], $extra);
$data = ['rows' => [
	$row('M1', '<b>Gina</b>', 'CB/CONTACT', 2, 3000),
	$row('M1', '<b>Gina</b>', 'VISA/SANS_CONTACT', 1, 1500, ['tips' => 200]),
	$row('M1', '<b>Gina</b>', 'AMEX/CONTACT', 1, 6000),
	$row('M1', '<b>Gina</b>', 'CB/PISTE', 1, 500),
	$row('M2', 'Port', 'MASTERCARD/SANS_CONTACT', 3, 9000, ['refused' => 1]),
], 'totals' => ['count' => 8, 'accepted' => 7, 'refused' => 1, 'debit' => 20000, 'refund' => 0, 'net' => 20000, 'tips' => 200]];
$r = RB::build($data);
check('groupes tries par net', count($r['groups']) === 2 && $r['groups'][0]['key'] === 'M1');
$gina = $r['groups'][0];
$labels = array_column($gina['lines'], 'label');
check('fusion CB/Visa et Amex, piste a part', $labels === ['Amex', 'CB / Visa / Mastercard', 'CB piste'], implode(' | ', $labels));
$cb = $gina['lines'][1];
check('sommes de la fusion', $cb['count'] === 3 && $cb['net'] === 4500 && $cb['tips'] === 200 && $cb['parts'] === ['CB contact', 'VISA sans contact']);
check('sous-total du commercant', $gina['sub']['net'] === 11000 && $gina['sub']['count'] === 5);
check('total repris du serveur', $r['totals']['net'] === 20000 && $r['totals']['refused'] === 1);
// Fusions du favori reglees par le destinataire : elles remplacent celles
// par defaut ; une liste vide laisse chaque contrat a part.
$own = [['name' => 'Toutes cartes', 'schemes' => ['CB', 'VISA', 'AMEX'], 'modes' => ['CONTACT', 'SANS_CONTACT']]];
$ownLines = RB::build($data, $own)['groups'][0]['lines'];
check('fusions du destinataire', array_column($ownLines, 'label') === ['Toutes cartes', 'CB piste']
	&& $ownLines[0]['net'] === 10500 && $ownLines[0]['merged'] === true, implode(' | ', array_column($ownLines, 'label')));
$noneLines = RB::build($data, [])['groups'][0]['lines'];
check('favori sans fusion', count($noneLines) === 4 && !in_array(true, array_column($noneLines, 'merged'), true));
$html = RB::html($r, $p, 'Jean <x>', 'https://nc/apps/nepting/');
check('echappement HTML', !str_contains($html, '<b>Gina') && str_contains($html, '&lt;b&gt;Gina') && str_contains($html, 'Jean &lt;x&gt;'));
check('montants en euros', str_contains($html, "200,00\u{00A0}€") && str_contains($html, "45,00\u{00A0}€"));
// Teintes comme la Ventilation : CB / Visa / Mastercard en vert, Amex en
// bleu, sur les 7 cellules de chaque ligne ; CB piste (non fusionnee) sans teinte.
$green = substr_count($html, 'background:#ddf5dd');
$blue = substr_count($html, 'background:#dbe9ff');
check('teintes des fusions', $green > 0 && $green % 7 === 0 && $blue > 0 && $blue % 7 === 0
	&& str_contains($html, 'color:#0a7a0a;font-weight:600">CB / Visa / Mastercard')
	&& str_contains($html, 'color:#1c5cab;font-weight:600">Amex')
	&& preg_match('/<td style="[^"]*">CB piste/', $html, $m) === 1 && !str_contains($m[0], 'background'),
	"$green / $blue");
check('rapport vide signale', str_contains(RB::html(RB::build(['rows' => [], 'totals' => []]), $p, 'J', ''), 'Aucune transaction'));
check('objet', RB::subject($p) === 'Nepting TPE – ventilation du 08/12 06:30 au 09/12 06:30', RB::subject($p));

// Pieces jointes : memes lignes que le courriel, formats des exports du site.
$csv = RB::csv($r);
$csvLines = explode("\r\n", rtrim($csv, "\r\n"));
check('CSV : BOM et entete', str_starts_with($csv, "\u{FEFF}Commerçant;Identifiant;Contrat;Transactions;Acceptees;Refusees;Encaissements;Remboursements;Net;Pourboires\r\n"));
check('CSV : lignes, sous-totaux, total', count($csvLines) === 1 + 3 + 1 + 1 + 1 + 1
	&& $csvLines[2] === '<b>Gina</b>;M1;CB / Visa / Mastercard (CB contact + VISA sans contact);3;3;0;45,00;0,00;45,00;2,00'
	&& $csvLines[4] === '<b>Gina</b>;M1;Sous-total;5;5;0;110,00;0,00;110,00;2,00'
	&& end($csvLines) === 'Total;;;8;7;1;200,00;0,00;200,00;2,00', implode(' | ', $csvLines));
check('CSV : guillemets si ";"', str_contains(RB::csv(RB::build(['rows' => [$row('M9', 'A;B', 'CB/PISTE', 1, 100)], 'totals' => []])), '"A;B";M9;'));
$pdf = RB::pdf($r, $p, new DateTimeImmutable('2026-12-09 06:30:05', new DateTimeZone('Europe/Paris')));
check('PDF : en-tete et fin', str_starts_with($pdf, '%PDF-1.4') && str_ends_with($pdf, "%%EOF\n"));
check('PDF : contenu du courriel', str_contains($pdf, '<b>Gina</b>  ·  M1') === false
	&& str_contains($pdf, "<b>Gina</b>  \xB7  M1") && str_contains($pdf, '(Sous-total)') && str_contains($pdf, '(Total)')
	&& str_contains($pdf, "\\(CB contact + VISA sans contact\\)") && str_contains($pdf, "45,00 \x80"));
check('PDF : teintes Amex et CB', str_contains($pdf, '0.86 0.92 1 rg') && str_contains($pdf, '0.87 0.96 0.87 rg'));
check('PDF : periode et pied', str_contains($pdf, "P\xE9riode : 08/12/2026 06:30 \x96 09/12/2026 06:30")
	&& str_contains($pdf, "\xE9dit\xE9 le 09/12/2026 06:30:05 \xB7 page 1/1"));
// Table xref : chaque decalage pointe bien sur son objet.
preg_match_all('/^(\d{10}) 00000 n $/m', $pdf, $mm);
$okx = count($mm[1]) > 0;
foreach ($mm[1] as $i => $o) {
	$okx = $okx && substr($pdf, (int)$o, strlen(($i + 1) . ' 0 obj')) === ($i + 1) . ' 0 obj';
}
check('PDF : table xref', $okx);
// Beaucoup de commercants : plusieurs pages, aucun bloc coupe.
$many = [];
for ($i = 0; $i < 40; $i++) {
	foreach (['CB/CONTACT', 'AMEX/CONTACT', 'CB/PISTE'] as $c) {
		$many[] = $row('M' . $i, 'Commerce ' . $i, $c, 1, 1000 + $i);
	}
}
$big = RB::pdf(RB::build(['rows' => $many, 'totals' => ['count' => 120]]), $p);
check('PDF : pagination', preg_match('/page 1\/(\d+)/', $big, $pg) === 1 && (int)$pg[1] > 1, $pg[1] ?? '');
check('PDF vide signale', str_contains(RB::pdf(RB::build(['rows' => [], 'totals' => []]), $p), 'Aucune transaction'));

// Alertes techniques par e-mail (AlertBuilder) : seuls les changements d'etat partent.
$k = ['key' => 'apikey', 'level' => 'critical', 'title' => 'Cle API refusee', 'message' => 'Verifier API_KEY'];
$t1 = AB::transitions([], [$k], 0);
check('alerte : declenchement', array_column($t1['fired'], 'key') === ['apikey'] && !$t1['resolved']);
$t2 = AB::transitions($t1['state'], [$k], 0);
check('alerte : pas de doublon', !$t2['fired'] && !$t2['resolved']);
$t3 = AB::transitions($t1['state'], [], 0);
check('alerte : retour a la normale', !$t3['fired'] && array_column($t3['resolved'], 'key') === ['apikey'] && $t3['state'] === []);
$t4 = AB::transitions($t1['state'], null, 1);
check('alerte : 1er echec de lecture, rien ne change', !$t4['fired'] && !$t4['resolved'] && isset($t4['state']['apikey']));
$t5 = AB::transitions($t4['state'], null, 2);
check('alerte : backoffice injoignable au 2e echec, alertes connues gardees',
	array_column($t5['fired'], 'key') === ['backoffice'] && !$t5['resolved'] && isset($t5['state']['apikey']));
$t6 = AB::transitions($t5['state'], [], 0);
check('alerte : backoffice revenu, tout se leve', !$t6['fired'] && count($t6['resolved']) === 2);
check('alerte : objet', AB::subject($t1['fired'], []) === '[Nepting] Alerte : Cle API refusee'
	&& AB::subject([], $t3['resolved']) === '[Nepting] Retour à la normale : Cle API refusee');
check('alerte : echappement HTML', str_contains(AB::html([['key' => 'x', 'title' => '<b>', 'message' => '<i>']], [], ''), '&lt;b&gt;')
	&& !str_contains(AB::html([['key' => 'x', 'title' => '<b>', 'message' => '<i>']], [], ''), '<i>'));

// Sections par profil (contenu choisi par le destinataire) : bandeau et
// total par profil, total general = celui de l'ensemble (sans double compte).
$sec = $r;
$sec['sections'] = [['name' => 'Plage <b>'] + RB::build($data), ['name' => 'Ville'] + RB::build(['rows' => [], 'totals' => []])];
$sh = RB::html($sec, $p, 'Test', '');
check('profils : sections dans le courriel', str_contains($sh, 'Profil : Plage &lt;b&gt;') && str_contains($sh, 'Total profil Plage')
	&& str_contains($sh, 'Profil : Ville') && str_contains($sh, 'Total général'));
$sc = RB::csv($sec);
check('profils : colonne Profil dans le CSV', str_starts_with($sc, "\u{FEFF}Profil;Commerçant;") && str_contains($sc, 'Plage <b>;Total profil')
	&& str_contains($sc, "Total général;;;;8;"), substr($sc, 0, 120));
check('profils : PDF', str_starts_with(RB::pdf($sec, $p), '%PDF'));
check('profils : texte', str_contains(RB::text($sec, $p, 'Test', ''), '=== Profil : Ville ==='));
check('sans profil : CSV inchange', str_starts_with(RB::csv($r), "\u{FEFF}Commerçant;"));

echo $fail === 0 ? "\nRAPPORT VALIDE\n" : "\n$fail ECHEC(S)\n";
exit($fail === 0 ? 0 : 1);
