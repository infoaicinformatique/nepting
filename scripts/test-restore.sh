#!/bin/sh
# Verifie qu'une sauvegarde est reellement restaurable.
#
# Une sauvegarde qu'on n'a jamais restauree n'est pas une sauvegarde verifiee :
# ce script remonte la derniere sauvegarde dans un conteneur jetable, demarre
# l'application dessus et compare le contenu a la production.
#
# La production n'est jamais modifiee : le volume est monte en lecture seule et
# le conteneur de test est detruit a la sortie (--rm, --network none).
#
# Usage :
#   scripts/test-restore.sh                              # derniere sauvegarde
#   BACKUP_FILE=nepting-20260830-135811.sqlite scripts/test-restore.sh
#   IMAGE=nepting-test scripts/test-restore.sh          # image locale non deployee
set -eu

cd "$(dirname "$0")/.."

CONTAINER=${CONTAINER:-nepting}
PORT_TEST=${PORT_TEST:-3999}

[ -f .env ] || { echo "ERREUR : .env introuvable (voir .env.example)" >&2; exit 1; }

# Le volume est prefixe par le nom du projet compose : on le lit sur le
# conteneur plutot que de le deviner. Un volume nepting_data orphelin traine
# sur certaines machines et donnerait un test qui ne verifie rien.
VOLUME=$(docker inspect "$CONTAINER" \
  --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)
# IMAGE surchargeable (comme smoke-test.sh) pour verifier une image pas encore
# deployee contre les vraies sauvegardes : elle etait toujours lue sur le
# conteneur, donc une migration de schema n'etait testee qu'apres deploiement.
IMAGE=${IMAGE:-$(docker inspect "$CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true)}

if [ -z "$VOLUME" ]; then
  echo "ERREUR : conteneur '$CONTAINER' introuvable ou sans volume sur /app/data." >&2
  echo "         Demarrer la production (docker compose up -d) ou definir CONTAINER=." >&2
  exit 1
fi
[ -n "$IMAGE" ] || IMAGE=nepting-nepting

# Etat de reference lu dans la base en production, pour comparaison.
EXPECTED_COUNTS=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D(process.env.DB_PATH, { readonly: true });
const out = {};
for (const t of ["transactions","sessions","notification_log","merchants"]) {
  try { out[t] = db.prepare("SELECT COUNT(*) c FROM " + t).get().c } catch {}
}
process.stdout.write(JSON.stringify(out));
' 2>/dev/null || echo '{}')

EXPECTED_LAST=$(docker exec "$CONTAINER" node -e '
const D = require("better-sqlite3");
const db = new D(process.env.DB_PATH, { readonly: true });
process.stdout.write(String(db.prepare("SELECT MAX(date_time) m FROM transactions").get().m || ""));
' 2>/dev/null || echo '')

[ "$EXPECTED_COUNTS" = '{}' ] && echo "Note : production illisible, comparaison des volumetries desactivee."

echo "Volume  : $VOLUME"
echo "Image   : $IMAGE"
echo

exec docker run --rm --network none \
  --env-file .env \
  -e PORT="$PORT_TEST" \
  -e EXPECTED_COUNTS="$EXPECTED_COUNTS" \
  -e EXPECTED_LAST="$EXPECTED_LAST" \
  -e BACKUP_FILE="${BACKUP_FILE:-}" \
  -v "$VOLUME":/src:ro \
  -v "$(pwd)/scripts/restore-check.js":/app/restore-check.js:ro \
  -w /app "$IMAGE" node /app/restore-check.js
