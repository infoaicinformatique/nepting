#!/bin/sh
# Verifie le comportement de l'application sur une base neuve.
#
# Complement de test-restore.sh, qui lui verifie qu'une sauvegarde est
# restaurable. Ici rien ne touche a la production : conteneur jetable, base
# creee dans /tmp du conteneur, aucun volume monte, --network none.
#
# A rejouer apres toute modification de server.js, routes/api.js,
# services/database.js ou services/backup.js.
#
# Usage :
#   scripts/smoke-test.sh                 # image du conteneur en cours
#   IMAGE=nepting-nepting scripts/smoke-test.sh
set -eu

cd "$(dirname "$0")/.."

CONTAINER=${CONTAINER:-nepting}

# Meme logique que test-restore.sh : on lit l'image sur le conteneur plutot que
# de la deviner, avec un repli sur le nom construit par docker compose.
IMAGE=${IMAGE:-$(docker inspect "$CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true)}
[ -n "$IMAGE" ] || IMAGE=nepting-nepting

echo "Image : $IMAGE"
echo "Rappel : l'image doit avoir ete reconstruite (docker compose build) pour"
echo "         que les modifications locales soient testees."
echo

# DB_PATH sous /tmp : l'entrypoint y ajuste les droits avant d'abandonner les
# privileges, et /app appartient a root.
exec docker run --rm --network none \
  -e DB_PATH=/tmp/t/nepting.sqlite \
  -v "$(pwd)/scripts/smoke-check.js":/app/smoke-check.js:ro \
  -w /app "$IMAGE" node /app/smoke-check.js
