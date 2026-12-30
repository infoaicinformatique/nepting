<?php

declare(strict_types=1);

namespace OCA\Nepting\Service;

use OCP\IGroupManager;
use OCP\IUser;

/**
 * Qui voit quels commercants.
 *
 * Un administrateur Nextcloud voit tous les commercants declares dans le
 * backoffice. Les autres utilisateurs voient la reunion des commercants
 * attribues a leur compte et a leurs groupes ; les groupes LDAP sont des
 * groupes Nextcloud comme les autres. Sans aucun commercant attribue :
 * pas d'acces, ni entree de menu.
 */
class AccessService {
	public function __construct(
		private SettingsService $settings,
		private IGroupManager $groupManager,
	) {
	}

	public function isAdmin(IUser $user): bool {
		return $this->groupManager->isAdmin($user->getUID());
	}

	/**
	 * @return list<string>|null null = tous les commercants declares
	 */
	public function merchantsFor(IUser $user): ?array {
		if ($this->isAdmin($user)) {
			return null;
		}
		$uid = $user->getUID();
		$groups = $this->groupManager->getUserGroupIds($user);
		$merchants = [];
		foreach ($this->settings->getRules() as $rule) {
			$byUser = in_array($uid, $rule['users'] ?? [], true);
			$byGroup = count(array_intersect($groups, $rule['groups'] ?? [])) > 0;
			if (($byUser || $byGroup) && ($rule['merchant'] ?? '') !== '') {
				$merchants[$rule['merchant']] = true;
			}
		}
		// array_keys rend un entier pour une cle entierement numerique
		// ("72165423165300398" -> int) : avant, la liste des etablissements
		// de la page personnelle restait vide (comparaison stricte avec les
		// chaines des regles) et l'envoi du rapport echouait (strict_types).
		// Desormais toujours des chaines.
		return array_map('strval', array_keys($merchants));
	}

	public function hasAccess(IUser $user): bool {
		$merchants = $this->merchantsFor($user);
		return $merchants === null || count($merchants) > 0;
	}
}
