<?php
/** @var array $_ */
?>
<div id="nepting-personal" class="section"
	data-state-url="<?php p($_['stateUrl']); ?>"
	data-test-url="<?php p($_['testUrl']); ?>"
	data-merges-url="<?php p($_['mergesUrl']); ?>">
	<h2>Mon rapport quotidien Nepting</h2>
	<p class="settings-hint">
		Chaque jour, la ventilation des transactions des établissements auxquels vous avez accès,
		classée par établissement (un bloc par commerçant, sous-total, puis total), avec vos fusions
		de contrats. Par défaut, la tranche horaire et l'heure d'envoi sont celles de
		l'administrateur ; vous pouvez choisir les vôtres.
	</p>
	<p id="nepting-my-scope" class="nepting-my-scope"></p>
	<p id="nepting-my-window" class="nepting-my-window" role="status"></p>
	<p id="nepting-my-off" class="nepting-window-hint" hidden>
		L'envoi du rapport est actuellement suspendu par l'administrateur : vos réglages sont
		conservés et s'appliqueront à sa reprise.
	</p>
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
		<legend>Tranche horaire et envoi (heure de Paris)</legend>
		<p>
			<label class="nepting-check">
				<input type="checkbox" id="nepting-my-custom">
				Utiliser ma propre tranche horaire
			</label>
		</p>
		<label>Du <input type="time" id="nepting-my-start" step="60"></label>
		<label>au <input type="time" id="nepting-my-end" step="60"></label>
		<label>— envoi à <input type="time" id="nepting-my-send" step="60"></label>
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
