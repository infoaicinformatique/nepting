// Verifications de l'interface : app.js est reellement execute contre
// public/index.html dans un DOM simule, avec fetch et Chart.js bouchonnes.
//
// Ce que ca attrape et que la lecture du code ne montre pas : un identifiant
// disparu du HTML, un gabarit qui ne produit plus la classe attendue, une
// erreur levee au premier rendu, une configuration Chart.js incoherente avec
// le conteneur a hauteur fixe.
//
// Prerequis : jsdom. Il n'est pas une dependance du projet (l'application n'en
// a que deux) : installe-le a cote, par exemple
//   npm install jsdom@24 --prefix /tmp/nepting-ui-check
//   NODE_PATH=/tmp/nepting-ui-check/node_modules node scripts/ui-check.js

const fs = require('fs');
const path = require('path');

let JSDOM;
try {
  ({ JSDOM } = require('jsdom'));
} catch (err) {
  console.error('jsdom introuvable. Voir l\'entete de ce fichier pour l\'installer.');
  process.exit(2);
}

const ROOT = path.join(__dirname, '..', 'app', 'public');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

let fail = 0;
function check(label, ok, detail) {
  console.log(`${ok ? 'OK   ' : 'ECHEC'} ${label}${detail ? ' -> ' + detail : ''}`);
  if (!ok) fail++;
}

// --- Reponses d'API simulees, au format reel des routes du dashboard ---

const spark = [31, 28, 44, 39, 52, 61, 47, 35, 42, 58, 66, 74].map((count, i) => ({
  day: '2026082' + (i % 10),
  count,
  amount: count * 2750
}));

const tx = (uuid, status, amount) => ({
  uuid, transaction_status: status, transaction_type: 'DEBIT',
  amount, tips_amount: 0, date_time: '20260902120000',
  scheme: 'CB', mean_of_payment: '541333......1513', input_mode: 'EMV_CONTACTLESS',
  serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir', nlpa: '008',
  merchant: 'Brasserie', authorisation_number: '046512'
});

