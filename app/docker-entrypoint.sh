#!/bin/sh
set -e

# L'application tournait en root. On aligne la propriete du volume de donnees
# (cree en root par les deploiements precedents) puis on abandonne les
# privileges. Si le conteneur est deja lance sous un utilisateur non root, on
# execute directement la commande.

DATA_DIR="$(dirname "${DB_PATH:-/app/data/nepting.sqlite}")"
APP_USER="${APP_USER:-node}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R "$APP_USER":"$APP_USER" "$DATA_DIR"
  exec su-exec "$APP_USER" "$@"
fi

exec "$@"
