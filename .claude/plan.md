# Backoffice Nepting - etat du projet

Mis a jour le 09/12/2026. Ce fichier remplace le plan d'ameliorations du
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
  services/monitoring.js /health reel, alertes sortantes (webhook)
  services/precise-json.js lecture sans perte des entiers > 2^53
  services/logger.js     logs JSON une ligne sur stdout/stderr
  db/schema.sql          schema (CREATE TABLE IF NOT EXISTS)
  public/                dashboard, page de login, CSS, JS, Chart.js vendorise
  test/                  tests unitaires node:test (hors image, .dockerignore)
scripts/
  unit-test.sh           lance app/test dans l'image (base en memoire)
  test-restore.sh        verifie qu'une sauvegarde est restaurable
  restore-check.js       verifications executees dans le conteneur jetable
  smoke-test.sh          verifie le comportement de l'appli sur une base neuve
  smoke-check.js         verifications executees dans le conteneur jetable
  ui-check.js            execute app.js contre index.html dans un DOM simule
nextcloud/
  nepting/               sources de l'app Nextcloud (PHP, reglages admin)
  src/nextcloud.css      correspondance des jetons de couleur avec Nextcloud
  build.js               assemble l'app : copie app.js, isole style.css sous
                         #nepting-root, genere templates/main.php depuis index.html
  build/                 sortie (non versionnee) + archive nepting-<version>.tar.gz
