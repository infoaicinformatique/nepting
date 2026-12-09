<?php
/** @var array $_ */
?>
<div id="nepting-admin" class="section"
	data-merchants-url="<?php p($_['merchantsUrl']); ?>"
	data-save-url="<?php p($_['saveUrl']); ?>"
	data-users-url="<?php p($_['usersUrl']); ?>">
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

	<p>
		<button id="nepting-save" class="button primary">Enregistrer</button>
		<span id="nepting-msg" class="nepting-msg" role="status"></span>
	</p>
</div>
