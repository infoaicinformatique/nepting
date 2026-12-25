// Base anterieure a la correction : transactions deja enregistrees au
// 01/01/1970 (production du 24/12/2026). Leur date est reconstituee au
// chargement. Base fichier dediee : ce test ne charge pas helpers.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepting-epoch-'));
const file = path.join(dir, 'old.sqlite');
process.env.DB_PATH = file;
process.env.TZ = 'Europe/Paris';
process.env.LOG_LEVEL = 'error';

const old = new Database(file);
old.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
const ins = old.prepare(`INSERT INTO transactions (uuid, amount, transaction_type, transaction_status,
  date_time, system_date_time_iso) VALUES (?, 1150, 'DEBIT', 'ERROR', ?, ?)`);
ins.run('old-a', '19700101000000', '2026-12-23T20:05:13.597Z');
ins.run('old-b', '19700101000000', null);
ins.run('old-c', '20261223120000', '2026-12-23T11:00:01.000Z');
old.close();

const db = require('../services/database');

test('migration : dates 1970 reconstituees, les autres intactes', () => {
  const ro = new Database(file, { readonly: true });
  const date = uuid => ro.prepare('SELECT date_time FROM transactions WHERE uuid = ?').get(uuid).date_time;
  assert.equal(date('old-a'), '20261223210513');
  assert.equal(date('old-b'), '19700101000000', 'sans heure systeme : inchangee');
  assert.equal(date('old-c'), '20261223120000', 'date du terminal jamais retouchee');
  ro.close();
});

test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
