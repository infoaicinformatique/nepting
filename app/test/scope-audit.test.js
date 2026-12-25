// Cloisonnement par etablissement : un utilisateur Nextcloud n'a droit qu'aux
// commercants que l'administrateur lui attribue (X-Nepting-Merchants). Ce test
// passe par TOUTES les lectures relayees a l'app (SERVICE_PATHS de server.js)
// avec le perimetre du seul commercant A, et verifie qu'aucune transaction,
// remise, TPE ou montant du commercant B n'en ressort, meme demande par son
// identifiant direct.
const { MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');

declareMerchant(db);
const B = '72100000000000777';
db.addMerchant(B, 'Etablissement B');

const today = db.localDayPrefix();
const at = hhmmss => today + hhmmss;
const ipn = (uuid, merchant, serial, tid, extra = {}) => ({
  uuid, idMerchant: merchant, serialNumber: serial, transactionId: tid, amount: 4200,
  dateTime: at('101500'), transactionStatus: 'ACCEPTED', transactionType: 'DEBIT',
  scheme: merchant === B ? 'CB-SECRET-B' : 'CB', merchant: merchant === B ? 'SECRET B' : 'A', ...extra
});
db.ingestIPN({ transactionList: [
  ipn('a-1', MERCHANT, 'SN-A1', '91000000000000001'),
  ipn('b-1', B, 'SN-B1', '91000000000000002'),
  ipn('b-2', B, 'SN-B1', '91000000000000003', { amount: 777 })
] });
const remise = (uuid, merchant, serial, tid, num) => db.ingestISN({
  uuid, sessionNumber: num, terminalIdentification: serial, idMerchant: merchant, status: 'UPLOADED',
  sessionDateTime: at('120000'), firstTransactionAppliLocalTime: at('101500'),
  lastTransactionAppliLocalTime: at('101500'), contractLabel: 'CB', merchantLabel: merchant === B ? 'SECRET B' : 'A',
  totalAmountDebit: 4200, totalAmountRefund: 0,
  transactionList: [{ uuid: uuid + '-l', transactionId: tid, transactionType: 'DEBIT',
    transactionStatus: 'ACCEPTED', transactionAmount: 4200, dateTime: at('101500') }]
});
const sA = remise('sess-a', MERCHANT, 'SN-A1', '91000000000000001', 11).sessionId;
const sB = remise('sess-b', B, 'SN-B1', '91000000000000002', 22).sessionId;
db.addTransactionNote('b-1', { id: 'local:x', name: 'x' }, 'remarque B');

// Toute trace de B dans une reponse, quelle que soit sa forme.
const B_MARKS = [B, 'b-1', 'b-2', 'SN-B1', 'CB-SECRET-B', 'SECRET B', 'remarque B', 'sess-b'];
function assertNoB(label, value) {
  const text = JSON.stringify(value, (k, v) => typeof v === 'bigint' ? v.toString() : v);
  for (const m of B_MARKS) assert.ok(!text.includes(m), `${label} laisse voir ${m}`);
}

test('perimetre A seul : aucune lecture relayee ne laisse voir B', () => {
  db.withScope([MERCHANT], () => {
    const list = db.getTransactions({ limit: 500 });
    assert.deepEqual(list.transactions.map(t => t.uuid), ['a-1']);
    assertNoB('/transactions', list);
    // Filtre force sur B (URL forgee) : rien, pas d'erreur revelatrice.
    assert.equal(db.getTransactions({ merchant: B, limit: 500 }).total, 0);
    assert.equal(db.getTransactions({ terminal: 'SN-B1', limit: 500 }).total, 0);
    assert.equal(db.getTransactions({ search: 'b-1', limit: 500 }).total, 0);
    // Acces direct par identifiant.
    assert.equal(db.getTransaction('b-1'), undefined);
    assert.ok(db.getTransaction('a-1'));

    const sessions = db.getSessions({ limit: 500 });
    assert.deepEqual(sessions.sessions.map(s => s.id), [sA]);
    assertNoB('/sessions', sessions);
    assert.ok(!db.getSession(sB), '/sessions/:id de B');
    assert.deepEqual(db.getSessionTransactions(sB), []);
    assertNoB('/sessions/:id/transactions (A)', db.getSessionTransactions(sA));

    const stats = db.getStats();
    assert.equal(stats.total, 1);
    assert.equal(stats.merchantCount, 1);
    assertNoB('/stats', stats);
    assertNoB('/stats/daily', db.getStatsDaily({ days: 3 }));
    assertNoB('sparkline', db.getSparkline({ days: 3 }));
    assertNoB('/stats/schemes', db.getStatsSchemes());
    assertNoB('/stats/terminals', db.getStatsTerminals());

    for (const by of ['terminal', 'merchant', 'contract']) {
      const bd = db.getBreakdown({ by, from: today, to: today, split: 'contract' });
      assertNoB('/stats/breakdown ' + by, bd);
      assert.equal(bd.totals.debit, 4200, 'totaux de A seuls (' + by + ')');
    }
    assertNoB('/stats/breakdown/transactions',
      db.getBreakdownTransactions({ by: 'merchant', key: B, from: today, to: today }));

    assertNoB('/filters', db.getFilterOptions());
    assert.deepEqual(db.getMerchants().map(m => m.merchant_id), [MERCHANT + '--135']);
    assert.equal(db.isMerchantVisible(B), false, '/merchants/:id/info de B');
    assert.ok(!db.getTerminalDetail('SN-B1'), '/terminals/:serial de B');
  });
});

test('aucun commercant attribue : rien du tout', () => {
  db.withScope([], () => {
    assert.equal(db.getTransactions({ limit: 500 }).total, 0);
    assert.equal(db.getSessions({ limit: 500 }).sessions.length, 0);
    assert.equal(db.getStats().total, 0);
    assert.equal(db.getMerchants().length, 0);
    assert.ok(!db.getSession(sA) && !db.getTerminalDetail('SN-A1'));
  });
});
