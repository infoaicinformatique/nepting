# Backoffice Nepting - etat du projet

Mis a jour le 30/08/2026. Ce fichier remplace le plan d'ameliorations du
09/07/2026, dont les 9 items sont livres (recapitulatif en fin de document).

## Architecture

Conteneur unique `nepting` (docker-compose), Node 20 + Express 4 + SQLite
(better-sqlite3, mode WAL). Deux dependances seulement, aucun framework front :
le dashboard est du HTML/CSS/JS servi en statique, Chart.js est vendorise en
local (`public/js/vendor/`) plutot que charge depuis un CDN.

Le volume Docker `nepting_data` monte `/app/data` : base, WAL et sauvegardes y
vivent et survivent a un rebuild de l'image.

```
app/
  server.js              middlewares (auth, rate limit, CSRF d'origine), routage, demarrage
  routes/api.js          handlers d'ingestion + dashboardRouter
  services/database.js   acces SQLite, migrations, statements memoises
  services/backup.js     sauvegarde quotidienne + retention
  services/logger.js     logs JSON une ligne sur stdout/stderr
  db/schema.sql          schema (CREATE TABLE IF NOT EXISTS)
  public/                dashboard, page de login, CSS, JS, Chart.js vendorise
scripts/
  test-restore.sh        verifie qu'une sauvegarde est restaurable
  restore-check.js       verifications executees dans le conteneur jetable
  smoke-test.sh          verifie le comportement de l'appli sur une base neuve
  smoke-check.js         verifications executees dans le conteneur jetable
  ui-check.js            execute app.js contre index.html dans un DOM simule
```

## Ordre des middlewares (server.js)

L'ordre compte : tout ce qui est declare apres `app.use(dashboardAuth)` est
protege par la session. Les deux endpoints d'ingestion sont montes **avant**,
car ils s'authentifient par cle API et non par session.

