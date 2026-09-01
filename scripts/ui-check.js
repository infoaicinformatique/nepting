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
  serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir',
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
    }
  },
  '/api/filters': {
    types: ['DEBIT', 'REFUND'],
    schemes: ['CB', 'VISA'],
    terminals: [{ serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir' }]
  },
  '/api/transactions': {
    transactions: [tx('u1', 'ACCEPTED', 2680), tx('u2', 'REFUSED', 1290), tx('u3', 'ACCEPTED', 860)],
    total: 3, page: 1, limit: 50, pages: 1
  },
  '/api/sessions': {
    sessions: [{
      id: 7, session_number: 184, terminal_identification: 'SN1', session_date_time: '20260902020000',
      first_transaction_time: '20260902081500', last_transaction_time: '20260902121000',
      merchant_name: 'Brasserie', nb_trs: 4, total_amount_debit: 7755, total_amount_refund: 0,
      status: 'CLOSED', currency: 'EUR'
    }],
    total: 1, page: 1, limit: 50, pages: 1
  },
  '/api/sessions/7': {
    id: 7, session_number: 184, terminal_identification: 'SN1', session_date_time: '20260902020000',
    first_transaction_time: '20260902081500', last_transaction_time: '20260902121000',
    merchant_name: 'Brasserie', nb_trs: 4, nb_debit: 3, nb_refund: 0,
    total_amount_debit: 7755, total_amount_refund: 0, status: 'CLOSED', currency: 'EUR',
    full_receipt: 'NEPTING\nTELECOLLECTE\n'
  },
  '/api/sessions/7/transactions': {
    transactions: [
      tx('tx-a', 'ACCEPTED', 2680), tx('tx-b', 'REFUSED', 1290),
      tx('tx-c', 'ACCEPTED', 860), tx('tx-d', 'ACCEPTED', 4215)
    ],
    total: 4
  },
  '/api/transactions/tx-b': tx('tx-b', 'REFUSED', 1290),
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
    { serial_number: 'SN1', model: 'Saturn1000F2', pos_alias: 'Comptoir', count: 34, amount: 90000, last_transaction: '20260902120000' },
    { serial_number: 'SN2', model: 'Saturn1000F2', pos_alias: 'Terrasse', count: 18, amount: 50000, last_transaction: '20260902061200' }
  ],
  '/api/merchants': [{ id: 1, merchant_id: '24*****06', label: 'Brasserie du Port' }],
  '/api/servers': []
};

function respond(url) {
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

window.fetch = (url) => respond(url);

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
  check('deux bandeaux d\'anomalie', alerts.length === 2, alerts.length + ' bandeau(x)');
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
          check('le compteur de transactions est presente comme une action',
            !!$('#sessBody .tx-count'), ($('#sessBody .tx-count') || {}).textContent);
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

              check('toujours aucune erreur en fin de parcours', errors.length === 0, errors.join(' | '));

              timers.forEach(t => window.clearInterval(t));
              console.log(fail === 0 ? '\nINTERFACE VALIDEE' : `\n${fail} ECHEC(S)`);
              process.exit(fail === 0 ? 0 : 1);
            }, 400);
          }, 80);
          }
        }, 80);
      }, 50);
    }, 50);
  }, 50);
}, 100);
