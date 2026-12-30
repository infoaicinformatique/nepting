<?php

declare(strict_types=1);

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		// Lectures du dashboard relayees vers le backoffice (liste blanche dans
		// ApiController::ALLOWED_PATHS).
		['name' => 'api#proxy', 'url' => '/api/{path}', 'verb' => 'GET', 'requirements' => ['path' => '.+']],
		// Remarques sur une transaction : seules ecritures relayees au backoffice.
		['name' => 'api#addNote', 'url' => '/api/transactions/{uuid}/notes', 'verb' => 'POST', 'requirements' => ['uuid' => '[^/]+']],
		['name' => 'api#deleteNote', 'url' => '/api/transactions/{uuid}/notes/{id}', 'verb' => 'DELETE', 'requirements' => ['uuid' => '[^/]+', 'id' => '\\d+']],
		// Espaces de travail de l'utilisateur (preferences Nextcloud).
		['name' => 'workspace#index', 'url' => '/workspaces', 'verb' => 'GET'],
		['name' => 'workspace#create', 'url' => '/workspaces', 'verb' => 'POST'],
		['name' => 'workspace#update', 'url' => '/workspaces/{id}', 'verb' => 'PUT'],
		['name' => 'workspace#destroy', 'url' => '/workspaces/{id}', 'verb' => 'DELETE'],
		// Fusions de contrats de la rubrique Ventilations (preferences aussi).
		['name' => 'workspace#merges', 'url' => '/contract-merges', 'verb' => 'GET'],
		['name' => 'workspace#saveMerges', 'url' => '/contract-merges', 'verb' => 'PUT'],
		// Fusions du favori (regles marque + mode), lues aussi par le rapport quotidien.
		['name' => 'workspace#favoriteMerges', 'url' => '/favorite-merges', 'verb' => 'GET'],
		['name' => 'workspace#saveFavoriteMerges', 'url' => '/favorite-merges', 'verb' => 'PUT'],
		// Filtre global et espace actif retrouves a la connexion (preferences).
		['name' => 'workspace#preferences', 'url' => '/view-preferences', 'verb' => 'GET'],
		['name' => 'workspace#savePreferences', 'url' => '/view-preferences', 'verb' => 'PUT'],
		// Rapport quotidien regle par l'utilisateur (parametres personnels).
		['name' => 'my_report#show', 'url' => '/my-report', 'verb' => 'GET'],
		['name' => 'my_report#save', 'url' => '/my-report', 'verb' => 'PUT'],
		['name' => 'my_report#test', 'url' => '/my-report/test', 'verb' => 'POST'],
		['name' => 'admin#merchants', 'url' => '/admin/merchants', 'verb' => 'GET'],
		['name' => 'admin#users', 'url' => '/admin/users', 'verb' => 'GET'],
		['name' => 'admin#save', 'url' => '/admin/settings', 'verb' => 'POST'],
		['name' => 'admin#reportTest', 'url' => '/admin/report-test', 'verb' => 'POST'],
	],
];
