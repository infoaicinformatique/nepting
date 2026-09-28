// Verifications de non-regression executees DANS le conteneur jetable lance par
// smoke-test.sh. Ne pas lancer directement : ce script demarre /app/server.js
// sur une base NEUVE dans /tmp et n'approche jamais les donnees de production.
//
// Couvre les regles qui ne se voient pas a la lecture : les trois transports de
// la cle API, le plafond de pagination, les jokers LIKE neutralises, le refus
// des doublons de commercant, le sens des montants (remboursements et
// annulations deduits), l'absence de boucle de sauvegarde quand
// BACKUP_HOUR n'est pas defini, et le repli du WAL a l'arret.
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');

const PORT = 3998;
const KEY = 'cle-de-test-123';
const DATA = '/tmp/t';
const BACKUPS = DATA + '/backups';

let fail = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'OK   ' : 'ECHEC'} ${label}${detail ? ' -> ' + detail : ''}`);
  if (!ok) fail++;
};
const wait = ms => new Promise(r => setTimeout(r, ms));

function req(method, path, { headers = {}, body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (data && !h['content-type']) h['content-type'] = 'application/json';
    if (data) h['content-length'] = Buffer.byteLength(data);
    if (cookie) h.cookie = cookie;
    const r = http.request({ host: '127.0.0.1', port: PORT, path, method, headers: h }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    });
    r.on('error', reject);
    r.setTimeout(5000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data);
    r.end();
  });
}

const tx = (uuid, extra = {}) => ({
  uuid, transactionId: 1, amount: 1234, dateTime: '20260902120000',
  transactionStatus: 'ACCEPTED', transactionType: 'DEBIT', serialNumber: 'SN1',
  merchant: 'Brasserie', scheme: 'CB', ...extra
});

(async () => {
  fs.mkdirSync(DATA, { recursive: true });

  // BACKUP_HOUR volontairement ABSENT : c'est le cas qui bouclait a l'infini.
  const env = {
    ...process.env,
    DB_PATH: DATA + '/nepting.sqlite',
    BACKUP_DIR: BACKUPS,
    PORT: String(PORT),
    API_KEY: KEY,
    SESSION_SECRET: 'secret-de-test-suffisamment-long',
    AUTH_USER: 'admin',
    AUTH_PASS: 'motdepasse-test',
    LOG_LEVEL: 'info'
  };
  delete env.BACKUP_HOUR;

  const srv = spawn('node', ['/app/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  srv.stdout.on('data', d => logs += d);
  srv.stderr.on('data', d => logs += d);

  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await wait(200);
    try { up = (await req('GET', '/health')).status === 200; } catch { /* pas encore pret */ }
  }
  check('demarrage sans BACKUP_HOUR defini', up);
  if (!up) { console.log(logs); process.exit(1); }

  const planned = /"Next backup scheduled".*?"inMinutes":(\d+)/.exec(logs);
  check('planification de la sauvegarde a un delai positif', planned && Number(planned[1]) > 0,
    planned ? planned[1] + ' min' : 'ligne absente');

  // --- 1. Cle API : Bearer, x-api-key, apitoken ---
  const bearer = await req('POST', '/api/transactions',
    { headers: { authorization: 'Bearer ' + KEY }, body: { transactionList: [tx('uuid-bearer')] } });
  check('POST ingestion avec Authorization: Bearer -> 200', bearer.status === 200, 'recu ' + bearer.status);

  const xkey = await req('POST', '/api/transactions',
    { headers: { 'x-api-key': KEY }, body: { transactionList: [tx('uuid-xkey', { merchant: '100%' })] } });
  check('POST ingestion avec x-api-key -> 200', xkey.status === 200, 'recu ' + xkey.status);

  const token = await req('POST', '/api/transactions', { body: { apitoken: KEY, uuid: 'uuid-apitoken', amount: 500 } });
  check('POST ingestion avec apitoken dans le corps -> 200', token.status === 200, 'recu ' + token.status);

  const bad = await req('POST', '/api/transactions',
    { headers: { authorization: 'Bearer mauvaise-cle' }, body: { transactionList: [tx('uuid-nope')] } });
  check('Bearer invalide -> 503 (rejeu automatique)', bad.status === 503, 'recu ' + bad.status);

  const basic = await req('POST', '/api/transactions',
    { headers: { authorization: 'Basic ' + KEY }, body: { transactionList: [tx('uuid-basic')] } });
  check('Authorization: Basic refuse', basic.status === 503, 'recu ' + basic.status);

  // --- 2. Notification sans transaction exploitable ---
  const vide = await req('POST', '/api/transactions',
    { headers: { 'x-api-key': KEY }, body: { apitoken: KEY, champInconnu: 'x' } });
  check('notification non exploitable acquittee 200', vide.status === 200, 'recu ' + vide.status);
  await wait(200);
  check('...et signalee dans les logs',
    /Notification IPN sans transaction exploitable/.test(logs));
  check('...sans divulguer les valeurs du corps', !/cle-de-test-123/.test(logs));

  // --- 3. Session dashboard ---
  const loginBody = 'username=admin&password=' + encodeURIComponent('motdepasse-test');
  const login = await req('POST', '/login',
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: loginBody });
  const cookie = (login.headers['set-cookie'] || []).map(s => s.split(';')[0]).join('; ');
  check('login dashboard', !!cookie && login.status === 302, 'statut ' + login.status);

  // --- 4. Plafond de pagination ---
  const gros = JSON.parse((await req('GET', '/api/transactions?limit=5000000', { cookie })).body);
  check('?limit=5000000 plafonne a 500', gros.limit === 500, 'limit=' + gros.limit);
  const negatif = JSON.parse((await req('GET', '/api/transactions?page=-3&limit=-1', { cookie })).body);
  check('page/limit negatifs ramenes a page 1', negatif.page === 1 && negatif.limit >= 1,
    `page=${negatif.page} limit=${negatif.limit}`);
  const normal = JSON.parse((await req('GET', '/api/transactions?limit=50', { cookie })).body);
  check('limite usuelle du dashboard (50) intacte', normal.limit === 50, 'limit=' + normal.limit);

  // --- 5. Jokers LIKE ---
  const joker = JSON.parse((await req('GET', '/api/transactions?search=%25', { cookie })).body);
  check('recherche "%" traitee comme un caractere litteral',
    joker.total === 1 && joker.transactions[0].merchant === '100%',
    joker.total + ' resultat(s) sur ' + normal.total + ' transactions');
  const souligne = JSON.parse((await req('GET', '/api/transactions?search=_', { cookie })).body);
  check('recherche "_" ne ramene pas tout', souligne.total === 0, souligne.total + ' resultat(s)');
  // Une seule des trois transactions porte "Brasserie" : la deuxieme a pour
  // commercant "100%", la troisieme n'en a pas.
  const litteral = JSON.parse((await req('GET', '/api/transactions?search=Brasserie', { cookie })).body);
  check('recherche litterale toujours fonctionnelle', litteral.total === 1, litteral.total + ' resultat(s)');
  const partiel = JSON.parse((await req('GET', '/api/transactions?search=rasser', { cookie })).body);
  check('recherche partielle (sous-chaine) toujours fonctionnelle', partiel.total === 1, partiel.total + ' resultat(s)');
  const pct = JSON.parse((await req('GET', '/api/transactions?search=100%25', { cookie })).body);
  check('recherche "100%" retrouve bien le commercant "100%"', pct.total === 1, pct.total + ' resultat(s)');

  // --- 6. Doublon de commercant ---
  const m1 = await req('POST', '/api/merchants', { cookie, body: { merchantId: 'M123', label: 'Un' } });
  const m2 = await req('POST', '/api/merchants', { cookie, body: { merchantId: 'M123', label: 'Deux' } });
  check('premier commercant accepte', m1.status === 200, 'recu ' + m1.status);
  check('doublon refuse en 409', m2.status === 409, 'recu ' + m2.status + ' ' + m2.body);
  const merchants = JSON.parse((await req('GET', '/api/merchants', { cookie })).body);
  check('une seule ligne en base', merchants.length === 1, merchants.length + ' ligne(s)');

  // --- 6 bis. Sens des montants ---
  // Deja en base : deux DEBIT acceptes de 1234 (uuid-bearer, uuid-xkey) et une
  // transaction sans statut (uuid-apitoken), donc 2468 encaisses.
  const mouvements = [
    tx('uuid-credit', { transactionType: 'CREDIT', amount: 300 }),
    tx('uuid-credit-ancien', { transactionType: 'Credit', amount: 100 }),
    tx('uuid-annulation', { transactionType: 'REVERSAL_DEBIT', amount: 200 }),
    tx('uuid-autorisation', { transactionType: 'AUTHORIZATION', amount: 1000 }),
    tx('uuid-credit-refuse', { transactionType: 'CREDIT', amount: 50, transactionStatus: 'REFUSED' })
  ].map(t => ({ ...t, merchant: null }));
  const ingest = await req('POST', '/api/transactions',
    { headers: { 'x-api-key': KEY }, body: { transactionList: mouvements } });
  check('ingestion des remboursements et annulations', ingest.status === 200, 'recu ' + ingest.status);
  await req('POST', '/api/sessions', { headers: { 'x-api-key': KEY },
    body: { sessionNumber: 1, terminalIdentification: 'SN1', sessionDateTime: '20260902235900' } });

  const stats = JSON.parse((await req('GET', '/api/stats', { cookie })).body);
  check('montant net : remboursements et annulations deduits, autorisation ignoree',
    stats.totalAmount === 1868, 'recu ' + stats.totalAmount + ' (attendu 2468 - 300 - 100 - 200)');
  const schemes = JSON.parse((await req('GET', '/api/stats/schemes', { cookie })).body);
  const cb = schemes.find(s => s.scheme === 'CB');
  check('montant net par reseau', cb && cb.amount === 1868, 'recu ' + (cb && cb.amount));
  const remises = JSON.parse((await req('GET', '/api/sessions?splitByApp=1', { cookie })).body);
  const ventil = remises.sessions[0] && (remises.sessions[0].applications || []).find(a => a.scheme === 'CB');
  check('ventilation : debit sans remboursement, annulation ni autorisation',
    ventil && ventil.total_debit === 2468, 'recu ' + (ventil && ventil.total_debit));
  check('ventilation : remboursements acceptes seulement (CREDIT et Credit)',
    ventil && ventil.total_refund === 400, 'recu ' + (ventil && ventil.total_refund));

  // --- 7. Pas de boucle de sauvegarde ---
  await wait(3000);
  const files = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter(f => f.endsWith('.sqlite')) : [];
  check('une seule sauvegarde apres 3 s (pas de boucle)', files.length === 1, files.length + ' fichier(s)');

  // --- 8. Arret propre : WAL replie ---
  srv.kill('SIGTERM');
  await wait(1500);
  check('processus arrete', srv.exitCode !== null || srv.killed);
  check('fichier -wal replie a l\'arret', !fs.existsSync(DATA + '/nepting.sqlite-wal'));

  console.log(fail === 0 ? '\nTOUT PASSE' : `\n${fail} ECHEC(S)`);
  if (fail) console.log('\n--- logs ---\n' + logs);
  process.exit(fail === 0 ? 0 : 1);
})().catch(err => { console.error('ERREUR :', err.stack); process.exit(1); });
