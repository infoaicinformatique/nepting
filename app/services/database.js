const Database = require('better-sqlite3');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'nepting.sqlite');

// Ensure data directory exists
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Initialize schema
const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
db.exec(schema);

// --- Migrations (bases creees avant l'ajout d'une colonne) ---

function addColumnIfMissing(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.some(c => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  logger.info('Schema migrated', { table, column });
  return true;
}

addColumnIfMissing('transactions', 'application_name', 'TEXT');
addColumnIfMissing('transactions', 'nlpa', 'TEXT');
addColumnIfMissing('transactions', 'session_id', 'INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS idx_transactions_session ON transactions(session_id)');
// Rapprochement IPN <-> ISN par transactionId (voir resolveTxUuid).
db.exec('CREATE INDEX IF NOT EXISTS idx_transactions_txid ON transactions(transaction_id)');

// Cle de deduplication des remises. Avant : UNIQUE(session_number,
// terminal_identification). Or l'ISN Amex transmet terminalIdentification =
// "00000000" : deux TPE, ou deux applications d'un meme TPE, de meme numero
// de remise s'ecrasaient. Desormais la cle est l'uuid de la notification ISN
// (session_uuid), stable d'un renvoi a l'autre. SQLite ne sait pas retirer
// une contrainte : la table est reconstruite une fois, ids conserves.
function migrateSessionsKey() {
  const cols = db.prepare('PRAGMA table_info(sessions)').all().map(c => c.name);
  if (cols.includes('session_uuid')) return;
  const def = schema.match(/CREATE TABLE IF NOT EXISTS sessions \([\s\S]*?\n\);/);
  if (!def) throw new Error('Definition de la table sessions introuvable dans schema.sql');
  const list = cols.join(', ');
  db.transaction(() => {
    db.exec(def[0].replace('CREATE TABLE IF NOT EXISTS sessions', 'CREATE TABLE sessions_new'));
    db.exec(`INSERT INTO sessions_new (${list}, terminal_raw) SELECT ${list}, terminal_identification FROM sessions`);
    // uuid relu dans le corps conserve ; en cas de doublon, la plus ancienne
    // ligne garde la cle (les autres restent sans, donc sans conflit).
    db.exec(`UPDATE sessions_new SET session_uuid = (
        CASE WHEN json_valid(raw_data) THEN json_extract(raw_data, '$.uuid') END)
      WHERE id IN (
        SELECT MIN(id) FROM sessions_new
        WHERE (CASE WHEN json_valid(raw_data) THEN json_extract(raw_data, '$.uuid') END) IS NOT NULL
        GROUP BY (CASE WHEN json_valid(raw_data) THEN json_extract(raw_data, '$.uuid') END))`);
    db.exec('DROP TABLE sessions');
    db.exec('ALTER TABLE sessions_new RENAME TO sessions');
  })();
  db.exec(schema); // index de la table reconstruite
  logger.info('Schema migrated', { table: 'sessions', key: 'session_uuid' });
}
migrateSessionsKey();

// Index unique ajoute apres coup : le meme identifiant commercant pouvait etre
// enregistre plusieurs fois. Sur une base existante contenant deja des
// doublons, la creation echoue ; on ne supprime aucune ligne (elles
// appartiennent a l'utilisateur), le garde-fou d'addMerchant empeche alors les
// nouveaux doublons.
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_merchants_merchant_id ON merchants(merchant_id)');
} catch (err) {
  logger.warn('Index unique sur merchants.merchant_id impossible : doublons deja presents', {
    error: err.message
  });
}

// La table servers avait son CRUD et son formulaire, mais aucun code ne la
// lisait : /api/replay re-ingere localement, il n'a jamais rien envoye vers ces
// URL. Elle laissait croire a un renvoi sortant inexistant ; elle est retiree
// (vide en production au 04/12/2026).
db.exec('DROP TABLE IF EXISTS servers');

// Transactions deja enregistrees au 01/01/1970 (dateTime a l'epoque, voir
// terminalDateTime) : leur date est reconstituee une fois depuis
// systemDateTimeIso. Idempotent : une ligne corrigee ne ressort plus.
function fixEpochTransactionDates() {
  const rows = db.prepare(`SELECT id, system_date_time_iso FROM transactions
    WHERE date_time LIKE '1970%' AND system_date_time_iso IS NOT NULL`).all();
  if (rows.length === 0) return;
  const update = db.prepare('UPDATE transactions SET date_time = ? WHERE id = ?');
  let fixed = 0;
  db.transaction(() => {
    for (const r of rows) {
      const dt = isoToNeptingLocal(r.system_date_time_iso);
      if (dt) { update.run(dt, r.id); fixed++; }
    }
  })();
  logger.info('Dates 1970 reconstituees', { fixed });
}
fixEpochTransactionDates();

// --- Perimetre visible : commercants declares dans Configuration ---
// Avant, le dashboard montrait toutes les transactions recues, quel que soit
// le commercant : un TPE raccorde par erreur au webhook, ou un commercant de
// test, apparaissait au milieu des chiffres du client. Desormais seules les
// transactions et remises dont l'idMerchant figure dans la table merchants
// sont lues par le dashboard. L'ingestion, elle, enregistre toujours tout :
// refuser une notification la ferait perdre (voir CLAUDE.md, codes de
// retour), et declarer le commercant apres coup rend visible son historique.
//
// L'identifiant est saisi tel que le portail Nepting l'affiche, parfois
// suivi du numero de serveur ("72166099212525217--135") : seule la partie
// avant "--" est comparee a l'idMerchant des notifications.
//
// Vues TEMP : propres a la connexion, elles ne sont pas ecrites dans le
// fichier et n'apparaissent donc ni dans les sauvegardes ni dans un schema
// restaure. Toute requete de lecture du dashboard passe par elles ; les
// requetes d'ingestion restent sur les tables.
const MERCHANT_KEY_SQL = `trim(CASE WHEN instr(merchant_id, '--') > 0
    THEN substr(merchant_id, 1, instr(merchant_id, '--') - 1) ELSE merchant_id END)`;

function merchantKey(merchantId) {
  if (merchantId === null || merchantId === undefined) return null;
  return String(merchantId).split('--')[0].trim();
}

// Perimetre de la requete en cours (app Nextcloud) : un utilisateur Nextcloud
// ne voit que les commercants que l'administrateur lui a attribues. Quand
// scope_active contient une ligne, les vues ne gardent en plus que les
// identifiants de scope_merchants. Tables TEMP : propres a la connexion,
// remplies et videes par withScope() autour d'un traitement synchrone.
const SCOPE_FILTER = `(NOT EXISTS (SELECT 1 FROM temp.scope_active)
      OR %COL% IN (SELECT merchant_key FROM temp.scope_merchants))`;

// Espace de travail (profil choisi par l'utilisateur) : un filtre de confort
// qui se pose PAR-DESSUS le perimetre. Une ligne est retenue si son
// commercant est dans le profil OU si son terminal l'est ; elle doit en plus
// appartenir au perimetre (visible_merchant_keys), qui reste seul garant des
// droits. view_terminals contient les numeros de serie choisis et leurs
// alias (NLSA) : l'ISN designe le terminal par terminalIdentification.
const VIEW_FILTER = `(NOT EXISTS (SELECT 1 FROM temp.view_active)
      OR %MERCHANT% IN (SELECT merchant_key FROM temp.view_merchants)
      OR %TERMINAL% IN (SELECT term_id FROM temp.view_terminals))`;

db.exec(`
  CREATE TEMP TABLE IF NOT EXISTS scope_active (on_ INTEGER);
  CREATE TEMP TABLE IF NOT EXISTS scope_merchants (merchant_key TEXT PRIMARY KEY);
  CREATE TEMP TABLE IF NOT EXISTS view_active (on_ INTEGER);
  CREATE TEMP TABLE IF NOT EXISTS view_merchants (merchant_key TEXT PRIMARY KEY);
  CREATE TEMP TABLE IF NOT EXISTS view_terminals (term_id TEXT PRIMARY KEY);
  CREATE TEMP VIEW IF NOT EXISTS visible_merchant_keys AS
    SELECT ${MERCHANT_KEY_SQL} AS merchant_key, id AS merchant_row FROM merchants
    WHERE ${SCOPE_FILTER.replace('%COL%', MERCHANT_KEY_SQL)};
  CREATE TEMP VIEW IF NOT EXISTS visible_transactions AS
    SELECT * FROM transactions
    WHERE id_merchant IN (SELECT merchant_key FROM visible_merchant_keys)
      AND ${VIEW_FILTER.replace('%MERCHANT%', 'id_merchant').replace('%TERMINAL%', 'serial_number')};
  CREATE TEMP VIEW IF NOT EXISTS visible_sessions AS
    SELECT * FROM sessions
    WHERE CAST(id_merchant AS TEXT) IN (SELECT merchant_key FROM visible_merchant_keys)
      AND ${VIEW_FILTER.replace('%MERCHANT%', 'CAST(id_merchant AS TEXT)').replace('%TERMINAL%', 'terminal_identification')};
`);

const clearScopeStmts = [
  'scope_active', 'scope_merchants', 'view_active', 'view_merchants', 'view_terminals'
].map(t => db.prepare(`DELETE FROM temp.${t}`));
const activateScopeStmt = db.prepare('INSERT INTO temp.scope_active (on_) VALUES (1)');
const addScopeStmt = db.prepare('INSERT OR IGNORE INTO temp.scope_merchants (merchant_key) VALUES (?)');
const activateViewStmt = db.prepare('INSERT INTO temp.view_active (on_) VALUES (1)');
const addViewMerchantStmt = db.prepare('INSERT OR IGNORE INTO temp.view_merchants (merchant_key) VALUES (?)');
const addViewTerminalStmt = db.prepare('INSERT OR IGNORE INTO temp.view_terminals (term_id) VALUES (?)');
const terminalAliasesStmt = db.prepare(
  'SELECT DISTINCT pos_alias FROM transactions WHERE serial_number = ? AND pos_alias IS NOT NULL');

// Execute fn avec le perimetre restreint aux identifiants `keys` (null =
// tous les commercants declares) et, si `view` est fourni, filtre par
// l'espace de travail { merchants: [...], terminals: [...] }. fn DOIT etre
// synchrone : perimetre et espace sont un etat de la connexion, une attente
// laisserait une autre requete les lire. better-sqlite3 et tous les
// gestionnaires de lecture de l'API sont synchrones.
function withScope(keys, fn, view) {
  const hasScope = keys !== null && keys !== undefined;
  if (!hasScope && !view) return fn();
  clearScopeStmts.forEach(st => st.run());
  if (hasScope) {
    activateScopeStmt.run();
    for (const k of keys) {
      const key = merchantKey(k);
      if (key) addScopeStmt.run(key);
    }
  }
  if (view) {
    activateViewStmt.run();
    for (const m of view.merchants || []) {
      const key = merchantKey(m);
      if (key) addViewMerchantStmt.run(key);
    }
    for (const t of view.terminals || []) {
      addViewTerminalStmt.run(t);
      for (const row of terminalAliasesStmt.all(t)) addViewTerminalStmt.run(row.pos_alias);
    }
  }
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      throw new Error('withScope : traitement asynchrone interdit');
    }
    return result;
  } finally {
    clearScopeStmts.forEach(st => st.run());
  }
}

logger.info('Database initialized', { path: DB_PATH });

// --- Cache de statements prepares ---
// better-sqlite3 recompile le SQL a chaque prepare(). Les requetes construites
// dynamiquement (filtres, tri) sont donc memoisees par texte SQL.

const stmtCache = new Map();

