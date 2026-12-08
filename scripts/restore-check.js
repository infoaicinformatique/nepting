// Verifications executees DANS le conteneur jetable lance par test-restore.sh.
// Ne pas lancer directement : ce script attend /src monte en lecture seule sur
// le volume de donnees, et il ecrit dans /tmp/restore.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const SRC_DIR = '/src/backups';
// /app appartient a root alors que l'image tourne en tant que node : la
// restauration se fait dans une zone inscriptible du conteneur jetable.
const RESTORE_DIR = '/tmp/restore';
const DB_PATH = path.join(RESTORE_DIR, 'nepting.sqlite');
const PORT = process.env.PORT || 3999;

// Fournis par test-restore.sh depuis la base en production. Vides si le
// conteneur de production ne tourne pas : on se rabat alors sur les seules
// verifications internes a la sauvegarde.
const EXPECTED = JSON.parse(process.env.EXPECTED_COUNTS || '{}');
const EXPECTED_LAST = process.env.EXPECTED_LAST || '';
// servers n'y figure plus : table retiree le 04/12/2026 (jamais lue par le code).
const TABLES = ['transactions', 'sessions', 'notification_log', 'merchants'];

let failures = 0;
let warnings = 0;

function check(label, ok, detail) {
  console.log(`${ok ? 'OK   ' : 'ECHEC'} ${label}${detail ? ' -> ' + detail : ''}`);
  if (!ok) failures++;
}

function warn(label, detail) {
  console.log(`WARN  ${label}${detail ? ' -> ' + detail : ''}`);
  warnings++;
}

function info(label) {
  console.log(`      ${label}`);
}

function get(pathname, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: pathname, headers: cookie ? { cookie } : {} },
      res => {
        let d = '';
        res.on('data', c => d += c);
        res.on('end', () => resolve({ status: res.statusCode, body: d }));
      });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

function login() {
  const body = new URLSearchParams({
    username: process.env.AUTH_USER || '',
    password: process.env.AUTH_PASS || ''
  }).toString();
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/login', method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) }
    }, res => resolve((res.headers['set-cookie'] || []).map(s => s.split(';')[0]).join('; ')));
    req.on('error', reject);
    req.end(body);
  });
}

const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // --- 1. Restauration ---
  if (!fs.existsSync(SRC_DIR)) throw new Error(`${SRC_DIR} absent : mauvais volume monte ?`);
  const backups = fs.readdirSync(SRC_DIR)
    .filter(f => /^nepting-\d{8}-\d{6}\.sqlite$/.test(f))
    .sort();
  if (!backups.length) throw new Error('aucune sauvegarde a restaurer');

  const chosen = process.env.BACKUP_FILE || backups[backups.length - 1];
  if (!backups.includes(chosen)) throw new Error(`sauvegarde introuvable : ${chosen}`);

  fs.mkdirSync(RESTORE_DIR, { recursive: true });
  fs.copyFileSync(path.join(SRC_DIR, chosen), DB_PATH);
  console.log(`Sauvegarde restauree : ${chosen} (${fs.statSync(DB_PATH).size} octets)`);
  console.log(`${backups.length} sauvegarde(s) dans le volume\n`);

  // --- 2. La base restauree est-elle saine ? ---
  const db = new Database(DB_PATH, { readonly: true });
  check('integrity_check', db.pragma('integrity_check')[0].integrity_check === 'ok');
  check('foreign_key_check', db.pragma('foreign_key_check').length === 0);

  for (const table of TABLES) {
    let got;
    try {
      got = db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    } catch (err) {
      check(`table ${table}`, false, err.message);
      continue;
    }
    if (table in EXPECTED) {
      check(`${table} : ${got} ligne(s)`, got === EXPECTED[table], got === EXPECTED[table] ? null : `attendu ${EXPECTED[table]}`);
    } else {
      info(`${table} : ${got} ligne(s) (pas de reference de comparaison)`);
    }
  }

  const last = db.prepare('SELECT MAX(date_time) m FROM transactions').get().m;
  if (EXPECTED_LAST) {
    check(`derniere transaction ${last}`, last === EXPECTED_LAST, last === EXPECTED_LAST ? null : `attendu ${EXPECTED_LAST}`);
  } else {
    info(`derniere transaction : ${last}`);
  }

  // Le hash vit dans app_settings : une sauvegarde qui raterait cette table
  // donnerait un dashboard inaccessible apres restauration.
  const hasHash = db.prepare("SELECT COUNT(*) c FROM app_settings WHERE key = 'auth_password_hash'").get().c;
  check('hash du mot de passe present', hasHash === 1);
  // Le dashboard ne montre que les commercants declares (vues visible_* de
  // database.js) : le total attendu de l'API se calcule avec la meme regle,
  // sinon une transaction d'un commercant non declare faisait echouer la
  // comparaison alors que la sauvegarde est complete.
  const visibleTx = db.prepare(`SELECT COUNT(*) c FROM transactions WHERE id_merchant IN (
    SELECT trim(CASE WHEN instr(merchant_id, '--') > 0
      THEN substr(merchant_id, 1, instr(merchant_id, '--') - 1) ELSE merchant_id END) FROM merchants)`).get().c;
  db.close();

  // --- 3. L'application demarre-t-elle sur la base restauree ? ---
  console.log('\nDemarrage de l\'application sur la base restauree...');
  const srv = spawn('node', ['/app/server.js'], {
    // BACKUP_HOUR decale : le conteneur jetable ne doit pas se mettre a
    // sauvegarder la sauvegarde.
    env: { ...process.env, DB_PATH, PORT: String(PORT), BACKUP_HOUR: '3' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  srv.stdout.on('data', d => out += d);
  srv.stderr.on('data', d => out += d);

  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    await wait(200);
    try { up = (await get('/health')).status === 200; } catch { /* pas encore en ecoute */ }
  }
  check('GET /health', up);

  if (up) {
    const anon = await get('/api/transactions');
    check('GET /api/transactions sans session -> 401', anon.status === 401, `recu ${anon.status}`);

    const cookie = await login();
    if (!cookie) {
      // Le mot de passe fait foi en base : s'il a ete change via le dashboard,
      // AUTH_PASS du .env ne correspond plus. Ce n'est pas un defaut de la
      // sauvegarde, mais les verifications suivantes ne sont pas jouees.
      warn('login sur la base restauree', 'AUTH_PASS du .env ne correspond pas au hash en base');
    } else {
      check('login sur la base restauree', true);
      const tx = await get('/api/transactions?limit=5', cookie);
      const parsed = JSON.parse(tx.body);
      // Les lignes de la table ont deja ete comparees a la production plus
      // haut ; ici on verifie que l'API sert bien le perimetre visible.
      const expectedTx = visibleTx;
      check(`GET /api/transactions -> ${parsed.total} transaction(s)`,
        tx.status === 200 && (expectedTx === undefined || parsed.total === expectedTx));

      const stats = JSON.parse((await get('/api/stats', cookie)).body);
      check(`GET /api/stats -> total ${stats.total}`,
        expectedTx === undefined ? Number.isInteger(stats.total) : stats.total === expectedTx);
      check('anomalies calculees', !!stats.anomalies);
    }
  }

  srv.kill('SIGTERM');
  await wait(500);
  if (!up) console.log('\n--- logs du serveur ---\n' + out);

  const suffix = warnings ? ` (${warnings} avertissement(s))` : '';
  console.log(`\n${failures === 0 ? 'RESTAURATION VALIDEE' + suffix : failures + ' VERIFICATION(S) EN ECHEC'}`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(err => {
  console.error('ERREUR :', err.message);
  process.exit(1);
});
