CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT UNIQUE,
  transaction_id INTEGER,
  id_generic_transaction INTEGER,
  amount INTEGER DEFAULT 0,
  tips_amount INTEGER DEFAULT 0,
  donation_amount INTEGER DEFAULT 0,
  currency TEXT DEFAULT 'EUR',
  currency_code TEXT DEFAULT '978',
  transaction_type TEXT,
  transaction_status TEXT,
  transaction_detailed_status TEXT,
  input_mode TEXT,
  mean_of_payment TEXT,
  mean_of_payment_expiration_date TEXT,
  bin8 TEXT,
  scheme TEXT,
  id_brand TEXT,
  aid TEXT,
  authorisation_number TEXT,
  authorisation_response_code TEXT,
  authorisation_response_details TEXT,
  merchant TEXT,
  merchant_identifier TEXT,
  id_merchant TEXT,
  merchant_contract TEXT,
  merchant_transaction_identifier TEXT,
  card_acceptor_identification_code TEXT,
  serial_number TEXT,
  model TEXT,
  pos_alias TEXT,
  terminal_manufacturer_id TEXT,
  application_name TEXT,
  cashier_id TEXT,
  date_time TEXT,
  date_time_gmt TEXT,
  system_date_time_iso TEXT,
  brand_label TEXT,
  store_label TEXT,
  store_id TEXT,
  customer_ticket TEXT,
  merchant_ticket TEXT,
  offline INTEGER DEFAULT 0,
  mobile_device INTEGER DEFAULT 0,
  test_transaction INTEGER DEFAULT 0,
  private_data TEXT,
  bank_code TEXT,
  issuer_country_code TEXT,
  unique_transaction_identifier TEXT,
  original_unique_transaction_identifier TEXT,
  raw_data TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  -- Remise (sessions.id) qui liste cette transaction dans son transactionList
  -- (ISN). Index cree dans database.js, apres la migration des bases anciennes.
  session_id INTEGER
);

CREATE INDEX IF NOT EXISTS idx_transactions_date_time ON transactions(date_time DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(transaction_status);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(transaction_type);
CREATE INDEX IF NOT EXISTS idx_transactions_scheme ON transactions(scheme);
CREATE INDEX IF NOT EXISTS idx_transactions_serial ON transactions(serial_number);
CREATE INDEX IF NOT EXISTS idx_transactions_created ON transactions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(id_merchant);
CREATE INDEX IF NOT EXISTS idx_transactions_serial_date ON transactions(serial_number, date_time);
CREATE INDEX IF NOT EXISTS idx_transactions_alias_date ON transactions(pos_alias, date_time);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_number INTEGER,
  sequence_number TEXT,
  terminal_identification TEXT,
  session_date_time TEXT,
  session_system_gmt_time_ms INTEGER,
  first_transaction_time TEXT,
  last_transaction_time TEXT,
  merchant_name TEXT,
  merchant_label TEXT,
  merchant_contract TEXT,
  merchant_category_code TEXT,
  id_merchant INTEGER,
  brand_name TEXT,
  brand_label TEXT,
  currency TEXT DEFAULT 'EUR',
  currency_code TEXT DEFAULT '978',
  nb_debit INTEGER DEFAULT 0,
  nb_refund INTEGER DEFAULT 0,
  nb_debit_abandonned INTEGER DEFAULT 0,
  nb_reversal_debit INTEGER DEFAULT 0,
  nb_reversal_refund INTEGER DEFAULT 0,
  nb_trs INTEGER DEFAULT 0,
  total_amount_debit INTEGER DEFAULT 0,
  total_amount_refund INTEGER DEFAULT 0,
  total_amount_reversal_debit INTEGER DEFAULT 0,
  total_amount_reversal_refund INTEGER DEFAULT 0,
  status TEXT,
  full_receipt TEXT,
  raw_data TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  -- uuid de la notification ISN : cle de deduplication des renvois. Avant, la
  -- cle etait (session_number, terminal_identification), mais l'ISN Amex
  -- transmet terminalIdentification = "00000000" : deux TPE (ou deux
  -- applications d'un meme TPE) de meme numero de remise s'ecrasaient.
  session_uuid TEXT UNIQUE,
  -- terminalIdentification tel que recu (NLSA, ou zeros). terminal_identification
  -- porte le numero de serie du TPE quand les transactions listees par la
  -- remise permettent de le retrouver (voir resolveSessionTerminal).
  terminal_raw TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(session_date_time DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_terminal ON sessions(terminal_identification);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_type TEXT NOT NULL,
  raw_body TEXT,
  source_ip TEXT,
  http_status INTEGER DEFAULT 200,
  processing_notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notification_log_type ON notification_log(notification_type);
CREATE INDEX IF NOT EXISTS idx_notification_log_created ON notification_log(created_at DESC);

CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id TEXT NOT NULL,
  label TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Espaces de travail du dashboard autonome : selections nommees de
-- commercants et de terminaux (JSON : tableaux de chaines).
CREATE TABLE IF NOT EXISTS workspace_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  merchants TEXT NOT NULL DEFAULT '[]',
  terminals TEXT NOT NULL DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Cle/valeur persistante (volume Docker) : hash du mot de passe dashboard,
-- horodatage du dernier changement (revocation des sessions), etc.
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Remarques libres sur une transaction, ecrites depuis le dashboard ou l'app
-- Nextcloud. author_id = identifiant authentifie (uid Nextcloud ou compte du
-- dashboard autonome), author_name = nom affiche au moment de l'ecriture.
-- Pas de cle etrangere : une transaction n'est jamais supprimee, et l'ISN peut
-- la creer apres coup sous le meme uuid.
CREATE TABLE IF NOT EXISTS transaction_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_uuid TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_transaction_notes_uuid ON transaction_notes(transaction_uuid, id);