function q(sql) {
  let stmt = stmtCache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    stmtCache.set(sql, stmt);
  }
  return stmt;
}

// --- Definition des colonnes ingerees ---

const TRANSACTION_COLUMNS = [
  'uuid', 'transaction_id', 'id_generic_transaction',
  'amount', 'tips_amount', 'donation_amount',
  'currency', 'currency_code',
  'transaction_type', 'transaction_status', 'transaction_detailed_status',
  'input_mode', 'mean_of_payment', 'mean_of_payment_expiration_date',
  'bin8', 'scheme', 'id_brand', 'aid',
  'authorisation_number', 'authorisation_response_code', 'authorisation_response_details',
  'merchant', 'merchant_identifier', 'id_merchant', 'merchant_contract', 'merchant_transaction_identifier',
  'card_acceptor_identification_code',
  'serial_number', 'model', 'pos_alias', 'nlpa', 'terminal_manufacturer_id', 'application_name', 'cashier_id',
  'date_time', 'date_time_gmt', 'system_date_time_iso',
  'brand_label', 'store_label', 'store_id',
  'customer_ticket', 'merchant_ticket',
  'offline', 'mobile_device', 'test_transaction',
  'private_data', 'bank_code', 'issuer_country_code',
  'unique_transaction_identifier', 'original_unique_transaction_identifier',
  'raw_data'
];

const SESSION_COLUMNS = [
  'session_number', 'sequence_number', 'terminal_identification',
  'session_date_time', 'session_system_gmt_time_ms',
  'first_transaction_time', 'last_transaction_time',
  'merchant_name', 'merchant_label', 'merchant_contract', 'merchant_category_code', 'id_merchant',
  'brand_name', 'brand_label',
  'currency', 'currency_code',
  'nb_debit', 'nb_refund', 'nb_debit_abandonned', 'nb_reversal_debit', 'nb_reversal_refund', 'nb_trs',
  'total_amount_debit', 'total_amount_refund', 'total_amount_reversal_debit', 'total_amount_reversal_refund',
  'status', 'full_receipt', 'raw_data',
  'session_uuid', 'terminal_raw'
];

// --- Prepared statements ---

// L'ISN transmet des transactions PARTIELLES (transactionList[] ne porte que 8
// champs, sans terminal ni reseau). Un INSERT OR IGNORE laisserait ces lignes
// tronquees masquer definitivement l'IPN complet arrivant ensuite. On fusionne
// donc : toute valeur non nulle ecrase l'ancienne, une valeur absente (NULL)
// ne detruit jamais une donnee deja connue. C'est aussi ce qui rend le rejeu
// (/api/replay) reellement utile.
function buildTransactionUpsert() {
  const cols = TRANSACTION_COLUMNS.join(', ');
  const values = TRANSACTION_COLUMNS.map(c => '@' + c).join(', ');
  const updates = TRANSACTION_COLUMNS
    .filter(c => c !== 'uuid' && c !== 'raw_data')
    .map(c => `${c} = COALESCE(excluded.${c}, ${c})`);
  // On conserve la charge utile la plus complete plutot que la plus recente.
  updates.push(`raw_data = CASE
      WHEN excluded.raw_data IS NOT NULL
       AND length(excluded.raw_data) > length(COALESCE(raw_data, '')) THEN excluded.raw_data
      ELSE raw_data END`);
  return db.prepare(
    `INSERT INTO transactions (${cols}) VALUES (${values})
     ON CONFLICT(uuid) DO UPDATE SET ${updates.join(', ')}`
  );
}

// terminal_identification n'est jamais reecrit par un renvoi : il peut porter
// le numero de serie retrouve (resolveSessionTerminal) au lieu du NLSA recu.
function sessionUpdates(source) {
  return SESSION_COLUMNS
    .filter(c => c !== 'session_uuid' && c !== 'terminal_identification')
    .map(c => `${c} = COALESCE(${source}${c}, ${c})`);
}

function buildSessionUpsert() {
  const cols = SESSION_COLUMNS.join(', ');
  const values = SESSION_COLUMNS.map(c => '@' + c).join(', ');
  return db.prepare(
    `INSERT INTO sessions (${cols}) VALUES (${values})
     ON CONFLICT(session_uuid) DO UPDATE SET ${sessionUpdates('excluded.').join(', ')}`
  );
}

const upsertTransaction = buildTransactionUpsert();
const upsertSession = buildSessionUpsert();
const insertSessionPlain = db.prepare(
  `INSERT INTO sessions (${SESSION_COLUMNS.join(', ')})
   VALUES (${SESSION_COLUMNS.map(c => '@' + c).join(', ')})`
);
const selectSessionByUuid = db.prepare('SELECT id FROM sessions WHERE session_uuid = ?');
// ISN sans uuid (ancien format) : on retombe sur l'ancienne cle, completee du
// commercant pour ne pas confondre deux TPE "00000000".
const selectSessionLegacy = db.prepare(`SELECT id FROM sessions
  WHERE session_uuid IS NULL AND session_number IS @session_number
    AND terminal_raw IS @terminal_raw AND id_merchant IS @id_merchant
  ORDER BY id LIMIT 1`);
const updateSessionById = db.prepare(
  `UPDATE sessions SET ${sessionUpdates('@').join(', ')} WHERE id = @id`
);

// --- Rapprochement IPN <-> ISN ---
// La transaction listee par une remise ne porte pas le meme uuid que son IPN
// (constate le 17/12/2026 sur une remise Amex) : seul transactionId est
// commun. Avant, la remise creait donc une seconde ligne, partielle et sans
// TPE, et le rapprochement par terminal ("00000000") echouait : "Sans IPN".
// Desormais une transaction inconnue par son uuid fusionne dans celle de meme
// transactionId (et meme date locale et montant), quel que soit l'ordre
// d'arrivee. L'une des deux doit etre la ligne partielle de la remise (sans
// TPE) : deux IPN completes ne sont jamais fondues l'une dans l'autre.
const selectTxByUuid = db.prepare('SELECT session_id, serial_number, id_merchant FROM transactions WHERE uuid = ?');
const selectTxTwin = db.prepare(`SELECT uuid FROM transactions
  WHERE transaction_id = @tid AND uuid <> @uuid
    AND (@dt IS NULL OR date_time IS NULL OR date_time = @dt)
    AND (@amount IS NULL OR amount IS NULL OR amount = @amount)
    AND (@serial IS NULL OR serial_number IS NULL)
  ORDER BY (serial_number IS NULL), id LIMIT 1`);
const linkTxToSession = db.prepare('UPDATE transactions SET session_id = ? WHERE uuid = ?');
const sessionSerials = db.prepare(`SELECT DISTINCT serial_number FROM transactions
  WHERE session_id = ? AND serial_number IS NOT NULL LIMIT 2`);
const setSessionTerminal = db.prepare(
  'UPDATE sessions SET terminal_identification = ? WHERE id = ? AND terminal_identification IS NOT ?'
);

// dateKnown = false : date reconstituee depuis systemDateTimeIso, elle peut
// differer de quelques secondes de celle du terminal ; on ne la compare pas.
function resolveTxUuid(mapped, dateKnown = true) {
  if (!mapped.transaction_id || selectTxByUuid.get(mapped.uuid)) return mapped.uuid;
  const twin = selectTxTwin.get({ tid: mapped.transaction_id, uuid: mapped.uuid, dt: dateKnown ? mapped.date_time : null, amount: mapped.amount, serial: mapped.serial_number });
  return twin ? twin.uuid : mapped.uuid;
}

// Le TPE d'une remise se lit dans ses transactions (numero de serie de
// l'IPN), pas dans terminalIdentification (NLSA, ou zeros pour Amex). Avec un
// seul TPE parmi les transactions listees, terminal_identification prend ce
// numero de serie : filtres, fiche TPE et alertes le comparent a serial_number.
function resolveSessionTerminal(sessionId) {
  const serials = sessionSerials.all(sessionId);
  if (serials.length === 1) setSessionTerminal.run(serials[0].serial_number, sessionId, serials[0].serial_number);
}

const insertNotificationLog = db.prepare(`
  INSERT INTO notification_log (notification_type, raw_body, source_ip, http_status, processing_notes)
  VALUES (@notification_type, @raw_body, @source_ip, @http_status, @processing_notes)
`);

// --- Helpers de mapping ---

// Une valeur absente doit rester NULL : c'est ce qui permet a l'upsert de
// distinguer "non communique" de "remis a zero". Un `|| 0` ici effacerait le
// montant d'un pourboire des qu'une notification partielle arriverait.
function num(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v) {
  if (v === undefined || v === null || v === '') return null;
  return String(v);
}

// Identifiant Nepting au-dela de 2^53 : num() l'arrondissait. Il arrive en
// String depuis preciseJsonBody (server.js) et se lie en BigInt, que SQLite
// stocke en entier 64 bits exact. A la lecture, better-sqlite3 le rendrait en
// Number arrondi : les requetes qui renvoient ces colonnes ajoutent
// TX_EXACT_IDS ou SESSION_EXACT_IDS apres le `*` (la derniere colonne du
// meme nom l'emporte) pour les servir en texte.
const TX_EXACT_IDS = 'CAST(t.transaction_id AS TEXT) AS transaction_id';
const SESSION_EXACT_IDS = 'CAST(s.id_merchant AS TEXT) AS id_merchant';
function bigId(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  return num(v);
}

function bool(v) {
  if (v === undefined || v === null) return null;
  return v ? 1 : 0;
}

// Les specs IPN et ISN donnent l'uuid comme obligatoire. S'il manque quand meme,
// on derive une cle deterministe des champs identifiants : sans elle la
// contrainte UNIQUE ne s'applique pas (SQLite considere les NULL distincts) et
// chaque renvoi de la meme transaction creerait un doublon.
function synthesizeUuid(raw) {
  const seed = JSON.stringify([
    raw.transactionId ?? null,
    raw.idGeneric_Transaction ?? null,
    raw.dateTime ?? null,
    raw.serialNumber ?? null,
    raw.amount ?? raw.transactionAmount ?? null,
    raw.merchantTransactionIdentifier ?? null
  ]);
  return 'auto-' + crypto.createHash('sha1').update(seed).digest('hex');
}

// NLPA (numero logique du point d'acceptation) : Nepting ne le transmet dans
// aucun champ (posAlias est vide sur les TPE reels), mais le ticket CB
// l'imprime en tete de la ligne "NLPA REMISE TRANSACTION", ex.
// "008 001 000151 C @" -> "008". Le ticket Amex omet la remise :
// "004 000011 C @" -> "004" (meme NLPA que les tickets CB du TPE, verifie
// en production). Lu a l'ingestion, NULL si absent.
const NLPA_LINE = /^[ \t]*(\d{3}) (?:\d{3} )?\d{6}(?=[ \t]|$)/m;
function ticketNlpa(ticket) {
  if (typeof ticket !== 'string') return null;
  const m = NLPA_LINE.exec(ticket);
  return m ? m[1] : null;
}

// Date locale du terminal. Les tentatives DCC en erreur listees par une remise
// Planet Payment arrivent avec dateTime = "19700101000000" (constate le
// 24/12/2026, remise de 0 EUR, 17 transactions) : avant, elles etaient
// enregistrees au 01/01/1970. Desormais une date absente ou a l'epoque est
// reconstituee depuis systemDateTimeIso (UTC), convertie dans le fuseau du
// serveur, qui est celui des TPE (voir CLAUDE.md).
function isBlankNeptingDate(v) {
  return v === undefined || v === null || v === '' || String(v).startsWith('1970');
}

