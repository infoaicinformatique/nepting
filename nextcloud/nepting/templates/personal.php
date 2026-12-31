<?php
/** @var array $_ */
?>
<div id="nepting-personal" class="section"
	data-state-url="<?php p($_['stateUrl']); ?>"
	data-test-url="<?php p($_['testUrl']); ?>"
	data-merges-url="<?php p($_['mergesUrl']); ?>">
	<h2>Mon rapport quotidien Nepting</h2>
	<p class="settings-hint">
		Chaque jour, la ventilation des transactions des établissements auxquels vous avez accès (tous, ou les profils et enseignes choisis ci-dessous),
		classée par établissement (un bloc par commerçant, sous-total, puis total), avec vos fusions
		de contrats. Chaque établissement a sa tranche horaire ; le rapport part en un seul envoi,
		après la fin de toutes. Par défaut, tranches et heure d'envoi sont celles de l'administrateur.
	</p>
	<p id="nepting-my-scope" class="nepting-my-scope"></p>
	<p id="nepting-my-window" class="nepting-my-window" role="status"></p>
	<p>
		<label class="nepting-check">
			<input type="checkbox" id="nepting-my-receives">
			Recevoir le rapport quotidien
		</label>
	</p>
	<div class="nepting-field">
		<label for="nepting-my-email">Adresse e-mail de réception</label>
		<input id="nepting-my-email" type="email" class="nepting-email" autocomplete="email" maxlength="254">
	</div>
	<fieldset class="nepting-window">
		<legend>Contenu du rapport</legend>
		<p>
			<label class="nepting-check"><input type="radio" name="nepting-my-content" id="nepting-my-content-all" value="all">
				Tous mes établissements</label>
			<label class="nepting-check"><input type="radio" name="nepting-my-content" id="nepting-my-content-select" value="select">
				Seulement les profils et enseignes cochés</label>
		</p>
		<div id="nepting-my-select" class="nepting-my-select">
			<p class="settings-hint">
				Les profils sont les espaces de travail créés dans l'app (sélecteur de profil en haut de la page).
				Un établissement présent dans plusieurs profils n'est compté qu'une fois dans le total.
			</p>
			<div class="nepting-my-columns">
				<div>
					<strong>Profils</strong>
					<div id="nepting-my-profiles" class="nepting-my-list"></div>
				</div>
				<div>
					<strong>Enseignes (établissements)</strong>
					<div id="nepting-my-brands" class="nepting-my-list"></div>
				</div>
			</div>
			<p>
				<label class="nepting-check"><input type="checkbox" id="nepting-my-by-profile">
					Présenter le rapport par profil (une section et un total par profil, puis le total général)</label>
			</p>
		</div>
	</fieldset>
	<fieldset class="nepting-window">
		<legend>Tranches par établissement et envoi (heure de Paris)</legend>
		<p>
			<label class="nepting-check">
				<input type="checkbox" id="nepting-my-custom">
				Régler mes propres tranches et mon heure d'envoi
			</label>
		</p>
		<p>
			<label>Envoi unique, chaque jour à <input type="time" id="nepting-my-send" step="60"></label>
			<span class="nepting-my-note">après la fin des tranches de tous vos établissements</span>
		</p>
		<p class="nepting-my-all">
			<label>Même tranche pour tous : du <input type="time" id="nepting-my-all-start" step="60"></label>
			<label>au <input type="time" id="nepting-my-all-end" step="60"></label>
			<button id="nepting-my-all-apply" class="button" type="button">Appliquer à tous</button>
		</p>
		<table class="nepting-my-merchants grid">
			<thead><tr><th>Établissement</th><th>Du</th><th>Au</th><th>Période rapportée</th></tr></thead>
			<tbody id="nepting-my-merchants">
				<tr><td colspan="4" class="nepting-empty">Chargement…</td></tr>
			</tbody>
		</table>
	</fieldset>
	<fieldset class="nepting-window">
		<legend>Pièces jointes</legend>
		<label class="nepting-check"><input type="checkbox" id="nepting-my-pdf"> PDF</label>
		<label class="nepting-check"><input type="checkbox" id="nepting-my-csv"> Excel (CSV)</label>
	</fieldset>
	<fieldset class="nepting-window">
		<legend>Fusions de contrats</legend>
		<p class="settings-hint">
			Regroupe sur une seule ligne, dans chaque établissement, les contrats des marques et modes
			de lecture cochés. Ce sont aussi les fusions du bouton favori de la Ventilation dans l'app.
		</p>
		<div id="nepting-my-merges"></div>
		<p>
			<button id="nepting-my-merge-add" class="button" type="button">Ajouter une fusion</button>
			<button id="nepting-my-merge-reset" class="button" type="button">Revenir aux fusions par défaut</button>
			<span id="nepting-my-merges-state" class="nepting-my-window"></span>
		</p>
	</fieldset>
	<p>
		<button id="nepting-my-save" class="button primary" type="button">Enregistrer</button>
		<button id="nepting-my-test" class="button" type="button">M'envoyer un aperçu maintenant</button>
		<span id="nepting-my-msg" class="nepting-msg" role="status"></span>
	</p>
</div>
