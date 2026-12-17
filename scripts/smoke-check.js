// Verifications de non-regression executees DANS le conteneur jetable lance par
// smoke-test.sh. Ne pas lancer directement : ce script demarre /app/server.js
// sur une base NEUVE dans /tmp et n'approche jamais les donnees de production.
//
// Couvre les regles qui ne se voient pas a la lecture : les trois transports de
// la cle API, le plafond de pagination, les jokers LIKE neutralises, le refus
// des doublons de commercant, le sens des montants (remboursements et
// annulations deduits), les identifiants au-dela de 2^53 restitues sans
// arrondi, l'absence de boucle de sauvegarde quand
// BACKUP_HOUR n'est pas defini, le repli du WAL a l'arret, un /health qui
// lit reellement la base, le journal des notifications (filtre, detail,
// rejeu), le rapprochement des remises, le retrait de /api/servers et le
// perimetre visible (seuls les commercants declares en Configuration) et
// l'API de service de l'app Nextcloud.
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

// Le dashboard ne montre que les commercants declares : toutes les
// transactions de test portent celui-ci, declare apres le login.
const MERCHANT = '72166099212525217';

// transactionId distinct par transaction, comme chez Nepting : l'ISN est
// rapproche de l'IPN par cet identifiant.
let nextTransactionId = 1;
const tx = (uuid, extra = {}) => ({
  uuid, idMerchant: MERCHANT, transactionId: nextTransactionId++, amount: 1234, dateTime: '20260902120000',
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
    NEXTCLOUD_API_KEY: 'cle-nextcloud-456',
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

  const health = JSON.parse((await req('GET', '/health')).body);
  check('/health verifie la base', health.checks && health.checks.database === 'ok',
    JSON.stringify(health.checks));
  check('/health ne divulgue aucun chemin', !/\/app\/|\/tmp\//.test(JSON.stringify(health)));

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

  const token = await req('POST', '/api/transactions', { body: { apitoken: KEY, uuid: 'uuid-apitoken', idMerchant: MERCHANT, amount: 500 } });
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

  // --- 3 bis. Perimetre visible : commercants declares seulement ---
  const autre = await req('POST', '/api/transactions', { headers: { 'x-api-key': KEY },
    body: { transactionList: [tx('uuid-autre', { idMerchant: '72183167308417347', serialNumber: 'SN-AUTRE' })] } });
  check('IPN d\'un commercant non declare acquittee 200 (rien n\'est perdu)', autre.status === 200,
    'recu ' + autre.status);
  const avantDecl = JSON.parse((await req('GET', '/api/stats', { cookie })).body);
  check('sans commercant declare : dashboard vide et signale',
    avantDecl.total === 0 && avantDecl.merchantCount === 0,
    `total=${avantDecl.total} merchantCount=${avantDecl.merchantCount}`);
  // Saisi comme le portail Nepting l'affiche, numero de serveur compris.
  await req('POST', '/api/merchants', { cookie, body: { merchantId: MERCHANT + '--135', label: 'Test' } });
  await req('POST', '/api/merchants', { cookie, body: { merchantId: '72164558369718463', label: 'ISN' } });
  const visibles = JSON.parse((await req('GET', '/api/transactions?limit=50', { cookie })).body);
  check('commercant declare (suffixe serveur ignore) : ses transactions apparaissent',
    visibles.total === 3, visibles.total + ' transaction(s), attendu 3');
  check('commercant non declare : absent de la liste',
    !visibles.transactions.some(t => t.uuid === 'uuid-autre'));
  check('commercant non declare : detail introuvable',
    (await req('GET', '/api/transactions/uuid-autre', { cookie })).status === 404);
  const filtres = JSON.parse((await req('GET', '/api/filters', { cookie })).body);
  check('commercant non declare : absent des filtres',
    !filtres.terminals.some(t => t.serial_number === 'SN-AUTRE'));

  // --- 3 ter. API de service de l'app Nextcloud ---
  const svc = (path, { scope = '*', key = 'cle-nextcloud-456', method = 'GET' } = {}) => {
    const headers = { authorization: 'Bearer ' + key };
    if (scope !== null) headers['x-nepting-merchants'] = scope;
    return req(method, path, { headers });
  };
  check('service : cle invalide -> 401', (await svc('/api/stats', { key: 'mauvaise' })).status === 401);
  check('service : cle d\'ingestion refusee -> 401', (await svc('/api/stats', { key: KEY })).status === 401);
  check('service : perimetre absent -> 400', (await svc('/api/stats', { scope: null })).status === 400);
  check('service : perimetre invalide -> 400',
    (await svc('/api/stats', { scope: "1' OR 1=1" })).status === 400);
  check('service : ecriture refusee -> 403', (await svc('/api/merchants', { method: 'POST' })).status === 403);
  check('service : journal non expose -> 403', (await svc('/api/notifications')).status === 403);
  check('service : surveillance non exposee -> 403', (await svc('/api/monitoring')).status === 403);
  // Alertes seules, pour la tache d'alerte par e-mail de l'app Nextcloud.
  const svcAlerts = await svc('/api/monitoring/alerts');
  check('service : alertes lisibles pour l\'e-mail Nextcloud', svcAlerts.status === 200
    && Array.isArray(JSON.parse(svcAlerts.body).alerts), String(svcAlerts.status));
  const svcTout = JSON.parse((await svc('/api/transactions?limit=50')).body);
  check('service "*" : tous les commercants declares', svcTout.total === visibles.total,
    svcTout.total + ' / ' + visibles.total);
  const svcMoi = JSON.parse((await svc('/api/transactions?limit=50', { scope: MERCHANT })).body);
  check('service : perimetre d\'un commercant', svcMoi.total === 3, svcMoi.total + ' transaction(s)');
  const svcAutre = JSON.parse((await svc('/api/stats', { scope: '72164558369718463' })).body);
  check('service : commercant sans transaction -> 0, sans etat serveur',
    svcAutre.total === 0 && svcAutre.monitoring === undefined && svcAutre.notificationIssues === undefined,
    JSON.stringify({ total: svcAutre.total, monitoring: svcAutre.monitoring }));
  check('service : commercant non declare invisible meme attribue',
    JSON.parse((await svc('/api/stats', { scope: '72183167308417347' })).body).total === 0);
  check('service : fiche commercant hors perimetre -> 404',
    (await svc('/api/merchants/' + MERCHANT + '/info', { scope: '72164558369718463' })).status === 404);
  const svcMerch = JSON.parse((await svc('/api/merchants', { scope: MERCHANT })).body);
  check('service : liste des commercants restreinte', svcMerch.length === 1, svcMerch.length + ' commercant(s)');
  const apres = JSON.parse((await req('GET', '/api/transactions?limit=50', { cookie })).body);
  check('dashboard : perimetre leve apres une requete de service', apres.total === visibles.total);

  // --- 3 quater. Espaces de travail ---
  const wsCree = await req('POST', '/api/workspaces', { cookie,
    body: { name: 'Caisse 1', merchants: [], terminals: ['SN1'] } });
  check('espace : creation -> 201', wsCree.status === 201, wsCree.body);
  check('espace : nom requis -> 400',
    (await req('POST', '/api/workspaces', { cookie, body: { name: '', merchants: [MERCHANT] } })).status === 400);
  check('espace : sans session -> 401', (await req('GET', '/api/workspaces')).status === 401);
  check('espace : non expose a l\'app Nextcloud -> 403', (await svc('/api/workspaces')).status === 403);
  const parTpe = JSON.parse((await req('GET', '/api/transactions?limit=50&wst=SN1', { cookie })).body);
  check('espace : filtre par TPE', parTpe.total >= 1 && parTpe.total < visibles.total &&
    parTpe.transactions.every(t => t.serial_number === 'SN1'), parTpe.total + ' transaction(s)');
  const parCom = JSON.parse((await req('GET', '/api/stats?wsm=' + MERCHANT, { cookie })).body);
  check('espace : filtre par commercant', parCom.total === 3, parCom.total + ' transaction(s)');
  check('espace : parametre invalide -> 400',
    (await req('GET', '/api/stats?wst=' + encodeURIComponent('a b'), { cookie })).status === 400);
  const csvTpe = (await req('GET', '/api/transactions/export?wst=SN1', { cookie })).body.trim().split('\n');
  check('espace : l\'export suit l\'espace', csvTpe.length - 1 === parTpe.total, (csvTpe.length - 1) + ' ligne(s)');
  const svcEsp = JSON.parse((await svc('/api/stats?wsm=72183167308417347', { scope: MERCHANT })).body);
  check('espace : ne sort pas du perimetre de service', svcEsp.total === 0, svcEsp.total + ' transaction(s)');
  check('espace : journal ignore le parametre',
    (await req('GET', '/api/notifications?wst=SN1', { cookie })).status === 200);
  const wsId = JSON.parse(wsCree.body).id;
  check('espace : suppression', (await req('DELETE', '/api/workspaces/' + wsId, { cookie })).status === 200 &&
    JSON.parse((await req('GET', '/api/workspaces', { cookie })).body).workspaces.length === 0);
  // --- 3 quinquies. Ventilations ---
  const bd = await req('GET', '/api/stats/breakdown?by=terminal&from=20000101&to=20991231', { cookie });
  const bdJson = JSON.parse(bd.body);
  // Une transaction sans date (uuid-apitoken) n'appartient a aucune periode.
  const dates = visibles.transactions.filter(t => t.date_time).length;
  check('ventilation : total egal au perimetre date', bd.status === 200 && bdJson.totals.count === dates,
    bdJson.totals && bdJson.totals.count + ' / ' + dates);
  check('ventilation : lignes additionnees = total',
    bdJson.rows.reduce((a, r) => a + r.count, 0) === bdJson.totals.count);
  const bdSplit = JSON.parse((await req('GET',
    '/api/stats/breakdown?by=merchant&split=contract&from=20000101&to=20991231', { cookie })).body);
  check('ventilation par contrat dans chaque commercant : somme = total',
    bdSplit.split === 'contract' && bdSplit.rows.every(r => 'contract' in r) &&
    bdSplit.rows.reduce((a, r) => a + r.net, 0) === bdSplit.totals.net);
  check('ventilation : split inconnu -> 400',
    (await req('GET', '/api/stats/breakdown?by=merchant&split=x&from=20260101&to=20260131', { cookie })).status === 400);
  check('ventilation : dimension inconnue -> 400',
    (await req('GET', '/api/stats/breakdown?by=x&from=20260101&to=20260131', { cookie })).status === 400);
  check('ventilation : periode inversee -> 400',
    (await req('GET', '/api/stats/breakdown?by=merchant&from=20260201&to=20260101', { cookie })).status === 400);
  const bdTx = await req('GET', '/api/stats/breakdown/transactions?by=merchant&from=20000101&to=20991231', { cookie });
  const bdTxJson = JSON.parse(bdTx.body);
  check('ventilation : transactions du total = total de la ventilation',
    bdTx.status === 200 && bdTxJson.totals.count === bdJson.totals.count && bdTxJson.totals.net === bdJson.totals.net);
  check('ventilation : transactions, types en JSON invalide -> 400',
    (await req('GET', '/api/stats/breakdown/transactions?by=merchant&contracts=CB&from=20000101&to=20991231', { cookie })).status === 400);
  check('ventilation : transactions, plafond hors bornes -> 400',
    (await req('GET', '/api/stats/breakdown/transactions?by=merchant&from=20000101&to=20991231&limit=0', { cookie })).status === 400 &&
    (await req('GET', '/api/stats/breakdown/transactions?by=merchant&from=20000101&to=20991231&limit=10001', { cookie })).status === 400);
  const bdTxOne = JSON.parse((await req('GET', '/api/stats/breakdown/transactions?by=merchant&from=20000101&to=20991231&limit=1', { cookie })).body);
  const bdTxAll = JSON.parse((await req('GET', '/api/stats/breakdown/transactions?by=merchant&from=20000101&to=20991231&limit=10000', { cookie })).body);
  check('ventilation : transactions, plafond d\'export (toute la selection)',
    bdTxOne.transactions.length === 1 && bdTxOne.limit === 1 &&
    bdTxAll.transactions.length === bdTxAll.totals.count && bdTxAll.limit === 10000);
  check('ventilation : transactions, dimension inconnue -> 400',
    (await req('GET', '/api/stats/breakdown/transactions?by=x&from=20000101&to=20991231', { cookie })).status === 400);
  check('ventilation : transactions exposees a l\'app Nextcloud, dans le perimetre',
    JSON.parse((await svc('/api/stats/breakdown/transactions?by=contract&from=20000101&to=20991231', { scope: MERCHANT })).body)
      .transactions.every(t => t.id_merchant === MERCHANT));
  check('ventilation : periode a la minute (service 06:30 - 06:30)',
    (await req('GET', '/api/stats/breakdown?by=merchant&split=contract&from=202601010630&to=202601020629', { cookie })).status === 200);
  check('ventilation : heure invalide -> 400',
    (await req('GET', '/api/stats/breakdown?by=merchant&from=202601012460&to=202601020629', { cookie })).status === 400);
  check('ventilation : minutes inversees le meme jour -> 400',
    (await req('GET', '/api/stats/breakdown?by=merchant&from=202601010630&to=202601010629', { cookie })).status === 400);
  check('ventilation : exposee a l\'app Nextcloud, dans le perimetre',
    JSON.parse((await svc('/api/stats/breakdown?by=merchant&from=20000101&to=20991231', { scope: MERCHANT })).body)
      .rows.every(r => r.key === MERCHANT));
  const bdEsp = JSON.parse((await req('GET', '/api/stats/breakdown?by=contract&from=20000101&to=20991231&wst=SN1', { cookie })).body);
  check('ventilation : suit l\'espace de travail', bdEsp.totals.count === parTpe.total, bdEsp.totals.count + '');

  // Fusions de contrats : reglage du dashboard, hors API de service.
  const fusions = { merges: [{ name: 'CB', contracts: ['C1', 'C2'] }] };
  check('fusions : lecture sans session -> 401', (await req('GET', '/api/contract-merges')).status === 401);
  const putFusion = await req('PUT', '/api/contract-merges', { cookie, body: fusions });
  check('fusions : enregistrees', putFusion.status === 200 &&
    JSON.parse((await req('GET', '/api/contract-merges', { cookie })).body).merges[0].name === 'CB');
  check('fusions : contrat dans deux fusions -> 400', (await req('PUT', '/api/contract-merges', { cookie,
    body: { merges: [{ name: 'A', contracts: ['C1', 'C2'] }, { name: 'B', contracts: ['C2', 'C3'] }] } })).status === 400);
  check('fusions : refusees a l\'API de service', (await svc('/api/contract-merges')).status === 403);

  const sansEsp = JSON.parse((await req('GET', '/api/transactions?limit=50', { cookie })).body);
  check('espace : filtre leve sans parametre', sansEsp.total === visibles.total);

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
  const merchants = JSON.parse((await req('GET', '/api/merchants', { cookie })).body)
    .filter(m => m.merchant_id === 'M123');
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
    body: { sessionNumber: 1, terminalIdentification: 'SN1', sessionDateTime: '20260902235900',
      idMerchant: MERCHANT } });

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

  // --- 6 ter. Identifiants au-dela de 2^53 ---
  // Corps ecrit a la main : JSON.stringify arrondirait l'identifiant avant
  // meme l'envoi. La chaine piege verifie qu'un nombre dans un texte (avec
  // guillemet echappe) n'est pas touche.
  const bigTx = '{"apitoken":"' + KEY + '","transactionList":[{"uuid":"uuid-big","idMerchant":"' + MERCHANT + '",' +
    '"transactionId":72178301107438593,"amount":826,"tipsAmount":0,"dateTime":"20260902130000",' +
    '"transactionStatus":"ACCEPTED","transactionType":"DEBIT","serialNumber":"SN-BIG",' +
    '"privateData":"ref \\"x\\" 99999999999999999999"}]}';
  const bigPost = await req('POST', '/api/transactions', { body: bigTx });
  check('IPN avec transactionId > 2^53 acquittee 200', bigPost.status === 200, 'recu ' + bigPost.status);
  const bigRow = JSON.parse((await req('GET', '/api/transactions/uuid-big', { cookie })).body);
  check('transactionId restitue sans arrondi', bigRow.transaction_id === '72178301107438593',
    'recu ' + bigRow.transaction_id);
  check('...les autres nombres restent des nombres', bigRow.amount === 826, 'recu ' + JSON.stringify(bigRow.amount));
  check('...un nombre dans une chaine reste intact',
    bigRow.private_data === 'ref "x" 99999999999999999999', 'recu ' + bigRow.private_data);
  const bigList = JSON.parse((await req('GET', '/api/transactions?search=uuid-big', { cookie })).body);
  check('...aussi dans la liste et l\'export', bigList.transactions[0] &&
    bigList.transactions[0].transaction_id === '72178301107438593',
    'recu ' + (bigList.transactions[0] && bigList.transactions[0].transaction_id));

  const bigIsn = '{"apitoken":"' + KEY + '","sessionNumber":4242,"terminalIdentification":"T-BIG",' +
    '"idMerchant":72164558369718463,"sessionDateTime":"20260902140000","transactionList":[]}';
  const isnPost = await req('POST', '/api/sessions', { body: bigIsn });
  check('ISN avec idMerchant > 2^53 acquittee 200', isnPost.status === 200, 'recu ' + isnPost.status);
  const sessBig = JSON.parse((await req('GET', '/api/sessions?limit=50', { cookie })).body)
    .sessions.find(s => s.session_number === 4242);
  check('idMerchant de la remise restitue sans arrondi',
    sessBig && sessBig.id_merchant === '72164558369718463', 'recu ' + (sessBig && sessBig.id_merchant));

  // n8n relaie le corps brut, apitoken compris : il ne doit pas finir dans le
  // journal des notifications.
  // Connexion refermee aussitot : ouverte, elle empecherait le repli du WAL
  // verifie a l'arret (section 8).
  const lecture = new (require('better-sqlite3'))(DATA + '/nepting.sqlite', { readonly: true });
  const journal = lecture.prepare(
    "SELECT id, notification_type, substr(raw_body, 1, 80) AS debut FROM notification_log WHERE json_valid(raw_body) AND json_type(raw_body, '$.apitoken') IS NOT NULL").all();
  lecture.close();
  check('apitoken absent des corps journalises', journal.length === 0, JSON.stringify(journal));

  // --- 6 quater. Journal des notifications, surveillance, rapprochement ---
  // Deja en base : deux rejets de cle (Bearer invalide, Basic) et une IPN
  // acquittee sans transaction exploitable.
  const aRegarder = JSON.parse((await req('GET', '/api/notifications?issues=1', { cookie })).body);
  check('journal : rejets et IPN vide ressortent a regarder', aRegarder.total === 3,
    aRegarder.total + ' notification(s) : ' + aRegarder.notifications.map(n => n.http_status).join(','));
  check('journal : un rejet n\'est pas rejouable (corps non conserve)',
    aRegarder.notifications.filter(n => n.http_status === 503).every(n => n.replayable === 0));
  const tout = JSON.parse((await req('GET', '/api/notifications?type=IPN&limit=50', { cookie })).body);
  const ipnOk = tout.notifications.find(n => n.http_status === 200 && !n.issue);
  const detail = JSON.parse((await req('GET', '/api/notifications/' + ipnOk.id, { cookie })).body);
  check('journal : detail avec le corps recu', typeof detail.raw_body === 'string' && detail.raw_body.length > 0);
  check('journal : apitoken absent du detail', !/apitoken/.test(detail.raw_body));
  const rejeu = await req('POST', '/api/replay/' + ipnOk.id, { cookie });
  check('rejeu d\'une IPN du journal', rejeu.status === 200, 'recu ' + rejeu.status + ' ' + rejeu.body);
  const stats2 = JSON.parse((await req('GET', '/api/stats', { cookie })).body);
  check('rejeu sans doublon (upsert)', stats2.total === stats.total + 1,
    `${stats2.total} transactions (attendu ${stats.total + 1}, la seule nouvelle etant uuid-big)`);
  check('compteur du journal dans /api/stats', stats2.notificationIssues === 3,
    'recu ' + stats2.notificationIssues);

  const surv = await req('GET', '/api/monitoring', { cookie });
  const survBody = JSON.parse(surv.body);
  check('/api/monitoring repond', surv.status === 200 && survBody.health && Array.isArray(survBody.backups.files),
    'recu ' + surv.status);
  check('/api/monitoring : pas de webhook par defaut', survBody.config.webhookConfigured === false);
  check('/api/monitoring exige une session', (await req('GET', '/api/monitoring')).status === 401);

  const remisesR = JSON.parse((await req('GET', '/api/sessions?limit=50', { cookie })).body);
  check('chaque remise porte son rapprochement',
    remisesR.sessions.every(s => s.reconciliation && s.reconciliation.status),
    remisesR.sessions.map(s => s.reconciliation && s.reconciliation.status).join(','));

  check('/api/servers retire', (await req('GET', '/api/servers', { cookie })).status === 404);
  const tables = new (require('better-sqlite3'))(DATA + '/nepting.sqlite', { readonly: true });
  const servers = tables.prepare("SELECT name FROM sqlite_master WHERE name = 'servers'").all();
  tables.close();
  check('table servers supprimee', servers.length === 0);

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