function isoToNeptingLocal(iso) {
  if (typeof iso !== 'string' || iso === '') return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const p = n => String(n).padStart(2, '0');
  return localDayPrefix(d) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function terminalDateTime(raw) {
  if (!isBlankNeptingDate(raw.dateTime)) return str(raw.dateTime);
  return isoToNeptingLocal(raw.systemDateTimeIso) ?? str(raw.dateTime);
}

function mapTransaction(raw) {
  let uuid = str(raw.uuid);
  if (!uuid) {
    uuid = synthesizeUuid(raw);
    logger.warn('Transaction sans uuid, cle deterministe generee', { uuid, transactionId: raw.transactionId });
  }
  return {
    uuid,
    transaction_id: bigId(raw.transactionId),
    id_generic_transaction: num(raw.idGeneric_Transaction),
    amount: num(raw.amount ?? raw.transactionAmount),
    tips_amount: num(raw.tipsAmount),
    donation_amount: num(raw.donationAmount),
    currency: str(raw.currency),
    currency_code: str(raw.currencyCode),
    transaction_type: str(raw.transactionType),
    transaction_status: str(raw.transactionStatus),
    transaction_detailed_status: str(raw.transactionDetailedStatus),
    input_mode: str(raw.inputMode),
    mean_of_payment: str(raw.meanOfPayment),
    mean_of_payment_expiration_date: str(raw.meanOfPaymentExpirationDate),
    bin8: str(raw.bin8),
    scheme: str(raw.scheme),
    id_brand: str(raw.idBrand),
    aid: str(raw.aid),
    authorisation_number: str(raw.authorisationNumber),
    authorisation_response_code: str(raw.authorisationResponseCode),
    authorisation_response_details: str(raw.authorisationResponseDetails),
    merchant: str(raw.merchant),
    merchant_identifier: str(raw.merchantIdentifier),
    id_merchant: str(raw.idMerchant),
    merchant_contract: str(raw.merchantContract),
    merchant_transaction_identifier: str(raw.merchantTransactionIdentifier),
    card_acceptor_identification_code: str(raw.cardAcceptorIdentificationCode),
    serial_number: str(raw.serialNumber),
    model: str(raw.model),
    pos_alias: str(raw.posAlias),
    nlpa: ticketNlpa(raw.merchantTicket),
    terminal_manufacturer_id: str(raw.terminalManufacturerID),
    application_name: str(raw.applicationName),
    cashier_id: str(raw.cashierId),
    date_time: terminalDateTime(raw),
    date_time_gmt: str(raw.dateTimeGMT),
    system_date_time_iso: str(raw.systemDateTimeIso),
    brand_label: str(raw.brandLabel),
    store_label: str(raw.storeLabel),
    store_id: str(raw.storeId),
    customer_ticket: str(raw.customerTicket),
    merchant_ticket: str(raw.merchantTicket),
    offline: bool(raw.offline),
    mobile_device: bool(raw.mobileDevice),
    test_transaction: bool(raw.testTransaction),
    private_data: str(raw.privateData),
    bank_code: str(raw.bankCode),
    issuer_country_code: str(raw.issuerCountryCode),
    unique_transaction_identifier: str(raw.uniqueTransactionIdentifier),
    original_unique_transaction_identifier: str(raw.originalUniqueTransactionIdentifier),
    raw_data: JSON.stringify(raw)
  };
}

function mapSession(raw) {
  return {
    session_number: num(raw.sessionNumber),
    sequence_number: str(raw.sequenceNumber),
    terminal_identification: str(raw.terminalIdentification),
    session_date_time: str(raw.sessionDateTime),
    session_system_gmt_time_ms: num(raw.sessionSystemGMTTimeMS),
    first_transaction_time: str(raw.firstTransactionAppliLocalTime),
    last_transaction_time: str(raw.lastTransactionAppliLocalTime),
    merchant_name: str(raw.merchantName),
    merchant_label: str(raw.merchantLabel),
    merchant_contract: str(raw.merchantContract),
    merchant_category_code: str(raw.merchantCategoryCode),
    id_merchant: bigId(raw.idMerchant),
    brand_name: str(raw.brandName),
    brand_label: str(raw.brandLabel),
    currency: str(raw.currencyAlphabeticalCode ?? raw.currency),
    currency_code: str(raw.currencyNumericalCode ?? raw.currencyCode),
    nb_debit: num(raw.nbDebit),
    nb_refund: num(raw.nbRefund),
    nb_debit_abandonned: num(raw.nbDebitAbandonned),
    nb_reversal_debit: num(raw.nbReversalDebit),
    nb_reversal_refund: num(raw.nbReversalRefund),
    nb_trs: num(raw.nbTRS),
    total_amount_debit: num(raw.totalAmountDebit),
    total_amount_refund: num(raw.totalAmountRefund),
    total_amount_reversal_debit: num(raw.totalAmountReversalDebit),
    total_amount_reversal_refund: num(raw.totalAmountReversalRefund),
    status: str(raw.status),
    full_receipt: str(raw.fullReceipt),
    raw_data: JSON.stringify(raw),
    session_uuid: str(raw.uuid),
    terminal_raw: str(raw.terminalIdentification)
  };
}

// --- Ingestion ---

const countTransactions = db.prepare('SELECT COUNT(*) AS c FROM transactions');
const selectTxDate = db.prepare('SELECT date_time FROM transactions WHERE uuid = ?');

// Un upsert ne permet pas de distinguer insertion et mise a jour ligne a ligne
// (changes vaut 1 dans les deux cas) : on compare le nombre de lignes avant et
// apres le lot, dans la meme transaction SQLite.
const ingestTransactionList = db.transaction((transactions) => {
  const before = countTransactions.get().c;
  const uuids = [];
  const sessions = new Set();
  for (const tx of transactions) {
    const mapped = mapTransaction(tx);
    const dateKnown = !isBlankNeptingDate(tx.dateTime);
    mapped.uuid = resolveTxUuid(mapped, dateKnown);
    // Une date reconstituee n'ecrase jamais la date du terminal deja connue.
    if (!dateKnown) {
      const cur = selectTxDate.get(mapped.uuid);
      if (cur && !isBlankNeptingDate(cur.date_time)) mapped.date_time = null;
    }
    upsertTransaction.run(mapped);
    uuids.push(mapped.uuid);
    const row = selectTxByUuid.get(mapped.uuid);
    if (row && row.session_id) sessions.add(row.session_id);
  }
  // IPN arrivee (ou rejouee) apres sa remise : le TPE de la remise devient connu.
  sessions.forEach(resolveSessionTerminal);
  const inserted = countTransactions.get().c - before;
  return { inserted, updated: transactions.length - inserted, uuids };
});

function parseList(value) {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed === null || parsed === undefined) return [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function ingestIPN(body) {
  let transactions = [];

  if (body.transactionList) {
    transactions = parseList(body.transactionList);
  } else if (body.data) {
    transactions = parseList(body.data);
  } else if (body.uuid) {
    transactions = [body];
  }

  if (transactions.length === 0) {
    // Un corps non vide qui ne correspond a aucune des trois formes connues
    // (transactionList, data, transaction a la racine) est acquitte 200 : Nepting
    // le considere traite et ne le rejoue jamais. On le signale explicitement,
    // le corps brut restant dans notification_log pour un rejeu manuel.
    if (body && typeof body === 'object' && Object.keys(body).length > 0) {
      // Noms des champs seulement : le corps peut contenir apitoken et des
      // donnees porteuses.
      logger.warn('Notification IPN sans transaction exploitable', {
        keys: Object.keys(body).slice(0, 20)
      });
    }
    return { inserted: 0, updated: 0, total: 0 };
  }

  const { inserted, updated } = ingestTransactionList(transactions);
  return { inserted, updated, total: transactions.length };
}

const ingestISN = db.transaction((body) => {
  const mapped = mapSession(body);

  let sessionId;
  if (mapped.session_uuid) {
    upsertSession.run(mapped);
    sessionId = selectSessionByUuid.get(mapped.session_uuid).id;
  } else {
    logger.warn('Remise sans uuid, deduplication par numero de remise et terminal', {
      sessionNumber: mapped.session_number,
      terminal: mapped.terminal_raw
    });
    const row = selectSessionLegacy.get({
      session_number: mapped.session_number, terminal_raw: mapped.terminal_raw, id_merchant: mapped.id_merchant
    });
    if (row) {
      updateSessionById.run({ ...mapped, id: row.id });
      sessionId = row.id;
    } else {
      sessionId = insertSessionPlain.run(mapped).lastInsertRowid;
    }
  }

  let txInserted = 0;
  let txUpdated = 0;
  if (body.transactionList) {
    const list = parseList(body.transactionList);
    if (list.length > 0) {
      const res = ingestTransactionList(list);
      txInserted = res.inserted;
      txUpdated = res.updated;
      res.uuids.forEach(uuid => linkTxToSession.run(sessionId, uuid));
    }
  }
  resolveSessionTerminal(sessionId);

  return { sessionId, txInserted, txUpdated };
});

// Remises recues avant le rapprochement par transactionId : leurs transactions
// listees ont cree des lignes partielles (uuid de l'ISN, sans TPE ni
// commercant) a cote de l'IPN. Une seule fois : chaque ligne partielle qui a
// une jumelle complete y est fondue (remarques comprises), puis la remise est
// liee a ses transactions et son TPE retrouve.
function relinkStoredSessions(force = false) {
  if (!force && getSetting('isn_link_v1')) return;
  const sessions = db.prepare('SELECT id, raw_data FROM sessions').all();
  let merged = 0;
  db.transaction(() => {
    for (const session of sessions) {
      let raw;
      try { raw = JSON.parse(session.raw_data); } catch (e) { continue; }
      const list = raw && raw.transactionList ? parseList(raw.transactionList) : [];
      for (const tx of list) {
        const m = mapTransaction(tx);
        let target = m.uuid;
        const own = selectTxByUuid.get(m.uuid);
        const twin = m.transaction_id
          ? selectTxTwin.get({ tid: m.transaction_id, uuid: m.uuid, dt: isBlankNeptingDate(tx.dateTime) ? null : m.date_time, amount: m.amount, serial: m.serial_number }) : null;
        if (twin && (!own || (own.serial_number === null && own.id_merchant === null))) {
          if (own) {
            q('UPDATE transaction_notes SET transaction_uuid = ? WHERE transaction_uuid = ?').run(twin.uuid, m.uuid);
            q('DELETE FROM transactions WHERE uuid = ?').run(m.uuid);
            merged++;
          }
          target = twin.uuid;
        }
        linkTxToSession.run(session.id, target);
      }
      resolveSessionTerminal(session.id);
    }
    setSetting('isn_link_v1', new Date().toISOString());
  })();
  if (sessions.length) logger.info('Remises rattachees a leurs transactions', { sessions: sessions.length, merged });
}

function logNotification(type, rawBody, sourceIp, httpStatus, notes) {
  return insertNotificationLog.run({
    notification_type: type,
    raw_body: rawBody === null || rawBody === undefined
      ? null
      : (typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody)),
    source_ip: sourceIp || null,
    http_status: httpStatus || 200,
    processing_notes: notes || null
  });
}

// --- Dates locales ---
// date_time est l'heure LOCALE du terminal (AAAAMMJJHHMMSS). Comparer a une
// date UTC (toISOString) decale les stats "aujourd'hui" entre minuit et 2h en
// heure francaise. On formate donc dans le fuseau du serveur (TZ du conteneur).

function localDayPrefix(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// Convertit un horodatage Nepting local (AAAAMMJJHHMMSS) en millisecondes,
// interprete dans le fuseau local du serveur.
function neptingToMillis(dt) {
  if (!dt || dt.length < 14) return null;
  const year = Number(dt.slice(0, 4));
  const month = Number(dt.slice(4, 6));
  const day = Number(dt.slice(6, 8));
  const hour = Number(dt.slice(8, 10));
  const min = Number(dt.slice(10, 12));
  const sec = Number(dt.slice(12, 14));
  if ([year, month, day, hour, min, sec].some(n => !Number.isFinite(n))) return null;
  const ms = new Date(year, month - 1, day, hour, min, sec).getTime();
  return Number.isFinite(ms) ? ms : null;
}

// --- Sorting whitelist ---

const ALLOWED_SORT_COLUMNS = {
  date_time: 'date_time',
  amount: 'amount',
  tips_amount: 'tips_amount',
  transaction_type: 'transaction_type',
  transaction_status: 'transaction_status',
  scheme: 'scheme',
  serial_number: 'serial_number',
  merchant: 'merchant',
  input_mode: 'input_mode',
  mean_of_payment: 'mean_of_payment'
};

// % et _ saisis dans la recherche sont des jokers LIKE : "100%" ramenait tout
// ce qui commence par 100. On les neutralise pour que la recherche reste
// litterale (l'antislash est declare via ESCAPE cote SQL).
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, ch => '\\' + ch);
}

