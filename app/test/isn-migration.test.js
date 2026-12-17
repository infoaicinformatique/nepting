// Migration d'une base anterieure au rapprochement par transactionId : table
// sessions a l'ancienne cle UNIQUE(session_number, terminal_identification) et
// ligne partielle creee par la remise a cote de son IPN (etat de production du
// 17/12/2026). Base fichier dediee : ce test ne charge pas helpers.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepting-migr-'));
const file = path.join(dir, 'old.sqlite');
process.env.DB_PATH = file;
process.env.TZ = 'Europe/Paris';
process.env.LOG_LEVEL = 'error';

const MERCHANT = '72166099235169449';
const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const oldSchema = schema
  .replace(/,\n\s*-- Remise \(sessions\.id\)[\s\S]*?session_id INTEGER\n\);/, '\n);')
  .replace(/,\n\s*-- uuid de la notification ISN[\s\S]*?terminal_raw TEXT\n\);/,
    ',\n  UNIQUE(session_number, terminal_identification)\n);')
  .replace(/CREATE TABLE IF NOT EXISTS transaction_notes[\s\S]*$/, '');
assert.ok(!/session_uuid|terminal_raw|session_id INTEGER/.test(oldSchema), 'ancien schema reconstitue');

const old = new Database(file);
old.exec(oldSchema);
old.prepare('INSERT INTO merchants (merchant_id, label) VALUES (?, ?)').run(MERCHANT, 'MEDUSA');
const ins = old.prepare(`INSERT INTO transactions (uuid, transaction_id, amount, transaction_type, transaction_status,
  id_merchant, serial_number, date_time) VALUES (?, ?, ?, 'DEBIT', 'ACCEPTED', ?, ?, ?)`);
ins.run('ipn-a', 72189194009655669n, 1360, MERCHANT, '1852479718', '20261216195715');
// ligne partielle laissee par l'ancienne ingestion de la remise
ins.run('isn-a', 72189194009655669n, 1360, null, null, '20261216195715');
const body = {
  uuid: 'f7e29e65', sessionNumber: 399, terminalIdentification: '00000000', idMerchant: MERCHANT,
  totalAmountDebit: 1360, totalAmountRefund: 0, sessionDateTime: '20261217190002',
  firstTransactionAppliLocalTime: '20261216195715', lastTransactionAppliLocalTime: '20261216195715',
  transactionList: [{ uuid: 'isn-a', transactionId: '72189194009655669', transactionAmount: 1360,
    dateTime: '20261216195715', transactionType: 'DEBIT', transactionStatus: 'ACCEPTED' }]
};
old.prepare(`INSERT INTO sessions (id, session_number, terminal_identification, id_merchant, total_amount_debit,
  total_amount_refund, session_date_time, first_transaction_time, last_transaction_time, raw_data)
  VALUES (2, 399, '00000000', ?, 1360, 0, '20261217190002', '20261216195715', '20261216195715', ?)`)
  .run(BigInt(MERCHANT), JSON.stringify(body));
old.close();

const db = require('../services/database');

test('migration : cle par uuid, id conserve, ligne partielle fondue, rapprochement ok', () => {
  const s = db.getSession(2);
  assert.ok(s, 'remise conservee sous le meme id');
  assert.equal(s.session_uuid, 'f7e29e65');
  assert.equal(s.terminal_raw, '00000000');
  assert.equal(s.terminal_identification, '1852479718');
  assert.equal(s.reconciliation.status, 'ok');
  assert.deepEqual(db.getSessionTransactions(2).map(t => t.uuid), ['ipn-a']);
  assert.equal(db.getTransaction('isn-a'), undefined);
});

test('migration : un renvoi de la meme remise ne cree rien', () => {
  const r = db.ingestISN(body);
  assert.equal(r.sessionId, 2);
  assert.equal(r.txInserted, 0);
  assert.equal(db.getSessions({ limit: 10 }).total, 1);
});

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
