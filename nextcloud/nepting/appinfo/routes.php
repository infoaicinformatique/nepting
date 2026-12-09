<?php

declare(strict_types=1);

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		// Lectures du dashboard relayees vers le backoffice (liste blanche dans
		// ApiController::ALLOWED_PATHS).
		['name' => 'api#proxy', 'url' => '/api/{path}', 'verb' => 'GET', 'requirements' => ['path' => '.+']],
		['name' => 'admin#merchants', 'url' => '/admin/merchants', 'verb' => 'GET'],
		['name' => 'admin#save', 'url' => '/admin/settings', 'verb' => 'POST'],
	],
];