```

## Ordre des middlewares (server.js)

L'ordre compte : tout ce qui est declare apres `app.use(dashboardAuth)` est
protege par la session. Les deux endpoints d'ingestion sont montes **avant**,
car ils s'authentifient par cle API et non par session.

1. `trust proxy` selon `TRUST_PROXY` (Nginx Proxy Manager devant l'appli)
2. parsers JSON / urlencoded, `x-powered-by` desactive
3. `POST /api/transactions` et `/api/sessions` : `ingestRateLimit` + `apiKeyAuth`
4. routes publiques : `/health` (lit reellement la base : 503 si elle ne
   repond pas, `degraded` en 200 si disque bas ou sauvegarde en defaut ; aucun
   chemin ni detail, la route n'exige pas de session), `/login.html`, `POST /login` (rate limite), `/logout`
5. `app.use('/api', serviceAuth)` : API de service de l'app Nextcloud, n'agit
   que si un `Authorization: Bearer` est present (sinon passe la main)
6. `dashboardAuth` puis `sameOriginOnly`
7. statiques proteges + `dashboardRouter` monte sur `/api`
8. gestionnaire d'erreurs : reponse JSON, jamais une trace Express

## Endpoints

**Ingestion** (cle API : `Authorization: Bearer` ou `x-api-key`)

| Methode | Route | Role |
|---|---|---|
| POST | `/api/transactions` | notification IPN |
| POST | `/api/sessions` | notification ISN |

**Dashboard** (session signee, cookie HttpOnly)

| Methode | Route | Role |
|---|---|---|
| GET | `/api/transactions` | liste filtree + paginee (`status`, `type`, `scheme`, `merchant` = id_merchant exacts separes par des virgules, `terminal`, `dateFrom`/`dateTo`, `search`) |
| GET | `/api/transactions/export` | export CSV (plafonne par `EXPORT_MAX_ROWS`) |
| GET | `/api/transactions/:uuid` | detail, avec `notes` (remarques : `id`, `author`, `created_at` UTC, `body`, `mine`) ; la liste porte `note_count` |
| POST | `/api/transactions/:uuid/notes` | ajoute une remarque (`{body}`, 2000 caracteres max) signee par l'utilisateur authentifie ; aussi dans l'API de service |
| DELETE | `/api/transactions/:uuid/notes/:id` | supprime une remarque, par son auteur seulement (403 sinon) ; aussi dans l'API de service |
| GET | `/api/sessions`, `/api/sessions/:id`, `/api/sessions/:id/transactions` | sessions |
| GET | `/api/stats` | KPI, sparklines 12 j, anomalies, alertes de surveillance (`monitoring`), compteur du journal (`notificationIssues`) |
| GET | `/api/stats/daily`, `/stats/schemes`, `/stats/terminals` | series du dashboard |
| GET | `/api/stats/breakdown?by=terminal\|merchant\|contract&from=AAAAMMJJ[HHMM]&to=AAAAMMJJ[HHMM][&split=contract][&sub=terminal]` | ventilation d'une periode (rubrique Ventilations), bornes incluses au jour ou a la minute ; `sub=terminal` (avec `by=merchant`) : second niveau commercant > TPE, lignes avec `sub_key`/`sub_label`/`sub_detail` |
| GET | `/api/stats/breakdown/transactions?by=...&from=...&to=...[&key=...][&sub=terminal&subkey=...][&contracts=["CB/CONTACT",...]]` | transactions d'une ligne de ventilation (500 plus recentes + sommes de toute la selection ; `&limit=` jusqu'a 10 000 pour les exports) ; aussi dans l'API de service |
| GET, PUT | `/api/contract-merges` | fusions de contrats de la rubrique Ventilations (`{merges:[{name, contracts}]}`), session requise, hors API de service |
| GET, PUT | `/api/favorite-merges` | fusions du favori (`{merges:[{name, schemes, modes}] \| null}`, `{reset:true}` revient au defaut), session requise, hors API de service ; Nextcloud : routes `/favorite-merges` de l'app, par utilisateur |
| GET | `/api/filters` | valeurs disponibles pour les filtres (types, reseaux, commercants avec libelle de Configuration, terminaux avec leur commercant) |
| GET | `/api/notifications` | journal des notifications recues (`?type=`, `?issues=1` : a regarder) |
| GET | `/api/notifications/:id` | detail, corps recu compris (sans `apitoken`) |
| POST | `/api/replay/:id` | **re-ingere localement** une notification du journal |
| GET/POST/DELETE | `/api/merchants`, `/api/merchants/:id` | commercants |
| GET | `/api/merchants/:merchantId/info` | fiche commercant |
| GET | `/api/terminals/:serial` | fiche terminal : identite et commercant, 30 derniers jours, 20 dernieres transactions, 10 dernieres remises avec rapprochement ; aussi dans l'API de service |
| GET, PUT | `/api/view-preferences` | filtre global et espace actif retenus (`{workspace, merchants, terminals}`), session requise, hors API de service (Nextcloud : preferences de l'utilisateur, route `/view-preferences` de l'app) |
| GET/POST | `/api/workspaces` | espaces de travail du dashboard autonome |
| PUT/DELETE | `/api/workspaces/:id` | modification / suppression d'un espace |
| GET | `/api/backups` | liste des sauvegardes (verification) |
| GET | `/api/monitoring` | etat de sante, alertes en cours, reglages, sauvegardes (page Configuration) |
| GET | `/api/monitoring/alerts` | alertes en cours seules (aussi en service Nextcloud, pour `AlertJob`) |

**Service Nextcloud** (`Authorization: Bearer <NEXTCLOUD_API_KEY>`, GET de la
liste blanche `SERVICE_PATHS` de server.js : transactions, export,
sessions, stats, filters, merchants, fiche commercant et fiche terminal ; seules
ecritures : les remarques, liste `SERVICE_WRITE_PATHS`). L'en-tete
`X-Nepting-Merchants` fixe le perimetre de la requete : `*` = tous les
commercants declares, liste separee par des virgules, vide = aucun.
`X-Nepting-User` (uid Nextcloud) sert aux logs et signe les remarques, avec
`X-Nepting-User-Name` (nom affiche, encode `rawurlencode`). Sans uid, une
remarque est refusee (403). Cle invalide : 401 ; methode ou route hors
liste : 403. Le perimetre est applique par `db.withScope()` (tables TEMP
`scope_active` / `scope_merchants` lues par `visible_merchant_keys`), de facon
synchrone : un handler asynchrone sous `withScope` leve une erreur. `/stats`
n'expose ni `monitoring` ni `notificationIssues` a ce client.

**Filtre global Commercant / Terminal.** Dans la barre du haut, visible sur
toutes les pages de suivi (masque sur Journal et Configuration). Avant, il ne
valait que pour la liste des transactions ; desormais il passe par le meme
`wsm` / `wst` que l'espace de travail (`scopeView()` d'app.js), donc tuiles,
Transactions, Remises, Statistiques, Ventilations et exports le suivent sans
code serveur. Avec un espace actif, `scopeView()` en prend l'intersection
(commercant retenu en entier par l'espace -> `wsm`, sinon ses TPE de
l'espace -> `wst` ; des TPE coches -> ces seuls TPE). `/api/filters` est lu
sans le filtre (`noFilter`) pour garder les listes completes. Changer
d'espace vide le filtre. Le filtre et l'espace actif sont enregistres
automatiquement (PUT differe de 600 ms) pour l'utilisateur : `app_settings`
(`view_preferences`) en autonome, preferences Nextcloud sinon. Au
chargement, `restoreScopeFilter()` les reapplique apres `/api/filters`, en
ignorant ce qui est sorti du perimetre ; rien n'est enregistre avant. Le
liste des TPE du filtre est a cocher (plusieurs TPE, comme les
commercants), classee par enseigne (un intitule par enseigne, libelle de
Configuration sinon nom Nepting), l'enseigne terminant aussi la derniere
colonne du tableau Terminaux ; preferences `{workspace, merchants,
terminals}` (l'ancien `terminal` unique reste accepte) ; le bouton
"Fiche" (un seul TPE coche) ouvre la fiche du TPE (aussi depuis le tableau Terminaux et
le detail d'une transaction).

**Espaces de travail.** Selections nommees de commercants et de TPE entre
lesquelles l'utilisateur bascule (liste "Espace de travail" du rail, roue
dentee pour creer / modifier / supprimer). L'espace actif voyage en
parametres de requete sur toutes les lectures : `wsm` (commercants) et `wst`
(numeros de serie), separes par des virgules ; la presence de l'un active le
filtre (`services/workspaces.js`). Une ligne est retenue si son commercant
OU son terminal est dans l'espace (les remises suivent le terminal par son
NLSA, alias `pos_alias`), toujours a l'interieur du perimetre : un espace
ne donne aucun droit. Filtre applique par `db.withScope(keys, fn, view)`
(tables TEMP `view_*` lues par `visible_transactions` / `visible_sessions`),
uniquement sur les GET de `SERVICE_PATHS` (synchrones) ; les autres routes
ignorent `wsm`/`wst`. Stockage : table `workspace_profiles` en autonome
(compte unique), preferences de l'utilisateur dans Nextcloud
(`WorkspaceController`, meme contrat JSON). Le dernier espace choisi est
retenu par navigateur (`localStorage`, cle `nepting.workspace`).

**Ventilations.** Au sens metier : le decoupage par contrat d'une periode,
avec un total. **Contrat = type de paiement**, pas `merchant_contract` (numero
de contrat d'acceptation, qui ne separe pas contact et sans contact) : cle
`MARQUE/MODE` calculee par `PAYMENT_TYPE` dans database.js (`scheme` +
`input_mode` ramene a SANS_CONTACT, CONTACT, PISTE, SAISIE, CHEQUE ; ex.
`CB/SANS_CONTACT`), affichee "CB sans contact" par `contractLabel()`.
**Fusions** : l'utilisateur additionne plusieurs types sous un nom (ex. "CB"
= CB contact + CB sans contact), bouton "Fusionner des contrats" et case
"Appliquer les fusions" (memorisee par navigateur). Purement d'affichage :
`applyMerges()` agrege cote client les lignes deja calculees, dans tous les
modes et l'export ; un type n'appartient qu'a une fusion
(`workspaces.normalizeMerges`). Rangement : `app_settings` cle
`contract_merges` (autonome), preferences Nextcloud (`WorkspaceController`,
routes `/contract-merges`, `data-merges-url`). Rubrique du menu Suivi :
vue a plat "Tous les contrats", ou regroupee par profil, ID commercant
et/ou TPE : boutons cumulables (`bdLevels`), toujours imbriques dans
l'ordre de priorite `BD_ORDER` profil > commercant > TPE quel que soit
l'ordre des clics ; "Tous les contrats" vide la selection. Le rendu est un
arbre (`bdGroups` : `g.children` ou `g.lines`, sous-total par groupe,
`bdWalk` pour l'ecran et les exports), puis le total general. Commercant >
TPE vient du serveur (`sub=terminal`) ; le profil reste une requete par
espace. Fusions appliquees : la ligne "Amex" est teintee en bleu, la ligne
"CB / Visa / Mastercard" en vert (`rowTone`, d'apres le nom de la fusion,
a l'ecran, a l'impression et dans le PDF ; variables `--bd-amex-*` /
`--bd-cb-*`). Periode par defaut : le service 06:30 -> 06:30.
Periodes : aujourd'hui, service (06:30 la veille -> 06:30 le jour meme, en
heure de Paris via `parisYmd()`, envoye a la minute : `from=...0630`,
`to=...0629`, bornes incluses), hier, semaine, 7 j, mois, mois dernier, 30 j,
annee, ou dates libres. **Favori** (bouton "Favori", `BD_FAVORITE` dans
app.js) : par ID commercant, periode service, avec ses propres fusions
(CB / Visa / Mastercard contact + sans contact, Amex contact + sans
contact) definies par regles marque + mode et non par liste de types ; les
fusions de l'utilisateur sont mises de cote tant qu'il est actif, et changer
le regroupement ou la periode le desactive. Depuis l'app 1.4.21, ces regles
se reglent par utilisateur (bouton "Regler le favori" a cote de Favori,
pour tous ses etablissements) : `BD_FAVORITE.merges` n'est plus que la
valeur par defaut (`null` stocke). Rangement : reglage `favorite_merges`
en autonome, preference Nextcloud `favorite_merges` de l'utilisateur
(`WorkspaceController::storedFavoriteMerges`), relue par le rapport
quotidien. Une marque + un mode dans deux regles est refuse. `getBreakdown()` calcule encaissements, remboursements,
net, pourboires acceptes et comptes acceptes / refuses ; `split=contract`
ajoute le contrat a la cle de regroupement (une ligne par couple groupe /
contrat, sous-totaux cote client). Le tout suit l'espace actif. Par profil :
une requete `by=contract` par espace de travail avec ses `wsm`/`wst`,
l'espace actif ignore ; les profils pouvant se recouper, les sous-totaux ne
s'additionnent pas et la part est rapportee au net de tout le perimetre.
Un TPE est nomme "numero de serie (NLPA)" (le modele ne le distingue
pas). Le NLPA n'est dans aucun champ Nepting (`posAlias` est vide sur les
TPE reels) : il est lu sur le ticket commercant, en tete de la ligne
"NLPA REMISE TRANSACTION" (`008 001 000151 C @`, ou `004 000011 C @`
sur un ticket Amex, sans remise), par `ticketNlpa()` a l'ingestion,
colonne `nlpa` ; reprise unique des transactions anterieures au demarrage
(`app_settings.nlpa_backfill_v2`). L'alias, s'il existe, passe
dans le detail. L'editeur d'espaces de travail affiche aussi
"numero de serie (NLPA)" (`nlpa` dans `/api/filters`).
**Clic sur une ligne** (contrat, fusion, sous-total, total) : ses
transactions dans la fenetre modale (`openBreakdownDrill`, descripteurs
`bdDrills` poses au rendu : groupe, types de la ligne ou de la fusion,
periode ; par profil, wsm/wst du profil ; TPE sous commercant,
`sub`/`subkey`), puis le detail d'une
transaction avec "Retour a la liste". La ventilation elle-meme s'exporte en CSV (`exportBreakdown`) et en PDF
(`exportBreakdownPdf` : groupes, fusions, sous-totaux, total, vue en entete).
La liste s'exporte en CSV et en PDF
(`exportDrill`) : selection relue au clic avec `limit=10000`, entete reprenant
la ligne cliquee, la periode et la vue du rendu (mode, favori, espace actif,
fusions, champ `view` du descripteur). Le PDF est construit sans bibliotheque
(`buildPdf` : A4 paysage, Helvetica WinAnsi, entete de tableau repete, total,
pagination) faute de CDN possible sous la CSP. Une transaction sans `date_time` n'entre dans aucune
periode. Export CSV genere dans le navigateur, memes lignes que l'ecran
(`;`, virgule decimale, BOM).

`/api/sessions` et `/api/sessions/:id` renvoient pour chaque remise un
`reconciliation` : `ok`, `ecart`, `absent` (aucune IPN recue) ou `inconnu`
(ISN sans total ni terminal), avec les montants recus et les ecarts.

## Points a connaitre avant de modifier

**Remises (ISN) et transactions (IPN).** La transaction listee par une remise
ne porte pas le meme `uuid` que son IPN : seul `transactionId` (avec la date
locale et le montant) est commun. `ingestTransactionList` fond donc une
transaction inconnue par son uuid dans celle de meme `transactionId`
(`resolveTxUuid`), quel que soit l'ordre d'arrivee, et l'ISN lie ses
transactions a la remise (`transactions.session_id`). Le rapprochement
(Ecart / Sans IPN), la liste des transactions d'une remise et la colonne
Remise passent par ce lien ; a defaut (remise sans liste), par le TPE et la
plage horaire comme avant. `terminalIdentification` (NLSA, ou `"00000000"`
pour Amex) est garde dans `terminal_raw` ; `terminal_identification` prend le
numero de serie retrouve via les transactions liees (`resolveSessionTerminal`).
Les tentatives DCC en erreur listees par une remise Planet Payment arrivent
avec `dateTime = "19700101000000"` : `terminalDateTime` reconstitue alors la
date locale depuis `systemDateTimeIso` (fuseau du conteneur), sans ecraser
la date d'une IPN deja connue ni la comparer pour la fusion (quelques
secondes d'ecart) ; les lignes deja en base au 01/01/1970 sont corrigees au
demarrage (`fixEpochTransactionDates`).
Les remises sont dedoublonnees par l'uuid de l'ISN (`session_uuid`) : l'ancienne
cle UNIQUE(session_number, terminal_identification) ecrasait deux remises
Amex "00000000" de meme numero (table reconstruite une fois au demarrage,
ids conserves, puis `relinkStoredSessions` fond les lignes partielles deja
creees).

- **Le dashboard ne montre que les commercants declares** (page Configuration,
  table `merchants`). Toutes les lectures passent par les vues TEMP
  `visible_transactions` / `visible_sessions` de database.js ; l'ingestion
  ecrit toujours dans les tables et enregistre tous les commercants (refuser
  une notification la perdrait). Declarer un commercant rend visible tout son
  historique, le retirer le masque sans rien supprimer. L'identifiant peut etre
  saisi suivi du numero de serveur (`72166099212525217--135`) : seule la partie
  avant `--` est comparee. Sans aucun commercant declare, le dashboard est vide
  et un bandeau le dit. Une nouvelle requete de lecture doit utiliser ces vues,
  jamais `transactions` / `sessions` directement. Hors perimetre, volontairement :
  le journal des notifications et la surveillance (/health, alertes), qui
  restent globaux.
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
- **Une notification "a regarder"** (journal, compteur du rail) : statut HTTP
  different de 200, ou IPN acquittee sans transaction, reconnue a sa note
  `...total=0` ecrite par `ingestTransaction`. Changer le texte de cette note
  casse le filtre (`NOTIFICATION_ISSUE` dans database.js).
- **Rapprochement des remises** (`reconcileSession`) : totaux ISN compares aux
  transactions du meme terminal sur la meme plage horaire, avec
  `DEBIT_AMOUNT` / `REFUND_AMOUNT`. Une remise sans
  `first/lastTransactionAppliLocalTime` couvre toute sa journee : deux remises
  du meme terminal ce jour-la ressortent alors en ecart. Le badge vit dans la
  cellule Statut pour ne pas ajouter de colonne aux gabarits des remises.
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

**Tests unitaires** : `scripts/unit-test.sh` lance `app/test/*.test.js`
(`node:test`, aucune dependance) dans l'image, base en memoire, `--network none`.
Couvre heure locale, upsert par fusion, identifiants exacts, montants nets,
jokers LIKE, rapprochement, journal, plages d'alerte et envoi du webhook.
`IMAGE=...` cible une image locale (sinon celle du conteneur).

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
precise, sinon la plus recente ; `IMAGE=...` teste une image pas encore
deployee (utile pour une migration de schema). A rejouer apres toute modification de
`services/backup.js` ou du schema.

Le hash du mot de passe vit dans `app_settings` : c'est la table dont l'oubli
rendrait le dashboard inaccessible apres restauration, le script la verifie
explicitement.

## Surveillance et alertes

`services/monitoring.js`, demarre par `monitoring.start()`. Toutes les
`ALERT_CHECK_MINUTES`, il evalue :

| Alerte | Declenchement |
|---|---|
| `database` | la base ne repond pas |
| `apikey` | au moins une notification refusee pour cle API invalide depuis le dernier passage (message : verifier `API_KEY` du `.env` et `NEPTING_API_KEY` de n8n) ; `/health` passe aussi en `degraded` (`checks.ingestion: rejecting`, refus des 10 dernieres minutes) |
| `ingestion` | au moins une autre notification en 5xx (exception) depuis le dernier passage |
| `silence` | aucune notification acceptee depuis `ALERT_SILENCE_HOURS` dans la plage d'activite (compte depuis l'ouverture du jour) |
| `backup` | derniere sauvegarde en echec, vieille de plus de 26 h, ou absente apres 1 h de fonctionnement |
| `disk` | espace libre sous `ALERT_DISK_MIN_FREE_MB` |
| `remise_manquante:<NLSA>` | apres `ALERT_SESSION_HOUR` (9 h), un TPE a des ventes acceptees de la veille ou avant, posterieures a la fin de sa derniere remise et rattachees a aucune (une remise multi-TPE "00000000" couvre chaque TPE par ses transactions listees) ; seuls les TPE ayant deja envoye une remise sont surveilles (`terminalsMissingSession`) |
| `remise_ecart:<id>` | remise recue ces 3 derniers jours en Ecart ou Sans IPN (`recentSessionIssues`) ; un "Sans IPN" n'est signale que si la remise liste ses transactions (IPN reellement absentes) ou si son TPE a des transactions connues |
| `tpe_silence:<serie>` | TPE actif ces 14 jours sans transaction depuis `ALERT_TERMINAL_SILENCE_HOURS` pendant la plage d'activite ; 0 = desactivee |

Les alertes par TPE ou par remise ont une cle par objet et un titre qui le
nomme : un deuxieme TPE en defaut envoie son propre message. Elles se levent
quand la cle disparait de l'evaluation ; une requete en echec garde les
alertes de sa famille en l'etat (`carry`).

Seuls les changements d'etat partent (declenchement, puis retour a la
normale), en POST JSON vers `ALERT_WEBHOOK_URL`. Un envoi en echec est retente
au passage suivant. Les alertes en cours apparaissent aussi dans le bandeau du
dashboard et dans Configuration > Surveillance, webhook ou non. L'etat notifie
vit en memoire : apres un redemarrage, une alerte toujours active est renvoyee
une fois.

**Relais par e-mail (app Nextcloud 1.4.11).** `BackgroundJob/AlertJob` (5 min)
lit `GET /api/monitoring/alerts` (route de service, absente volontairement de
la liste blanche d'`ApiController.php` : jamais relayee aux utilisateurs) et
envoie un e-mail aux administrateurs Nextcloud a chaque declenchement et retour
a la normale (`AlertBuilder`, verifie par `report-check.php`). Etat notifie
dans `alert_state` (config de l'app), garde si l'envoi echoue (nouvel essai).
Deux lectures en echec de suite : alerte `backoffice` (backoffice injoignable
ou cle de service refusee). Desactivable :
`occ config:app:set nepting alert_enabled --value=no`.

Incident du 09/12/2026 : `API_KEY` modifiee dans `.env`, prise en compte au
redemarrage Watchtower de 15:55 ; toutes les notifications refusees (503)
jusqu'au 10/12 19:15, sans alerte recue ni `/health` en defaut. Correction :
`.env` realigne sur `NEPTING_API_KEY` de n8n, rejeu manuel a demander a
Nepting pour la periode.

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
| `ALERT_WEBHOOK_URL` | - | destination des alertes (POST JSON) ; vide = log + dashboard seulement |
| `ALERT_WEBHOOK_TOKEN` | - | envoye en `Authorization: Bearer` |
| `ALERT_CHECK_MINUTES` | 5 | intervalle des verifications |
| `ALERT_SILENCE_HOURS` | 0 | alerte apres N h sans notification acceptee ; 0 = desactivee |
| `ALERT_ACTIVE_HOURS`, `ALERT_ACTIVE_DAYS` | 8-20, 1-6 | plage ou le silence est mesure (0 = dimanche) |
| `ALERT_DISK_MIN_FREE_MB` | 500 | seuil d'espace libre du volume de donnees |
| `ALERT_SESSION_HOUR` | 9 | heure locale a partir de laquelle les ventes de la veille doivent etre remises |
| `ALERT_TERMINAL_SILENCE_HOURS` | 0 | alerte par TPE sans transaction depuis N h (plage d'activite) ; 0 = desactivee |
| `NEXTCLOUD_API_KEY` | - | cle de l'API de service lue par l'app Nextcloud ; vide = API desactivee |

## Deploiement

**Continu (par defaut).** Chaque push sur `main` declenche
`.github/workflows/image.yml` : construction de l'image, `unit-test.sh`,
`smoke-test.sh` et `ui-check.js`, puis publication sur `ghcr.io/infoaicinformatique/nepting` sous
`:latest` et `:sha-<commit>`. Une image qui echoue aux verifications n'est pas
publiee. Sur les pull requests, l'Action construit et verifie sans publier.
Le service `watchtower` du compose (fork maintenu `nickfedor/watchtower`)
interroge ghcr.io toutes les 5 min (`WATCHTOWER_POLL_INTERVAL`) et recree
`nepting` quand `:latest` change. Il ne touche qu'aux conteneurs portant le
label `com.centurylinklabs.watchtower.enable=true`, dans la portee `nepting`
(`WATCHTOWER_SCOPE` + label `com.centurylinklabs.watchtower.scope` sur
`nepting` ET sur le conteneur Watchtower lui-meme). Sans cette portee, une
instance supprime au demarrage toute autre instance de la machine : le
09/12/2026 elle a supprime `teamwork-watchtower` (pile teamwork, portee
`teamwork`, sur le meme hote).

Le paquet est public depuis le 09/12/2026 : aucun identifiant n'est
necessaire pour nepting. Mais `/root/.docker/config.json`, monte dans les deux
Watchtower, doit contenir un jeton ghcr.io valide ou aucun : un jeton perime
fait refuser meme une image publique (403 a la demande de jeton). Les images
teamwork etant privees, il faut un jeton valide.

Mise en place, une seule fois sur le serveur :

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

Logs Docker limites a 5 x 10 Mo par conteneur (`logging` du compose, aucun
`daemon.json` sur le serveur) : un changement de ce bloc ne s'applique qu'a la
recreation du conteneur (`docker compose up -d`), pas via Watchtower.

Verifications apres deploiement : `docker compose ps` doit afficher `healthy`,
les logs doivent contenir `Next backup scheduled`, et `GET /api/backups` doit
repondre 401 sans session / 200 avec.

## App Nextcloud (`nextcloud/`)

App native `nepting` (Nextcloud 28 a 35 ; teste sur 31, API verifiees sur stable35) : le dashboard s'affiche dans
Nextcloud, l'authentification est celle de Nextcloud (LDAP compris) et chaque
utilisateur ne voit que les commercants qui lui sont attribues, directement ou
par l'un de ses groupes (groupes LDAP compris). Les administrateurs Nextcloud
voient tous les commercants declares. Sans commercant attribue, l'entree de
menu n'apparait pas et la page repond 403.

Attribution (Parametres d'administration > Nepting TPE) : groupes par
identifiant (liste proposee), utilisateurs par recherche de nom
(`admin#users`, `IUserManager::searchDisplayName`). Avec LDAP, l'identifiant
Nextcloud d'un utilisateur est un UUID interne (`B853B562-...`) : c'est lui
qui est enregistre, l'ecran affiche le nom (`userNames` renvoye par
`admin#merchants` et `admin#save`).

Le navigateur ne parle jamais au backoffice : `ApiController` relaie les GET
de la liste blanche avec la cle de service et le perimetre calcule par
`AccessService`, ainsi que l'ajout et la suppression de remarques (routes
`api#addNote` / `api#deleteNote`, jeton CSRF exige, auteur = utilisateur
Nextcloud connecte, jamais une valeur du client).

Remarques sur les transactions (app 1.4.19) : table `transaction_notes` du
backoffice, partagee entre Nextcloud et le dashboard autonome (auteur
`nc:<uid>` ou `local:<compte>`). Une remarque n'est lue ou ecrite que sur une
transaction visible dans le perimetre de l'utilisateur. Le texte n'est jamais
journalise. Le detail d'une transaction affiche la section Remarques ; la
liste porte un marqueur dans sa premiere colonne. Le backoffice n'a donc pas besoin d'etre expose a Internet,
seulement joignable depuis le serveur Nextcloud.

Le front est le meme `app.js` : il detecte `#nepting-root[data-mode=nextcloud]`,
prefixe ses appels par `data-api-base`, envoie le `requesttoken` et suit le
theme de Nextcloud. Les elements marques `data-standalone-only` dans
index.html (Administration, theme, deconnexion) sont retires du gabarit par
build.js. Les reglages (adresse, cle, attribution des commercants) sont dans
Parametres d'administration > Nepting TPE.

Construction et installation :

```sh
node nextcloud/build.js        # -> nextcloud/build/nepting-<version>.tar.gz
# sur le serveur Nextcloud
tar xzf nepting-<version>.tar.gz -C /var/www/html/custom_apps/
chown -R www-data:www-data /var/www/html/custom_apps/nepting
sudo -u www-data php occ app:enable nepting
```

Mise a jour d'une version installee : remplacer le dossier
`custom_apps/nepting` puis `sudo -u www-data php occ upgrade` (le numero de
version d'`appinfo/info.xml` doit augmenter quand les routes changent).

### Rapport quotidien par e-mail (app 1.4.0)

Chaque jour a l'heure d'envoi reglee (Europe/Paris, 06:30 par defaut),
chaque utilisateur coche par l'administrateur (Parametres d'administration >
Nepting TPE > Rapport quotidien) recoit la vue "favori" de la Ventilation
sur la derniere tranche horaire terminee, limitee a SES
commercants (`AccessService::merchantsFor`, relu a chaque envoi ; un admin
recoit tout) :

- `BackgroundJob/DailyReportJob` (TimedJob 5 min, `TIME_SENSITIVE`, declare
  dans info.xml) : n'envoie qu'au premier passage a partir de l'heure d'envoi
  (`report_window.send`), une fois
  par jour ; le jour (`report_last_date`) est note avant l'envoi, un envoi
  interrompu n'est pas rejoue (pas de doublon). Depend du cron de Nextcloud
  (AIO : toutes les 5 minutes).
- `Service/DailyReportService` : lit `/api/stats/breakdown?by=merchant&split=contract`
  avec le perimetre du destinataire, envoie par `IMailer` (serveur SMTP des
  Parametres de base de Nextcloud) a l'adresse saisie pour l'utilisateur
  (`report_emails`), a defaut celle du profil. Journaux : compteurs
  et raisons d'omission seulement.
- `Service/ReportBuilder` (PHP pur) : periode = derniere tranche COMPLETE
  (`period($now, $start, $end)`, heure murale, tranche a cheval sur minuit
  si debut >= fin, 24 h si egaux ; fin a `end` - 1 min comme le bouton
  favori), `sendAllowed()` (envoi dans [fin, debut), libre pour 24 h), fusions
  du favori du destinataire (`build($data, $merges)`, defaut `MERGES`) et
  libelles (copies de `BD_FAVORITE` et `contractLabel()` d'app.js : les garder alignes), teintes `TONES` (Amex
  bleu, CB / Visa / Mastercard vert, couleurs d'impression de la
  Ventilation), HTML a styles en ligne et
  version texte, plus deux pieces jointes (app 1.4.10) au meme contenu :
  `pdf()` (portage de `buildPdf()` / `exportBreakdownPdf()` d'app.js : A4
  paysage, Helvetica WinAnsi, commercant en bloc insecable, teintes, pied
  "page x/y") et `csv()` (format d'`exportBreakdown()` : BOM, ";", virgule
  decimale, sous-totaux, total), nommees
  `ventilation-contrats-merchant-<from>-<to>.pdf|csv`. Verifie par `php scripts/report-check.php` (CI).
- Reglages (app 1.4.22) : `report_window` (`start`, `end`,
  `send` en HH:MM, commune a tous les commercants, refusee si l'envoi tombe
  pendant la tranche, cote navigateur et serveur), `report_recipients`
  (uid coches), `report_emails` (uid -> adresse saisie, vide = profil) et
  `report_attachments` (uid -> `{pdf, csv}`, colonnes PDF / Excel du
  tableau ; seuls les choix differents de "les deux" sont stockes).
  Le tableau liste les utilisateurs qui ont acces (membres des groupes des
  regles, utilisateurs des regles, groupe admin) plus les destinataires deja
  enregistres, 500 au plus. Chaque utilisateur qui a acces regle aussi SA
  ligne (abonnement, adresse, pieces jointes) dans Parametres personnels >
  Nepting TPE (app 1.4.23 : `Settings/Personal` + `PersonalSection`,
  `MyReportController` : GET/PUT `/my-report`, POST `/my-report/test`
  limite a un apercu par minute via la preference `report_test_at`), ainsi
  qu'une tranche par commercant et une seule heure d'envoi, apres la fin
  de toutes (app 1.4.24 ; `report_windows`, uid -> {send, base,
  merchants: id -> {start, end}} ; `base` = tranche commune de la 1.4.23,
  relue ; commercant sans tranche = tranche de l'administrateur, qui sert
  de defaut et est verifiee aussi). Liste des commercants : libelles des
  regles d'acces. Envoi : une lecture de `stats/breakdown` par tranche
  distincte, lignes reunies et totaux additionnes, un seul courriel ;
  periode d'ensemble (`ReportBuilder::envelope`) pour l'objet et les
  fichiers, tranche de chaque commercant (`windowLabel`) dans l'entete de
  son bloc (mail, PDF) et sur son sous-total (CSV) quand elles different.
  Fusions : editeur branche sur `/favorite-merges`, defauts fournis par
  `ReportBuilder::MERGES`. La tache envoie a chacun a son heure :
  `report_last_dates` (uid -> jour), le jour commun `report_last_date`
  servant tant que cette cle n'existe pas. Plus d'interrupteur general
  (`report_enabled` n'est plus lu) : chacun gere son abonnement.
  Contenu (app 1.4.26, preference `report_content` : {mode all|select,
  profiles, merchants, byProfile}) : tous ses etablissements, ou une
  selection de profils (espaces de travail, `WorkspaceController::
  storedWorkspaces`) et d'enseignes (etablissements). La selection passe
  par `?wsm=`/`?wst=` (union), par-dessus le perimetre ; byProfile ajoute
  une lecture par profil -> `$report['sections']` (bandeau + total par
  profil dans mail, PDF, texte ; colonne Profil en tete du CSV), le total
  general restant celui de l'union. Profil vide ignore (sans filtre la
  lecture rendrait tout) ; selection vide = pas d'envoi.
  `AccessService::merchantsFor` rend des chaines (1.4.25 : `array_keys`
  convertissait les identifiants numeriques en entiers).
  L'enregistrement de l'administrateur reecrit le tableau des abonnes
  (recharger avant) mais jamais les plans personnels. Avertissement a l'ecran pour un destinataire
  sans adresse ou sans commercant ; bouton
  "M'envoyer un apercu maintenant" (`admin#reportTest`) qui envoie le
  rapport de l'administrateur connecte.

Teste sur Nextcloud 31 (conteneur `nextcloud:31-apache`) : perimetre par
groupe et par utilisateur, refus sans attribution, ecriture refusee (405),
fiche d'un commercant hors perimetre (404), reglages admin, theme sombre.

## Pistes ouvertes (non planifiees)

- **Webhook d'alertes non branche.** `ALERT_WEBHOOK_URL` reste vide : les
  alertes partent par e-mail via l'app Nextcloud (voir Surveillance). Un relais
  n8n (WhatsApp, Teams) reste possible en plus.
- **Alertes de silence desactivees** (`ALERT_SILENCE_HOURS=0`,
  `ALERT_TERMINAL_SILENCE_HOURS=0`) : avec une activite TPE encore
  irreguliere, elles sonneraient en permanence. A activer quand les TPE
  seront en service regulier (par TPE : 3 a 4 h conseillees).
- **Rapprochement remise / transactions (regle depuis le 17/12/2026)** :
  la premiere vraie ISN (remise Amex) a montre que `terminalIdentification`
  vaut `"00000000"` et que la transaction listee porte un autre `uuid` que
  son IPN. Le rapprochement se fait donc par `transactionId` (voir "Points a
  connaitre"). A surveiller : remise CB (NLSA reel ?) et remise dont la
  `transactionList` serait incomplete (le rapprochement ne compte que les
  transactions listees).
- **Couverture de tests partielle.** `app/test` couvre les regles critiques de
  database.js, precise-json.js et monitoring.js ; server.js (auth, sessions,
  rate limit) reste couvert par `smoke-test.sh` seulement.
- **La restauration reelle reste manuelle.** Le script prouve qu'une sauvegarde
  est restaurable, il ne remet pas la production en etat : c'est volontaire, il
  ne doit jamais ecrire sur le volume de production.
- **Sauvegardes sur le meme volume que la base.** Une panne de disque emporte
  les deux ; copie hors serveur ecartee le 04/12/2026.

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

Le projet a depasse ce plan depuis : commercants, rejeu de notifications,
sparklines, purge de retention des logs.

## Historique : ameliorations du 04/12/2026

| Item | Livre sous |
|---|---|
| `/health` reel | `monitoring.healthCheck()` |
| Alertes sortantes | `services/monitoring.js`, `ALERT_*` |
| Page Journal des notifications | onglet Journal, `/api/notifications/:id` |
| Retrait de la table `servers` | `DROP TABLE` au demarrage, panneau remplace par Surveillance |
| Tests unitaires | `app/test`, `scripts/unit-test.sh`, etape CI |
| Rotation des logs Docker | `logging` du compose |
| Rapprochement remise / IPN | `reconcileSession()`, badge Ecart / Sans IPN |