function buildTransactionFilters({ status, type, scheme, merchant, terminal, dateFrom, dateTo, search }) {
  const where = [];
  const params = {};

  if (status) { where.push('t.transaction_status = @status'); params.status = status; }
  if (type) { where.push('t.transaction_type = @type'); params.type = type; }
  if (scheme) { where.push('t.scheme = @scheme'); params.scheme = scheme; }
  // id_merchant est stocke en texte (identifiants au-dela de 2^53) : la
  // comparaison se fait donc sur la chaine exacte recue du filtre. Plusieurs
  // commercants se separent par une virgule (filtre a cocher) ; plafond a
  // 200 pour borner le nombre de parametres lies.
  const merchants = String(merchant || '').split(',').map(m => m.trim()).filter(Boolean).slice(0, 200);
  if (merchants.length > 0) {
    const names = merchants.map((m, i) => { params['merchant' + i] = m; return '@merchant' + i; });
    where.push(`t.id_merchant IN (${names.join(', ')})`);
  }
  if (terminal) { where.push('t.serial_number = @terminal'); params.terminal = terminal; }
  if (dateFrom) { where.push('t.date_time >= @dateFrom'); params.dateFrom = dateFrom; }
  if (dateTo) { where.push('t.date_time <= @dateTo'); params.dateTo = dateTo; }
  if (search) {
    where.push(
      "(t.mean_of_payment LIKE @search ESCAPE '\\'" +
      " OR t.merchant LIKE @search ESCAPE '\\'" +
      " OR t.uuid LIKE @search ESCAPE '\\'" +
      " OR t.authorisation_number LIKE @search ESCAPE '\\')"
    );
    params.search = `%${escapeLike(search)}%`;
  }

  return { clause: where.length > 0 ? 'WHERE ' + where.join(' AND ') : '', params };
}

// Sous-requete correlee plutot que LEFT JOIN : une transaction peut tomber dans
// la plage horaire de deux remises qui se chevauchent, et le JOIN la dupliquait
// alors que le COUNT(*) associe, lui, ne comptait qu'une ligne (pagination et
// total incoherents).
// Le COALESCE reprend le repli de buildSessionTimeRange (journee de la remise
// quand l'ISN n'a pas transmis first/lastTransactionAppliLocalTime) : sans lui,
// la colonne "Remise" restait vide alors que l'ouverture de la remise, elle,
// listait bien ses transactions.
// Remise d'une transaction : celle qui la liste (session_id), sinon une remise
// du TPE couvrant sa date parmi celles qui ne listent pas leurs transactions
// (sans quoi la remise Amex d'un TPE s'attribuerait ses ventes CB).
const SESSION_LOOKUP = `
  LEFT JOIN sessions s ON s.id = COALESCE(
    (SELECT s1.id FROM visible_sessions s1 WHERE s1.id = t.session_id),
    (SELECT s2.id FROM visible_sessions s2
     WHERE t.session_id IS NULL
       AND s2.terminal_identification IN (t.serial_number, t.pos_alias)
       AND t.date_time >= COALESCE(s2.first_transaction_time, substr(s2.session_date_time, 1, 8) || '000000')
       AND t.date_time <= COALESCE(s2.last_transaction_time, substr(s2.session_date_time, 1, 8) || '235959')
       AND NOT EXISTS (SELECT 1 FROM transactions tl WHERE tl.session_id = s2.id)
     ORDER BY s2.session_date_time DESC, s2.id DESC
     LIMIT 1)
  )`;

function getTransactions({ page = 1, limit = 50, status, type, scheme, merchant, terminal, dateFrom, dateTo, search, sortBy, sortDir = 'desc' } = {}) {
  const { clause, params } = buildTransactionFilters({ status, type, scheme, merchant, terminal, dateFrom, dateTo, search });
  const offset = (page - 1) * limit;

  const sortColumn = ALLOWED_SORT_COLUMNS[sortBy] || 'date_time';
  const sortDirection = sortDir === 'asc' ? 'ASC' : 'DESC';

  const countRow = q(`SELECT COUNT(*) as total FROM visible_transactions t ${clause}`).get(params);
  const rows = q(`
    SELECT t.*, ${TX_EXACT_IDS}, s.id as session_id, s.session_number as session_number,
           s.terminal_identification as session_terminal,
           (SELECT COUNT(*) FROM transaction_notes n WHERE n.transaction_uuid = t.uuid) as note_count
    FROM visible_transactions t
    ${SESSION_LOOKUP}
    ${clause}
    ORDER BY t.${sortColumn} ${sortDirection}, t.id DESC
    LIMIT @limit OFFSET @offset
  `).all({ ...params, limit, offset });

  return {
    transactions: rows,
    total: countRow.total,
    page,
    limit,
    pages: Math.ceil(countRow.total / limit)
  };
}

function getTransaction(uuid) {
  return db.prepare(`SELECT t.*, ${TX_EXACT_IDS} FROM visible_transactions t WHERE uuid = ?`).get(uuid);
}

function getSessions({ page = 1, limit = 50, splitByApp = false } = {}) {
  const offset = (page - 1) * limit;
  const countRow = db.prepare('SELECT COUNT(*) as total FROM visible_sessions').get();
  const rows = db.prepare(`SELECT s.*, ${SESSION_EXACT_IDS} FROM visible_sessions s ORDER BY session_date_time DESC, id DESC LIMIT ? OFFSET ?`)
    .all(limit, offset);

  rows.forEach(session => { session.reconciliation = reconcileSession(session); });

  if (splitByApp) {
    rows.forEach(session => {
      const scope = sessionTxScope(session);
      if (!scope) {
        session.applications = [];
        return;
      }

      session.applications = q(`
        SELECT
          COALESCE(scheme, 'Inconnu') as scheme,
          COUNT(*) as nb_trs,
          SUM(${DEBIT_AMOUNT}) as total_debit,
          SUM(${REFUND_AMOUNT}) as total_refund
        FROM visible_transactions
        WHERE ${scope.clause}
        GROUP BY scheme
        ORDER BY scheme
      `).all(scope.params);
    });
  }

  return {
    sessions: rows,
    total: countRow.total,
    page,
    limit,
    pages: Math.ceil(countRow.total / limit)
  };
}

function getSession(id) {
  const session = db.prepare(`SELECT s.*, ${SESSION_EXACT_IDS} FROM visible_sessions s WHERE id = ?`).get(id);
  if (session) session.reconciliation = reconcileSession(session);
  return session;
}

// Rapprochement remise / transactions : les totaux annonces par l'ISN sont
// compares a la somme des transactions recues pour le meme terminal et la meme
// plage horaire (perimetre identique a getSessionTransactions). Avant, rien ne
// signalait une IPN perdue : la remise affichait son total, la liste des
// transactions en montrait moins, et il fallait faire l'addition a la main.
// Limite connue : une remise sans first/lastTransactionAppliLocalTime couvre
// toute sa journee ; deux remises du meme terminal ce jour-la se partagent
// alors les memes transactions et ressortent en ecart.
function reconcileSession(session) {
  const isnDebit = session.total_amount_debit;
  const isnRefund = session.total_amount_refund;
  const scope = sessionTxScope(session);
  if (!scope || (isnDebit == null && isnRefund == null)) {
    return { status: 'inconnu' };
  }
  const row = q(`
    SELECT COUNT(*) AS tx_count,
           COALESCE(SUM(${DEBIT_AMOUNT}), 0) AS debit,
           COALESCE(SUM(${REFUND_AMOUNT}), 0) AS refund
    FROM visible_transactions
    WHERE ${scope.clause}
  `).get(scope.params);

  const debitGap = isnDebit == null ? 0 : isnDebit - row.debit;
  const refundGap = isnRefund == null ? 0 : isnRefund - row.refund;
  let status = 'ok';
  if (row.tx_count === 0 && ((isnDebit || 0) > 0 || (isnRefund || 0) > 0)) status = 'absent';
  else if (debitGap !== 0 || refundGap !== 0) status = 'ecart';

  return {
    status,
    linked: scope.linked,
    tx_count: row.tx_count,
    debit: row.debit,
    refund: row.refund,
    debit_gap: debitGap,
    refund_gap: refundGap
  };
}

// Transactions d'une remise : celles qu'elle liste (transactionList, lien
// session_id) ; a defaut (remise sans liste, anterieure au lien), celles du
// TPE dans sa plage horaire comme avant.
const hasLinkedTx = db.prepare('SELECT 1 FROM transactions WHERE session_id = ? LIMIT 1');
function sessionTxScope(session) {
  if (session.id != null && hasLinkedTx.get(session.id)) {
    return { clause: 'session_id = @sessionId', params: { sessionId: session.id }, linked: true };
  }
  if (!session.terminal_identification) return null;
  const term = buildSessionTerminalClause(session.terminal_identification);
  const time = buildSessionTimeRange(session);
  return { clause: `${term.clause} ${time.clause}`, params: { ...term.params, ...time.params }, linked: false };
}

function buildSessionTerminalClause(termId) {
  return {
    clause: '(serial_number = @termId OR pos_alias = @termId)',
    params: { termId }
  };
}

function buildSessionTimeRange(session) {
  const startTime = session.first_transaction_time ||
    (session.session_date_time ? session.session_date_time.substring(0, 8) + '000000' : null);
  const endTime = session.last_transaction_time ||
    (session.session_date_time ? session.session_date_time.substring(0, 8) + '235959' : null);
  if (startTime && endTime) {
    return { clause: 'AND date_time >= @startTime AND date_time <= @endTime', params: { startTime, endTime } };
  }
  return { clause: '', params: {} };
}

function getSessionTransactions(id) {
  const session = db.prepare('SELECT * FROM visible_sessions WHERE id = ?').get(id);
  const scope = session ? sessionTxScope(session) : null;
  if (!scope) return [];

  return q(`
    SELECT uuid, date_time, amount, tips_amount, transaction_type, transaction_status,
           transaction_detailed_status, scheme, mean_of_payment, input_mode,
           serial_number, model, pos_alias, merchant, authorisation_number
    FROM visible_transactions
    WHERE ${scope.clause}
    ORDER BY date_time ASC
  `).all(scope.params);
}

