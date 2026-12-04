#!/bin/sh
# Tests unitaires (node:test, integre a Node 20 : aucune dependance ajoutee).
#
# Ils tournent DANS l'image, pour disposer du better-sqlite3 compile pour
# celle-ci : app/test est monte en lecture seule, la base est en memoire
# (DB_PATH=:memory:), --network none. Rien ne touche a la production.
#
# app/test n'est pas copie dans l'image (.dockerignore) : il faut donc le
# monter, comme smoke-check.js.
#
# Usage :
#   scripts/unit-test.sh                  # image du conteneur en cours
#   IMAGE=nepting-ci scripts/unit-test.sh
set -eu

cd "$(dirname "$0")/.."

CONTAINER=${CONTAINER:-nepting}
IMAGE=${IMAGE:-$(docker inspect "$CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true)}
[ -n "$IMAGE" ] || IMAGE=nepting-nepting

echo "Image : $IMAGE"
echo

exec docker run --rm --network none \
  -v "$(pwd)/app/test":/app/test:ro \
  -w /app --entrypoint sh "$IMAGE" -c 'node --test test/*.test.js'
