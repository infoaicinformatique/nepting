// Surveillance des remises (manquantes, en ecart), fiche terminal et
// preferences d'affichage.
const { tx, MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');
const monitoring = require('../services/monitoring');
const ws = require('../services/workspaces');

declareMerchant(db);

const isn = extra => ({
  sessionDateTime: '20261201230000', firstTransactionAppliLocalTime: '20261201080000',
  lastTransactionAppliLocalTime: '20261201200000', status: 'UPLOADED', idMerchant: MERCHANT, ...extra
});

db.ingestIPN({ transactionList: [
  // T-A : remise du 01/12 conforme, puis deux ventes du 02/12 jamais remises
  tx('m-1', { serialNumber: 'T-A', dateTime: '20261201090000', amount: 1500 }),
  tx('m-2', { serialNumber: 'T-A', dateTime: '20261202100000', amount: 700 }),
  tx('m-3', { serialNumber: 'T-A', dateTime: '20261202110000', amount: 300 }),
  // refusee : rien a remettre
  tx('m-4', { serialNumber: 'T-A', dateTime: '20261202120000', amount: 900, transactionStatus: 'REFUSED' }),
  // vente du jour de la coupure : pas encore attendue dans une remise
  tx('m-5', { serialNumber: 'T-A', dateTime: '20261203090000', amount: 200 }),
  // T-B : aucune remise jamais recue (ISN non active) : non surveille
  tx('m-6', { serialNumber: 'T-B', dateTime: '20261202100000', amount: 400 }),
  // T-C : remise en ecart (2000 annonces, 1200 recus)
  tx('m-7', { serialNumber: 'T-C', dateTime: '20261201100000', amount: 1200 })
] });
const okA = db.ingestISN(isn({ sessionNumber: 1, terminalIdentification: 'T-A', totalAmountDebit: 1500, totalAmountRefund: 0 }));
const gapC = db.ingestISN(isn({ sessionNumber: 2, terminalIdentification: 'T-C', totalAmountDebit: 2000, totalAmountRefund: 0 }));
// TPE designe par un NLSA qu'aucune transaction ne porte : rapprochement
// impossible, pas d'alerte (sinon chaque remise en enverrait une).
const unknownT = db.ingestISN(isn({ sessionNumber: 3, terminalIdentification: 'NLSA-9', totalAmountDebit: 900, totalAmountRefund: 0 }));

test('remise manquante : ventes acceptees posterieures a la derniere remise, avant la coupure', () => {
  const rows = db.terminalsMissingSession('20261203000000');
  assert.deepEqual(rows.map(r => r.term), ['T-A']);
  assert.equal(rows[0].tx_count, 2);
  assert.equal(rows[0].debit, 1000);
  assert.equal(rows[0].first_tx, '20261202100000');
  assert.equal(rows[0].covered_to, '20261201200000');
  // Avant la fin de la journee du 02/12, rien n'est encore attendu.
  assert.deepEqual(db.terminalsMissingSession('20261202000000'), []);
});

test('remise en ecart : seules les remises recentes non conformes ressortent', () => {
  const issues = db.recentSessionIssues(3);
  assert.deepEqual(issues.map(i => i.id), [gapC.sessionId]);
  assert.equal(issues[0].reconciliation.debit_gap, 800);
  assert.ok(!issues.some(i => i.id === okA.sessionId));
  assert.ok(!issues.some(i => i.id === unknownT.sessionId));
});

test('alertes : une cle par TPE et par remise, titre qui les nomme', () => {
  const results = monitoring.evaluate();
  const missing = results.get('remise_manquante:T-A');
  assert.ok(missing && missing.firing);
  assert.match(missing.title, /T-A/);
  // Coupure au jour courant : la vente du 03/12 compte aussi (12,00 EUR).
  assert.match(missing.message, /12,00 EUR/);
  assert.ok(!results.has('remise_manquante:T-B'));
  const gap = results.get('remise_ecart:' + gapC.sessionId);
  assert.ok(gap && gap.firing);
  assert.match(gap.message, /8,00 EUR/);
  const active = monitoring.activeAlerts().map(a => a.title);
  assert.ok(active.some(t => /Remise manquante \(T-A\)/.test(t)));
});

test('fiche terminal : identite, 30 jours, transactions et remises du TPE', () => {
  const t = db.getTerminalDetail('T-A', new Date(2026, 11, 3, 12));
  assert.equal(t.id_merchant, MERCHANT);
  assert.equal(t.label, 'Test');
  assert.equal(t.tx_count, 5);
  assert.equal(t.last30.accepted, 4);
  assert.equal(t.last30.refused, 1);
  assert.equal(t.transactions[0].uuid, 'm-5');
  assert.equal(t.sessions.length, 1);
  assert.equal(t.sessions[0].reconciliation.status, 'ok');
  assert.equal(db.getTerminalDetail('INCONNU'), null);
  // Hors perimetre (commercant non declare) : introuvable.
  db.ingestIPN({ transactionList: [tx('m-9', { serialNumber: 'T-Z', idMerchant: '999' })] });
  assert.equal(db.getTerminalDetail('T-Z'), null);
});

test('tableau Terminaux : commercant du TPE en fin de ligne', () => {
  const row = db.getStatsTerminals().find(r => r.serial_number === 'T-C');
  assert.equal(row.id_merchant, MERCHANT);
});

test('preferences d\'affichage : validation et enregistrement', () => {
  assert.deepEqual(ws.normalizePreferences({ workspace: 12, merchants: ['A1', 'A1', ' B2 '], terminals: ['000*****279', 'SN2', 'SN2'] }),
    { workspace: '12', merchants: ['A1', 'B2'], terminals: ['000*****279', 'SN2'] });
  // Choix unique des versions precedentes : repris en liste.
  assert.deepEqual(ws.normalizePreferences({ terminal: 'SN1' }), { workspace: '', merchants: [], terminals: ['SN1'] });
  assert.deepEqual(ws.normalizePreferences({}), { workspace: '', merchants: [], terminals: [] });
  assert.throws(() => ws.normalizePreferences({ merchants: ['a b'] }), /commercant/);
  assert.throws(() => ws.normalizePreferences({ terminal: 'a,b' }), /terminal/);
  assert.throws(() => ws.normalizePreferences({ terminals: ['ok', 'a b'] }), /terminal/);
  assert.throws(() => ws.normalizePreferences({ workspace: '../x' }), /Espace/);
  assert.deepEqual(db.getViewPreferences(), {});
  db.setViewPreferences({ workspace: '', merchants: [MERCHANT], terminal: 'T-A' });
  assert.deepEqual(db.getViewPreferences(), { workspace: '', merchants: [MERCHANT], terminal: 'T-A' });
});
