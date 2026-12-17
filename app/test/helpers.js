// Prepare l'environnement AVANT tout require de services/ : database.js ouvre
// la base des son chargement. Base en memoire, jamais celle de production.
process.env.DB_PATH = ':memory:';
process.env.TZ = 'Europe/Paris';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

// Le dashboard ne lit que les commercants declares (vues visible_*) : les
// transactions de test portent par defaut un idMerchant que les tests
// declarent avec declareMerchant().
const MERCHANT = '72166099212525217';

// transactionId distinct par transaction, comme chez Nepting : l'ISN est
// rapproche de l'IPN par cet identifiant (resolveTxUuid).
let nextTransactionId = 1;
const tx = (uuid, extra = {}) => ({
  uuid, idMerchant: MERCHANT, transactionId: nextTransactionId++, amount: 1000, dateTime: '20260902120000',
  transactionStatus: 'ACCEPTED', transactionType: 'DEBIT', serialNumber: 'SN1',
  scheme: 'CB', ...extra
});

// Declare MERCHANT comme le ferait la page Configuration, numero de serveur
// compris : il doit etre ignore a la comparaison.
function declareMerchant(db) {
  db.addMerchant(MERCHANT + '--135', 'Test');
}

module.exports = { tx, MERCHANT, declareMerchant };
