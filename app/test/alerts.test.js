// Envoi des alertes vers ALERT_WEBHOOK_URL : un faux webhook local recoit les
// appels. Verifie le contenu, l'authentification, l'absence de doublon tant
// que l'etat ne change pas, et le nouvel essai apres un echec d'envoi.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

test('alerte de cle API refusee envoyee une fois, retentee si le webhook echoue', async () => {
  const received = [];
  let answer = 500;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      received.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      res.statusCode = answer;
      res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.ALERT_WEBHOOK_URL = `http://127.0.0.1:${server.address().port}/hook`;
  process.env.ALERT_WEBHOOK_TOKEN = 'jeton-test';

  // Charges APRES la configuration : monitoring lit l'environnement au chargement.
  const db = require('../services/database');
  const monitoring = require('../services/monitoring');

  try {
    db.logNotification('IPN', null, '10.0.0.9', 503, 'Rejet : cle API invalide ou absente');

    // 1er passage : le webhook repond 500, l'alerte n'est pas tenue pour envoyee.
    await monitoring.tick();
    assert.equal(received.length, 1);
    const first = received[0];
    assert.equal(first.auth, 'Bearer jeton-test');
    assert.equal(first.body.alert, 'apikey');
    assert.equal(first.body.state, 'firing');
    assert.equal(first.body.source, 'nepting-backoffice');
    assert.match(first.body.text, /Cle API refusee/);
    assert.match(first.body.message, /API_KEY .* NEPTING_API_KEY/);

    // 2e passage : nouvel essai, cette fois accepte.
    answer = 200;
    await monitoring.tick();
    assert.equal(received.length, 2);

    // 3e passage : etat inchange, rien n'est renvoye.
    await monitoring.tick();
    assert.equal(received.length, 2);

    // Refus de cle seulement : pas d'alerte generique en double.
    assert.deepEqual(monitoring.activeAlerts().map(a => a.key), ['apikey']);
    assert.equal(monitoring.healthCheck().checks.ingestion, 'rejecting');
    assert.equal(monitoring.healthCheck().status, 'degraded');
  } finally {
    server.close();
  }
});
