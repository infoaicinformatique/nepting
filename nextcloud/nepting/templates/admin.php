<?php
/** @var array $_ */
?>
<div id="nepting-admin" class="section"
	data-merchants-url="<?php p($_['merchantsUrl']); ?>"
	data-save-url="<?php p($_['saveUrl']); ?>"
	data-users-url="<?php p($_['usersUrl']); ?>"
	data-report-test-url="<?php p($_['reportTestUrl']); ?>">
	<h2>Nepting TPE</h2>
	<p class="settings-hint">
		Le tableau de bord lit les données du backoffice Nepting. Chaque utilisateur ne voit que les
		commerçants attribués à son compte ou à l'un de ses groupes (groupes LDAP compris) ;
		les administrateurs voient tous les commerçants.
	</p>

	<h3>Connexion au backoffice</h3>
	<div class="nepting-field">
		<label for="nepting-url">Adresse du backoffice</label>
		<input id="nepting-url" type="url" placeholder="http://nepting:3055"
			value="<?php p($_['backofficeUrl']); ?>">
	</div>
	<div class="nepting-field">
		<label for="nepting-key">Clé de service (NEXTCLOUD_API_KEY)</label>
		<input id="nepting-key" type="password" autocomplete="new-password"
			placeholder="<?php p($_['hasKey'] ? 'Enregistrée : laisser vide pour la conserver' : 'À renseigner'); ?>">
	</div>

	<h3>Commerçants et accès</h3>
	<p class="settings-hint">
		Les commerçants sont ceux déclarés dans la page Configuration du backoffice.
		Groupes : identifiants Nextcloud séparés par des virgules. Utilisateurs : tapez au moins
		deux lettres du nom, du login ou de l'e-mail, puis choisissez la personne.
	</p>
	<datalist id="nepting-groups">
		<?php foreach ($_['groups'] as $g): ?>
			<option value="<?php p($g); ?>"></option>
		<?php endforeach; ?>
	</datalist>
	<table class="nepting-rules grid">
		<thead>
			<tr><th>Commerçant</th><th>Identifiant</th><th>Groupes</th><th>Utilisateurs</th></tr>
		</thead>
		<tbody id="nepting-rules-body">
			<tr><td colspan="4" class="nepting-empty">Chargement…</td></tr>
		</tbody>
	</table>

	<h3>Rapport quotidien par e-mail</h3>
	<p class="settings-hint">
		Chaque jour, à l'heure d'envoi, chaque utilisateur coché ci-dessous reçoit la ventilation
		« favori » de la tranche horaire terminée : par commerçant, limitée aux commerçants auxquels
		il a accès, avec ses propres fusions. La tranche est la même pour tous les commerçants ;
		l'envoi a lieu après sa fin. L'envoi passe par la messagerie de Nextcloud (Paramètres de base,
		serveur e-mail), à l'adresse saisie ou, si elle est vide, à celle du profil. Pièces jointes
		au choix par personne : PDF et Excel (CSV), avec les mêmes fusions. Chaque utilisateur peut
		aussi régler lui-même sa ligne (abonnement, adresse, pièces jointes, fusions, sa propre
		tranche et son heure d'envoi) dans ses Paramètres
		personnels &gt; Nepting TPE : rechargez cette page avant d'enregistrer pour ne pas écraser
		un changement récent.
	</p>
	<?php /* Case native, dans son libelle. Avant, la classe "checkbox" de
	   Nextcloud cachait la vraie case a 10 000 px a gauche de l'ecran et
	   dessinait une fausse case : au clic, la page de reglages devenait
	   entierement vide chez un administrateur (Nextcloud 35). */ ?>
	<p>
		<label class="nepting-check">
			<input type="checkbox" id="nepting-report-on">
			Envoyer le rapport quotidien
		</label>
	</p>
	<fieldset class="nepting-window">
		<legend>Tranche horaire par défaut (heure de Paris)</legend>
		<label>Du <input type="time" id="nepting-report-start" step="60" required></label>
		<label>au <input type="time" id="nepting-report-end" step="60" required></label>
		<label>— envoi à <input type="time" id="nepting-report-send" step="60" required></label>
		<p id="nepting-window-hint" class="nepting-window-hint" role="status"></p>
	</fieldset>
	<table class="nepting-report grid">
		<thead>
			<tr><th>Recevoir</th><th>Utilisateur</th><th>Accès</th><th>Adresse e-mail de réception</th>
				<th title="Pièce jointe PDF">PDF</th><th title="Pièce jointe CSV, s'ouvre dans Excel">Excel</th></tr>
		</thead>
		<tbody id="nepting-report-body">
			<tr><td colspan="6" class="nepting-empty">Chargement…</td></tr>
		</tbody>
	</table>
	<ul id="nepting-report-warn" class="nepting-report-warn"></ul>
	<p>
		<button id="nepting-report-test" class="button" type="button">M'envoyer un aperçu maintenant</button>
		<span id="nepting-report-msg" class="nepting-msg" role="status"></span>
	</p>

	<h3>Alertes techniques</h3>
	<p class="settings-hint">
		Toutes les 5 minutes, les alertes du backoffice (clé API refusée par le backoffice, sauvegarde,
		disque, base de données) et l'impossibilité de joindre le backoffice sont envoyées par e-mail
		aux administrateurs de Nextcloud, au déclenchement puis au retour à la normale.
	</p>

	<p>
		<button id="nepting-save" class="button primary">Enregistrer</button>
		<span id="nepting-msg" class="nepting-msg" role="status"></span>
	</p>
</div>