// --- Sens des montants ---
// amount est toujours positif : c'est transactionType qui dit si l'argent
// entre, sort ou ne bouge pas. Les sommes additionnaient toutes les
// transactions acceptees, si bien qu'un remboursement (CREDIT) ou une
// annulation (REVERSAL_DEBIT) GONFLAIT le chiffre d'affaires au lieu de le
// reduire, et qu'une pre-autorisation comptait comme un encaissement. Les
// types sont ceux de l'enumeration des specs IPN/ISN ; 'Refund' et 'Credit',
// que testait l'ancien code, sont couverts par la comparaison en majuscules.
// Un type absent de ces listes (ou inconnu) reste compte comme un
// encaissement, comme avant.

// Remboursements : colonne "Remboursement" des remises (totalAmountRefund).
const REFUND_TYPES = ['CREDIT', 'REFUND', 'ADVICE_REFUND', 'COMPLEMENTARY_REFUND', 'REFUND_QUASI_CASH'];
// Annulations d'un encaissement (totalAmountReversalDebit).
const REVERSAL_TYPES = ['REVERSAL_DEBIT', 'REVERSAL_CASH_ADVANCE', 'REVERSAL_QUASI_CASH', 'REVERSAL_BILLING'];
// Aucun mouvement de fonds : autorisations, reservations, consultations,
// gestion de carte. ADVICE_REVERSAL y figure faute de savoir ce qu'il annule.
const NON_FINANCIAL_TYPES = [
  'UNKNOWN', 'AUTHORIZATION', 'INITIAL_RESERVATION', 'ADDITIONAL_RESERVATION',
  'REVERSAL_RESERVATION', 'INFORMATION', 'BALANCE', 'LOYALTY', 'ACTIVATION',
  'DEACTIVATION', 'INITIALISATION_ADVICE', 'ADVICE_NONACHIEVED', 'ADVICE_REVERSAL'
];

const sqlList = types => types.map(t => `'${t}'`).join(', ');
// COALESCE : un type NULL doit tomber dans le cas par defaut, pas rendre la
// condition NULL (NOT NULL reste NULL en SQL).
const TYPE_EXPR = "COALESCE(UPPER(transaction_type), '')";
const IS_REFUND = `${TYPE_EXPR} IN (${sqlList(REFUND_TYPES)})`;
const IS_OUTGOING = `${TYPE_EXPR} IN (${sqlList([...REFUND_TYPES, ...REVERSAL_TYPES])})`;
const IS_NON_FINANCIAL = `${TYPE_EXPR} IN (${sqlList(NON_FINANCIAL_TYPES)})`;

// Montant net d'une transaction acceptee : encaissement positif, remboursement
// et annulation negatifs, zero sans mouvement de fonds ou si refusee.
const NET_AMOUNT = `CASE
    WHEN transaction_status IS NOT 'ACCEPTED' THEN 0
    WHEN ${IS_OUTGOING} THEN -COALESCE(amount, 0)
    WHEN ${IS_NON_FINANCIAL} THEN 0
    ELSE COALESCE(amount, 0) END`;

// Ventilation des remises : encaissements acceptes (hors annulations, comme
// totalAmountDebit) d'un cote, remboursements acceptes de l'autre. Les
// remboursements refuses etaient comptes.
const DEBIT_AMOUNT = `CASE
    WHEN transaction_status = 'ACCEPTED'
     AND NOT ${IS_OUTGOING} AND NOT ${IS_NON_FINANCIAL} THEN COALESCE(amount, 0)
    ELSE 0 END`;
const REFUND_AMOUNT = `CASE
    WHEN transaction_status = 'ACCEPTED' AND ${IS_REFUND} THEN COALESCE(amount, 0)
    ELSE 0 END`;

function getStats() {
  const total = db.prepare('SELECT COUNT(*) as count FROM visible_transactions').get();
  const totalAmount = db.prepare(`SELECT COALESCE(SUM(${NET_AMOUNT}), 0) as sum FROM visible_transactions`).get();
  const accepted = db.prepare("SELECT COUNT(*) as count FROM visible_transactions WHERE transaction_status = 'ACCEPTED'").get();
  const refused = db.prepare("SELECT COUNT(*) as count FROM visible_transactions WHERE transaction_status = 'REFUSED'").get();
  const tips = db.prepare('SELECT COALESCE(SUM(tips_amount), 0) as sum FROM visible_transactions WHERE tips_amount > 0').get();
  const tipsCount = db.prepare('SELECT COUNT(*) as count FROM visible_transactions WHERE tips_amount > 0').get();
  const terminals = db.prepare('SELECT COUNT(DISTINCT serial_number) as count FROM visible_transactions WHERE serial_number IS NOT NULL').get();

  const todayPrefix = localDayPrefix();
  const todayTotal = db.prepare('SELECT COUNT(*) as count FROM visible_transactions WHERE date_time LIKE ?').get(todayPrefix + '%');
  const todayAmount = db.prepare(`SELECT COALESCE(SUM(${NET_AMOUNT}), 0) as sum FROM visible_transactions WHERE date_time LIKE ?`).get(todayPrefix + '%');

  return {
    total: total.count,
    totalAmount: totalAmount.sum,
    accepted: accepted.count,
    refused: refused.count,
    tips: tips.sum,
    tipsCount: tipsCount.count,
    terminals: terminals.count,
    todayTotal: todayTotal.count,
    todayAmount: todayAmount.sum,
    // Sans commercant declare, le perimetre visible est vide : le dashboard
    // doit le dire plutot que d'afficher des zeros muets.
    merchantCount: q('SELECT COUNT(*) AS n FROM visible_merchant_keys').get().n
  };
}

function getStatsDaily({ days = 30 } = {}) {
  return db.prepare(`
    SELECT
      substr(date_time, 1, 8) as day,
      COUNT(*) as count,
      SUM(CASE WHEN transaction_status = 'ACCEPTED' THEN 1 ELSE 0 END) as accepted,
      SUM(CASE WHEN transaction_status = 'REFUSED' THEN 1 ELSE 0 END) as refused,
      SUM(${NET_AMOUNT}) as amount
    FROM visible_transactions
    WHERE date_time IS NOT NULL
    GROUP BY substr(date_time, 1, 8)
    ORDER BY day DESC
    LIMIT ?
  `).all(days);
}

