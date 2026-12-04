// Prepare l'environnement AVANT tout require de services/ : database.js ouvre
// la base des son chargement. Base en memoire, jamais celle de production.
process.env.DB_PATH = ':memory:';
process.env.TZ = 'Europe/Paris';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const tx = (uuid, extra = {}) => ({
  uuid, transactionId: 1, amount: 1000, dateTime: '20260902120000',
  transactionStatus: 'ACCEPTED', transactionType: 'DEBIT', serialNumber: 'SN1',
  scheme: 'CB', ...extra
});

module.exports = { tx };
