# CLAUDE.md

Backoffice de monitoring des transactions TPE Nepting (Planet Monetic). Il recoit
les notifications IPN (transactions) et ISN (remises / fins de session) relayees
par n8n, les stocke en SQLite et les presente dans un dashboard protege.

L'etat detaille du projet (endpoints, variables d'environnement, sauvegarde,
pistes ouvertes) est dans `.claude/plan.md` : le lire avant toute modification
non triviale, et le tenir a jour quand l'architecture ou les pistes changent.

## Pile et structure

Node 20 + Express 4 + better-sqlite3 (WAL). Deux dependances, aucun framework
front, aucun bundler : le dashboard est du HTML/CSS/JS vanilla servi en
statique, Chart.js est vendorise dans `public/js/vendor/`. Ne pas ajouter de
dependance sans necessite forte.

```
app/server.js             middlewares, auth, rate limit, ordre des routes, demarrage
app/routes/api.js         handlers d'ingestion + dashboardRouter (/api/*)
app/services/database.js  tout le SQL : schema, migrations, mapping, requetes
app/services/backup.js    sauvegarde quotidienne a chaud + retention
app/services/monitoring.js  /health reel + alertes sortantes (ALERT_WEBHOOK_URL)
app/services/precise-json.js  relecture sans perte des entiers > 2^53
app/test/                 tests unitaires node:test (hors image)
app/db/schema.sql         CREATE TABLE IF NOT EXISTS (les ajouts de colonne
                          passent par addColumnIfMissing dans database.js)
app/public/js/app.js      tout le front, module App (IIFE)
nextcloud/                app Nextcloud native (PHP) + build.js qui y injecte le front
n8n-workflow-*.json       webhook Nepting -> n8n -> POST vers le backoffice
API-IPN/ISN-Specifications.md  specs Nepting de reference
scripts/                  verifications de bout en bout (voir plus bas)
.github/workflows/image.yml  CI : build, verifications, publication ghcr.io
```

## Commandes

```sh
# Deploiement : un push sur main suffit. L'Action (.github/workflows/image.yml)
# verifie et publie l'image sur ghcr.io, Watchtower la deploie (voir plan.md).
docker compose build && docker compose up -d     # deploiement manuel (reseau externe npm-network requis)
docker compose logs -f nepting

# Verifications (a lancer selon ce qui a ete modifie). Image locale sans
# toucher a la production : docker build -t nepting-test ./app puis IMAGE=nepting-test
scripts/unit-test.sh       # services/ : tests node:test dans l'image, base en memoire
scripts/smoke-test.sh      # server.js, routes/, services/ : image reconstruite au prealable
scripts/test-restore.sh    # sauvegarde : restaure la derniere dans un conteneur jetable
npm install jsdom@24 --prefix /tmp/nepting-ui-check   # une fois (jsdom 30+ exige Node 22)
NODE_PATH=/tmp/nepting-ui-check/node_modules node scripts/ui-check.js   # index.html, app.js, style.css
php scripts/report-check.php  # rapport quotidien de l'app Nextcloud (ReportBuilder)
```

Pas de linter. Les tests unitaires (`app/test/*.test.js`, `node:test`) doivent
charger `test/helpers.js` en premier : il force `DB_PATH=:memory:` avant que
database.js n'ouvre la base. `node --check <fichier>` reste la verification
syntaxique minimale. En local sans Docker, le serveur exige
`SESSION_SECRET` et `API_KEY` (demarrage refuse sinon, fail-closed).

## Regles qui ne se lisent pas dans le code

- **Codes de retour de l'ingestion = comportement de rejeu Nepting.** 2xx +
  `{"status":"true"}` : notification supprimee. 3xx/4xx : rejeu MANUEL
  uniquement. 5xx ou pas de reponse en 3 s : rejeu automatique chaque minute
  pendant 4 h. D'ou les 503 (et non 401/429) sur cle invalide et rate limit :
  ne jamais renvoyer un 4xx sur `/api/transactions` ou `/api/sessions` sans
  avoir mesure que la transaction serait perdue.
- **Ordre des middlewares** : tout ce qui est monte apres
  `app.use(dashboardAuth)` exige une session. Les POST d'ingestion sont montes
  avant, authentifies par cle API.
- **Upsert par fusion** : l'ISN transmet des transactions partielles. Une
  valeur NULL n'ecrase jamais une valeur connue (`COALESCE`), et les helpers
  `num()`/`str()` doivent renvoyer NULL pour une valeur absente, jamais 0 ou "".
