<?php
// Verification du rapport quotidien de l'app Nextcloud (ReportBuilder), en
// PHP seul : periode du favori, fusions, sommes, echappement.
//   php scripts/report-check.php            -> verifications
//   php scripts/report-check.php rep.json out.html -> rendu d'une vraie
//      reponse de /api/stats/breakdown?by=merchant&split=contract
declare(strict_types=1);
require __DIR__ . '/../nextcloud/nepting/lib/Service/ReportBuilder.php';
use OCA\Nepting\Service\ReportBuilder as RB;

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

echo $fail === 0 ? "\nRAPPORT VALIDE\n" : "\n$fail ECHEC(S)\n";
exit($fail === 0 ? 0 : 1);
