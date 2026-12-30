<?php
/** @var array $_ */
?>
<div id="nepting-personal" class="section"
	data-state-url="<?php p($_['stateUrl']); ?>"
	data-test-url="<?php p($_['testUrl']); ?>">
	<h2>Mon rapport quotidien Nepting</h2>
	<p class="settings-hint">
		Chaque jour, la ventilation des transactions des établissements auxquels vous avez accès,
		avec vos fusions du favori (« ⚙ Régler le favori… » dans l'app). La tranche horaire est
		fixée par l'administrateur.
	</p>
	<p id="nepting-my-scope" class="nepting-my-scope"></p>
	<p id="nepting-my-window" class="settings-hint"></p>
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
		<legend>Pièces jointes</legend>
		<label class="nepting-check"><input type="checkbox" id="nepting-my-pdf"> PDF</label>
		<label class="nepting-check"><input type="checkbox" id="nepting-my-csv"> Excel (CSV)</label>
	</fieldset>
	<p>
		<button id="nepting-my-save" class="button primary" type="button">Enregistrer</button>
		<button id="nepting-my-test" class="button" type="button">M'envoyer un aperçu maintenant</button>
		<span id="nepting-my-msg" class="nepting-msg" role="status"></span>
	</p>
</div>