1. `trust proxy` selon `TRUST_PROXY` (Nginx Proxy Manager devant l'appli)
2. parsers JSON / urlencoded, `x-powered-by` desactive
3. `POST /api/transactions` et `/api/sessions` : `ingestRateLimit` + `apiKeyAuth`
4. routes publiques : `/health`, `/login.html`, `POST /login` (rate limite), `/logout`
5. `dashboardAuth` puis `sameOriginOnly`
6. statiques proteges + `dashboardRouter` monte sur `/api`
7. gestionnaire d'erreurs : reponse JSON, jamais une trace Express

## Endpoints

**Ingestion** (cle API : `Authorization: Bearer` ou `x-api-key`)

| Methode | Route | Role |
|---|---|---|
| POST | `/api/transactions` | notification IPN |
| POST | `/api/sessions` | notification ISN |

**Dashboard** (session signee, cookie HttpOnly)

| Methode | Route | Role |
|---|---|---|
| GET | `/api/transactions` | liste filtree + paginee |
| GET | `/api/transactions/export` | export CSV (plafonne par `EXPORT_MAX_ROWS`) |
| GET | `/api/transactions/:uuid` | detail |
| GET | `/api/sessions`, `/api/sessions/:id`, `/api/sessions/:id/transactions` | sessions |
| GET | `/api/stats` | KPI, sparklines 12 j, anomalies |
| GET | `/api/stats/daily`, `/stats/schemes`, `/stats/terminals` | series du dashboard |
| GET | `/api/filters` | valeurs disponibles pour les filtres |
| GET | `/api/notifications` | journal des notifications recues |
| POST | `/api/replay/:id` | **re-ingere localement** une notification du journal |
| GET/POST/DELETE | `/api/merchants`, `/api/merchants/:id` | commercants |
| GET | `/api/merchants/:merchantId/info` | fiche commercant |
| GET/POST/DELETE | `/api/servers`, `/api/servers/:id` | table `servers` (enregistree, jamais utilisee) |
| GET | `/api/backups` | liste des sauvegardes (verification) |

## Points a connaitre avant de modifier

- **`date_time` est en heure locale du terminal.** Le conteneur doit partager le
  meme fuseau (`TZ`), sinon les stats "aujourd'hui" et le seuil d'inactivite des
  TPE se decalent. `neptingToMillis()` interprete dans le fuseau du serveur.
- **Les montants affiches sont nets.** `amount` est toujours positif : le sens
  vient de `transactionType`. Toute somme passe par `NET_AMOUNT` (ou
  `DEBIT_AMOUNT` / `REFUND_AMOUNT` pour la ventilation des remises) dans
  database.js : remboursements et annulations deduits, autorisations et
  reservations ignorees, type inconnu compte comme un encaissement. Un nouveau
  type Nepting se classe dans les listes `REFUND_TYPES`, `REVERSAL_TYPES` ou
  `NON_FINANCIAL_TYPES`.
- **Le mot de passe fait foi en base, pas dans `.env`.** `AUTH_PASS` ne sert
  qu'a l'amorcage au premier demarrage ; ensuite le hash stocke gagne, et un
  changement de mot de passe invalide toutes les sessions en cours
  (`password_changed_at`).
- **La base est en WAL.** Une copie du seul fichier `.sqlite` est quasi vide :
  les donnees sont dans le `-wal`. Toute sauvegarde doit passer par l'API
  `sqlite3_backup` (`db.backupTo()`), jamais par un `cp`.
- **Les statements sont memoises par texte SQL** (`q()` dans database.js) :
  construire du SQL dynamique avec des valeurs interpolees ferait exploser le
  cache, il faut garder les parametres lies.
- **Tout ce qui vient d'une notification est echappe cote client** (`esc()`) :
  uuid, numero de serie et identifiant commercant sont des donnees externes.
- **Le rail de navigation garde `class="tab"` et `data-tab`.** Ce sont les
  seuls selecteurs que connaissent `initTabs()` et `startRefresh()` : renommer
  ces classes casse la navigation et l'auto-rafraichissement sans erreur
  visible. Les sections restent `#section-<nom>`.
- **La palette de series est validee** (bande de clarte, plancher de chroma,
  separation daltonisme, contraste) pour les deux themes. En theme clair trois
  series passent sous 3:1 : le secours obligatoire est le jumeau tabulaire sous
  chaque graphique, il ne doit pas disparaitre.
- **Le tableau des remises a quatre gabarits a garder en phase** : l'entete
  statique de `index.html`, celui que reconstruit `renderSessionThead()`, et les
  trois gabarits de ligne (ventilee, repli sans ventilation, normale), plus le
  `colspan` de l'etat vide. Ajouter une colonne sans toucher aux quatre decale
  silencieusement le tableau ; `scripts/ui-check.js` compare le nombre de `th`
  au nombre de cellules dans les deux modes.
- **Une ligne cliquable doit le dire** : chevron `td.row-open` en fin de ligne
  et attribut `title`. C'est le seul chemin vers les transactions d'une remise.
- **Accepte / refuse est un etat, pas une identite** : ces deux couleurs
  viennent des statuts reserves (`--good`, `--critical`), jamais des teintes de
  serie, qui sont reservees aux reseaux et aux terminaux.

## Sauvegarde de la base

`services/backup.js`, demarre par `backup.start()` :

- sauvegarde a chaud via `sqlite3_backup`, ecriture sous `.tmp` puis `rename`
  (un backup interrompu ne laisse jamais de fichier tronque qui passerait pour
  valide) ;
- destination `/app/data/backups`, nommage `nepting-AAAAMMJJ-HHMMSS.sqlite` ;
- declenchement quotidien a `BACKUP_HOUR`, replanifie a chaque execution par
  `setTimeout` plutot qu'un `setInterval` de 24 h : l'heure reste juste au
  passage heure d'ete/hiver ;
- rattrapage au demarrage si aucune sauvegarde du jour (idempotent, une par
  jour maximum) ;
- retention `BACKUP_RETENTION_DAYS`, **la plus recente est toujours conservee**
  meme si tout est perime.

Restauration : arreter le conteneur, remplacer `/app/data/nepting.sqlite` par
la sauvegarde, supprimer les fichiers `-wal` et `-shm` residuels, redemarrer.

**Verifier le comportement de l'application** : `scripts/smoke-test.sh` demarre
l'image sur une base neuve dans un conteneur jetable et verifie les regles qui
ne se lisent pas dans le code (transports de la cle API, plafond de pagination,
jokers LIKE, doublons de commercant, planification de la sauvegarde, repli du
WAL a l'arret). Necessite un `docker compose build` prealable pour tester les
modifications locales.

**Verifier l'interface** : `scripts/ui-check.js` execute reellement `app.js`
contre `public/index.html` dans un DOM simule, avec `fetch` et Chart.js
bouchonnes. Il attrape ce que la lecture du code ne montre pas : un identifiant
disparu du HTML, un gabarit qui ne produit plus la classe attendue, une erreur
au premier rendu, une configuration Chart.js incoherente avec le conteneur a
hauteur fixe. jsdom n'est pas une dependance du projet (l'application n'en a que
deux), il s'installe a cote :

```sh
npm install jsdom@24 --prefix /tmp/nepting-ui-check     # jsdom 30+ exige Node 22
NODE_PATH=/tmp/nepting-ui-check/node_modules node scripts/ui-check.js
```

A rejouer apres toute modification de `public/index.html`, `public/js/app.js`
ou de la structure de `public/css/style.css`.

**Verifier une sauvegarde** : `scripts/test-restore.sh` la remonte dans un
conteneur jetable (`--rm --network none`, volume monte en lecture seule),
demarre l'application dessus et compare les volumetries a la production. La
production n'est jamais modifiee. `BACKUP_FILE=...` cible une sauvegarde
precise, sinon la plus recente. A rejouer apres toute modification de
`services/backup.js` ou du schema.

Le hash du mot de passe vit dans `app_settings` : c'est la table dont l'oubli
rendrait le dashboard inaccessible apres restauration, le script la verifie
explicitement.

## Variables d'environnement

`.env` n'est pas versionne (`.gitignore`) ; `.env.example` a la racine sert de
modele et doit rester synchronise avec ce tableau.

| Variable | Defaut | Role |
|---|---|---|
| `PORT`, `NODE_ENV`, `LOG_LEVEL` | 3000, -, info | service et verbosite des logs |
| `DB_PATH` | `app/data/nepting.sqlite` | emplacement de la base |
| `TZ` | Europe/Paris | doit correspondre a l'heure locale des TPE |
| `API_KEY` | - | authentification des POST d'ingestion |
| `AUTH_USER`, `AUTH_PASS` | - | amorcage du compte dashboard uniquement |
| `SESSION_SECRET` | - | signature des jetons de session |
| `SESSION_MAX_AGE_HOURS` | 24 | duree de validite d'une session |
| `MIN_PASSWORD_LENGTH` | 8 | longueur exigee au changement de mot de passe |
| `TRUST_PROXY` | - | proxys de confiance, determine l'IP client reelle |
| `COOKIE_SECURE` | - | force le drapeau Secure si le proxy ne passe pas `X-Forwarded-Proto` |
| `RATE_LIMIT_MAX` | 120 | notifications par minute et par IP |
| `LOGIN_RATE_LIMIT_MAX` | 10 | tentatives de connexion par 15 min et par IP |
| `EXPORT_MAX_ROWS` | 50000 | plafond de lignes d'un export CSV |
| `MAX_PAGE_SIZE` | 500 | plafond de `?limit=` sur les listes paginees |
| `LOG_RETENTION_DAYS` | 90 | purge de `notification_log` |
| `REFUSAL_RATE_THRESHOLD` | 30 | seuil d'alerte taux de refus (%) |
| `TERMINAL_INACTIVE_HOURS` | 4 | seuil d'alerte terminal silencieux |
| `BACKUP_HOUR` | 2 | heure locale de la sauvegarde quotidienne |
| `BACKUP_RETENTION_DAYS` | 7 | retention des sauvegardes |

## Deploiement

**Continu (par defaut).** Chaque push sur `main` declenche
`.github/workflows/image.yml` : construction de l'image, `smoke-test.sh` et
`ui-check.js`, puis publication sur `ghcr.io/infoaicinformatique/nepting` sous
`:latest` et `:sha-<commit>`. Une image qui echoue aux verifications n'est pas
publiee. Sur les pull requests, l'Action construit et verifie sans publier.
Le service `watchtower` du compose (fork maintenu `nickfedor/watchtower`)
interroge ghcr.io toutes les 5 min (`WATCHTOWER_POLL_INTERVAL`) et recree
`nepting` quand `:latest` change. Il ne touche qu'aux conteneurs portant le
label `com.centurylinklabs.watchtower.enable=true`.

Mise en place, une seule fois sur le serveur (le paquet est prive) :

```sh
# Jeton GitHub classique avec le seul droit read:packages
echo "$GHCR_TOKEN" | docker login ghcr.io -u infoaicinformatique --password-stdin
docker compose pull && docker compose up -d
```

`docker login` sous un autre utilisateur que root : renseigner
`DOCKER_CONFIG_FILE` (chemin de son `~/.docker/config.json`) dans `.env`.

Revenir a une version precise : remplacer `:latest` par `:sha-<commit>` dans
le `image:` du compose puis `docker compose up -d` ; Watchtower laisse ce
conteneur sur cette version tant que l'etiquette ne bouge pas.

**Manuel (depannage, ou sans GitHub).**

```sh
docker compose build      # sans coupure, image locale sous le meme nom
docker compose up -d      # recree le conteneur, quelques secondes d'arret
docker compose logs -f nepting
```

Une image construite localement est remplacee au prochain passage de
Watchtower si `:latest` differe sur ghcr.io.

Verifications apres deploiement : `docker compose ps` doit afficher `healthy`,
les logs doivent contenir `Next backup scheduled`, et `GET /api/backups` doit
repondre 401 sans session / 200 avec.

## Pistes ouvertes (non planifiees)

- **Aucun test unitaire.** Pas de framework de test dans `package.json` : la
  couverture passe entierement par deux scripts de bout en bout
  (`scripts/test-restore.sh` pour la restauration, `scripts/smoke-test.sh` pour
  le comportement de l'API sur une base neuve). Les fonctions pures
  (`neptingToMillis`, `localDayPrefix`, parsing des filtres) restent les
  premieres candidates a de vrais tests unitaires.
- **La restauration reelle reste manuelle.** Le script prouve qu'une sauvegarde
  est restaurable, il ne remet pas la production en etat : c'est volontaire, il
  ne doit jamais ecrire sur le volume de production.
- **Pas de rotation ni d'archivage des logs applicatifs.** Les logs partent sur
  stdout et dependent entierement du driver de log Docker ; seul le contenu de
  `notification_log` est purge (`LOG_RETENTION_DAYS`).
- **La table `servers` ne sert a rien.** Elle a son CRUD, sa validation d'URL et
  son formulaire dans la page Configuration, mais aucun chemin de code ne la
  lit : `POST /api/replay/:id` ré-ingere la notification **dans la base locale**,
  il n'envoie rien vers l'exterieur. A trancher : implementer le renvoi HTTP
  sortant, ou retirer la table et son interface.
- **`/api/notifications`, `/api/replay/:id` et `/api/backups` n'ont pas
  d'interface.** Ils existent cote serveur et ne sont atteignables qu'au curl :
  le journal des notifications, en particulier, est le seul endroit ou retrouver
  une notification acquittee sans transaction exploitable.

Ecart assume, sans suite prevue : les toasts de refus du plan initial n'ont
jamais ete faits, l'intention est couverte par la barre d'anomalies et la tuile
KPI en alerte.

## Historique : plan du 09/07/2026 (livre)

| # | Item | Livre sous |
|---|---|---|
| 1 | Purge des transactions de test | - |
| 2 | Authentification du dashboard | sessions signees, `login.html`, mot de passe en base |
| 3 | Cle API pour l'ingestion | `apiKeyAuth` + rate limiting |
| 4 | Graphique journalier | Chart.js vendorise |
| 5 | Export CSV | `GET /api/transactions/export` |
| 6 | Signalement des refus | barre d'anomalies + tuile KPI (pas de toasts) |
| 7 | Theme clair / sombre | CSS variables + localStorage |
| 8 | Alertes anomalies | integrees a `GET /api/stats` |
| 9 | Sauvegarde SQLite | `services/backup.js` (30/08/2026) |

Le projet a depasse ce plan depuis : commercants, serveurs de replay, rejeu de
notifications, sparklines, purge de retention des logs.