// Serie dense des N derniers jours pour les sparklines des tuiles KPI.
// getStatsDaily saute les journees sans transaction, ce qui deformerait la
// courbe : on genere ici la liste complete des jours locaux et on y projette
// les comptages.
function getSparkline({ days = 12 } = {}) {
  const today = new Date();
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) {
    dayList.push(localDayPrefix(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
  }

  const rows = db.prepare(`
    SELECT substr(date_time, 1, 8) as day,
           COUNT(*) as count,
           SUM(${NET_AMOUNT}) as amount
    FROM visible_transactions
    WHERE date_time >= ? AND date_time <= ?
    GROUP BY substr(date_time, 1, 8)
  `).all(dayList[0] + '000000', dayList[dayList.length - 1] + '235959');

  const byDay = new Map(rows.map(r => [r.day, r]));
  return dayList.map(day => {
    const row = byDay.get(day);
    return { day, count: row ? row.count : 0, amount: row ? (row.amount || 0) : 0 };
  });
}

function getStatsSchemes() {
  return db.prepare(`
    SELECT
      COALESCE(scheme, 'INCONNU') as scheme,
      COUNT(*) as count,
      SUM(${NET_AMOUNT}) as amount
    FROM visible_transactions
    GROUP BY scheme
    ORDER BY count DESC
  `).all();
}

function getStatsTerminals() {
  return db.prepare(`
    SELECT
      COALESCE(serial_number, 'INCONNU') as serial_number,
      COALESCE(model, '') as model,
      COALESCE(pos_alias, '') as pos_alias,
      -- NLPA lu sur le ticket : distingue des TPE de meme modele.
      MAX(nlpa) as nlpa,
      -- Commercant du TPE, affiche en fin de ligne du tableau Terminaux.
      MAX(id_merchant) as id_merchant,
      COUNT(*) as count,
      SUM(${NET_AMOUNT}) as amount,
      MAX(date_time) as last_transaction
    FROM visible_transactions
    GROUP BY serial_number
    ORDER BY count DESC
  `).all();
}

// --- Fiche terminal ---
// Tout ce qui concerne un TPE sur une page : identite, activite des 30
// derniers jours, dernieres transactions et dernieres remises. Avant, il
// fallait croiser la liste des transactions filtree, le tableau Terminaux
// des statistiques et l'onglet Remises. null si le TPE est hors perimetre.
function getTerminalDetail(serial, now = new Date()) {
  const info = q(`
    SELECT serial_number, MAX(model) AS model, MAX(pos_alias) AS pos_alias, MAX(nlpa) AS nlpa,
           MAX(id_merchant) AS id_merchant, MAX(merchant) AS merchant,
           MAX(application_name) AS application_name,
           MIN(date_time) AS first_transaction, MAX(date_time) AS last_transaction,
           COUNT(*) AS tx_count
    FROM visible_transactions WHERE serial_number = @serial GROUP BY serial_number
  `).get({ serial });
  if (!info) return null;
  info.label = q(`SELECT m.label FROM merchants m WHERE m.id =
    (SELECT merchant_row FROM visible_merchant_keys WHERE merchant_key = @key LIMIT 1)`)
    .get({ key: info.id_merchant || '' })?.label || null;

  const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
  const last30 = q(`
    SELECT COUNT(*) AS count,
           SUM(CASE WHEN transaction_status = 'ACCEPTED' THEN 1 ELSE 0 END) AS accepted,
           SUM(CASE WHEN transaction_status = 'REFUSED' THEN 1 ELSE 0 END) AS refused,
           COALESCE(SUM(${NET_AMOUNT}), 0) AS net,
           COUNT(DISTINCT substr(date_time, 1, 8)) AS active_days
    FROM visible_transactions WHERE serial_number = @serial AND date_time >= @since
  `).get({ serial, since: localDayPrefix(since) + '000000' });

  const transactions = q(`
    SELECT t.uuid, ${TX_EXACT_IDS}, t.date_time, t.amount, t.transaction_type, t.transaction_status,
           t.transaction_detailed_status, t.scheme, t.input_mode, t.mean_of_payment
    FROM visible_transactions t WHERE t.serial_number = @serial
    ORDER BY t.date_time DESC LIMIT 20
  `).all({ serial });

  // Remises : l'ISN designe le TPE par son NLSA, rapproche du numero de
  // serie ou de l'alias (meme regle que buildSessionTerminalClause).
  const terms = [serial, info.pos_alias].filter(Boolean);
  const sessions = q(`
    SELECT s.*, ${SESSION_EXACT_IDS} FROM visible_sessions s
    WHERE s.terminal_identification IN (SELECT value FROM json_each(@terms))
    ORDER BY s.session_date_time DESC, s.id DESC LIMIT 10
  `).all({ terms: JSON.stringify(terms) }).map(s => ({
    id: s.id, session_number: s.session_number, session_date_time: s.session_date_time,
    nb_trs: s.nb_trs, total_amount_debit: s.total_amount_debit, total_amount_refund: s.total_amount_refund,
    status: s.status, reconciliation: reconcileSession(s)
  }));

  return { ...info, last30, transactions, sessions };
}

// --- Ventilations ---
// Regroupement des transactions de la periode [from, to] (jours locaux
// AAAAMMJJ, bornes incluses) par TPE, commercant ou contrat. Montants en
// centimes via DEBIT_AMOUNT / REFUND_AMOUNT / NET_AMOUNT, jamais SUM(amount).
// La ventilation par espace de travail est faite cote client (une requete
// par espace, avec ses ?wsm= / ?wst=) : un TPE peut appartenir a plusieurs
// espaces, et ceux de Nextcloud ne sont pas dans cette base.
// "Contrat" au sens du dashboard = type de paiement : marque de la carte +
// mode de lecture (CB contact, CB sans contact, VISA piste...). Avant, la
// ventilation lisait merchant_contract, le numero de contrat d'acceptation
// du commercant, ce qui ne separait pas le contact du sans contact.
// Cle sans espace ni virgule ("CB/SANS_CONTACT") : elle sert aussi
// d'identifiant dans les fusions ; le libelle est compose cote client.
const PAYMENT_MODE = `CASE
    WHEN t.input_mode IN ('EMV_CONTACTLESS', 'NFC', 'RFID', 'TAPPED', 'MOBILE') THEN 'SANS_CONTACT'
    WHEN t.input_mode IN ('ICC', 'SYNC_ICC') THEN 'CONTACT'
    WHEN t.input_mode IN ('MAGSTRIPE', 'MAGSTRIPE_FALLBACK') THEN 'PISTE'
    WHEN t.input_mode IN ('KEYED', 'MANUAL') THEN 'SAISIE'
    WHEN t.input_mode IN ('CMC7', 'CMC7_KEYED', 'SCANNED') THEN 'CHEQUE'
    ELSE NULL END`;
const PAYMENT_TYPE = `TRIM(COALESCE(REPLACE(UPPER(TRIM(t.scheme)), ' ', '_'), '') || COALESCE('/' || ${PAYMENT_MODE}, ''), '/')`;

const BREAKDOWN_GROUPS = {
  terminal: {
    key: "COALESCE(t.serial_number, '')",
    // Le modele (A77...) ne distingue pas deux TPE : numero de serie, suivi
    // du NLPA lu sur le ticket ; l'alias, s'il existe, passe dans le detail
    // avec le commercant et le modele. Avant, l'alias tenait lieu de NLPA,
    // mais Nepting le laisse vide sur les TPE reels.
    label: `CASE WHEN MAX(t.nlpa) IS NOT NULL AND MAX(t.serial_number) IS NOT NULL
             THEN MAX(t.serial_number) || ' (' || MAX(t.nlpa) || ')'
             ELSE COALESCE(MAX(t.serial_number), NULLIF(MAX(t.pos_alias), ''), 'Inconnu') END`,
    detail: `TRIM(COALESCE(MAX(t.merchant), '') || COALESCE(' · ' || MAX(t.model), '')
             || COALESCE(' · ' || NULLIF(MAX(t.pos_alias), ''), ''), ' ·')`
  },
  merchant: {
    key: "COALESCE(t.id_merchant, '')",
    label: "COALESCE((SELECT m.label FROM merchants m WHERE m.id = (SELECT merchant_row FROM visible_merchant_keys v WHERE v.merchant_key = t.id_merchant LIMIT 1)), MAX(t.merchant), MAX(t.id_merchant), 'Inconnu')",
    detail: 'MAX(t.id_merchant)'
  },
  contract: {
    key: PAYMENT_TYPE,
    label: PAYMENT_TYPE,
    // Un type de paiement couvre plusieurs commercants : nombre de TPE.
    detail: "COUNT(DISTINCT t.serial_number) || ' TPE'"
  }
};

// Bornes incluses en AAAAMMJJHHMMSS (format de date_time). Un jour couvre
// 00:00:00 - 23:59:59 ; une minute (AAAAMMJJHHMM) couvre ses 60 secondes,
// d'ou "de 06:30 a 06:29" pour un service de 06:30 a 06:30 sans compter
// deux fois la meme transaction.
function breakdownBounds(from, to) {
  return {
    from: from + (from.length === 8 ? '000000' : '00'),
    to: to + (to.length === 8 ? '235959' : '59')
  };
}

// split = 'contract' : chaque groupe (TPE, commercant) est en plus decoupe
// par type de paiement ; une ligne par couple (groupe, type), le client en tire
// les sous-totaux. La ventilation au sens metier est ce decoupage par
// contrat avec un total.
// sub = 'terminal' (avec by = 'merchant') : second niveau de regroupement,
// chaque commercant decoupe par TPE puis par contrat. Les lignes portent en
// plus sub_key / sub_label / sub_detail. Avant, un seul niveau etait
// possible ; la ventilation multiple (profil > commercant > TPE) en a besoin.
function getBreakdown({ by, from, to, split, sub }) {
  const g = BREAKDOWN_GROUPS[by];
  if (!g) throw new Error('Ventilation inconnue');
  const s = sub ? BREAKDOWN_GROUPS[sub] : null;
  if (sub && (!s || by !== 'merchant' || sub !== 'terminal')) throw new Error('Sous-ventilation inconnue');
  const byContract = split === 'contract' && by !== 'contract';
  const contractKey = PAYMENT_TYPE;
  const sums = `
      COUNT(*) AS count,
      SUM(CASE WHEN t.transaction_status = 'ACCEPTED' THEN 1 ELSE 0 END) AS accepted,
      SUM(CASE WHEN t.transaction_status = 'REFUSED' THEN 1 ELSE 0 END) AS refused,
      COALESCE(SUM(${DEBIT_AMOUNT}), 0) AS debit,
      COALESCE(SUM(${REFUND_AMOUNT}), 0) AS refund,
      COALESCE(SUM(${NET_AMOUNT}), 0) AS net,
      COALESCE(SUM(CASE WHEN t.transaction_status = 'ACCEPTED' AND t.tips_amount > 0
                        THEN t.tips_amount ELSE 0 END), 0) AS tips,
      MAX(t.date_time) AS last_transaction`;
  const where = 't.date_time >= @from AND t.date_time <= @to';
  const params = breakdownBounds(from, to);
  const rows = q(`
    SELECT ${g.key} AS key, ${g.label} AS label, ${g.detail} AS detail,
           ${s ? `${s.key} AS sub_key, ${s.label} AS sub_label, ${s.detail} AS sub_detail,` : ''}
           ${byContract ? contractKey : "NULL"} AS contract, ${sums}
    FROM visible_transactions t
    WHERE ${where}
    GROUP BY ${g.key}${s ? ', ' + s.key : ''}${byContract ? ', ' + contractKey : ''}
    ORDER BY net DESC, count DESC`).all(params);
  if (byContract) {
    // Libelle et detail d'un groupe calcules sur tout le groupe, pas par
    // contrat : avant, un TPE dont seules certaines transactions portaient
    // l'alias (NLPA) changeait de libelle selon la ligne retenue.
    const info = new Map(q(`
      SELECT ${g.key} AS key, ${g.label} AS label, ${g.detail} AS detail
      FROM visible_transactions t WHERE ${where} GROUP BY ${g.key}`).all(params).map(r => [r.key, r]));
    // Idem pour le TPE du second niveau, calcule sur tout le TPE.
    const subInfo = s ? new Map(q(`
      SELECT ${s.key} AS key, ${s.label} AS label, ${s.detail} AS detail
      FROM visible_transactions t WHERE ${where} GROUP BY ${s.key}`).all(params).map(r => [r.key, r])) : null;
    rows.forEach(r => {
      const i = info.get(r.key);
      if (i) { r.label = i.label; r.detail = i.detail; }
      const j = subInfo && subInfo.get(r.sub_key);
      if (j) { r.sub_label = j.label; r.sub_detail = j.detail; }
    });
  }
  const totals = q(`SELECT ${sums} FROM visible_transactions t WHERE ${where}`).get(params);
  return { by, sub: s ? sub : null, split: byContract ? 'contract' : null, from, to, rows, totals };
}

// Transactions d'une ligne de ventilation : meme periode et meme cle de
// groupe que getBreakdown, restreintes a une liste de types de paiement
// (une fusion en couvre plusieurs ; absente = tous, pour un sous-total ou
// le total). Les sommes portent sur toute la selection, la liste est
// plafonnee a `limit` lignes (les plus recentes).
const BREAKDOWN_TX_COLUMNS = `t.uuid, ${TX_EXACT_IDS}, t.date_time, t.serial_number, t.nlpa, t.pos_alias, t.model,
    t.merchant, t.id_merchant, t.transaction_type, t.transaction_status, t.scheme, t.input_mode,
    t.mean_of_payment, t.amount, t.tips_amount, t.authorisation_number`;
// sub / subkey : TPE d'une ligne de second niveau (commercant > TPE).
function getBreakdownTransactions({ by, key, sub, subkey, contracts, from, to, limit = 500 }) {
  const g = BREAKDOWN_GROUPS[by];
  if (!g) throw new Error('Ventilation inconnue');
  const s = sub ? BREAKDOWN_GROUPS[sub] : null;
  if (sub && (!s || by !== 'merchant' || sub !== 'terminal')) throw new Error('Sous-ventilation inconnue');
  const where = ['t.date_time >= @from AND t.date_time <= @to'];
  const params = breakdownBounds(from, to);
  if (by !== 'contract' && key !== undefined && key !== null) {
    where.push(`${g.key} = @key`);
    params.key = String(key);
  }
  if (s && subkey !== undefined && subkey !== null) {
    where.push(`${s.key} = @subkey`);
    params.subkey = String(subkey);
  }
  if (Array.isArray(contracts)) {
    where.push(`${PAYMENT_TYPE} IN (SELECT value FROM json_each(@contracts))`);
    params.contracts = JSON.stringify(contracts.map(String));
  }
  const clause = 'WHERE ' + where.join(' AND ');
  const totals = q(`
    SELECT COUNT(*) AS count,
      SUM(CASE WHEN t.transaction_status = 'ACCEPTED' THEN 1 ELSE 0 END) AS accepted,
      SUM(CASE WHEN t.transaction_status = 'REFUSED' THEN 1 ELSE 0 END) AS refused,
      COALESCE(SUM(${NET_AMOUNT}), 0) AS net
    FROM visible_transactions t ${clause}`).get(params);
  const transactions = q(`
    SELECT ${BREAKDOWN_TX_COLUMNS}, ${PAYMENT_TYPE} AS payment_type, ${NET_AMOUNT} AS net
    FROM visible_transactions t ${clause}
    ORDER BY t.date_time DESC, t.id DESC
    LIMIT @limit`).all({ ...params, limit });
  return { transactions, totals, limit };
}

function getFilterOptions() {
  const types = db.prepare('SELECT DISTINCT transaction_type FROM visible_transactions WHERE transaction_type IS NOT NULL ORDER BY transaction_type').all();
  const schemes = db.prepare('SELECT DISTINCT scheme FROM visible_transactions WHERE scheme IS NOT NULL ORDER BY scheme').all();
  const terminals = db.prepare(`
    SELECT serial_number, MAX(model) as model, MAX(pos_alias) as pos_alias,
           MAX(id_merchant) as id_merchant, MAX(merchant) as merchant, MAX(nlpa) as nlpa
    FROM visible_transactions
    WHERE serial_number IS NOT NULL
    GROUP BY serial_number
    ORDER BY serial_number
  `).all();
  // Filtre Commercant de la page Transactions : on part des commercants qui
  // ont effectivement des transactions visibles (un commercant declare sans
  // activite donnerait une liste vide). Le libelle saisi en Configuration
  // prime sur le nom lu dans la notification.
  const merchants = db.prepare(`
    SELECT t.id_merchant AS id_merchant, MAX(t.merchant) AS merchant,
           (SELECT m.label FROM merchants m WHERE m.id =
             (SELECT merchant_row FROM visible_merchant_keys v WHERE v.merchant_key = t.id_merchant LIMIT 1)) AS label
    FROM visible_transactions t
    WHERE t.id_merchant IS NOT NULL AND t.id_merchant <> ''
    GROUP BY t.id_merchant
    ORDER BY COALESCE(label, MAX(t.merchant), t.id_merchant)
  `).all();
  return {
    types: types.map(r => r.transaction_type),
    schemes: schemes.map(r => r.scheme),
    merchants: merchants.map(r => ({ id_merchant: r.id_merchant, merchant: r.merchant, label: r.label })),
    // id_merchant / merchant : regroupement par commercant dans l'editeur
    // d'espaces de travail ; nlpa (lu sur le ticket) : affiche a cote du
    // numero de serie pour reconnaitre un TPE, comme dans la Ventilation.
    terminals: terminals.map(r => ({ serial_number: r.serial_number, model: r.model, pos_alias: r.pos_alias,
      id_merchant: r.id_merchant, merchant: r.merchant, nlpa: r.nlpa }))
  };
}

// --- Notification log ---

// Une notification "a regarder" : rejetee ou en erreur (statut different de
// 200), ou acquittee sans rien produire. Ce second cas est le plus traitre :
// Nepting l'a supprimee de son cote, seul ce journal en garde la trace. La
// note est ecrite par ingestTransaction (routes/api.js).
const NOTIFICATION_ISSUE = "(http_status <> 200 OR processing_notes LIKE '%total=0')";

function countNotificationIssues() {
  return q(`SELECT COUNT(*) AS n FROM notification_log WHERE ${NOTIFICATION_ISSUE}`).get().n;
}

function getNotifications({ page = 1, limit = 50, type, issues = false } = {}) {
  const where = [];
  const params = {};
  if (type) { where.push('notification_type = @type'); params.type = type; }
  if (issues) where.push(NOTIFICATION_ISSUE);
  const whereClause = where.length > 0 ? 'WHERE ' + where.join(' AND ') : '';
  const offset = (page - 1) * limit;

  const countRow = q(`SELECT COUNT(*) as total FROM notification_log ${whereClause}`).get(params);
  const rows = q(`SELECT id, notification_type, source_ip, http_status, processing_notes, created_at,
      raw_body IS NOT NULL AS replayable, length(raw_body) AS size, ${NOTIFICATION_ISSUE} AS issue
    FROM notification_log ${whereClause} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });

  const issueCount = countNotificationIssues();

  return {
    notifications: rows, total: countRow.total, issueCount,
    page, limit, pages: Math.ceil(countRow.total / limit)
  };
}

// --- Surveillance (services/monitoring.js) ---

// created_at est en UTC (datetime('now') de SQLite), sans fuseau dans le texte.
function sqliteUtcToMillis(value) {
  if (!value) return null;
  const ms = Date.parse(String(value).replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) ? ms : null;
}

function lastAcceptedNotificationMillis() {
  const row = q('SELECT MAX(created_at) AS last FROM notification_log WHERE http_status = 200').get();
  return sqliteUtcToMillis(row && row.last);
}

// --- Surveillance des remises et des TPE (services/monitoring.js) ---

// TPE dont des transactions acceptees ne sont couvertes par aucune remise.
// Seuls les TPE ayant deja envoye au moins une remise sont surveilles : un
// TPE dont l'ISN n'est pas active chez Nepting n'en enverra jamais, il
// sonnerait en permanence. Couverture d'un TPE = fin de sa derniere remise
// (derniere transaction remise, sinon toute la journee de la remise, comme
// buildSessionTimeRange). `cutoff` (AAAAMMJJHHMMSS, heure locale) : seules
// les transactions anterieures comptent, celles du jour n'ont pas encore eu
// le temps d'etre remises.
// Avant, la couverture ne se lisait que dans terminal_identification de la
// remise. Or une remise ISN ("00000000") qui liste les transactions de
// plusieurs TPE d'un meme contrat ne prend le numero d'aucun
// (resolveSessionTerminal exige un TPE unique) : ces TPE restaient "sans
// remise" et l'alerte sonnait chaque matin alors que la telecollecte etait
// faite. Desormais une transaction rattachee a une remise (session_id) couvre
// son TPE jusqu'a elle et ne compte jamais comme manquante.
// Performance : la jointure `serial_number = term OR pos_alias = term` sur une
// couverture non materialisee balayait toute la table pour chaque TPE (23 s
// sur 60 000 transactions, bien plus une fois la couverture par session_id
// ajoutee). better-sqlite3 etant synchrone, le controle des alertes bloquait
// alors le serveur au-dela des 4 s de n8n : remises en timeout, rejouees par
// Nepting. Desormais la couverture est materialisee (quelques lignes) et les
// transactions en retard se lisent par egalite sur les index
// (serial_number, date_time) et (pos_alias, date_time), sans OR.
function terminalsMissingSession(cutoff) {
  return q(`
    WITH cov AS MATERIALIZED (
      SELECT term, MAX(covered_to) AS covered_to FROM (
        SELECT terminal_identification AS term,
               MAX(COALESCE(last_transaction_time, substr(session_date_time, 1, 8) || '235959')) AS covered_to
        FROM visible_sessions
        WHERE terminal_identification IS NOT NULL
        GROUP BY terminal_identification
        UNION ALL
        SELECT serial_number AS term, MAX(date_time) AS covered_to
        FROM visible_transactions
        WHERE session_id IS NOT NULL AND serial_number IS NOT NULL
        GROUP BY serial_number
      )
      GROUP BY term
    ),
    late AS (
      SELECT cov.term AS term, cov.covered_to AS covered_to, t.id AS id
      FROM cov JOIN visible_transactions t
        ON t.serial_number = cov.term AND t.date_time > cov.covered_to AND t.date_time < @cutoff
      UNION
      SELECT cov.term, cov.covered_to, t.id
      FROM cov JOIN visible_transactions t
        ON t.pos_alias = cov.term AND t.date_time > cov.covered_to AND t.date_time < @cutoff
    )
    SELECT late.term AS term, late.covered_to AS covered_to,
           MAX(t.serial_number) AS serial_number, MAX(t.pos_alias) AS pos_alias, MAX(t.nlpa) AS nlpa,
           COUNT(*) AS tx_count, MIN(t.date_time) AS first_tx,
           COALESCE(SUM(${DEBIT_AMOUNT}), 0) AS debit
    FROM late JOIN transactions t ON t.id = late.id
    WHERE t.transaction_status = 'ACCEPTED'
      AND NOT ${IS_NON_FINANCIAL}
      AND t.session_id IS NULL
    GROUP BY late.term
    ORDER BY late.term
  `).all({ cutoff });
}

// Remises recues ces `days` derniers jours dont les totaux ne correspondent
// pas aux transactions recues (rapprochement Ecart / Sans IPN). Avant, seul
// le badge de l'onglet Remises le signalait : il fallait aller le voir.
function recentSessionIssues(days = 3) {
  return q(`
    SELECT * FROM visible_sessions
    WHERE created_at >= datetime('now', @since)
    ORDER BY session_date_time DESC, id DESC LIMIT 200
  `).all({ since: `-${Math.max(1, Math.floor(days))} days` })
    .map(s => ({ session: s, reconciliation: reconcileSession(s) }))
    // "Sans IPN" d'un TPE dont aucune transaction n'est connue : c'est le
    // rapprochement NLSA -> numero de serie / alias qui echoue, pas des IPN
    // perdues. Sans ce garde-fou, chaque remise enverrait une alerte.
    // Une remise qui liste ses transactions sans qu'aucune IPN ne soit connue
    // signale, elle, de vraies IPN manquantes.
    .filter(r => r.reconciliation.status === 'ecart' ||
      (r.reconciliation.status === 'absent' &&
        (r.reconciliation.linked || terminalKnown(r.session.terminal_identification))))
    .map(({ session: s, reconciliation }) => ({
      id: s.id, session_number: s.session_number, terminal_identification: s.terminal_identification,
      session_date_time: s.session_date_time, reconciliation
    }));
}

function terminalKnown(termId) {
  if (!termId) return false;
  const term = buildSessionTerminalClause(termId);
  return !!q(`SELECT 1 FROM visible_transactions WHERE ${term.clause} LIMIT 1`).get(term.params);
}

// Derniere transaction de chaque TPE actif ces `days` derniers jours : les
// TPE retires du service ne sont plus surveilles au-dela.
function terminalsLastActivity(days = 14, now = new Date()) {
  const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return q(`
    SELECT serial_number, MAX(pos_alias) AS pos_alias, MAX(model) AS model, MAX(nlpa) AS nlpa,
           MAX(date_time) AS last_transaction
    FROM visible_transactions
    WHERE serial_number IS NOT NULL AND date_time >= @since
    GROUP BY serial_number
    ORDER BY serial_number
  `).all({ since: localDayPrefix(since) + '000000' });
}

// Notifications en erreur (5xx : cle refusee, exception d'ingestion) recues
// dans les `seconds` dernieres secondes.
// rejected : refus de cle API (apiKeyAuth), comptes a part. Avant, ils se
// melaient aux autres erreurs sous une alerte generique : le 09/12/2026, une
// cle changee dans .env a fait refuser toutes les notifications pendant plus
// d'un jour sans que personne ne sache quoi corriger.
function recentIngestErrors(seconds) {
  const row = q(`SELECT COUNT(*) AS n,
      COALESCE(SUM(processing_notes LIKE 'Rejet : cle API%'), 0) AS rejected,
      MAX(CASE WHEN processing_notes LIKE 'Rejet : cle API%' THEN NULL ELSE processing_notes END) AS sample
    FROM notification_log
    WHERE http_status >= 500 AND created_at >= datetime('now', '-' || @seconds || ' seconds')`)
    .get({ seconds: Math.max(1, Math.round(seconds)) });
  return { n: row.n, rejected: row.rejected, sample: row.sample };
}

// Lecture reelle de la base pour /health : un fichier verrouille, corrompu ou
// disparu leve ici une exception.
function ping() {
  return q('SELECT COUNT(*) AS n FROM app_settings').get().n >= 0;
}

function getNotification(id) {
  return db.prepare('SELECT * FROM notification_log WHERE id = ?').get(id);
}

function cleanupOldNotifications() {
  const days = parseInt(process.env.LOG_RETENTION_DAYS) || 90;
  const result = db.prepare(
    "DELETE FROM notification_log WHERE created_at < datetime('now', '-' || ? || ' days')"
  ).run(days);
  if (result.changes > 0) {
    logger.info('Cleaned up old notification logs', { deleted: result.changes, retentionDays: days });
  }
  return result.changes;
}

// --- Merchants CRUD ---

function getMerchants() {
  // Restreint au perimetre de la requete (app Nextcloud) ; sans perimetre,
  // visible_merchant_keys contient tous les commercants declares.
  return q(`SELECT * FROM merchants WHERE id IN (SELECT merchant_row FROM visible_merchant_keys)
    ORDER BY created_at DESC`).all();
}

function isMerchantVisible(merchantId) {
  return !!q('SELECT 1 FROM visible_merchant_keys WHERE merchant_key = ?').get(merchantKey(merchantId));
}

function addMerchant(merchantId, label) {
  // Garde-fou applicatif : l'index unique n'existe pas sur une base qui
  // contenait deja des doublons au moment de la migration.
  const existing = db.prepare('SELECT id FROM merchants WHERE merchant_id = ?').get(merchantId);
  if (existing) {
    const err = new Error('Cet identifiant commercant est deja enregistre');
    err.code = 'DUPLICATE';
    throw err;
  }
  return db.prepare('INSERT INTO merchants (merchant_id, label) VALUES (?, ?)').run(merchantId, label || null);
}

function deleteMerchant(id) {
  return db.prepare('DELETE FROM merchants WHERE id = ?').run(id);
}

// --- Espaces de travail (dashboard autonome) ---
// Dans Nextcloud, chaque utilisateur range ses espaces dans ses preferences
// Nextcloud : cette table ne sert qu'au compte unique du dashboard autonome.

function rowToWorkspace(r) {
  const parse = v => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
  return { id: r.id, name: r.name, merchants: parse(r.merchants), terminals: parse(r.terminals) };
}

function listWorkspaces() {
  return q('SELECT * FROM workspace_profiles ORDER BY name COLLATE NOCASE').all().map(rowToWorkspace);
}

function countWorkspaces() {
  return q('SELECT COUNT(*) AS n FROM workspace_profiles').get().n;
}

function createWorkspace(ws) {
  const r = q(`INSERT INTO workspace_profiles (name, merchants, terminals) VALUES (?, ?, ?)`)
    .run(ws.name, JSON.stringify(ws.merchants), JSON.stringify(ws.terminals));
  return rowToWorkspace(q('SELECT * FROM workspace_profiles WHERE id = ?').get(r.lastInsertRowid));
}

function updateWorkspace(id, ws) {
  const r = q(`UPDATE workspace_profiles SET name = ?, merchants = ?, terminals = ?,
    updated_at = datetime('now') WHERE id = ?`)
    .run(ws.name, JSON.stringify(ws.merchants), JSON.stringify(ws.terminals), id);
  if (!r.changes) return null;
  return rowToWorkspace(q('SELECT * FROM workspace_profiles WHERE id = ?').get(id));
}

function deleteWorkspace(id) {
  return q('DELETE FROM workspace_profiles WHERE id = ?').run(id).changes > 0;
}

// --- Merchant info (nombre de TPE + application de paiement) ---

const merchantTerminalsStmt = db.prepare(`
  SELECT t.serial_number, t.model, t.pos_alias, t.application_name, t.raw_data,
         agg.tx_count, agg.last_transaction
  FROM (
    SELECT serial_number, COUNT(*) as tx_count, MAX(date_time) as last_transaction
    FROM transactions
    WHERE id_merchant = @merchantId AND serial_number IS NOT NULL
    GROUP BY serial_number
  ) agg
  JOIN transactions t
    ON t.serial_number = agg.serial_number
   AND t.date_time = agg.last_transaction
   AND t.id_merchant = @merchantId
  GROUP BY agg.serial_number
  ORDER BY agg.last_transaction DESC
`);

function getMerchantInfo(merchantId) {
  // Une seule requete : la jointure sur MAX(date_time) rapporte directement la
  // derniere transaction de chaque terminal (avant : une requete par terminal).
  // Meme cle que le perimetre visible : "72166099212525217--135" saisi en
  // Configuration doit retrouver les TPE de l'idMerchant 72166099212525217.
  const rows = merchantTerminalsStmt.all({ merchantId: merchantKey(merchantId) });

  const tpes = rows.map(t => {
    // applicationName est un champ IPN documente, desormais stocke en colonne.
    // Aucun numero de version n'existe dans les specs IPN/ISN : on tente
    // quelques noms plausibles dans la charge brute au cas ou Nepting en
    // ajouterait un (les specs se reservent ce droit), sinon c'est null.
    let applicationVersion = null;
    if (t.raw_data) {
      try {
        const raw = JSON.parse(t.raw_data);
        applicationVersion = raw.applicationVersion || raw.softwareVersion
          || raw.appVersion || raw.terminalSoftwareVersion || null;
      } catch (e) { /* charge brute illisible : on ignore */ }
    }

    return {
      serial_number: t.serial_number,
      model: t.model || '',
      pos_alias: t.pos_alias || '',
      tx_count: t.tx_count,
      last_transaction: t.last_transaction,
      application_name: t.application_name,
      application_version: applicationVersion
    };
  });

  return {
    merchant_id: merchantId,
    tpe_count: tpes.length,
    tpes
  };
}

// --- Reglages persistants + authentification ---
// Le mot de passe etait ecrit dans /app/.env, fichier absent du conteneur
// (.dockerignore l'exclut, docker-compose passe par env_file) : le changement
// etait perdu au redemarrage alors que l'UI annoncait un succes. Il est
// desormais stocke hache dans la base, donc dans le volume Docker.

const getSettingStmt = db.prepare('SELECT value FROM app_settings WHERE key = ?');
const setSettingStmt = db.prepare(`
  INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);

function getSetting(key) {
  const row = getSettingStmt.get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  setSettingStmt.run(key, value);
}

// Filtre global Commercant / Terminal et espace de travail du dashboard
// autonome, retrouves a chaque connexion. Un seul compte en autonome : la
// base tient lieu de preference utilisateur (Nextcloud a les siennes).
// --- Remarques sur les transactions ---
// Le controle de visibilite (perimetre + espace de travail) est fait par
// l'appelant via getTransaction : une remarque ne se lit ni ne s'ecrit sur une
// transaction hors du perimetre de l'utilisateur.
const NOTE_MAX_LENGTH = 2000;

function listTransactionNotes(uuid) {
  return q(`SELECT id, author_id, author_name, body, created_at
    FROM transaction_notes WHERE transaction_uuid = ? ORDER BY id`).all(uuid);
}

function addTransactionNote(uuid, author, body) {
  const info = q(`INSERT INTO transaction_notes (transaction_uuid, author_id, author_name, body)
    VALUES (?, ?, ?, ?)`).run(uuid, author.id, author.name || null, body);
  return q(`SELECT id, author_id, author_name, body, created_at
    FROM transaction_notes WHERE id = ?`).get(info.lastInsertRowid);
}

// Seul l'auteur supprime sa remarque. Renvoie 'deleted', 'forbidden' ou
// 'missing' pour que la route choisisse son code.
function deleteTransactionNote(uuid, id, authorId) {
  const note = q('SELECT author_id FROM transaction_notes WHERE id = ? AND transaction_uuid = ?').get(id, uuid);
  if (!note) return 'missing';
  if (note.author_id !== authorId) return 'forbidden';
  q('DELETE FROM transaction_notes WHERE id = ?').run(id);
  return 'deleted';
}

function getViewPreferences() {
  try {
    const v = JSON.parse(getSetting('view_preferences') || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function setViewPreferences(prefs) {
  setSetting('view_preferences', JSON.stringify(prefs));
}

// Reprise unique du NLPA sur les transactions recues avant la colonne
// nlpa : le ticket est deja en base. Marquee dans app_settings pour ne pas
// relire tous les tickets a chaque demarrage ; la marque change de nom
// quand la lecture s'etend (v2 : tickets Amex), seules les lignes encore
// sans NLPA sont relues.
if (getSetting('nlpa_backfill_v2') !== '1') {
  const todo = db.prepare('SELECT uuid, merchant_ticket FROM transactions WHERE nlpa IS NULL AND merchant_ticket IS NOT NULL').all();
  const setNlpa = db.prepare('UPDATE transactions SET nlpa = ? WHERE uuid = ?');
  let found = 0;
  db.transaction(() => {
    todo.forEach(r => {
      const n = ticketNlpa(r.merchant_ticket);
      if (n) { setNlpa.run(n, r.uuid); found++; }
    });
    setSetting('nlpa_backfill_v2', '1');
  })();
  logger.info('NLPA repris des tickets', { tickets: todo.length, found });
}

// Fusions de contrats du dashboard autonome (Nextcloud : preferences de
// l'utilisateur). JSON valide par workspaces.normalizeMerges().
function getContractMerges() {
  try {
    const list = JSON.parse(getSetting('contract_merges') || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function setContractMerges(list) {
  setSetting('contract_merges', JSON.stringify(list));
}

// Fusions du favori (regles marque + mode) du dashboard autonome ; Nextcloud
// les range dans les preferences de chaque utilisateur. null = jamais
// reglees : le client applique ses regles par defaut.
function getFavoriteMerges() {
  try {
    const list = JSON.parse(getSetting('favorite_merges') || 'null');
    return Array.isArray(list) ? list : null;
  } catch (e) {
    return null;
  }
}

function setFavoriteMerges(list) {
  setSetting('favorite_merges', list === null ? 'null' : JSON.stringify(list));
}

const SCRYPT_KEYLEN = 64;

function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(plain), salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function verifyPasswordHash(plain, stored) {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt, expected;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expected = Buffer.from(parts[2], 'hex');
  } catch (e) {
    return false;
  }
  if (expected.length !== SCRYPT_KEYLEN) return false;
  const derived = crypto.scryptSync(String(plain), salt, SCRYPT_KEYLEN);
  return crypto.timingSafeEqual(derived, expected);
}

// AUTH_PASS ne sert qu'a l'amorcage : une fois le hash en base, il fait
// autorite et la variable d'environnement est ignoree.
function bootstrapPassword() {
  if (getSetting('auth_password_hash')) return false;
  const initial = process.env.AUTH_PASS;
  if (!initial) {
    logger.warn('AUTH_PASS absent et aucun mot de passe en base : connexion impossible');
    return false;
  }
  setSetting('auth_password_hash', hashPassword(initial));
  setSetting('password_changed_at', String(Date.now()));
  logger.info('Mot de passe dashboard initialise depuis AUTH_PASS');
  return true;
}

function verifyPassword(plain) {
  if (!plain) return false;
  return verifyPasswordHash(plain, getSetting('auth_password_hash'));
}

function setPassword(plain) {
  setSetting('auth_password_hash', hashPassword(plain));
  // Invalide toutes les sessions en cours : un jeton emis avant ce changement
  // ne doit plus donner acces au dashboard.
  setSetting('password_changed_at', String(Date.now()));
}

function getPasswordChangedAt() {
  const value = getSetting('password_changed_at');
  const ts = value ? Number(value) : NaN;
  return Number.isFinite(ts) ? ts : 0;
}

// --- Backup ---

// Sauvegarde a chaud (sqlite3_backup) : la connexion reste utilisable pendant
// la copie et le contenu du WAL est inclus. Le handle db n'est pas exporte
// pour que services/backup.js n'ait pas a manipuler la connexion.
function backupTo(destPath) {
  return db.backup(destPath);
}

// Fermeture explicite a l'arret : replie le WAL dans le fichier principal.
function close() {
  try {
    db.close();
  } catch (err) {
    logger.warn('Fermeture de la base impossible', { error: err.message });
  }
}

relinkStoredSessions();

module.exports = {
  ingestIPN,
  ingestISN,
  logNotification,
  getTransactions,
  getTransaction,
  getSessions,
  getSession,
  getSessionTransactions,
  getStats,
  getSparkline,
  getStatsDaily,
  getStatsSchemes,
  getStatsTerminals,
  getBreakdown,
  getBreakdownTransactions,
  breakdownBounds,
  ticketNlpa,
  getFilterOptions,
  getNotifications,
  getNotification,
  countNotificationIssues,
  cleanupOldNotifications,
  getMerchants,
  addMerchant,
  deleteMerchant,
  getMerchantInfo,
  lastAcceptedNotificationMillis,
  terminalsMissingSession,
  recentSessionIssues,
  terminalsLastActivity,
  getTerminalDetail,
  getViewPreferences,
  setViewPreferences,
  relinkStoredSessions,
  listTransactionNotes,
  addTransactionNote,
  deleteTransactionNote,
  NOTE_MAX_LENGTH,
  recentIngestErrors,
  sqliteUtcToMillis,
  ping,
  localDayPrefix,
  neptingToMillis,
  merchantKey,
  withScope,
  isMerchantVisible,
  listWorkspaces,
  countWorkspaces,
  createWorkspace,
  updateWorkspace,
  deleteWorkspace,
  getContractMerges,
  setContractMerges,
  getFavoriteMerges,
  setFavoriteMerges,
  bootstrapPassword,
  verifyPassword,
  setPassword,
  getPasswordChangedAt,
  backupTo,
  close,
  DB_PATH
};
