<?php
/**
 * Attribue dans l'app Nextcloud Nepting TPE (Commercants et acces) les
 * groupes AD crees par creer-groupes-nepting.ps1 : a chaque commercant son
 * groupe GG_Nepting_<Code> et GG_Nepting_Direction.
 *
 * Pourquoi : saisir 22 commercants a la main dans les reglages est long et
 * source d'oublis. Le script FUSIONNE les groupes (ceux deja attribues
 * sont conserves) et RETIRE les utilisateurs attribues un par un, sur tous
 * les commercants : l'acces passe desormais uniquement par les groupes AD
 * (demande du 27/12/2026, les utilisateurs y sont tous integres). Un groupe inconnu de
 * Nextcloud (synchronisation LDAP pas encore faite) arrete tout.
 *
 * Usage (dans le conteneur Nextcloud, en www-data) :
 *   php attribuer-groupes-nepting.php attribution.csv          # simulation
 *   php attribuer-groupes-nepting.php attribution.csv --ecrire # enregistre
 * attribution.csv : le groupes-nepting-attribution.csv du script AD
 * (colonnes Commercant, IdCommercant, Groupes Nextcloud ; ; ou ,).
 * Les lignes dont le commercant vaut "test" sont ignorees.
 */

if ($argc < 2) {
	fwrite(STDERR, "Usage : php attribuer-groupes-nepting.php attribution.csv [--ecrire]\n");
	exit(1);
}
$fichier = $argv[1];
$ecrire = in_array('--ecrire', $argv, true);

// Lecture du CSV produit par Export-Csv (UTF-8 avec BOM possible, separateur
// ; ou , selon la commande PowerShell).
$texte = @file_get_contents($fichier);
if ($texte === false) {
	fwrite(STDERR, "Fichier introuvable : $fichier\n");
	exit(1);
}
$texte = preg_replace('/^\xEF\xBB\xBF/', '', $texte);
$lignes = preg_split('/\r\n|\n|\r/', trim($texte));
$sep = substr_count($lignes[0], ';') >= substr_count($lignes[0], ',') ? ';' : ',';
$entete = array_map('trim', str_getcsv(array_shift($lignes), $sep));
$iCom = array_search('Commercant', $entete, true);
$iId = array_search('IdCommercant', $entete, true);
$iGr = array_search('Groupes Nextcloud', $entete, true);
if ($iCom === false || $iId === false || $iGr === false) {
	fwrite(STDERR, "Colonnes attendues : Commercant, IdCommercant, Groupes Nextcloud\n");
	exit(1);
}
$voulu = [];
foreach ($lignes as $l) {
	if (trim($l) === '') {
		continue;
	}
	$c = str_getcsv($l, $sep);
	$id = trim($c[$iId] ?? '');
	$libelle = trim($c[$iCom] ?? '');
	if ($id === '' || strcasecmp($libelle, 'test') === 0) {
		continue;
	}
	if (!preg_match('/^[0-9A-Za-z_-]{1,64}$/', $id)) {
		fwrite(STDERR, "Identifiant commercant invalide ignore : $id\n");
		continue;
	}
	$groupes = array_values(array_filter(array_map('trim', explode(',', $c[$iGr] ?? ''))));
	$voulu[$id] = ['label' => $libelle, 'groups' => $groupes];
}
if (!$voulu) {
	fwrite(STDERR, "Aucun commercant dans $fichier\n");
	exit(1);
}

require_once '/var/www/html/lib/base.php';
$config = \OC::$server->getConfig();
$groupManager = \OC::$server->getGroupManager();

// Groupes inconnus : on s'arrete avant d'ecrire (une regle sur un groupe
// absent ne donnerait aucun acces, sans erreur visible).
$inconnus = [];
foreach ($voulu as $v) {
	foreach ($v['groups'] as $g) {
		if (!$groupManager->groupExists($g)) {
			$inconnus[$g] = true;
		}
	}
}
if ($inconnus) {
	fwrite(STDERR, "Groupes inconnus de Nextcloud (synchronisation LDAP ?) : " . implode(', ', array_keys($inconnus)) . "\n");
	exit(1);
}

$regles = json_decode($config->getAppValue('nepting', 'rules', '[]'), true);
$regles = is_array($regles) ? array_values($regles) : [];
$index = [];
foreach ($regles as $i => $r) {
	$index[(string)($r['merchant'] ?? '')] = $i;
}

foreach ($voulu as $id => $v) {
	// PHP convertit une cle de tableau numerique en entier : sans ce cast,
	// l'identifiant (> 2^53) serait ecrit comme un nombre JSON et arrondi
	// par le navigateur.
	$id = (string)$id;
	if (isset($index[$id])) {
		$r = &$regles[$index[$id]];
		$avant = $r['groups'] ?? [];
		$r['groups'] = array_values(array_unique(array_merge($avant, $v['groups'])));
		$ajout = array_diff($r['groups'], $avant);
		if (($r['label'] ?? '') === '') {
			$r['label'] = mb_substr($v['label'], 0, 100);
		}
		unset($r);
	} else {
		$regles[] = ['merchant' => $id, 'label' => mb_substr($v['label'], 0, 100), 'groups' => $v['groups'], 'users' => []];
		$ajout = $v['groups'];
	}
	printf("%-18s %s  %s\n", $v['label'], $id, $ajout ? '+ ' . implode(', ', $ajout) : '(deja attribue)');
}

// Utilisateurs attribues un par un : retires partout, y compris sur un
// commercant absent du CSV.
$retires = 0;
foreach ($regles as &$r) {
	if (!empty($r['users'])) {
		printf("%-18s %s  - utilisateurs : %s\n", $r['label'] ?? '', $r['merchant'] ?? '', implode(', ', $r['users']));
		$retires += count($r['users']);
	}
	$r['users'] = [];
}
unset($r);
echo $retires ? "\n$retires attribution(s) d'utilisateur retiree(s).\n" : "\nAucun utilisateur attribue un par un.\n";

if ($ecrire) {
	$config->setAppValue('nepting', 'rules', json_encode(array_values($regles)));
	echo "\nEnregistre : " . count($regles) . " regle(s).\n";
} else {
	echo "\nSimulation : rien n'est enregistre. Relancer avec --ecrire.\n";
}