const ROUTES = {
  '/api/stats': {
    total: 74, totalAmount: 204160, accepted: 71, refused: 3,
    tips: 3100, tipsCount: 14, terminals: 3,
    todayTotal: 12, todayAmount: 34210,
    spark,
    anomalies: {
      highRefusalRate: true, refusalRate: '32.4', refusalThreshold: 30,
      inactiveTerminals: [{ serial_number: 'SN2', pos_alias: 'Terrasse', last_transaction: '20260902061200' }],
      inactiveThresholdHours: 4
    },
    monitoring: [{ key: 'backup', level: 'critical', title: 'Sauvegarde en defaut', message: 'Derniere sauvegarde en echec : disque plein' }],
    notificationIssues: 2
  },
  '/api/filters': {
    types: ['DEBIT', 'REFUND'],
    schemes: ['CB', 'VISA'],
    merchants: [{ id_merchant: '72156629945503929', merchant: 'SARL <b>CEASAR', label: null },
      { id_merchant: '111', merchant: 'Autre', label: 'Hailey DEV' }],
    terminals: [{ serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir', nlpa: '<s>008',
      id_merchant: '72156629945503929' },
      { serial_number: 'SN3', model: 'A920PRO', pos_alias: 'Bar', id_merchant: '72156629945503929' }]
  },
  '/api/transactions': {
    transactions: [Object.assign(tx('u1', 'ACCEPTED', 2680), { note_count: 2 }), tx('u2', 'REFUSED', 1290), tx('u3', 'ACCEPTED', 860)],
    total: 3, page: 1, limit: 50, pages: 1
  },
  '/api/sessions': {
    sessions: [{
      id: 7, session_number: 184, terminal_identification: 'SN1', session_date_time: '20260902020000',
      first_transaction_time: '20260902081500', last_transaction_time: '20260902121000',
      merchant_name: '2583', merchant_label: 'Brasserie', nb_trs: 4, total_amount_debit: 7755, total_amount_refund: 0,
      status: 'CLOSED', currency: 'EUR',
      reconciliation: { status: 'ecart', tx_count: 3, debit: 6465, refund: 0, debit_gap: 1290, refund_gap: 0 }
    }],
    total: 1, page: 1, limit: 50, pages: 1
  },
  '/api/sessions/7': {
    id: 7, session_number: 184, terminal_identification: 'SN1', session_date_time: '20260902020000',
    first_transaction_time: '20260902081500', last_transaction_time: '20260902121000',
    merchant_name: 'Brasserie', nb_trs: 4, nb_debit: 3, nb_refund: 0,
    total_amount_debit: 7755, total_amount_refund: 0, status: 'CLOSED', currency: 'EUR',
    full_receipt: 'NEPTING\nTELECOLLECTE\n',
    reconciliation: { status: 'ecart', tx_count: 3, debit: 6465, refund: 0, debit_gap: 1290, refund_gap: 0 }
  },
  '/api/sessions/7/transactions': {
    transactions: [
      tx('tx-a', 'ACCEPTED', 2680), tx('tx-b', 'REFUSED', 1290),
      tx('tx-c', 'ACCEPTED', 860), tx('tx-d', 'ACCEPTED', 4215)
    ],
    total: 4
  },
  // Transactions d'une ligne de ventilation (clic sur une ligne).
  '/api/stats/breakdown/transactions': {
    transactions: [{ uuid: 'tx-b', serial_number: 'SN1', nlpa: '008', merchant: '<i>Brasserie', id_merchant: 'M1',
      payment_type: 'CB/CONTACT', mean_of_payment: '############0382', transaction_type: 'DEBIT',
      transaction_status: 'ACCEPTED', amount: 1000, tips_amount: 150, authorisation_number: '418135', date_time: '20261209100000' }],
    totals: { count: 3, accepted: 3, refused: 0, net: 1000 }, limit: 500
  },
  '/api/transactions/tx-b': Object.assign(tx('tx-b', 'REFUSED', 1290),
    { merchant_ticket: 'GINA\nTICKET COMMERCANT\n<img src=x>',
      notes: [
        { id: 5, author: '<b>Alice', created_at: '2026-12-10 08:00:00', body: 'Rembourse <img src=x>', mine: true },
        { id: 6, author: 'Bob', created_at: '2026-12-10 09:00:00', body: 'Vu avec le gerant', mine: false }
      ] }),
  // Remarques : ajout (reponse du serveur) et suppression.
  '/api/transactions/tx-b/notes': { id: 9, author: 'Moi', created_at: '2026-12-11 10:00:00', body: 'Nouvelle remarque', mine: true },
  '/api/transactions/tx-b/notes/5': { success: true },
  '/api/stats/daily': [
    { day: '20260902', count: 12, accepted: 11, refused: 1, amount: 34210 },
    { day: '20260901', count: 66, accepted: 64, refused: 2, amount: 181000 }
  ],
  '/api/stats/schemes': [
    { scheme: 'CB', count: 38, amount: 104000 },
    { scheme: 'VISA', count: 19, amount: 61200 },
    { scheme: 'MASTERCARD', count: 12, amount: 38450 }
  ],
  '/api/stats/terminals': [
    { serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir', nlpa: '008', id_merchant: '72156629945503929', count: 34, amount: 90000, last_transaction: '20260902120000' },
    { serial_number: 'SN2', model: 'Saturn1000F2', pos_alias: 'Terrasse', count: 18, amount: 50000, last_transaction: '20260902061200' }
  ],
  '/api/merchants': [{ id: 1, merchant_id: '24*****06', label: 'Brasserie du Port' }],
  '/api/stats/breakdown': {
    by: 'terminal', from: '20261201', to: '20261209',
    rows: [
      { key: 'CB/SANS_CONTACT', label: 'CB/SANS_CONTACT', detail: 'Brasserie', count: 3, accepted: 2, refused: 1,
        debit: 3000, refund: 500, net: 2500, tips: 200 },
      { key: '<b>AMEX', label: '<b>AMEX', detail: 'Brasserie', count: 1, accepted: 1, refused: 0,
        debit: 2500, refund: 0, net: 2500, tips: 0 }
    ],
    totals: { count: 4, accepted: 3, refused: 1, debit: 5500, refund: 500, net: 5000, tips: 200 }
  },
  // Fusion des deux contrats de la ventilation ci-dessus.
  '/api/contract-merges': { merges: [{ name: 'Cartes', contracts: ['CB/SANS_CONTACT', '<b>AMEX'] }] },
  // Fusions du favori jamais reglees : regles par defaut.
  '/api/favorite-merges': { merges: null },
  // Preferences d'affichage vides : le parcours part d'un filtre vierge.
  '/api/view-preferences': {},
  // Fiche terminal, avec des valeurs a echapper.
  '/api/terminals/SN1': {
    serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir', nlpa: '008', id_merchant: '72156629945503929',
    merchant: '<i>BRASSERIE', label: 'Brasserie <b>du Port</b>', application_name: 'Payment',
    first_transaction: '20261101090000', last_transaction: '20261209190000', tx_count: 34,
    last30: { count: 10, accepted: 9, refused: 1, net: 12345, active_days: 4 },
    transactions: [{ uuid: 'u-1', transaction_id: '1', date_time: '20261209190000', amount: 1200,
      transaction_type: '<s>DEBIT', transaction_status: 'ACCEPTED', scheme: 'CB', input_mode: 'EMV_CONTACTLESS' }],
    sessions: [{ id: 7, session_number: 12, session_date_time: '20261208230000', nb_trs: 3, total_amount_debit: 5000,
      total_amount_refund: 0, status: 'UPLOADED', reconciliation: { status: 'ecart', debit_gap: 800, refund_gap: 0 } }]
  },
  '/api/workspaces': { workspaces: [{ id: 1, name: 'Terrasse', merchants: [], terminals: ['SN2'] }] },
  '/api/monitoring': {
    health: { status: 'degraded', checks: { database: 'ok', disk: 'ok', backup: 'failed' } },
    alerts: [{ key: 'backup', level: 'critical', title: 'Sauvegarde en defaut', message: 'disque plein' }],
    config: { webhookConfigured: false, checkMinutes: 5, silenceHours: 0,
      activeHours: { start: 8, end: 20 }, activeDays: [1, 2, 3, 4, 5, 6], diskMinFreeMb: 500 },
    backups: { retentionDays: 7, hour: 2, lastFailure: { at: '2026-12-04T01:00:00Z', error: 'disque plein' },
      files: [{ file: 'nepting-20261203-020000.sqlite', size: 204800, mtime: '2026-12-03T01:00:00.000Z' }] }
  },
  '/api/notifications': {
    notifications: [
      { id: 3, notification_type: 'IPN', source_ip: '172.18.0.5', http_status: 503,
        processing_notes: 'Rejet : cle API invalide ou absente', created_at: '2026-12-04 08:15:00',
        replayable: 0, size: null, issue: 1 },
      { id: 2, notification_type: 'IPN', source_ip: '172.18.0.5', http_status: 200,
        processing_notes: 'inserted=0 updated=0 total=0', created_at: '2026-12-04 08:10:00',
        replayable: 1, size: 40, issue: 1 },
      { id: 1, notification_type: 'ISN', source_ip: '172.18.0.5', http_status: 200,
        processing_notes: 'sessionId=7 txInserted=0 txUpdated=4', created_at: '2026-12-04 07:00:00',
        replayable: 1, size: 2048, issue: 0 }
    ],
    total: 3, issueCount: 2, page: 1, limit: 50, pages: 1
  },
  '/api/notifications/2': {
    id: 2, notification_type: 'IPN', source_ip: '172.18.0.5', http_status: 200,
    processing_notes: 'inserted=0 updated=0 total=0', created_at: '2026-12-04 08:10:00',
    raw_body: '{"champInconnu":"<img src=x onerror=alert(1)>"}'
  }
};

const fetched = [];
function respond(url) {
  fetched.push(String(url));
  const pathname = String(url).split('?')[0];
  let body = Object.prototype.hasOwnProperty.call(ROUTES, pathname) ? ROUTES[pathname] : null;

  // La ventilation par reseau produit une ligne par reseau, avec un gabarit
  // distinct : c'est une branche a part entiere, elle doit etre servie.
  if (pathname === '/api/sessions' && /splitByApp=1/.test(String(url))) {
    body = {
      ...body,
      sessions: body.sessions.map(s => ({
        ...s,
        applications: [
          { scheme: 'CB', nb_trs: 3, total_debit: 6465, total_refund: 0 },
          { scheme: 'VISA', nb_trs: 1, total_debit: 1290, total_refund: 0 }
        ]
      }))
    };
  }

  // Ventilation decoupee par contrat (mode par commercant, favori) : une
  // ligne par couple commercant / type de paiement.
  if (pathname === '/api/stats/breakdown' && /split=contract/.test(String(url))) {
    // Second niveau (commercant > TPE) : le TPE de chaque ligne en plus.
    const sub = /sub=terminal/.test(String(url)) ? { sub_key: 'SN1', sub_label: '<u>SN1 (008)', sub_detail: 'Saturn' } : {};
    const line = (contract, net) => Object.assign({ key: 'M1', label: '<i>Brasserie', detail: 'M1', contract,
      count: 1, accepted: 1, refused: 0, debit: net, refund: 0, net, tips: 0 }, sub);
    body = {
      by: 'merchant', split: 'contract',
      rows: [line('CB/CONTACT', 1000), line('VISA/SANS_CONTACT', 500), line('AMEX/CONTACT', 300),
        line('AMEX/SANS_CONTACT', 200), line('CB/PISTE', 100)],
      totals: { count: 5, accepted: 5, refused: 0, debit: 2100, refund: 0, net: 2100, tips: 0 }
    };
  }

  return Promise.resolve({
    ok: body !== null,
    status: body !== null ? 200 : 404,
    json: () => Promise.resolve(body === null ? { error: 'not found' } : body)
  });
}

// --- Mise en place du DOM ---

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const doc = window.document;

const errors = [];
window.addEventListener('error', e => errors.push(e.message));
window.console.error = (...args) => errors.push(args.join(' '));

// Chart.js bouchonne : on retient les configurations pour les verifier.
const charts = [];
window.Chart = function (canvas, config) {
  charts.push({ id: canvas && canvas.id, config });
  this.destroy = function () {};
};

// Ecritures (PUT des preferences...) : retenues avec leur corps.
const sent = [];
window.fetch = (url, opts) => {
  if (opts && opts.method && opts.method !== 'GET') sent.push({ url: String(url), method: opts.method, body: opts.body });
  return respond(url);
};

// Telechargements (exports CSV/PDF) : on retient les fichiers produits.
const downloads = [];
window.URL.createObjectURL = blob => { downloads.push(blob); return 'blob:test'; };
window.URL.revokeObjectURL = () => {};
// jsdom n'implemente pas la navigation declenchee par <a download> : le
// clic sur un lien blob: est neutralise (le fichier est deja retenu).
const realAnchorClick = window.HTMLAnchorElement.prototype.click;
window.HTMLAnchorElement.prototype.click = function () {
  if (!/^blob:/.test(this.href)) realAnchorClick.call(this);
};
const blobBytes = blob => new Promise(res => {
  const r = new window.FileReader();
  r.onload = () => res(Buffer.from(r.result));
  r.readAsArrayBuffer(blob);
});

const timers = [];
const realSetInterval = window.setInterval;
window.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); timers.push(t); return t; };

