// Tentatives DCC en erreur listees par une remise Planet Payment avec
// dateTime = "19700101000000" (cas reel du 24/12/2026) : la date locale est
// reconstituee depuis systemDateTimeIso, sans jamais ecraser la date du
// terminal deja connue par l'IPN.
const { MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');

declareMerchant(db);

const isn = (uuid, sessionNumber, txs) => ({
  uuid, sessionNumber, terminalIdentification: '', idMerchant: MERCHANT, status: 'UPLOADED',
  sessionDateTime: '20261224030006', firstTransactionAppliLocalTime: '19700101000000',
  lastTransactionAppliLocalTime: '19700101000000', contractLabel: 'DCC PlanetPayment',
  totalAmountDebit: 0, totalAmountRefund: 0, transactionList: txs
});
// La liste d'une remise ne porte pas idMerchant : sans lui la ligne reste hors
// des vues visible_* que lit getTransactions ; on l'ajoute pour la relire.
const dcc = (uuid, tid, iso, extra = {}) => ({
  uuid, transactionId: tid, transactionType: 'DEBIT', transactionStatus: 'ERROR',
  transactionAmount: 1150, dateTime: '19700101000000', systemDateTimeIso: iso, idMerchant: MERCHANT, ...extra
});
const dateOf = uuid => db.getTransactions({ search: uuid, limit: 5 }).transactions
  .find(t => t.uuid === uuid).date_time;

test('date a l\'epoque : heure locale reconstituee depuis systemDateTimeIso', () => {
  const r = db.ingestISN(isn('sess-dcc', 798, [
    dcc('dcc-a', '72189606607854442', '2026-12-23T20:05:13.597Z'),
    // apres minuit UTC le 24 = 01h locale le 24
    dcc('dcc-b', '72189606608601217', '2026-12-24T00:57:46.631Z')
  ]));
  assert.equal(r.txInserted, 2);
  assert.equal(dateOf('dcc-a'), '20261223210513');
  assert.equal(dateOf('dcc-b'), '20261224015746');
});

test('date a l\'epoque sans systemDateTimeIso : valeur recue conservee', () => {
  db.ingestISN(isn('sess-dcc-2', 799, [dcc('dcc-c', '72189606600000001', undefined)]));
  assert.equal(dateOf('dcc-c'), '19700101000000');
});

test('IPN connue : la date reconstituee ne remplace pas celle du terminal', () => {
  const ipn = {
    uuid: 'ipn-x', transactionId: '72189606609999999', idMerchant: MERCHANT, serialNumber: '1852254214',
    amount: 2200, dateTime: '20261223211355', transactionStatus: 'ERROR', transactionType: 'DEBIT'
  };
  db.ingestIPN({ transactionList: [ipn] });
  // meme uuid : la date du terminal reste
  db.ingestISN(isn('sess-dcc-3', 800, [dcc('ipn-x', '72189606609999999', '2026-12-23T20:13:55.354Z',
    { transactionAmount: 2200 })]));
  assert.equal(dateOf('ipn-x'), '20261223211355');
  // autre uuid, meme transactionId : fusion malgre les secondes d'ecart
  const r = db.ingestISN(isn('sess-dcc-4', 801, [dcc('isn-x', '72189606609999999', '2026-12-23T20:13:58.000Z',
    { transactionAmount: 2200 })]));
  assert.equal(r.txInserted, 0, 'pas de seconde ligne');
  assert.equal(dateOf('ipn-x'), '20261223211355');
});
