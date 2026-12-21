// Rapprochement IPN <-> ISN par transactionId : cas reel du 17/12/2026, une
// remise Amex (terminalIdentification "00000000") dont la transaction listee
// porte un autre uuid que son IPN.
const { MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');

declareMerchant(db);

const ipn = (uuid, tid, extra = {}) => ({
  uuid, transactionId: tid, idMerchant: MERCHANT, serialNumber: '1852479718', model: 'A920PRO',
  amount: 1360, dateTime: '20261216195715', transactionStatus: 'ACCEPTED', transactionType: 'DEBIT',
  scheme: 'AMEX', ...extra
});
const isn = (uuid, sessionNumber, txs, extra = {}) => ({
  uuid, sessionNumber, terminalIdentification: '00000000', idMerchant: MERCHANT, status: 'UPLOADED',
  sessionDateTime: '20261217190002', firstTransactionAppliLocalTime: '20261216195715',
  lastTransactionAppliLocalTime: '20261216195715', contractLabel: 'Amex',
  totalAmountDebit: txs.reduce((a, t) => a + t.transactionAmount, 0), totalAmountRefund: 0,
  transactionList: txs, ...extra
});
const listed = (uuid, tid, extra = {}) => ({
  uuid, transactionId: tid, transactionType: 'DEBIT', transactionStatus: 'ACCEPTED',
  transactionAmount: 1360, dateTime: '20261216195715', ...extra
});

test('IPN puis remise : la transaction listee rejoint l\'IPN, le TPE est retrouve', () => {
  db.ingestIPN({ transactionList: [ipn('ipn-a', '72189194009655669')] });
  const r = db.ingestISN(isn('sess-1', 399, [listed('isn-a', '72189194009655669')]));
  assert.equal(r.txInserted, 0, 'pas de seconde ligne pour la meme transaction');
  const s = db.getSession(r.sessionId);
  assert.equal(s.terminal_identification, '1852479718');
  assert.equal(s.terminal_raw, '00000000');
  assert.equal(s.reconciliation.status, 'ok');
  assert.equal(s.reconciliation.linked, true);
  assert.deepEqual(db.getSessionTransactions(r.sessionId).map(t => t.uuid), ['ipn-a']);
  const row = db.getTransactions({ search: 'ipn-a', limit: 5 }).transactions.find(t => t.uuid === 'ipn-a');
  assert.equal(row.session_id, r.sessionId);
  assert.equal(row.session_number, 399);
});

test('remise puis IPN (rejeu) : une seule ligne, rapprochement retabli', () => {
  const r = db.ingestISN(isn('sess-2', 400, [listed('isn-b', '72189194009655700', { dateTime: '20261216200000' })],
    { firstTransactionAppliLocalTime: '20261216200000', lastTransactionAppliLocalTime: '20261216200000' }));
  assert.equal(r.txInserted, 1);
  assert.equal(db.getSession(r.sessionId).reconciliation.status, 'absent');
  // Sans IPN sur une remise qui liste ses transactions : vraie IPN manquante.
  assert.ok(db.recentSessionIssues(3).some(i => i.id === r.sessionId));

  const res = db.ingestIPN({ transactionList: [ipn('ipn-b', '72189194009655700', { dateTime: '20261216200000' })] });
  assert.equal(res.inserted, 0, 'l\'IPN complete la ligne partielle');
  const s = db.getSession(r.sessionId);
  assert.equal(s.terminal_identification, '1852479718');
  assert.equal(s.reconciliation.status, 'ok');
  const tx = db.getSessionTransactions(r.sessionId);
  assert.equal(tx.length, 1);
  assert.equal(tx[0].serial_number, '1852479718');
});

test('remises "00000000" de meme numero : distinctes par uuid, renvoi idempotent', () => {
  const autre = { idMerchant: MERCHANT, terminalIdentification: '00000000' };
  const a = db.ingestISN(isn('sess-x', 12, [listed('isn-x', '9001', { dateTime: '20261215100000' })], autre));
  const b = db.ingestISN(isn('sess-y', 12, [listed('isn-y', '9002', { dateTime: '20261215110000' })], autre));
  assert.notEqual(a.sessionId, b.sessionId);
  const again = db.ingestISN(isn('sess-x', 12, [listed('isn-x', '9001', { dateTime: '20261215100000' })], autre));
  assert.equal(again.sessionId, a.sessionId);
  assert.equal(again.txInserted, 0);
});

test('transactionId identique mais montant different : pas de fusion', () => {
  db.ingestIPN({ transactionList: [ipn('ipn-c', '777', { dateTime: '20261214100000', amount: 500 })] });
  const r = db.ingestISN(isn('sess-c', 5, [listed('isn-c', '777', { dateTime: '20261214100000' })]));
  assert.equal(r.txInserted, 1);
});

test('deux IPN completes de meme transactionId : jamais fondues', () => {
  db.ingestIPN({ transactionList: [ipn('ipn-e1', '888', { dateTime: '20261212100000' })] });
  const r = db.ingestIPN({ transactionList: [ipn('ipn-e2', '888', { dateTime: '20261212100000' })] });
  assert.equal(r.inserted, 1);
});

// Cas reel du 21/12/2026 : une remise "00000000" liste les ventes de deux
// TPE du meme commercant. Elle ne prend le numero d'aucun, et l'alerte
// "Remise manquante" sonnait pour les deux alors que la telecollecte etait
// faite.
test('remise multi-TPE : ses transactions couvrent chaque TPE, l\'oubli seul ressort', () => {
  const dt = { dateTime: '20261218120000' };
  // Remises anterieures : les deux TPE sont surveilles.
  db.ingestIPN({ transactionList: [
    ipn('m1-old', '5101', { serialNumber: 'S-1', dateTime: '20261217100000' }),
    ipn('m2-old', '5102', { serialNumber: 'S-2', dateTime: '20261217100000' })
  ] });
  db.ingestISN(isn('sess-m1', 50, [listed('l-m1-old', '5101', { dateTime: '20261217100000' })]));
  db.ingestISN(isn('sess-m2', 51, [listed('l-m2-old', '5102', { dateTime: '20261217100000' })]));

  db.ingestIPN({ transactionList: [
    ipn('m1-new', '5201', { serialNumber: 'S-1', ...dt }),
    ipn('m2-new', '5202', { serialNumber: 'S-2', ...dt }),
    // vente de S-2 posterieure a la remise : vraiment manquante
    ipn('m2-lost', '5203', { serialNumber: 'S-2', dateTime: '20261218150000', amount: 990 })
  ] });
  const missingFor = () => db.terminalsMissingSession('20261219000000')
    .filter(r => r.term === 'S-1' || r.term === 'S-2');
  assert.deepEqual(missingFor().map(r => r.term), ['S-1', 'S-2'], 'avant la remise');

  const r = db.ingestISN(isn('sess-multi', 60, [
    listed('l-m1-new', '5201', dt), listed('l-m2-new', '5202', dt)
  ], { firstTransactionAppliLocalTime: '20261218120000', lastTransactionAppliLocalTime: '20261218120000' }));
  assert.equal(r.txInserted, 0);
  assert.equal(db.getSession(r.sessionId).terminal_identification, '00000000', 'plusieurs TPE : numero non choisi');

  const rows = missingFor();
  assert.deepEqual(rows.map(x => x.term), ['S-2']);
  assert.equal(rows[0].tx_count, 1);
  assert.equal(rows[0].debit, 990);
});