// Le `const App` de app.js vit en portee de script : on le republie pour le
// test, mais tout ce qui suit passe par de vrais clics, donc par la
// delegation d'evenements.
window.eval(appJs + '\n;window.App = App;');

// Pas de dispatch manuel de DOMContentLoaded : jsdom emet le sien apres le
// retour du constructeur, donc apres cette evaluation. En ajouter un second
// ferait tourner init() deux fois et doublerait tous les ecouteurs.

const $ = sel => doc.querySelector(sel);
const $$ = sel => Array.from(doc.querySelectorAll(sel));

setTimeout(() => {
  // --- 1. Premier rendu ---
  check('aucune erreur au premier rendu', errors.length === 0, errors.join(' | '));

  // --- 2. Tuiles KPI ---
  const kpis = $$('#statsCards .kpi');
  check('six tuiles KPI rendues', kpis.length === 6, kpis.length + ' tuile(s)');
  check('sparklines sur les tuiles a serie', $$('#statsCards .spark').length === 2,
    $$('#statsCards .spark').length + ' sparkline(s)');
  check('point de fin marque sur la sparkline', $$('#statsCards .spark-dot').length === 2);
  check('aire de la sparkline ancree au bas', ($('#statsCards .spark-area') || {}).getAttribute &&
    /,44 /.test($('#statsCards .spark-area').getAttribute('points')),
    ($('#statsCards .spark-area') || {}).getAttribute
      ? $('#statsCards .spark-area').getAttribute('points').slice(0, 14) + '...' : 'absente');
  check('puces de variation calculees', $$('#statsCards .delta').length === 2,
    $$('#statsCards .delta').length + ' puce(s)');
  check('variation du jour orientee a la hausse',
    !!$('#statsCards .delta-up'), ($('#statsCards .delta') || {}).textContent);
  check('tuile Refusees en alerte', !!$('#statsCards .kpi.anomaly') && !!$('#statsCards .warning-icon'));
  check('compteur du rail alimente', $('#countTransactions').textContent === '74',
    '"' + $('#countTransactions').textContent + '"');

  // --- 3. Bandeaux d'anomalie ---
  const alerts = $$('#anomalyBar .anomaly-bar');
  check('trois bandeaux d\'anomalie (dont la surveillance)', alerts.length === 3, alerts.length + ' bandeau(x)');
  check('alerte de surveillance affichee', /Sauvegarde en defaut/.test($('#anomalyBar').textContent));
  check('compteur du journal dans le rail', $('#countNotifIssues').textContent === '2',
    '"' + $('#countNotifIssues').textContent + '"');
  check('bandeau de refus en variante critique', !!$('#anomalyBar .anomaly-bar.critical'));
  check('bandeau structure (icone + titre + detail)',
    !!$('#anomalyBar .alert-icon') && !!$('#anomalyBar .alert-title') && !!$('#anomalyBar .alert-detail'));
  check('terminal inactif nomme dans le detail',
    /Terrasse/.test($('#anomalyBar').textContent), $('#anomalyBar .alert-detail').textContent);

  // --- 4. Tableau des transactions ---
  const rows = $$('#txBody tr');
  check('trois lignes de transaction', rows.length === 3, rows.length + ' ligne(s)');
  check('ligne refusee marquee d\'un lisere', $$('#txBody tr.refused').length === 1,
    $$('#txBody tr.refused').length + ' ligne(s)');
  check('statut en pastille, pas en etiquette pleine',
    $$('#txBody .status-ok').length === 2 && $$('#txBody .status-ko').length === 1);
  check('aucune ancienne etiquette de statut', $$('#txBody .badge-accepted, #txBody .badge-refused').length === 0);
  check('montants alignes a droite', $$('#txBody td.amount').length >= 3);
  // Remarque : petit marqueur dans la premiere colonne de la ligne concernee.
  const flags = $$('#txBody .note-flag');
  check('marqueur de remarque sur la seule ligne annotee', flags.length === 1 &&
    flags[0].closest('td') === rows[0].querySelector('td') && flags[0].getAttribute('title') === '2 remarques',
    flags.length + ' marqueur(s)');
  // NLPA entre parentheses apres le nom du TPE, dans la liste et le filtre.
  check('colonne Terminal : NLPA entre parentheses', /Comptoir \(008\)/.test($('#txBody').textContent));
  // TPE a cocher, sous l'intitule de leur enseigne, tries par nom.
  const termItems = $$('#filterTerminalList .cc-item').map(l => l.textContent);
  check('filtre Terminal : cases groupees par enseigne, NLPA puis numero de serie, echappe',
    $$('#filterTerminalList .cc-section-label').map(l => l.textContent).join('|') === 'SARL <b>CEASAR'
      && termItems.join('|') === 'BarSN3|Comptoir (<s>008)SN1' && !$('#filterTerminalList b'),
    termItems.join(' | '));
  check('filtre Terminal : "Tous" sans coche', $('#filterTerminalBtn').textContent === 'Tous');
  // Filtre Commercant a cocher : nom (ou libelle de Configuration) puis
  // identifiant exact, plusieurs commercants a la fois, et liste des TPE
  // restreinte aux commercants coches.
  const merchantBoxes = () => $$('#filterMerchantList input[type=checkbox]');
  const merchantItems = $$('#filterMerchantList .cc-item').map(l => l.textContent);
  check('filtre Commercant : une case par commercant, nom puis identifiant, echappe',
    merchantBoxes().length === 2 && merchantItems.includes('SARL <b>CEASAR72156629945503929')
      && merchantItems.includes('Hailey DEV111'), merchantItems.join(' | '));
  check('filtre Commercant : "Tous" sans coche', $('#filterMerchantBtn').textContent === 'Tous');
  $('#filterMerchantBtn').click();
  check('filtre Commercant : le bouton ouvre le menu', $('#filterMerchantMenu').classList.contains('open')
    && $('#filterMerchantBtn').getAttribute('aria-expanded') === 'true');
  const pick = (value, on) => {
    const box = merchantBoxes().find(b => b.value === value);
    box.checked = on;
    box.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  pick('111', true);
  check('commercant sans TPE : aucun TPE a cocher', $$('#filterTerminalList input').length === 0,
    $$('#filterTerminalList input').length + ' case(s)');
  check('un commercant coche : son nom sur le bouton', $('#filterMerchantBtn').textContent === 'Hailey DEV · 111');
  pick('72156629945503929', true);
  check('deux commercants coches : valeur jointe par virgule',
    $('#filterMerchant').value.split(',').sort().join(',') === '111,72156629945503929', $('#filterMerchant').value);
  check('deux commercants coches : les TPE de l\'un restent proposes', $$('#filterTerminalList input').length === 2);
  check('deux commercants coches : leur nombre sur le bouton', /^2 commer/.test($('#filterMerchantBtn').textContent),
    $('#filterMerchantBtn').textContent);
  window.document.body.click();
  check('clic hors du menu : il se referme', !$('#filterMerchantMenu').classList.contains('open'));
  $('[data-action="clearMerchantPicker"]').click();
  check('Tout decocher vide la selection', $('#filterMerchant').value === '' && merchantBoxes().every(b => !b.checked));

  // --- 5. Puces de filtres ---
  check('aucune puce sans filtre actif', $('#filterChips').hidden);
  $('#filterStatus').value = 'REFUSED';
  $('#filterSearch').value = 'Brasserie';
  $('[data-action="applyFilters"]').click();

  setTimeout(() => {
    check('puces affichees apres filtrage', !$('#filterChips').hidden);
    check('deux puces actives', $$('#filterChips .chip').length === 2,
      $$('#filterChips .chip').length + ' puce(s)');
    check('libelle metier et non valeur d\'API',
      /Refusees/.test($('#filterChips').textContent) && !/REFUSED/.test($('#filterChips').textContent),
      $('#filterChips').textContent.trim());
    check('chaque puce porte son bouton de retrait',
      $$('#filterChips .chip button[data-action="clearFilter"]').length === 2);

    // Retrait d'un filtre par sa puce
    $('#filterChips .chip button').click();
    setTimeout(() => {
      check('le retrait d\'une puce vide bien le filtre', $('#filterStatus').value === '');
      check('une seule puce restante', $$('#filterChips .chip').length === 1,
        $$('#filterChips .chip').length + ' puce(s)');

      // --- 6. Navigation ---
      const statsTab = $('.tab[data-tab="stats"]');
      statsTab.click();

      setTimeout(() => {
        check('section Statistiques affichee', $('#section-stats').classList.contains('active'));
        check('en-tete suit la section', $('#pageTitle').textContent === 'Statistiques' &&
          $('#pageEyebrow').textContent === 'Suivi',
          $('#pageEyebrow').textContent + ' / ' + $('#pageTitle').textContent);

        // --- 7. Graphiques ---
        const byId = Object.fromEntries(charts.map(c => [c.id, c.config]));
        check('trois graphiques construits', charts.length === 3, charts.length + ' graphique(s)');
        check('terminaux : NLPA entre parentheses (graphique et tableau)',
          byId.chartTerminals && byId.chartTerminals.data.labels[0] === 'Comptoir (008)' &&
          /Comptoir \(008\)/.test($('#tableTerminals').textContent),
          byId.chartTerminals && byId.chartTerminals.data.labels.join(' | '));
        check('reseaux : barres horizontales et non anneau',
          byId.chartSchemes && byId.chartSchemes.type === 'bar' &&
          byId.chartSchemes.options.indexAxis === 'y',
          byId.chartSchemes ? byId.chartSchemes.type + '/' + byId.chartSchemes.options.indexAxis : 'absent');
        check('reseaux : pas de legende redondante avec l\'axe',
          byId.chartSchemes.options.plugins.legend.display === false);
        ['chartDaily', 'chartSchemes', 'chartTerminals'].forEach(id => {
          check(id + ' : ratio libre (conteneur a hauteur fixe)',
            byId[id] && byId[id].options.maintainAspectRatio === false);
        });
        check('volume quotidien : couleurs de statut conservees',
          byId.chartDaily.data.datasets.length === 2 &&
          byId.chartDaily.options.scales.x.stacked === true);
        check('jumeaux tabulaires remplis',
          $('#tableDaily').innerHTML.length > 0 && $('#tableSchemes').innerHTML.length > 0 &&
          $('#tableTerminals').innerHTML.length > 0);

        // --- 8. Theme ---
        $('#themeToggle').click();
        check('theme clair applique', doc.body.classList.contains('light'));
        $('#themeToggle').click();
        check('retour au theme sombre', !doc.body.classList.contains('light'));

        // --- 9. Selecteur de colonnes ---
        $('[data-action="toggleColumnChooser"]').click();
        check('selecteur de colonnes ouvert', $('#columnChooserDropdown').classList.contains('open'));
        check('liste des colonnes remplie', $$('#ccList .cc-item').length > 5,
          $$('#ccList .cc-item').length + ' colonne(s)');

        // --- 10. Remises : de la liste au detail d'une transaction ---
        $('.tab[data-tab="sessions"]').click();

        setTimeout(() => {
          const sessRows = $$('#sessBody tr[data-session-id]');
          check('la remise est listee', sessRows.length === 1, sessRows.length + ' ligne(s)');
          check('la ligne annonce qu\'elle s\'ouvre',
            !!sessRows[0].getAttribute('title') && !!sessRows[0].querySelector('td.row-open'),
            sessRows[0].getAttribute('title'));
          // ISN : merchantName est un identifiant court, merchantLabel le nom ;
          // TPE suivi de son NLPA (echappe) comme dans les transactions.
          check('remise : nom du commercant plutot que son identifiant',
            sessRows[0].textContent.includes('Brasserie') && !sessRows[0].textContent.includes('2583'));
          check('remise : TPE suivi du NLPA entre parentheses, echappe',
            sessRows[0].textContent.includes('SN1 (<s>008)') && !sessRows[0].querySelector('s'));
          check('le compteur de transactions est presente comme une action',
            !!$('#sessBody .tx-count'), ($('#sessBody .tx-count') || {}).textContent);
          check('remise en ecart signalee dans la ligne', !!sessRows[0].querySelector('.recon-badge'),
            (sessRows[0].querySelector('.recon-badge') || {}).textContent);
          check('autant de colonnes dans l\'entete que dans les lignes',
            $$('#sessThead th').length === sessRows[0].children.length,
            $$('#sessThead th').length + ' vs ' + sessRows[0].children.length);

          // Ventilation par reseau : gabarit de ligne different, entete de 10
          // colonnes. C'est la branche la plus facile a desynchroniser.
          $('#sessSplitBtn').click();
          setTimeout(() => {
            const appRows = $$('#sessBody tr.sess-app-row');
            check('ventilation par reseau : une ligne par reseau', appRows.length === 2,
              appRows.length + ' ligne(s)');
            check('ventilation : entete et lignes toujours alignes',
              $$('#sessThead th').length === appRows[0].children.length &&
              appRows[0].children.length === 10,
              $$('#sessThead th').length + ' vs ' + appRows[0].children.length);
            check('ventilation : le chevron n\'apparait que sur la premiere ligne du lot',
              !!appRows[0].querySelector('td.row-open') && !appRows[1].querySelector('td.row-open'));
            check('ventilation : badge d\'ecart sur la premiere ligne seulement',
              !!appRows[0].querySelector('.recon-badge') && !appRows[1].querySelector('.recon-badge'));

            $('#sessSplitBtn').click();
            setTimeout(runDrill, 80);
          }, 120);

          function runDrill() {
          const rows2 = $$('#sessBody tr[data-session-id]');
          rows2[0].click();
          setTimeout(() => {
            check('un clic sur la remise ouvre sa fiche', $('#modalOverlay').classList.contains('active'));
            check('le titre nomme la remise', /184/.test($('#modalTitle').textContent), $('#modalTitle').textContent);

            const txRows = $$('#modalBody tr.session-tx-row');
            check('toutes les transactions de la remise sont listees', txRows.length === 4,
              txRows.length + ' transaction(s)');
            check('le compteur annonce le bon nombre',
              /Transactions associees \(4\)/.test($('#modalBody').textContent));
            check('la fiche montre le rapprochement',
              /Rapprochement avec les transactions/.test($('#modalBody').textContent) &&
              /Ecart : debits : 12,90/.test($('#modalBody').textContent));
            check('le refus ressort dans la liste',
              $$('#modalBody .session-tx-table .status-ko').length === 1 &&
              $$('#modalBody tr.session-tx-row.refused').length === 1);
            check('chaque ligne annonce qu\'elle s\'ouvre',
              txRows.every(r => r.getAttribute('title') && r.querySelector('td.row-open')));

            txRows[1].click();
            setTimeout(() => {
              check('un clic sur une transaction ouvre son detail',
                $('#modalOverlay').classList.contains('active'));
              check('c\'est bien la transaction cliquee',
                /tx-b/.test($('#modalBody').textContent), $('#modalTitle').textContent);
              check('la fiche detaillee est complete',
                $$('#modalBody .detail-section').length >= 4,
                $$('#modalBody .detail-section').length + ' bloc(s)');
              const first = $('#modalBody .detail-section');
              check('le ticket commercant ouvre la fiche',
                first.classList.contains('merchant-ticket') && /TICKET COMMERCANT/.test(first.textContent));
              check('le ticket peut etre enregistre et imprime',
                !!first.querySelector('[data-ticket-action="save"]') && !!first.querySelector('[data-ticket-action="print"]'));
              check('le ticket est echappe', !first.querySelector('img'));

              // Remarques : liste, auteur, echappement, suppression reservee a l'auteur.
              const notesBox = $('#modalBody #txNotes');
              check('section Remarques dans le detail', !!notesBox && notesBox.textContent.includes('Remarques (2)'));
              check('remarques : auteur et texte affiches, echappes', !!notesBox &&
                notesBox.textContent.includes('<b>Alice') && notesBox.textContent.includes('Rembourse <img') &&
                !notesBox.querySelector('b') && !notesBox.querySelector('img'));
              check('remarques : seul l\'auteur peut supprimer',
                !!notesBox && notesBox.querySelectorAll('[data-action="deleteNote"]').length === 1);
              $('#noteInput').value = '  Nouvelle remarque  ';
              $('#modalBody [data-action="addNote"]').click();
              setTimeout(() => {
                const post = sent.find(r => r.method === 'POST' && r.url.endsWith('/api/transactions/tx-b/notes'));
                check('ajout : POST du texte nettoye', !!post && JSON.parse(post.body).body === 'Nouvelle remarque',
                  post ? post.body : 'aucun POST');
                check('ajout : la remarque apparait', $$('#txNotes .note').length === 3 &&
                  $('#txNotes').textContent.includes('Remarques (3)'));
                const realConfirm = window.confirm;
                window.confirm = () => true;
                $('#txNotes [data-action="deleteNote"]').click();
                setTimeout(() => {
                  window.confirm = realConfirm;
                  check('suppression : DELETE de la remarque', sent.some(r => r.method === 'DELETE' &&
                    r.url.endsWith('/api/transactions/tx-b/notes/5')));
                  check('suppression : la remarque disparait', $$('#txNotes .note').length === 2 &&
                    !$('#txNotes').textContent.includes('Alice'));
                  window.document.querySelector('[data-action="closeModal"]').click();
                  setTimeout(runAdmin, 250);
                }, 150);
              }, 150);
            }, 400);
          }, 80);
          }

          // --- 11. Journal des notifications et page Configuration ---
          function runAdmin() {
            $('.tab[data-tab="notifications"]').click();
            setTimeout(() => {
              check('section Journal affichee', $('#section-notifications').classList.contains('active'));
              check('en-tete du journal', $('#pageTitle').textContent === 'Journal des notifications');
              const nRows = $$('#notifBody tr');
              check('trois notifications listees', nRows.length === 3, nRows.length + ' ligne(s)');
              check('les notifications a regarder sont marquees', $$('#notifBody tr.notif-issue').length === 2);
              check('un rejet n\'offre ni detail ni rejeu', nRows[0].querySelectorAll('button').length === 0);
              check('IPN vide explicitement nommee', /Aucune transaction exploitable/.test(nRows[1].textContent));
              check('compteur du journal', /dont 2 a regarder/.test($('#notifInfo').textContent),
                $('#notifInfo').textContent);
              check('autant de colonnes dans l\'entete que dans les lignes du journal',
                $$('#section-notifications thead th').length === nRows[1].children.length);

              nRows[1].querySelector('[data-action="showNotification"]').click();
              setTimeout(() => {
                check('le detail affiche le corps recu', !!$('#modalBody pre.raw-json') &&
                  /champInconnu/.test($('#modalBody pre.raw-json').textContent));
                check('le corps recu est echappe', !$('#modalBody img'));
                window.document.querySelector('[data-action="closeModal"]').click();

                $('.tab[data-tab="settings"]').click();
                setTimeout(() => {
                  check('trois indicateurs de sante', $$('#monitoringBody .health-item').length === 3);
                  check('sauvegarde en echec signalee', /En echec/.test($('#monitoringBody').textContent) &&
                    /disque plein/.test($('#monitoringBody').textContent));
                  check('liste des sauvegardes', /nepting-20261203-020000\.sqlite/.test($('#monitoringBody').textContent));
                  check('plus de panneau serveurs', !$('#serversBody') && !$('[data-action="addServer"]'));

                  // --- 12. Espaces de travail ---
                  const wsSel = $('#wsSelect');
                  check('espaces proposes dans le rail', wsSel.options.length === 2 &&
                    wsSel.options[1].textContent === 'Terrasse', wsSel.options.length + ' option(s)');
                  check('aucun espace actif au depart', wsSel.value === '' && $('#wsBadge').hidden);
                  check('sans espace, pas de filtre envoye', !fetched.some(u => /[?&]ws[mt]=/.test(u)));
                  fetched.length = 0;
                  wsSel.value = '1';
                  wsSel.dispatchEvent(new window.Event('change'));
                  setTimeout(() => {
                    check('bascule : badge de l\'espace actif', !$('#wsBadge').hidden &&
                      /Terrasse/.test($('#wsBadge').textContent));
                    const lus = fetched.filter(u => u.startsWith('/api/stats') || u.startsWith('/api/transactions'));
                    check('bascule : les lectures portent l\'espace', lus.length >= 2 &&
                      lus.every(u => /[?&]wst=SN2/.test(u)), lus.join(' '));
                    $('[data-action="manageWorkspaces"]').click();
                    setTimeout(() => {
                      check('gestion : liste des espaces', /Terrasse/.test($('#modalBody').textContent) &&
                        /\(actif\)/.test($('#modalBody').textContent));
                      $('[data-action="newWorkspace"]').click();
                      setTimeout(() => {
                        check('editeur : commercants et TPE a cocher',
                          $$('#modalBody input[name="wsMerchant"]').length === 1 &&
                          $$('#modalBody input[name="wsTerminal"]').length >= 1);
                        check('editeur : NLPA entre parentheses apres le numero de serie, echappe',
                          $$('#modalBody .ws-id').some(e => e.textContent === 'SN1 (<s>008)') && !$('#modalBody s'));
                        check('editeur : listes lues sans l\'espace actif',
                          fetched.filter(u => u.startsWith('/api/filters')).some(u => !/ws[mt]=/.test(u)));

                        window.document.querySelector('[data-action="closeModal"]').click();

                        // --- 13. Ventilations ---
                        $('.tab[data-tab="breakdown"]').click();
                        setTimeout(() => {
                          check('section Ventilations affichee', $('#section-breakdown').classList.contains('active') &&
                            $('#pageTitle').textContent === 'Ventilations');
                          // Fusions appliquees par defaut : les deux contrats additionnes.
                          const merged = $$('#bdBody tr');
                          check('fusion : une seule ligne', merged.length === 1, merged.length + ' ligne(s)');
                          check('fusion : libelle, contrats rappeles et echappes',
                            /^Cartes/.test(merged[0].textContent.trim()) && !$('#bdBody b') &&
                            /Fusion : <b>AMEX \(mode inconnu\) \+ CB sans contact/.test($('#bdBody .bd-merge').textContent));
                          check('fusion : montants additionnes', /50,00/.test(merged[0].textContent) && /100,0 %/.test(merged[0].textContent));
                          check('fusion : signalee', /fusions appliqu/.test($('#bdInfo').textContent));
                          const mergeBox = $('#bdMergeOn');
                          mergeBox.checked = false;
                          mergeBox.dispatchEvent(new window.Event('change'));
                        setTimeout(() => {
                          const bdRows = $$('#bdBody tr');
                          check('sans fusion : une ligne par contrat', bdRows.length === 2, bdRows.length + ' ligne(s)');
                          check('libelle echappe', !$('#bdBody b') && /<b>AMEX/.test($('#bdBody').textContent) && /CB sans contact/.test($('#bdBody').textContent));
                          check('part du net', /50,0 %/.test(bdRows[0].textContent));
                          check('ligne de total', /Total/.test($('#bdFoot').textContent) && /50,00/.test($('#bdFoot').textContent));
                          // Periode par defaut : le service de 06:30 a 06:30.
                          check('periode par defaut : service 06:30 -> 06:30', $('#bdPeriod').value === 'service' &&
                            fetched.some(u => /\/api\/stats\/breakdown\?by=contract&from=\d{8}0630&to=\d{8}0629/.test(u)));
                          check('fusion de l\'utilisateur sans teinte', !$('#bdBody .bd-tone-cb, #bdBody .bd-tone-amex'));
                          check('dates personnalisees masquees par defaut',
                            $$('#section-breakdown .bd-custom').every(f => f.hidden));

                          // Favori : par ID commercant, service de 06:30 a 06:30,
                          // ses propres fusions (meme fusions decochees).
                          fetched.length = 0;
                          $('#bdFavorite').click();
                        setTimeout(() => {
                          const favUrl = fetched.find(u => u.startsWith('/api/stats/breakdown')) || '';
                          check('favori : par commercant decoupe par contrat, de 06:30 a 06:29',
                            /by=merchant&split=contract&from=\d{8}0630&to=\d{8}0629/.test(favUrl), favUrl);
                          check('favori : bouton enfonce, fusions recochees',
                            $('#bdFavorite').getAttribute('aria-pressed') === 'true' && $('#bdMergeOn').checked &&
                            $('#bdPeriod').value === 'service');
                          const favLines = $$('#bdBody tr.bd-line').map(r => r.textContent.replace(/\s+/g, ' ').trim());
                          const nGroups = $$('#bdBody tr.bd-group').length;
                          const spacers = $$('#bdBody tr.bd-spacer');
                          check('groupes separes par une ligne vide (pas avant le premier)',
                            spacers.length === Math.max(0, nGroups - 1) && !$('#bdBody tr:first-child.bd-spacer') &&
                            spacers.every(t => !t.hasAttribute('data-bd-drill') && t.nextElementSibling.classList.contains('bd-group')),
                            nGroups + ' groupe(s), ' + spacers.length + ' ligne(s) vide(s)');
                          check('favori : CB / Visa / Mastercard fusionnes',
                            favLines.some(l => /^CB \/ Visa \/ Mastercard/.test(l) && /15,00/.test(l)), favLines.join(' | '));
                          check('favori : une ligne Amex contact + sans contact',
                            favLines.some(l => /^Amex\s*Fusion : AMEX contact \+ AMEX sans contact/.test(l) && /5,00/.test(l)));
                          check('favori : autres modes laisses a part', favLines.some(l => /^CB piste/.test(l)) && favLines.length === 3);
                          check('favori : libelle du commercant echappe', !$('#bdBody i') && /<i>Brasserie/.test($('#bdBody').textContent));
                          check('favori : periode affichee en heures',
                            /\d{2}\/\d{2}\/\d{4} 06:30 – \d{2}\/\d{2}\/\d{4} 06:30/.test($('#bdInfo').textContent), $('#bdInfo').textContent);
                          check('favori : titre', /favori/.test($('#bdTitle').textContent));
                          const tone = cls => $$('#bdBody tr.' + cls).map(r => r.querySelector('td').textContent.trim());
                          check('fusions appliquees : CB / Visa / Mastercard en vert, Amex en bleu',
                            tone('bd-tone-cb').length === 1 && /^CB \/ Visa/.test(tone('bd-tone-cb')[0]) &&
                            tone('bd-tone-amex').length === 1 && /^Amex/.test(tone('bd-tone-amex')[0]) &&
                            $$('#bdBody tr.bd-line').filter(r => /bd-tone/.test(r.className)).length === 2,
                            tone('bd-tone-cb').concat(tone('bd-tone-amex')).join(' | '));
                          const per = $('#bdPeriod');
                          per.value = 'month';
                          per.dispatchEvent(new window.Event('change'));
                          check('favori : quitte en changeant la periode', $('#bdFavorite').getAttribute('aria-pressed') === 'false');
                        setTimeout(() => {
                          // Clic sur une ligne : ses transactions dans la fenetre.
                          fetched.length = 0;
                          const ligneBd = $('#bdBody tr.bd-line');
                          check('ligne de ventilation cliquable', !!ligneBd && ligneBd.hasAttribute('data-bd-drill'));
                          ligneBd.click();
                        setTimeout(() => {
                          const drillUrl = decodeURIComponent(fetched.find(u => u.startsWith('/api/stats/breakdown/transactions')) || '');
                          check('transactions de la ligne : groupe et types envoyes',
                            /by=merchant/.test(drillUrl) && /key=M1/.test(drillUrl) && /contracts=\[".+"\]/.test(drillUrl), drillUrl);
                          check('transactions de la ligne : fenetre ouverte, titre',
                            $('#modalOverlay').classList.contains('active') && /Brasserie/.test($('#modalTitle').textContent));
                          const txRow = $('#modalBody tr.bd-tx-row');
                          check('transactions de la ligne : TPE avec NLPA, contrat, n° auto',
                            !!txRow && /SN1 \(008\)/.test(txRow.textContent) && /CB contact/.test(txRow.textContent) && /418135/.test(txRow.textContent));
                          check('transactions de la ligne : donnees echappees', !$('#modalBody i') && /<i>Brasserie/.test($('#modalBody').textContent));
                          check('transactions de la ligne : plafond signale', /3 transactions/.test($('#modalBody').textContent) && /1 plus r/.test($('#modalBody').textContent));
                          txRow.click();
                        setTimeout(() => {
                          check('detail depuis une ventilation : bouton de retour', !!$('#modalBody .detail-back'));
                          $('#modalBody .detail-back').click();
                        setTimeout(() => {
                          check('retour a la liste des transactions', !!$('#modalBody tr.bd-tx-row'));
                          // Exports : toute la selection relue (limit=10000), vue en entete.
                          fetched.length = 0;
                          $('#modalBody [data-drill-export="csv"]').click();
                        setTimeout(async () => {
                          const expUrl = decodeURIComponent(fetched.find(u => u.startsWith('/api/stats/breakdown/transactions')) || '');
                          check('export CSV : meme selection, sans plafond d\'affichage',
                            /limit=10000/.test(expUrl) && /key=M1/.test(expUrl) && /contracts=\[".+"\]/.test(expUrl), expUrl);
                          const csv = downloads.length ? (await blobBytes(downloads[downloads.length - 1])).toString('utf8') : '';
                          check('export CSV : BOM, vue (espace actif), entete et ligne',
                            csv.charCodeAt(0) === 0xFEFF && /par ID commer.ant · espace « Terrasse »/.test(csv) &&
                            /Date;TPE;NLPA;/.test(csv) && /SN1;008;<i>Brasserie;M1;CB contact;/.test(csv) && /;10,00;1,50;/.test(csv), JSON.stringify(csv.slice(0, 300)));
                          check('export CSV : ligne de total', /\r\nTotal \(3\);/.test(csv));
                          $('#modalBody [data-drill-export="pdf"]').click();
                        setTimeout(async () => {
                          const pdf = downloads.length > 1 ? (await blobBytes(downloads[downloads.length - 1])).toString('latin1') : '';
                          check('export PDF : fichier PDF complet', pdf.startsWith('%PDF-1.4') && /%%EOF\n$/.test(pdf) && /startxref/.test(pdf));
                          check('export PDF : titre, ligne et accents WinAnsi',
                            /\(<i>Brasserie/.test(pdf) && /\(SN1\)/.test(pdf) && pdf.includes('Commer\xe7ant'), pdf.length);
                          check('export : aucune erreur', errors.length === 0, errors.join(' | '));
                          // PDF de la ventilation elle-meme (barre d'outils), vue en entete.
                          const avant = downloads.length;
                          $('#section-breakdown [data-action="exportBreakdownPdf"]').click();
                          const bdPdf = downloads.length > avant ? await blobBytes(downloads[downloads.length - 1]) : Buffer.from('');
                          const bdTxt = bdPdf.toString('latin1');
                          check('export PDF de la ventilation : fichier, vue, groupe et total',
                            bdTxt.startsWith('%PDF-1.4') && /par ID commer.ant/.test(bdTxt) && /\(Sous-total\)/.test(bdTxt) &&
                            /\(Total/.test(bdTxt), bdPdf.length);
                          // Le total ouvre aussi ses transactions, sans filtre de type.
                          fetched.length = 0;
                          window.document.querySelector('[data-action="closeModal"]').click();
                          $('#bdFoot tr').click();
                        setTimeout(() => {
                          const totUrl = decodeURIComponent(fetched.find(u => u.startsWith('/api/stats/breakdown/transactions')) || '');
                          check('total : transactions sans filtre de type ni groupe', totUrl && !/contracts=/.test(totUrl) && !/key=/.test(totUrl), totUrl);
                          window.document.querySelector('[data-action="closeModal"]').click();

                          // Ventilation multiple : TPE puis commercant cliques, imbrication
                          // toujours commercant > TPE ; "Tous les contrats" decoche.
                          // (merchant deja actif : un clic l'enleve, un autre le remet.)
                          fetched.length = 0;
                          $('#bdBy [data-by="terminal"]').click();
                          $('#bdBy [data-by="merchant"]').click();
                          $('#bdBy [data-by="merchant"]').click();
                        setTimeout(() => {
                          const pressed = $$('#bdBy .seg-btn').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.by);
                          check('multi : commercant et TPE enfonces, pas "tous"', pressed.join(',') === 'merchant,terminal', pressed.join(','));
                          const multiUrl = fetched.filter(u => u.startsWith('/api/stats/breakdown?')).pop() || '';
                          check('multi : commercant > TPE demande au serveur', /by=merchant&sub=terminal&split=contract/.test(multiUrl), multiUrl);
                          const sg = $('#bdBody tr.bd-subgroup.bd-d1');
                          check('multi : TPE en sous-groupe du commercant, echappe',
                            $$('#bdBody tr.bd-group').length === 1 && !!sg && /TPE/.test(sg.textContent) && /<u>SN1 \(008\)/.test(sg.textContent) && !$('#bdBody u'));
                          check('multi : sous-totaux TPE et commercant',
                            $$('#bdBody tr.bd-subtotal.bd-d1').length === 1 && $$('#bdBody tr.bd-subtotal.bd-d0').length === 1);
                          check('multi : titre', /par ID commer.ant > TPE/.test($('#bdTitle').textContent), $('#bdTitle').textContent);
                          fetched.length = 0;
                          $('#bdBody tr.bd-line.bd-d1').click();
                        setTimeout(() => {
                          const subUrl = decodeURIComponent(fetched.find(u => u.startsWith('/api/stats/breakdown/transactions')) || '');
                          check('multi : transactions de la ligne, commercant et TPE',
                            /by=merchant/.test(subUrl) && /key=M1/.test(subUrl) && /sub=terminal/.test(subUrl) && /subkey=SN1/.test(subUrl), subUrl);
                          window.document.querySelector('[data-action="closeModal"]').click();
                          const avant2 = downloads.length;
                          $('#section-breakdown [data-action="exportBreakdown"]').click();
                        setTimeout(async () => {
                          const csv2 = downloads.length > avant2 ? (await blobBytes(downloads[downloads.length - 1])).toString('utf8') : '';
                          check('multi : CSV a deux niveaux',
                            /Commer.ant;Identifiant ID commer.ant;TPE;Identifiant TPE;Contrat;/.test(csv2) && /<i>Brasserie;M1;<u>SN1 \(008\);SN1;Sous-total;/.test(csv2),
                            JSON.stringify(csv2.slice(0, 200)));
                          // PDF : sous-groupe TPE present.
                          const avant3 = downloads.length;
                          $('#section-breakdown [data-action="exportBreakdownPdf"]').click();
                          const pdf3 = downloads.length > avant3 ? (await blobBytes(downloads[downloads.length - 1])).toString('latin1') : '';
                          check('multi : PDF avec sous-groupe TPE', pdf3.includes('TPE <u>SN1 \\(008\\)') && pdf3.includes('commer\xe7ant > TPE'), pdf3.length);
                          // Profil en plus : trois niveaux, profil en tete.
                          fetched.length = 0;
                          $('#bdBy [data-by="workspace"]').click();
                        setTimeout(() => {
                          const wsUrl = fetched.filter(u => u.startsWith('/api/stats/breakdown?')).find(u => /wst=SN2/.test(u)) || '';
                          check('multi : profil > commercant > TPE', /by=merchant&sub=terminal&split=contract/.test(wsUrl) &&
                            /Terrasse/.test($('#bdBody tr.bd-group').textContent) && !!$('#bdBody tr.bd-subgroup.bd-d2'), wsUrl);
                          $('#bdBy [data-by="contract"]').click();
                          check('multi : "Tous les contrats" vide la selection',
                            $$('#bdBy .seg-btn[aria-pressed="true"]').map(b => b.dataset.by).join(',') === 'contract');

                        // --- Filtre global Commercant / Terminal (barre du haut) ---
                        // Il s'applique a toutes les pages de suivi via ?wsm= / ?wst=,
                        // et non plus a la seule liste des transactions.
                        check('filtre global dans la barre du haut',
                          !!$('.topbar #scopeFilters #filterMerchantBtn') && !!$('.topbar #scopeFilters #filterTerminalBtn')
                            && !$('#filtersBar #filterMerchantBtn'));
                        $('.tab[data-tab="stats"]').click();
                        fetched.length = 0;
                        const gBox = $$('#filterMerchantList input').find(b => b.value === '72156629945503929');
                        gBox.checked = true;
                        gBox.dispatchEvent(new window.Event('change', { bubbles: true }));
                        check('filtre global actif : bouton Effacer et mise en evidence',
                          !$('#scopeClear').hidden && $('#filterMerchantBtn').classList.contains('has-value'));
                        setTimeout(() => {
                          const gUrls = fetched.filter(u => /^\/api\/(stats|transactions)/.test(u));
                          const filtered = u => /wsm=72156629945503929/.test(u) || /wst=SN1%2CSN3(&|$)/.test(u);
                          check('filtre global : tuiles, transactions et statistiques filtrees',
                            gUrls.some(u => u.startsWith('/api/stats?')) && gUrls.some(u => u.startsWith('/api/transactions?'))
                              && gUrls.some(u => u.startsWith('/api/stats/daily')) && gUrls.every(filtered), gUrls.join(' | '));
                          check('filtre global : la liste des filtres reste complete',
                            fetched.filter(u => u.startsWith('/api/filters')).every(u => !/72156629945503929/.test(u)));
                          $('.tab[data-tab="settings"]').click();
                          check('filtre global masque sur Configuration', $('#scopeFilters').hidden);
                          $('.tab[data-tab="transactions"]').click();
                          check('filtre global visible sur Transactions', !$('#scopeFilters').hidden);
                          $('[data-action="clearScopeFilter"]').click();
                          check('Effacer le filtre : plus rien de coche',
                            $('#filterMerchant').value === '' && $('#scopeClear').hidden
                              && !$('#filterMerchantBtn').classList.contains('has-value'));

                        }, 400);

                        // --- Preferences d'affichage : enregistrees sans action de l'utilisateur ---
                        setTimeout(() => {
                          const puts = sent.filter(r => r.url.endsWith('/api/view-preferences') && r.method === 'PUT');
                          const lastPut = puts.length ? JSON.parse(puts[puts.length - 1].body) : null;
                          check('preferences : filtre enregistre automatiquement (PUT)',
                            !!lastPut && Array.isArray(lastPut.merchants) && lastPut.merchants.length === 0
                              && Array.isArray(lastPut.terminals) && lastPut.terminals.length === 0,
                            puts.map(r => r.body).join(' | '));
                          check('preferences : un seul enregistrement par rafale de changements', puts.length <= 2, puts.length);

                        // --- Fiche terminal ---
                          const tick = (sn, on) => {
                            const box = $$('#filterTerminalList input').find(b => b.value === sn);
                            box.checked = on;
                            box.dispatchEvent(new window.Event('change', { bubbles: true }));
                          };
                          check('bouton Fiche masque sans TPE choisi', $('#scopeTerminalInfo').hidden);
                          // Plusieurs TPE coches : un seul wst, nombre sur le bouton, pas de fiche.
                          fetched.length = 0;
                          tick('SN1', true);
                          tick('SN3', true);
                          check('deux TPE coches : nombre sur le bouton, fiche masquee',
                            $('#filterTerminalBtn').textContent === '2 TPE' && $('#scopeTerminalInfo').hidden
                              && $('#filterTerminalBtn').classList.contains('has-value'), $('#filterTerminalBtn').textContent);
                        setTimeout(() => {
                          const tUrls = fetched.filter(u => /^\/api\/(stats|transactions)/.test(u));
                          check('deux TPE coches : lectures filtrees sur les deux',
                            tUrls.length > 0 && tUrls.every(u => /wst=(SN1%2CSN3|SN3%2CSN1)(&|$)/.test(u)), tUrls.join(' | '));
                          tick('SN3', false);
                          check('bouton Fiche visible avec un seul TPE coche', !$('#scopeTerminalInfo').hidden
                            && /Comptoir/.test($('#filterTerminalBtn').textContent), $('#filterTerminalBtn').textContent);
                          $('#scopeTerminalInfo').click();
                        setTimeout(() => {
                          const body = $('#modalBody');
                          check('fiche TPE : titre et commercant',
                            /Fiche TPE - Comptoir/.test($('#modalTitle').textContent)
                              && /Brasserie <b>du Port<\/b> · 72156629945503929/.test(body.textContent) && !body.querySelector('b'),
                            $('#modalTitle').textContent);
                          check('fiche TPE : transactions et remises cliquables, valeurs echappees',
                            !!body.querySelector('tr[data-action="txDetail"][data-uuid="u-1"]')
                              && !!body.querySelector('tr[data-action="sessionDetail"][data-id="7"]')
                              && !body.querySelector('s') && /Ecart/.test(body.textContent));
                          window.document.querySelector('[data-action="closeModal"]').click();
                          tick('SN1', false);
                          $('.tab[data-tab="stats"]').click();
                        setTimeout(() => {
                          const link = $('#tableTerminals .link-btn[data-serial="SN1"]');
                          const cells = link ? [...link.closest('tr').cells].map(c => c.textContent) : [];
                          check('tableau Terminaux : nom cliquable, enseigne en fin de ligne',
                            !!link && cells[cells.length - 1] !== '72156629945503929' && cells[cells.length - 1] !== '-', cells.join(' | '));

                          // Reglage du favori : bouton a cote de Favori, regles
                          // par defaut tant que l'utilisateur n'a rien regle.
                          const favSet = $('#section-breakdown [data-action="manageFavorite"]');
                          check('bouton Regler le favori a cote de Favori',
                            !!favSet && !favSet.hidden && favSet.previousElementSibling === $('#bdFavorite'));
                          favSet.click();
                        setTimeout(() => {
                          const favBody = $('#modalBody').textContent.replace(/\s+/g, ' ');
                          check('reglage du favori : regles par defaut listees',
                            $('#modalOverlay').classList.contains('active') && /Fusions du favori/.test($('#modalTitle').textContent) &&
                            /CB \/ Visa \/ Mastercard CB, VISA, MASTERCARD · contact, sans contact/.test(favBody) &&
                            /Amex AMEX, AMERICAN EXPRESS/.test(favBody) && !!$('#modalBody [data-action="newFavMerge"]'), favBody);
                          window.document.querySelector('[data-action="closeModal"]').click();

                        check('toujours aucune erreur en fin de parcours', errors.length === 0, errors.join(' | '));

                        timers.forEach(t => window.clearInterval(t));
                        console.log(fail === 0 ? '\nINTERFACE VALIDEE' : `\n${fail} ECHEC(S)`);
                        process.exit(fail === 0 ? 0 : 1);
                        }, 300);
                        }, 500);
                        }, 300);
                        }, 400);
                        }, 800);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 300);
                        }, 450);
                        }, 300);
                        }, 300);
                        }, 200);
                        }, 200);
                        }, 200);
                      }, 150);
                    }, 80);
                  }, 150);
                }, 150);
              }, 150);
            }, 150);
          }
        }, 80);
      }, 50);
    }, 50);
  }, 50);
}, 100);