- **Identifiants au-dela de 2^53** (`transactionId`, `idMerchant` de l'ISN) :
  le corps d'ingestion est relu sans perte (`preciseJsonBody`), ils se mappent
  avec `bigId()` et toute requete qui les renvoie ajoute `TX_EXACT_IDS` /
  `SESSION_EXACT_IDS` apres le `*`, sinon better-sqlite3 les rend arrondis.
  n8n doit relayer le corps brut (webhook `rawBody`, envoi `binaryData`) : un
  `JSON.stringify($json.body)` les arrondit avant meme le backoffice.
- **`date_time` est l'heure locale du terminal** (`AAAAMMJJHHMMSS`). Passer par
  `localDayPrefix()` / `neptingToMillis()`, jamais par `toISOString()`. Le
  conteneur doit avoir le meme `TZ` que les TPE.
- **Montants en centimes** (entiers, toujours positifs) partout, formates cote
  client. Le sens vient de `transactionType` : toute somme passe par
  `NET_AMOUNT` (ou `DEBIT_AMOUNT` / `REFUND_AMOUNT`) de database.js, jamais par
  un `SUM(amount)` brut.
- **Perimetre visible** : les lectures du dashboard passent par les vues
  `visible_transactions` / `visible_sessions` (commercants declares en
  Configuration), jamais par les tables. L'ingestion, elle, garde tout.
- **SQL** : parametres toujours lies ; le cache `q()` est indexe par texte SQL.
  Colonnes de tri via la liste blanche `ALLOWED_SORT_COLUMNS`. Recherche LIKE
  via `escapeLike()`.
- **Sauvegarde** : toujours `db.backupTo()` (API sqlite3_backup), jamais une
  copie du `.sqlite` seul (les donnees recentes sont dans le `-wal`).
- **Mot de passe** : la base fait foi, `AUTH_PASS` ne sert qu'a l'amorcage.
- **App Nextcloud** : app.js tourne aussi dans Nextcloud (`#nepting-root`,
  `data-mode="nextcloud"`). Passer par `apiUrl()` / `requestHeaders()` pour
  tout appel, `THEME_HOST` pour les variables CSS ; marquer
  `data-standalone-only` ce qui n'a pas de sens dans Nextcloud. Toute route
  ajoutee a l'API de service doit l'etre dans `SERVICE_PATHS` (server.js) ET
  dans la liste blanche d'`ApiController.php` (ecriture : `SERVICE_WRITE_PATHS`
  + une route dediee de l'app, comme les remarques), sauf une route lue seulement
  par une tache de fond de l'app (ex. `/monitoring/alerts`), a ne jamais
  relayer aux utilisateurs.
- **Rapport quotidien** (app Nextcloud) : il applique les fusions du favori
  de chaque destinataire (preference `favorite_merges`) ; `ReportBuilder::MERGES`
  (regles par defaut),
  `TONES` et `contractLabel()` sont des copies de `BD_FAVORITE`,
  `BD_TONES` (+ couleurs d'impression de style.css) et `contractLabel()`
  d'app.js : modifier les deux ensemble. Ses pieces jointes `pdf()` et
  `csv()` portent `buildPdf()` / `exportBreakdownPdf()` et
  `exportBreakdown()` : un changement de format des exports s'y reporte.
- **Ventilations** : "contrat" = type de paiement (marque + mode de
  lecture, cle `PAYMENT_TYPE`), jamais `merchant_contract`. Les fusions de
  contrats sont un affichage cote client, les sommes restent celles du serveur.
- **Espaces de travail** : filtre de confort (`?wsm=` / `?wst=`) pose
  par-dessus le perimetre, jamais a sa place. Toute nouvelle lecture passe
  par les vues `visible_*` et en herite ; cote front, `api()` l'ajoute seul
  (`noWorkspace` pour lire tout le perimetre, ex. l'editeur d'espaces). Le
  filtre global Commercant / Terminal de la barre du haut s'y ajoute par le
  meme `wsm`/`wst` (`noFilter` pour l'ignorer, ex. `/api/filters`).
- **Front** : toute donnee issue d'une notification passe par `esc()`. CSP
  stricte (`script-src 'self'`) : pas de script en ligne ni de CDN. Les boutons
  de navigation gardent `class="tab"` + `data-tab`, les sections `#section-<nom>`.
  Le tableau des remises a plusieurs gabarits d'entete et de ligne a garder
  alignes (voir plan.md) ; `ui-check.js` le verifie.
- **Couleurs** : accepte/refuse utilisent `--good`/`--critical`, jamais les
  teintes de serie. Garder le tableau jumeau sous chaque graphique.

## Conventions

- Code, commentaires, logs, messages d'erreur et documentation en francais,
  **sans accents** (sauf texte affiche a l'utilisateur quand il en porte deja).
- Les commentaires expliquent le *pourquoi*, souvent en rappelant le defaut
  corrige ("Avant, ... ; desormais ..."). Conserver ces commentaires.
- Logs via `services/logger.js` (JSON une ligne). Ne jamais journaliser un
  corps de notification complet (il peut contenir `apitoken` et des donnees
  porteur) : noms de champs seulement.
- Configuration uniquement par variables d'environnement, documentees dans
  `.env.example` et dans le tableau de `.claude/plan.md`.
- Messages de commit en francais, verbe a la 3e personne du present
  ("Corrige ...", "Rend visible ..."), corps qui explique le probleme et la
  verification effectuee.
