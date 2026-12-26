const App = (() => {
  let currentPage = 1;
  let sessPage = 1;
  let refreshTimer = null;
  let lastSeenTotal = null;
  let currentSort = { column: null, dir: 'desc' };
  let chartDaily = null, chartSchemes = null, chartTerminals = null;
  let sessSplitByApp = false;
  let notifPage = 1;
  let notifIssuesOnly = false;
  const REFRESH_INTERVAL = 30000;

  // --- Hote : dashboard autonome ou app Nextcloud ---
  // Le meme fichier sert les deux. Dans Nextcloud, le gabarit de l'app
  // enveloppe la page dans #nepting-root et y indique la base de l'API (le
  // serveur Nextcloud relaie vers le backoffice) ; la session est celle de
  // Nextcloud, pas le cookie du backoffice.
  const ROOT = document.getElementById('nepting-root');
  const HOST = (ROOT && ROOT.dataset) || {};
  const IN_NEXTCLOUD = HOST.mode === 'nextcloud';
  const API_BASE = HOST.apiBase || '/api';
  // Les jetons de couleur vivent sur body.light en autonome, sur
  // #nepting-root dans Nextcloud (styles cantonnes a l'app).
  const THEME_HOST = IN_NEXTCLOUD ? ROOT : document.body;

  function apiUrl(url) {
    return url.startsWith('/api/') ? API_BASE + url.slice(4) : url;
  }

  function requestHeaders(extra) {
    const headers = Object.assign({ Accept: 'application/json' }, extra || {});
    // Jeton CSRF de Nextcloud, expose sur <head data-requesttoken>.
    const token = IN_NEXTCLOUD && document.head.dataset.requesttoken;
    if (token) headers.requesttoken = token;
    return headers;
  }

  function onUnauthenticated() {
    // Dans Nextcloud, la session a expire : recharger renvoie a sa connexion.
    if (IN_NEXTCLOUD) window.location.reload();
    else window.location.href = '/login.html';
  }

  // --- Column definitions ---

  function paymentModeLabel(tx) {
    const scheme = (tx.scheme || '').toUpperCase();
    const input = (tx.input_mode || '').toUpperCase();
    if (!scheme && !input) return '-';
    const isContactless = input.includes('CONTACTLESS') || input.includes('CLESS') || input.includes('NFC');
    const schemeName = scheme || 'Inconnu';
    return isContactless ? schemeName + ' Sans Contact' : schemeName;
  }

  const COLUMN_DEFS = [
    { key: 'date_time', label: 'Date', sortable: true, sortKey: 'date_time', defaultVisible: true,
      render: tx => formatDate(tx.date_time) },
    { key: 'amount', label: 'Montant', sortable: true, sortKey: 'amount', defaultVisible: true,
      render: tx => formatAmount(tx.amount), className: 'amount' },
    { key: 'tips_amount', label: 'Pourboire', sortable: true, sortKey: 'tips_amount', defaultVisible: true,
      render: tx => tx.tips_amount > 0 ? formatAmount(tx.tips_amount) : '-', className: 'amount' },
    { key: 'donation_amount', label: 'Don', sortable: true, sortKey: 'donation_amount', defaultVisible: false,
      render: tx => tx.donation_amount > 0 ? formatAmount(tx.donation_amount) : '-', className: 'amount' },
    { key: 'transaction_type', label: 'Type', sortable: true, sortKey: 'transaction_type', defaultVisible: true,
      render: tx => esc(tx.transaction_type) || '-' },
    { key: 'transaction_status', label: 'Statut', sortable: true, sortKey: 'transaction_status', defaultVisible: true,
      render: tx => statusBadge(tx.transaction_status) },
    { key: 'transaction_detailed_status', label: 'Detail', sortable: false, defaultVisible: true,
      render: tx => esc(detailedStatusLabel(tx.transaction_detailed_status)),
      style: 'font-size:11px;color:var(--text-dim)' },
    { key: 'payment_mode', label: 'Mode paiement', sortable: false, defaultVisible: true,
      render: tx => esc(paymentModeLabel(tx)) },
    { key: 'scheme', label: 'Reseau', sortable: true, sortKey: 'scheme', defaultVisible: false,
      render: tx => esc(tx.scheme) || '-' },
    { key: 'mean_of_payment', label: 'Carte', sortable: true, sortKey: 'mean_of_payment', defaultVisible: true,
      render: tx => esc(tx.mean_of_payment) || '-',
      style: 'font-family:monospace;font-size:12px' },
    { key: 'mean_of_payment_expiration_date', label: 'Expiration carte', sortable: false, defaultVisible: false,
      render: tx => esc(tx.mean_of_payment_expiration_date) || '-' },
    { key: 'bin8', label: 'BIN8', sortable: false, defaultVisible: false,
      render: tx => esc(tx.bin8) || '-', style: 'font-family:monospace;font-size:12px' },
    { key: 'id_brand', label: 'Marque carte', sortable: false, defaultVisible: false,
      render: tx => esc(tx.id_brand) || '-' },
    { key: 'aid', label: 'AID', sortable: false, defaultVisible: false,
      render: tx => esc(tx.aid) || '-', style: 'font-family:monospace;font-size:12px' },
    { key: 'bank_code', label: 'Code banque', sortable: false, defaultVisible: false,
      render: tx => esc(tx.bank_code) || '-' },
    { key: 'issuer_country_code', label: 'Pays emetteur', sortable: false, defaultVisible: false,
      render: tx => esc(tx.issuer_country_code) || '-' },
    { key: 'input_mode', label: 'Saisie', sortable: true, sortKey: 'input_mode', defaultVisible: false,
      render: tx => esc(tx.input_mode) || '-' },
    { key: 'serial_number', label: 'Terminal', sortable: true, sortKey: 'serial_number', defaultVisible: true,
      render: tx => esc(terminalName(tx)) || '-',
      titleFn: tx => tx.serial_number || '' },
    { key: 'pos_alias', label: 'Alias terminal', sortable: false, defaultVisible: false,
      render: tx => esc(tx.pos_alias) || '-' },
    { key: 'model', label: 'Modele terminal', sortable: false, defaultVisible: false,
      render: tx => esc(tx.model) || '-' },
    { key: 'terminal_manufacturer_id', label: 'Fabricant', sortable: false, defaultVisible: false,
      render: tx => esc(tx.terminal_manufacturer_id) || '-' },
    { key: 'merchant', label: 'Commercant', sortable: true, sortKey: 'merchant', defaultVisible: true,
      render: tx => esc(tx.merchant) || '-' },
    { key: 'merchant_identifier', label: 'ID commercant', sortable: false, defaultVisible: false,
      render: tx => esc(tx.merchant_identifier) || '-', style: 'font-family:monospace;font-size:12px' },
    { key: 'id_merchant', label: 'Ref commercant', sortable: false, defaultVisible: false,
      render: tx => esc(tx.id_merchant) || '-' },
    { key: 'merchant_contract', label: 'Contrat', sortable: false, defaultVisible: false,
      render: tx => esc(tx.merchant_contract) || '-' },
    { key: 'merchant_transaction_identifier', label: 'Ref TX commercant', sortable: false, defaultVisible: false,
      render: tx => esc(tx.merchant_transaction_identifier) || '-' },
    { key: 'brand_label', label: 'Enseigne', sortable: false, defaultVisible: false,
      render: tx => esc(tx.brand_label) || '-' },
    { key: 'store_label', label: 'Magasin', sortable: false, defaultVisible: false,
      render: tx => esc(tx.store_label) || '-' },
    { key: 'cashier_id', label: 'Caissier', sortable: false, defaultVisible: false,
      render: tx => esc(tx.cashier_id) || '-' },
    { key: 'authorisation_number', label: 'N. autorisation', sortable: false, defaultVisible: false,
      render: tx => esc(tx.authorisation_number) || '-' },
    { key: 'authorisation_response_code', label: 'Code reponse', sortable: false, defaultVisible: false,
      render: tx => esc(tx.authorisation_response_code) || '-' },
    { key: 'authorisation_response_details', label: 'Details reponse', sortable: false, defaultVisible: false,
      render: tx => esc(tx.authorisation_response_details) || '-' },
    { key: 'uuid', label: 'UUID', sortable: false, defaultVisible: false,
      render: tx => esc(tx.uuid) || '-', style: 'font-family:monospace;font-size:11px' },
    { key: 'transaction_id', label: 'ID transaction', sortable: false, defaultVisible: false,
      render: tx => esc(tx.transaction_id) || '-' },
    { key: 'date_time_gmt', label: 'Date GMT', sortable: false, defaultVisible: false,
      render: tx => formatDate(tx.date_time_gmt) },
    { key: 'currency', label: 'Devise', sortable: false, defaultVisible: false,
      render: tx => esc(tx.currency) || '-' },
    { key: 'offline', label: 'Hors ligne', sortable: false, defaultVisible: false,
      render: tx => tx.offline ? 'Oui' : 'Non' },
    { key: 'test_transaction', label: 'Transaction test', sortable: false, defaultVisible: false,
      render: tx => tx.test_transaction ? 'Oui' : 'Non' },
    { key: 'session_number', label: 'Remise', sortable: false, defaultVisible: true,
      render: tx => tx.session_id
        ? `<a href="#" data-session-id="${esc(tx.session_id)}">${esc(tx.session_number)}</a> <span style="color:var(--text-dim)">(${esc(tx.session_terminal)})</span>`
        : '-',
      style: 'font-size:12px' },
  ];

  const DEFAULT_VISIBLE = COLUMN_DEFS.filter(c => c.defaultVisible).map(c => c.key);
  let visibleColumns = [];

  function loadVisibleColumns() {
    try {
      const saved = localStorage.getItem('nepting-visible-columns');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          visibleColumns = parsed.filter(k => COLUMN_DEFS.some(c => c.key === k));
          if (visibleColumns.length > 0) return;
        }
      }
    } catch (e) { /* ignore */ }
    visibleColumns = DEFAULT_VISIBLE.slice();
  }

  function saveVisibleColumns() {
    localStorage.setItem('nepting-visible-columns', JSON.stringify(visibleColumns));
  }

  function getVisibleColumnDefs() {
    return visibleColumns.map(k => COLUMN_DEFS.find(c => c.key === k)).filter(Boolean);
  }

  // --- Column chooser ---

  function toggleColumnChooser() {
    const dropdown = document.getElementById('columnChooserDropdown');
    if (dropdown.classList.contains('open')) {
      closeColumnChooser();
    } else {
      renderColumnChooser();
      dropdown.classList.add('open');
    }
  }

  function closeColumnChooser() {
    const dropdown = document.getElementById('columnChooserDropdown');
    if (dropdown) dropdown.classList.remove('open');
  }

  function renderColumnChooser() {
    const list = document.getElementById('ccList');
    const visibleDefs = visibleColumns
      .map(k => COLUMN_DEFS.find(c => c.key === k))
      .filter(Boolean);
    const hiddenDefs = COLUMN_DEFS.filter(c => !visibleColumns.includes(c.key));

    list.innerHTML = '';

    if (visibleDefs.length > 0) {
      const secLabel = document.createElement('div');
      secLabel.className = 'cc-section-label';
      secLabel.textContent = 'Visibles';
      list.appendChild(secLabel);

      visibleDefs.forEach((col, i) => {
        const item = document.createElement('div');
        item.className = 'cc-item';
        item.draggable = true;
        item.dataset.key = col.key;
        item.dataset.index = i;

        const grip = document.createElement('span');
        grip.className = 'cc-grip';
        grip.textContent = '\u2807';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.autocomplete = 'off';
        cb.value = col.key;
        cb.checked = true;

        const span = document.createElement('span');
        span.textContent = col.label;

        item.appendChild(grip);
        item.appendChild(cb);
        item.appendChild(span);
        list.appendChild(item);

        cb.addEventListener('change', () => onColumnToggle(cb));
        item.addEventListener('dragstart', onCcDragStart);
        item.addEventListener('dragover', onCcDragOver);
        item.addEventListener('dragleave', onCcDragLeave);
        item.addEventListener('drop', onCcDrop);
        item.addEventListener('dragend', onCcDragEnd);
      });
    }

    if (hiddenDefs.length > 0) {
      if (visibleDefs.length > 0) {
        const sep = document.createElement('div');
        sep.className = 'cc-separator';
        list.appendChild(sep);
      }
      const secLabel = document.createElement('div');
      secLabel.className = 'cc-section-label';
      secLabel.textContent = 'Masquees';
      list.appendChild(secLabel);

      hiddenDefs.forEach(col => {
        const item = document.createElement('div');
        item.className = 'cc-item';
        item.dataset.key = col.key;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.autocomplete = 'off';
        cb.value = col.key;
        cb.checked = false;

        const span = document.createElement('span');
        span.textContent = col.label;

        item.appendChild(cb);
        item.appendChild(span);
        list.appendChild(item);

        cb.addEventListener('change', () => onColumnToggle(cb));
      });
    }
  }

  function onCcDragStart(e) {
    const item = e.currentTarget;
    item.classList.add('cc-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.index);
  }

  function onCcDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const item = e.currentTarget;
    if (!item.classList.contains('cc-dragging')) {
      item.classList.add('cc-drag-over');
    }
  }

  function onCcDragLeave(e) {
    e.currentTarget.classList.remove('cc-drag-over');
  }

  function onCcDrop(e) {
    e.preventDefault();
    const target = e.currentTarget;
    target.classList.remove('cc-drag-over');
    const fromIndex = parseInt(e.dataTransfer.getData('text/plain'), 10);
    const toIndex = parseInt(target.dataset.index, 10);
    if (isNaN(fromIndex) || isNaN(toIndex) || fromIndex === toIndex) return;
    const moved = visibleColumns.splice(fromIndex, 1)[0];
    visibleColumns.splice(toIndex, 0, moved);
    saveVisibleColumns();
    renderColumnChooser();
    renderTransactionThead();
    loadTransactions();
  }

  function onCcDragEnd(e) {
    e.currentTarget.classList.remove('cc-dragging');
    document.querySelectorAll('.cc-item.cc-drag-over').forEach(el => {
      el.classList.remove('cc-drag-over');
    });
  }

  function onColumnToggle(checkbox) {
    const key = checkbox.value;
    if (checkbox.checked) {
      if (!visibleColumns.includes(key)) {
        visibleColumns.push(key);
      }
    } else {
      visibleColumns = visibleColumns.filter(k => k !== key);
    }
    // If sorted column is hidden, reset sort
    if (currentSort.column) {
      const stillVisible = visibleColumns.some(k => {
        const def = COLUMN_DEFS.find(c => c.key === k);
        return def && def.sortable && def.sortKey === currentSort.column;
      });
      if (!stillVisible) {
        currentSort = { column: null, dir: 'desc' };
      }
    }
    saveVisibleColumns();
    renderColumnChooser();
    renderTransactionThead();
    loadTransactions();
  }

  function resetColumns() {
    visibleColumns = DEFAULT_VISIBLE.slice();
    currentSort = { column: null, dir: 'desc' };
    saveVisibleColumns();
    renderColumnChooser();
    renderTransactionThead();
    loadTransactions();
  }

  // --- Dynamic thead ---

  function renderTransactionThead() {
    const cols = getVisibleColumnDefs();
    const thead = document.getElementById('txThead');
    thead.innerHTML = '<tr>' + cols.map(col => {
      if (col.sortable) {
        return `<th class="sortable" data-sort="${esc(col.sortKey)}">${esc(col.label)}</th>`;
      }
      return `<th>${esc(col.label)}</th>`;
    }).join('') + '</tr>';
    updateSortIndicators();
  }

  // --- Helpers ---

  // Separateur de milliers (espace fine insecable, comme le rapport par
  // e-mail) : avant, "10403,84 EUR" se lisait mal dans les tableaux. Le PDF
  // la rend par une espace (pdfEncode) ; le CSV garde ses propres nombres
  // sans separateur, pour Excel.
  function formatAmount(centimes) {
    if (centimes == null) return '-';
    const [int, dec] = (Math.abs(centimes) / 100).toFixed(2).split('.');
    return (centimes < 0 ? '-' : '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F') + ',' + dec + ' \u20AC';
  }

  function formatDate(dt) {
    if (!dt) return '-';
    if (dt.length >= 14) {
      return dt.slice(6, 8) + '/' + dt.slice(4, 6) + '/' + dt.slice(0, 4) +
        ' ' + dt.slice(8, 10) + ':' + dt.slice(10, 12) + ':' + dt.slice(12, 14);
    }
    if (dt.includes('T') || dt.includes('-')) {
      const d = new Date(dt);
      return d.toLocaleString('fr-FR');
    }
    return dt;
  }

  // Pastille + libelle plutot qu'une etiquette pleine : l'etat reste lisible
  // sans la couleur, et la ligne du tableau porte en plus un lisere.
  function statusBadge(status) {
    if (!status) return '<span class="status status-unknown">-</span>';
    const cls = status === 'ACCEPTED' ? 'status-ok' : status === 'REFUSED' ? 'status-ko' : 'status-unknown';
    // Toute valeur autre que ACCEPTED/REFUSED vient telle quelle de la
    // notification : elle doit etre echappee comme le reste.
    const label = status === 'ACCEPTED' ? 'Acceptee' : status === 'REFUSED' ? 'Refusee' : esc(status);
    return `<span class="status ${cls}">${label}</span>`;
  }

  function detailedStatusLabel(ds) {
    const map = {
      'OkOffline': 'OK Offline', 'OkOnline': 'OK Online', 'OkReferral': 'OK Referral',
      'OkForcedAfterAuthorization': 'OK Force apres auth', 'OkForcedBeforeAuthorization': 'OK Force avant auth',
      'KoOffline': 'KO Offline', 'KoOnline': 'KO Online',
      'RefusedOffline': 'Refuse offline', 'RefusedOnline': 'Refuse online',
      'RefusedAfterReferral': 'Refuse apres referral', 'UserAbort': 'Abandon utilisateur',
      'ForbiddenOffline': 'Interdit offline', 'ForbiddenOnline': 'Interdit online',
      'Unknown': 'Inconnu'
    };
    return map[ds] || ds || '-';
  }

  // textContent/innerHTML n'echappe ni " ni ' : les valeurs issues des
  // notifications (uuid, numero de serie, id commercant...) etaient injectees
  // dans des attributs HTML, ou un simple guillemet suffisait a sortir du
  // contexte. On echappe donc explicitement les cinq caracteres significatifs.
  const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  // Nom court d'un TPE : alias, modele ou numero de serie, suivi du NLPA
  // lu sur le ticket entre parentheses ("A920PRO (008)"). Avant, le modele
  // seul s'affichait et plusieurs A920PRO ne se distinguaient pas.
  function terminalName(t) {
    const name = t.pos_alias || t.model || t.serial_number || '';
    return name && t.nlpa ? name + ' (' + t.nlpa + ')' : name;
  }

  function esc(str) {
    if (str == null) return '';
    return String(str).replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);
  }

  function dateToNepting(dateStr) {
    if (!dateStr) return null;
    return dateStr.replace(/-/g, '') + '000000';
  }

  function dateToNeptingEnd(dateStr) {
    if (!dateStr) return null;
    return dateStr.replace(/-/g, '') + '235959';
  }

  // --- Reseau ---

  async function api(url, opts) {
    let res;
    // noWorkspace : tout le perimetre ; noFilter : l'espace de travail sans
    // le filtre global (ex. la liste des commercants et TPE du filtre).
    const target = (opts && opts.noWorkspace) ? url : withWorkspace(url, !(opts && opts.noFilter));
    try {
      res = await fetch(apiUrl(target), { headers: requestHeaders() });
    } catch (e) {
      throw new Error('Serveur injoignable');
    }
    if (res.status === 401) {
      onUnauthenticated();
      throw new Error('Non authentifie');
    }
    if (!res.ok) {
      // Le code lisait directement res.json() : une erreur serveur renvoyait
      // {error:...}, et l'appelant plantait plus loin sur data.transactions
      // sans que rien ne s'affiche.
      let detail = 'HTTP ' + res.status;
      try {
        const body = await res.json();
        if (body && body.error) detail = body.error;
      } catch (e) { /* corps non JSON */ }
      throw new Error(detail);
    }
    return res.json();
  }

  async function apiSend(url, method, payload) {
    const options = { method, headers: requestHeaders() };
    if (payload !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(payload);
    }
    let res;
    try {
      res = await fetch(apiUrl(url), options);
    } catch (e) {
      throw new Error('Serveur injoignable');
    }
    if (res.status === 401) {
      onUnauthenticated();
      throw new Error('Non authentifie');
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* corps vide */ }
    if (!res.ok) throw new Error((body && body.error) || 'HTTP ' + res.status);
    return body;
  }

  // --- Signalement d'erreur ---

  function showError(message) {
    const bar = document.getElementById('globalError');
    if (!bar) return;
    bar.textContent = 'Erreur : ' + message;
    bar.hidden = false;
  }

  function clearError() {
    const bar = document.getElementById('globalError');
    if (bar) bar.hidden = true;
  }

  // Enrobe un chargement asynchrone : l'erreur est affichee au lieu de laisser
  // l'interface figee sur une promesse rejetee.
  async function guard(label, fn) {
    try {
      const result = await fn();
      clearError();
      return result;
    } catch (e) {
      if (e && e.message === 'Non authentifie') return undefined;
      console.error(label, e);
      showError(label + ' : ' + (e && e.message ? e.message : e));
      return undefined;
    }
  }

  // --- Espaces de travail ---
  // Un espace est une selection nommee de commercants et de TPE. L'espace
  // actif filtre toutes les lectures (KPI, transactions, remises, graphes,
  // export) via ?wsm= / ?wst= ; il ne donne aucun droit, le serveur le croise
  // avec le perimetre de l'utilisateur. Stockage : base du backoffice en
  // autonome, preferences de l'utilisateur dans Nextcloud. Le dernier espace
  // choisi est retenu par navigateur (localStorage, facultatif).

  const WS_URL = IN_NEXTCLOUD ? (HOST.workspacesUrl || '') : '/api/workspaces';
  const WS_STORE_KEY = 'nepting.workspace';
  let workspaces = [];
  let activeWorkspace = null;
  let wsEditing = null; // null = liste ; {} = creation ; {id,...} = modification

  function withWorkspace(url, withFilter = true) {
    const view = withFilter ? scopeView() : (activeWorkspace && { merchants: activeWorkspace.merchants, terminals: activeWorkspace.terminals });
    if (!view || !url.startsWith('/api/')) return url;
    const params = new URLSearchParams();
    params.set('wsm', view.merchants.join(','));
    params.set('wst', view.terminals.join(','));
    return url + (url.includes('?') ? '&' : '?') + params.toString();
  }

  // Filtre global (commercants coches, TPE) pose par-dessus l'espace de
  // travail, via le meme ?wsm= / ?wst= que le serveur applique deja a toutes
  // les lectures (vues visible_*). L'espace retient une ligne si son
  // commercant OU son TPE en fait partie : le filtre en prend l'intersection.
  // - un TPE choisi : ce seul TPE (la liste ne propose que ceux de l'espace
  //   et des commercants coches) ;
  // - des commercants : ceux que l'espace retient en entier passent en
  //   wsm, les autres n'y figurent que par certains TPE, que l'on reprend
  //   (filterTerminals vient de /api/filters, deja limite a l'espace).
  function scopeView() {
    const merchants = selectedMerchants();
    const terminals = selectedTerminals();
    if (!merchants.length && !terminals.length) {
      return activeWorkspace && { merchants: activeWorkspace.merchants, terminals: activeWorkspace.terminals };
    }
    if (terminals.length) return { merchants: [], terminals };
    const key = m => String(m).split('--')[0].trim();
    const wsMerchants = activeWorkspace ? activeWorkspace.merchants.map(key) : null;
    const view = { merchants: [], terminals: [] };
    merchants.forEach(m => {
      if (!wsMerchants || wsMerchants.includes(key(m))) view.merchants.push(m);
      else filterTerminals.filter(t => String(t.id_merchant) === m).forEach(t => view.terminals.push(t.serial_number));
    });
    return view;
  }

  function scopeFilterActive() {
    return selectedMerchants().length > 0 || selectedTerminals().length > 0;
  }

  // Mise en evidence du filtre global dans la barre du haut.
  function renderScopeFilter() {
    document.getElementById('filterMerchantBtn').classList.toggle('has-value', selectedMerchants().length > 0);
    document.getElementById('filterTerminalBtn').classList.toggle('has-value', selectedTerminals().length > 0);
    document.getElementById('scopeClear').hidden = !scopeFilterActive();
    // La fiche porte sur un seul TPE : bouton propose quand un seul est coche.
    const info = document.getElementById('scopeTerminalInfo');
    if (info) info.hidden = selectedTerminals().length !== 1;
  }

  // Un changement du filtre global recharge tout ce qui est affiche, comme un
  // changement d'espace de travail (pages remises a la premiere, compteur de
  // nouvelles transactions remis a zero). Leger delai : cocher trois
  // commercants d'affilee ne lance qu'un rechargement.
  let scopeReloadTimer = null;
  function onScopeFilterChange() {
    renderScopeFilter();
    saveViewPreferences();
    clearTimeout(scopeReloadTimer);
    scopeReloadTimer = setTimeout(async () => {
      currentPage = 1;
      sessPage = 1;
      lastSeenTotal = null;
      const tab = document.querySelector('.tab.active').dataset.tab;
      const loads = [loadStats(), loadTransactions()];
      if (tab === 'sessions') loads.push(loadSessions());
      if (tab === 'stats') loads.push(loadCharts());
      if (tab === 'breakdown') loads.push(loadBreakdown());
      await Promise.all(loads);
      updateTimestamp();
    }, 250);
  }

  function clearScopeFilter() {
    document.getElementById('filterTerminal').value = '';
    setMerchantSelection([]);
    setTerminalSelection([]);
    onScopeFilterChange();
  }

  // --- Preferences d'affichage ---
  // Filtre global et espace actif enregistres automatiquement pour
  // l'utilisateur (base du backoffice en autonome, preferences Nextcloud
  // sinon) et retrouves a sa connexion suivante, sur n'importe quel poste.
  // Avant, le filtre etait perdu a chaque rechargement de la page.
  const PREFS_URL = IN_NEXTCLOUD ? (HOST.prefsUrl || '') : '/api/view-preferences';
  let viewPrefs = null;
  // Rien n'est enregistre avant la restauration : le premier rendu (filtre
  // vide) ecraserait sinon les preferences avant de les avoir appliquees.
  let viewPrefsReady = false;
  let viewPrefsTimer = null;

  async function loadViewPreferences() {
    if (!PREFS_URL) return;
    const data = await api(PREFS_URL, { noWorkspace: true });
    viewPrefs = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  // Reapplique le filtre enregistre, une fois les listes chargees : un
  // commercant ou un TPE sorti du perimetre (ou de l'espace) est ignore.
  function restoreScopeFilter() {
    const p = viewPrefs || {};
    const known = new Set(filterMerchants.map(m => String(m.id_merchant)));
    const merchants = (Array.isArray(p.merchants) ? p.merchants : []).map(String).filter(id => known.has(id));
    if (merchants.length) setMerchantSelection(merchants);
    // terminals : liste (1.4.18) ; terminal : choix unique des versions precedentes.
    const wanted = Array.isArray(p.terminals) ? p.terminals.map(String) : (p.terminal ? [String(p.terminal)] : []);
    const available = new Set(availableTerminals().map(t => t.serial_number));
    setTerminalSelection(wanted.filter(sn => available.has(sn)));
    renderScopeFilter();
    viewPrefsReady = true;
  }

  function saveViewPreferences() {
    if (!PREFS_URL || !viewPrefsReady) return;
    clearTimeout(viewPrefsTimer);
    viewPrefsTimer = setTimeout(() => {
      const prefs = {
        workspace: activeWorkspace ? String(activeWorkspace.id) : '',
        merchants: selectedMerchants(),
        terminals: selectedTerminals()
      };
      viewPrefs = prefs;
      // Echec silencieux : le filtre reste applique pour la page en cours.
      apiSend(PREFS_URL, 'PUT', prefs).catch(() => {});
    }, 600);
  }

  function storedWorkspaceId() {
    try { return window.localStorage.getItem(WS_STORE_KEY) || ''; } catch (e) { return ''; }
  }

  function storeWorkspaceId(id) {
    try {
      if (id) window.localStorage.setItem(WS_STORE_KEY, String(id));
      else window.localStorage.removeItem(WS_STORE_KEY);
    } catch (e) { /* stockage indisponible : le choix vaut pour la page */ }
  }

  function wsSummary(ws) {
    const parts = [];
    if (ws.merchants.length) parts.push(ws.merchants.length + ' commerçant' + (ws.merchants.length > 1 ? 's' : ''));
    if (ws.terminals.length) parts.push(ws.terminals.length + ' TPE');
    return parts.join(' · ');
  }

  async function loadWorkspaces() {
    if (!WS_URL) return;
    const data = await api(WS_URL, { noWorkspace: true });
    workspaces = (data && data.workspaces) || [];
    // Espace retenu dans les preferences de l'utilisateur (suit son compte
    // d'un poste a l'autre), a defaut celui de ce navigateur.
    const prefWs = viewPrefs && typeof viewPrefs.workspace === 'string' ? viewPrefs.workspace : null;
    const wanted = activeWorkspace ? String(activeWorkspace.id) : (prefWs !== null ? prefWs : storedWorkspaceId());
    activeWorkspace = workspaces.find(w => String(w.id) === wanted) || null;
    if (!activeWorkspace && wanted) storeWorkspaceId('');
    renderWorkspaceSwitch();
  }

  function renderWorkspaceSwitch() {
    const sel = document.getElementById('wsSelect');
    while (sel.options.length > 1) sel.remove(1);
    workspaces.forEach(ws => {
      const opt = document.createElement('option');
      opt.value = ws.id;
      opt.textContent = ws.name;
      sel.appendChild(opt);
    });
    sel.value = activeWorkspace ? String(activeWorkspace.id) : '';
    // Le rail est etroit : nom complet au survol.
    sel.title = activeWorkspace ? activeWorkspace.name : '';
    sel.closest('.ws-switch').classList.toggle('ws-on', !!activeWorkspace);
    const badge = document.getElementById('wsBadge');
    badge.hidden = !activeWorkspace;
    badge.textContent = activeWorkspace ? 'Espace : ' + activeWorkspace.name : '';
    if (activeWorkspace) badge.title = wsSummary(activeWorkspace);
  }

  // Bascule : toutes les vues repartent de la premiere page, et le compteur
  // de nouvelles transactions est remis a zero (sinon changer d'espace
  // ressemblerait a l'arrivee de transactions).
  async function switchWorkspace(id) {
    activeWorkspace = workspaces.find(w => String(w.id) === String(id)) || null;
    storeWorkspaceId(activeWorkspace ? activeWorkspace.id : '');
    renderWorkspaceSwitch();
    currentPage = 1;
    sessPage = 1;
    lastSeenTotal = null;
    // Un TPE ou un commercant choisi dans le filtre peut ne pas appartenir au
    // nouvel espace : la liste serait vide sans raison apparente.
    document.getElementById('filterTerminal').value = '';
    setMerchantSelection([]);
    saveViewPreferences();
    const tab = document.querySelector('.tab.active').dataset.tab;
    const loads = [loadStats(), loadFilters(), loadTransactions()];
    if (tab === 'sessions') loads.push(loadSessions());
    if (tab === 'stats') loads.push(loadCharts());
    if (tab === 'breakdown') loads.push(loadBreakdown());
    await Promise.all(loads);
    updateTimestamp();
  }

  function initWorkspaces() {
    const sel = document.getElementById('wsSelect');
    if (!WS_URL) {
      sel.closest('.ws-switch').hidden = true;
      return;
    }
    sel.addEventListener('change', () => switchWorkspace(sel.value));
  }

  // --- Gestion des espaces (fenetre) ---

  function openWorkspaceManager() {
    wsEditing = null;
    document.getElementById('modalTitle').textContent = 'Espaces de travail';
    renderWorkspaceManager();
    document.getElementById('modalOverlay').classList.add('active');
  }

  function renderWorkspaceManager() {
    const body = document.getElementById('modalBody');
    let html = '<p class="ws-hint">Un espace regroupe les commerçants et les TPE sur lesquels vous travaillez. ' +
      'Basculez à tout moment depuis la liste « Espace de travail ».</p>';
    if (!workspaces.length) {
      html += '<p class="ws-empty">Aucun espace pour l\'instant.</p>';
    } else {
      html += '<div class="ws-list">' + workspaces.map(ws => {
        const on = activeWorkspace && activeWorkspace.id === ws.id;
        return `<div class="ws-item${on ? ' active' : ''}">
          <div class="ws-item-main">
            <div class="ws-item-name">${esc(ws.name)}${on ? ' <span class="ws-id">(actif)</span>' : ''}</div>
            <div class="ws-item-sub">${esc(wsSummary(ws))}</div>
          </div>
          <div class="ws-item-actions">
            ${on ? '' : `<button type="button" class="btn btn-small btn-primary" data-action="useWorkspace" data-id="${esc(ws.id)}">Utiliser</button>`}
            <button type="button" class="btn btn-small" data-action="editWorkspace" data-id="${esc(ws.id)}">Modifier</button>
            <button type="button" class="btn btn-small btn-danger" data-action="deleteWorkspace" data-id="${esc(ws.id)}">Supprimer</button>
          </div>
        </div>`;
      }).join('') + '</div>';
    }
    html += '<button type="button" class="btn btn-primary" data-action="newWorkspace">+ Nouvel espace</button>';
    body.innerHTML = html;
  }

  // Le choix se fait dans le perimetre complet de l'utilisateur : listes
  // chargees SANS l'espace actif.
  async function renderWorkspaceEditor(ws) {
    wsEditing = ws || {};
    const [merchantsRes, filters] = await Promise.all([
      api('/api/merchants', { noWorkspace: true }),
      api('/api/filters', { noWorkspace: true })
    ]);
    const merchants = Array.isArray(merchantsRes) ? merchantsRes : (merchantsRes.merchants || []);
    const key = id => String(id || '').split('--')[0].trim();
    const pickedM = new Set((wsEditing.merchants || []).map(key));
    const pickedT = new Set(wsEditing.terminals || []);

    const merchantBoxes = merchants.length ? merchants.map(m => `
      <label class="ws-check"><input type="checkbox" name="wsMerchant" value="${esc(m.merchant_id)}"${pickedM.has(key(m.merchant_id)) ? ' checked' : ''}>
        <span>${esc(m.label || m.merchant_id)} <span class="ws-id">${esc(m.merchant_id)}</span></span></label>`).join('')
      : '<p class="ws-empty">Aucun commerçant.</p>';

    // TPE regroupes par commercant, libelle declare en priorite.
    const labelOf = new Map(merchants.map(m => [key(m.merchant_id), m.label || m.merchant_id]));
    const groups = new Map();
    (filters.terminals || []).forEach(t => {
      const g = labelOf.get(key(t.id_merchant)) || t.merchant || t.id_merchant || 'Autre';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(t);
    });
    const terminalBoxes = groups.size ? [...groups.entries()].map(([g, list]) =>
      `<div class="ws-group-title">${esc(g)}</div>` + list.map(t => `
        <label class="ws-check"><input type="checkbox" name="wsTerminal" value="${esc(t.serial_number)}"${pickedT.has(t.serial_number) ? ' checked' : ''}>
          <span>${esc(t.pos_alias || t.model || t.serial_number)} <span class="ws-id">${esc(t.serial_number)}${t.nlpa ? ' (' + esc(t.nlpa) + ')' : ''}</span></span></label>`).join('')
    ).join('') : '<p class="ws-empty">Aucun TPE n\'a encore transmis de transaction.</p>';

    document.getElementById('modalTitle').textContent = wsEditing.id ? 'Modifier l\'espace' : 'Nouvel espace de travail';
    document.getElementById('modalBody').innerHTML = `
      <div class="ws-form">
        <label class="ws-name-label" for="wsName">Nom</label>
        <input type="text" id="wsName" maxlength="60" placeholder="ex. Bar de la plage" value="${esc(wsEditing.name || '')}">
        <div class="ws-pick">
          <fieldset>
            <legend>Commerçants</legend>
            <p class="ws-hint">Toutes les transactions et remises du commerçant.</p>
            ${merchantBoxes}
          </fieldset>
          <fieldset>
            <legend>TPE</legend>
            <p class="ws-hint">Uniquement ces terminaux (s'ajoutent aux commerçants cochés).</p>
            ${terminalBoxes}
          </fieldset>
        </div>
        <div class="ws-form-actions">
          <button type="button" class="btn btn-primary" data-action="saveWorkspace">Enregistrer</button>
          <button type="button" class="btn" data-action="cancelWorkspace">Annuler</button>
          <span class="ws-msg" id="wsMsg" role="alert"></span>
        </div>
      </div>`;
    document.getElementById('wsName').focus();
  }

  async function saveWorkspace() {
    const values = name => [...document.querySelectorAll(`#modalBody input[name="${name}"]:checked`)].map(i => i.value);
    const payload = {
      name: document.getElementById('wsName').value.trim(),
      merchants: values('wsMerchant'),
      terminals: values('wsTerminal')
    };
    const msg = document.getElementById('wsMsg');
    if (!payload.name) { msg.textContent = 'Donnez un nom à l\'espace.'; return; }
    if (!payload.merchants.length && !payload.terminals.length) {
      msg.textContent = 'Cochez au moins un commerçant ou un TPE.';
      return;
    }
    try {
      const editingId = wsEditing && wsEditing.id;
      const saved = editingId
        ? await apiSend(WS_URL + '/' + encodeURIComponent(editingId), 'PUT', payload)
        : await apiSend(WS_URL, 'POST', payload);
      await loadWorkspaces();
      // Un espace cree est aussitot actif ; un espace actif modifie est
      // recharge avec ses nouveaux criteres.
      if (!editingId || (activeWorkspace && String(activeWorkspace.id) === String(editingId))) {
        await switchWorkspace(saved.id);
      }
      wsEditing = null;
      document.getElementById('modalTitle').textContent = 'Espaces de travail';
      renderWorkspaceManager();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  async function deleteWorkspace(id) {
    const ws = workspaces.find(w => String(w.id) === String(id));
    if (!ws || !window.confirm('Supprimer l\'espace « ' + ws.name + ' » ?')) return;
    await guard('Suppression de l\'espace', async () => {
      await apiSend(WS_URL + '/' + encodeURIComponent(id), 'DELETE');
      const wasActive = activeWorkspace && String(activeWorkspace.id) === String(id);
      await loadWorkspaces();
      if (wasActive) await switchWorkspace('');
      renderWorkspaceManager();
    });
  }

  // --- Ventilations ---
  // Regroupe une periode par TPE, commercant, contrat (calcul serveur,
  // /api/stats/breakdown) ou espace de travail (une requete par espace avec
  // ses propres ?wsm= / ?wst=, l'espace actif etant alors ignore). Les jours
  // sont ceux du navigateur, suppose dans le fuseau des TPE comme le serveur.

  // La ventilation au sens metier est le decoupage par contrat avec un
  // total. Les niveaux le regroupent par profil, commercant et/ou TPE, avec
  // un sous-total par groupe. Avant, un seul niveau a la fois ; desormais
  // plusieurs se cumulent, toujours imbriques dans cet ordre de priorite :
  // profil, puis commercant, puis TPE (quel que soit l'ordre des clics).
  const BD_LEVELS = {
    workspace: { name: 'profil', group: 'Profil', unit: ['profil', 'profils'] },
    merchant: { name: 'ID commerçant', group: 'Commerçant', unit: ['commerçant', 'commerçants'] },
    terminal: { name: 'TPE', group: 'TPE', unit: ['TPE', 'TPE'] }
  };
  const BD_ORDER = ['workspace', 'merchant', 'terminal'];
  let bdLevels = []; // niveaux choisis, dans l'ordre BD_ORDER ; vide = tous les contrats
  const bdTitleOf = levels => 'Ventilation par contrat' +
    (levels.length ? ', par ' + levels.map(l => BD_LEVELS[l].name).join(' > ') : '');
  // Morceau de nom de fichier des exports (ex. "merchant-terminal-").
  const bdSlugOf = levels => levels.length ? levels.join('-') + '-' : '';
  let bdLast = null; // derniere ventilation affichee, pour l'export
  // Lignes cliquables de la ventilation affichee : data-bd-drill = indice
  // dans ce tableau ({ title, by, key, contracts, ws }).
  let bdDrills = [];

  function ymd(d) {
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }

  // Jour civil a Paris (AAAAMMJJ), decale de `offset` jours : le service de
  // 06:30 a 06:30 se lit en heure de Paris quel que soit le fuseau du
  // navigateur (poste en deplacement, app mobile reglee ailleurs).
  function parisYmd(offset) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris',
      year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const get = t => Number(parts.find(p => p.type === t).value);
    const d = new Date(Date.UTC(get('year'), get('month') - 1, get('day') + offset));
    return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
  }

  function bdPeriod() {
    const kind = document.getElementById('bdPeriod').value;
    const now = new Date();
    const day = (offset) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    switch (kind) {
      case 'today': return [ymd(now), ymd(now)];
      // Service : de 06:30 la veille a 06:30 le jour meme (heure de Paris).
      // Bornes incluses a la minute, d'ou 06:29 : une transaction de 06:30
      // ne compte que dans un service.
      case 'service': return [parisYmd(-1) + '0630', parisYmd(0) + '0629'];
      case 'yesterday': return [ymd(day(-1)), ymd(day(-1))];
      case 'week': return [ymd(day(-((now.getDay() + 6) % 7))), ymd(now)];
      case 'last7': return [ymd(day(-6)), ymd(now)];
      case 'lastMonth': return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
      case 'last30': return [ymd(day(-29)), ymd(now)];
      case 'year': return [ymd(new Date(now.getFullYear(), 0, 1)), ymd(now)];
      case 'custom': {
        const from = document.getElementById('bdFrom').value.replace(/-/g, '');
        const to = document.getElementById('bdTo').value.replace(/-/g, '');
        return (from && to) ? [from, to] : null;
      }
      default: return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(now)];
    }
  }

  function formatDay(d) {
    return d.slice(6, 8) + '/' + d.slice(4, 6) + '/' + d.slice(0, 4);
  }

  // Borne de periode lisible : jour, ou jour et heure (AAAAMMJJHHMM). La
  // borne de fin a la minute est incluse : on affiche la minute suivante
  // (06:29 -> 06:30), comme on le dit.
  function formatBound(b, end) {
    if (b.length !== 12) return formatDay(b);
    const d = new Date(Number(b.slice(0, 4)), Number(b.slice(4, 6)) - 1, Number(b.slice(6, 8)),
      Number(b.slice(8, 10)), Number(b.slice(10, 12)) + (end ? 1 : 0));
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function bdEmpty(title, text) {
    return `<tr><td colspan="10"><div class="empty-state"><div class="icon">&#9783;</div>
      <h3>${esc(title)}</h3><p>${esc(text)}</p></div></td></tr>`;
  }

  function loadBreakdown() {
    return guard('Chargement des ventilations', renderBreakdown);
  }

  // Le "contrat" est le type de paiement : cle serveur "MARQUE/MODE"
  // (CB/SANS_CONTACT), affichee "CB sans contact".
  const PAYMENT_MODES = { SANS_CONTACT: 'sans contact', CONTACT: 'contact', PISTE: 'piste',
    SAISIE: 'saisie manuelle', CHEQUE: 'chèque' };
  const contractLabel = c => {
    if (!c) return 'Type inconnu';
    const [scheme, mode] = String(c).split('/');
    const name = (scheme || 'Carte').replace(/_/g, ' ');
    // Sans mode transmis : explicite, pour ne pas se confondre avec une
    // fusion nommee "CB".
    return name + ' ' + (mode ? (PAYMENT_MODES[mode] || mode.toLowerCase().replace(/_/g, ' ')) : '(mode inconnu)');
  };

  // --- Fusions de contrats ---
  // Une fusion additionne plusieurs contrats sous un seul libelle (ex. "CB"
  // pour CB contact + CB sans contact). Elle s'applique ici, sur les lignes
  // deja calculees par le serveur : les montants sont additifs, aucune
  // requete de plus, et le meme calcul vaut pour tous les modes et l'export.
  // Rangement : /api/contract-merges (autonome) ou preferences Nextcloud.
  const MERGES_URL = IN_NEXTCLOUD ? (HOST.mergesUrl || '') : '/api/contract-merges';
  const MERGES_OFF_PREF = 'nepting.mergesOff';
  let bdMerges = [];
  let bdMergesLoaded = false;
  let mergeEditing = null; // index de la fusion editee, -1 pour une nouvelle

  async function loadMerges() {
    if (!MERGES_URL) { bdMergesLoaded = true; return; }
    const data = await api(MERGES_URL, { noWorkspace: true });
    bdMerges = (data && Array.isArray(data.merges)) ? data.merges : [];
    bdMergesLoaded = true;
  }

  // Favori : ventilation par ID commercant sur le service de 06:30 a 06:30,
  // avec ses propres fusions (celles de l'utilisateur sont mises de cote le
  // temps du favori). Les fusions du favori sont des regles marque + mode,
  // pas une liste de types : une marque apparue depuis (ex. MASTERCARD sans
  // contact sur un nouveau TPE) y entre sans rien reconfigurer.
  const BD_FAVORITE = {
    levels: ['merchant'],
    period: 'service',
    merges: [
      { name: 'CB / Visa / Mastercard', schemes: ['CB', 'VISA', 'MASTERCARD'], modes: ['CONTACT', 'SANS_CONTACT'] },
      { name: 'Amex', schemes: ['AMEX', 'AMERICAN_EXPRESS'], modes: ['CONTACT', 'SANS_CONTACT'] }
    ]
  };
  let bdFavorite = false;

  // Fusions du favori propres a l'utilisateur (regles marque + mode, pour
  // tous ses etablissements). Avant, BD_FAVORITE.merges etait impose a
  // tous ; il reste la valeur par defaut tant que l'utilisateur n'a rien
  // regle (null). Rangement : /api/favorite-merges (autonome) ou
  // preferences Nextcloud (lues aussi par le rapport quotidien).
  const FAV_MERGES_URL = IN_NEXTCLOUD ? (HOST.favoriteMergesUrl || '') : '/api/favorite-merges';
  let favMerges = null;
  let favMergesLoaded = false;
  let favEditing = null; // index de la regle editee, -1 pour une nouvelle
  const favoriteMerges = () => favMerges || BD_FAVORITE.merges;

  async function loadFavMerges() {
    if (!FAV_MERGES_URL) { favMergesLoaded = true; return; }
    const data = await api(FAV_MERGES_URL, { noWorkspace: true });
    favMerges = (data && Array.isArray(data.merges)) ? data.merges : null;
    favMergesLoaded = true;
  }

  function mergesActive() {
    const box = document.getElementById('bdMergeOn');
    return !!(box && box.checked && (bdFavorite || bdMerges.length));
  }

  // Type de paiement -> nom de la fusion qui le contient (undefined sinon).
  function mergeTarget() {
    if (bdFavorite) {
      return c => {
        const [scheme, mode] = c.split('/');
        const m = favoriteMerges().find(x => x.schemes.includes(scheme) && x.modes.includes(mode || ''));
        return m ? m.name : undefined;
      };
    }
    const target = new Map();
    bdMerges.forEach(m => m.contracts.forEach(c => target.set(c, m.name)));
    return c => target.get(c);
  }

  // Lignes (groupe, contrat) -> lignes ou les contrats d'une meme fusion sont
  // additionnes. `grouped` : les lignes portent un groupe (r.key) a garder.
  const BD_SUM_FIELDS = ['count', 'accepted', 'refused', 'debit', 'refund', 'net', 'tips'];
  function applyMerges(rows, grouped) {
    if (!mergesActive()) return rows;
    const target = mergeTarget();
    const out = new Map();
    rows.forEach(r => {
      const c = r.contract == null ? '' : String(r.contract);
      const name = target(c);
      const g = grouped ? r.key + '\u0000' : '';
      if (name === undefined) { out.set(g + 'c:' + c, r); return; }
      const id = g + 'm:' + name;
      const acc = out.get(id);
      if (!acc) {
        // Le detail (nombre de TPE) ne s'additionne pas : un TPE accepte
        // plusieurs types de paiement. La ligne rappelle les types fusionnes.
        // Regroupe, le detail est celui du groupe (ID commercant...) : il
        // reste, sinon l'entete du groupe le perdait quand sa premiere ligne
        // etait une fusion.
        out.set(id, Object.assign({}, r, { contract: name, merged: [c], detail: grouped ? r.detail : '' }));
        return;
      }
      acc.merged.push(c);
      BD_SUM_FIELDS.forEach(f => { acc[f] = (acc[f] || 0) + (r[f] || 0); });
      if ((r.last_transaction || '') > (acc.last_transaction || '')) acc.last_transaction = r.last_transaction;
    });
    return [...out.values()].sort((x, y) => y.net - x.net);
  }

  const mergedList = r => r.merged.slice().sort().map(contractLabel).join(' + ');
  // Teinte d'une ligne fusionnee, d'apres le nom de la fusion (celles du
  // favori, ou une fusion de l'utilisateur portant le meme nom) : Amex en
  // bleu, CB / Visa / Mastercard en vert. Seulement fusions appliquees :
  // r.merged n'existe pas sinon.
  const BD_TONES = { 'amex': 'amex', 'cb / visa / mastercard': 'cb' };
  const rowTone = r => (r.merged ? BD_TONES[String(r.contract).trim().toLowerCase()] : undefined);
  const toneClass = r => (rowTone(r) ? ' bd-tone-' + rowTone(r) : '');
  // Une ligne fusionnee porte le nom de la fusion, pas un type : avant, elle
  // passait par contractLabel() et s'affichait "CB (mode inconnu)".
  const rowLabel = r => r.merged ? r.contract : contractLabel(r.contract);

  function openMergeManager() {
    mergeEditing = null;
    document.getElementById('modalTitle').textContent = 'Fusions de contrats';
    document.getElementById('modalOverlay').classList.add('active');
    return guard('Chargement des fusions', async () => {
      await loadMerges();
      renderMergeManager();
    });
  }

  function renderMergeManager() {
    let html = '<p class="ws-hint">Une fusion additionne plusieurs contrats sous un seul nom dans les ventilations ' +
      '(ex. « CB » pour CB contact et CB sans contact). Les données ne sont pas modifiées.</p>';
    if (!bdMerges.length) {
      html += '<p class="ws-empty">Aucune fusion pour l\'instant.</p>';
    } else {
      html += '<div class="ws-list">' + bdMerges.map((m, i) => `<div class="ws-item">
          <div class="ws-item-main">
            <div class="ws-item-name">${esc(m.name)}</div>
            <div class="ws-item-sub">${esc(m.contracts.map(contractLabel).join(' + '))}</div>
          </div>
          <div class="ws-item-actions">
            <button type="button" class="btn btn-small" data-action="editMerge" data-index="${i}">Modifier</button>
            <button type="button" class="btn btn-small btn-danger" data-action="deleteMerge" data-index="${i}">Supprimer</button>
          </div>
        </div>`).join('') + '</div>';
    }
    html += '<button type="button" class="btn btn-primary" data-action="newMerge">+ Nouvelle fusion</button>';
    document.getElementById('modalBody').innerHTML = html;
  }

  // Contrats proposes : tous ceux du perimetre (sans l'espace actif), sur
  // toute la periode connue, plus ceux deja cites dans une fusion.
  async function renderMergeEditor(index) {
    mergeEditing = index;
    const current = index >= 0 ? bdMerges[index] : { name: '', contracts: [] };
    const data = await api('/api/stats/breakdown?by=contract&from=20000101&to=' + ymd(new Date()), { noWorkspace: true });
    const known = new Map();
    (data.rows || []).forEach(r => known.set(r.key == null ? '' : String(r.key), r.detail || ''));
    bdMerges.forEach(m => m.contracts.forEach(c => { if (!known.has(c)) known.set(c, ''); }));
    const owner = new Map();
    bdMerges.forEach((m, i) => { if (i !== index) m.contracts.forEach(c => owner.set(c, m.name)); });
    const picked = new Set(current.contracts);
    const boxes = known.size ? [...known.entries()]
      .sort((a, b) => contractLabel(a[0]).localeCompare(contractLabel(b[0]), 'fr'))
      .map(([c, detail]) => {
        const taken = owner.get(c);
        return `<label class="ws-check${taken ? ' is-disabled' : ''}"><input type="checkbox" name="mergeContract" value="${esc(c)}"${picked.has(c) ? ' checked' : ''}${taken ? ' disabled' : ''}>
          <span>${esc(contractLabel(c))} <span class="ws-id">${esc(taken ? 'déjà dans « ' + taken + ' »' : detail)}</span></span></label>`;
      }).join('')
      : '<p class="ws-empty">Aucun type de paiement n\'a encore été transmis par les TPE.</p>';
    document.getElementById('modalTitle').textContent = index >= 0 ? 'Modifier la fusion' : 'Nouvelle fusion';
    document.getElementById('modalBody').innerHTML = `
      <div class="ws-form">
        <label class="ws-name-label" for="mergeName">Nom affiché</label>
        <input type="text" id="mergeName" maxlength="60" placeholder="ex. CB" value="${esc(current.name)}">
        <fieldset class="merge-pick">
          <legend>Contrats à additionner</legend>
          <p class="ws-hint">Cochez au moins deux contrats. Un contrat ne peut appartenir qu'à une fusion.</p>
          ${boxes}
        </fieldset>
        <div class="ws-form-actions">
          <button type="button" class="btn btn-primary" data-action="saveMerge">Enregistrer</button>
          <button type="button" class="btn" data-action="cancelMerge">Annuler</button>
          <span class="ws-msg" id="mergeMsg" role="alert"></span>
        </div>
      </div>`;
    document.getElementById('mergeName').focus();
  }

  async function storeMerges(list) {
    const saved = await apiSend(MERGES_URL, 'PUT', { merges: list });
    bdMerges = (saved && saved.merges) || list;
    if (document.getElementById('section-breakdown').classList.contains('active')) loadBreakdown();
  }

  async function saveMerge() {
    const msg = document.getElementById('mergeMsg');
    const name = document.getElementById('mergeName').value.trim();
    const contracts = [...document.querySelectorAll('#modalBody input[name="mergeContract"]:checked')].map(i => i.value);
    if (!name) { msg.textContent = 'Donnez un nom à la fusion.'; return; }
    if (contracts.length < 2) { msg.textContent = 'Cochez au moins deux contrats.'; return; }
    const list = bdMerges.slice();
    if (mergeEditing >= 0) list[mergeEditing] = { name, contracts };
    else list.push({ name, contracts });
    try {
      await storeMerges(list);
      mergeEditing = null;
      document.getElementById('modalTitle').textContent = 'Fusions de contrats';
      renderMergeManager();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  async function deleteMerge(index) {
    const m = bdMerges[index];
    if (!m || !window.confirm('Supprimer la fusion « ' + m.name + ' » ?')) return;
    await guard('Suppression de la fusion', async () => {
      await storeMerges(bdMerges.filter((x, i) => i !== index));
      renderMergeManager();
    });
  }

  // --- Reglage des fusions du favori ---
  const schemeLabel = sc => (sc || 'Carte').replace(/_/g, ' ');
  const modeLabel = mo => mo ? (PAYMENT_MODES[mo] || mo.toLowerCase().replace(/_/g, ' ')) : 'mode inconnu';
  const FAV_TITLE = 'Fusions du favori';

  function openFavoriteSettings() {
    favEditing = null;
    document.getElementById('modalTitle').textContent = FAV_TITLE;
    // Videe d'abord : en cas d'echec de lecture, la fenetre ne montre pas
    // le contenu de la precedente.
    document.getElementById('modalBody').innerHTML = '';
    document.getElementById('modalOverlay').classList.add('active');
    return guard('Chargement des fusions du favori', async () => {
      await loadFavMerges();
      renderFavoriteSettings();
    });
  }

  function renderFavoriteSettings() {
    const list = favoriteMerges();
    let html = '<p class="ws-hint">Avec le bouton « Favori », les contrats couverts par une même règle (marques × modes de lecture) ' +
      'sont additionnés sous un seul nom, pour tous vos établissements. Une marque apparue depuis entre dans la règle sans rien changer. ' +
      'Ces réglages sont les vôtres' + (IN_NEXTCLOUD ? ' et s\'appliquent aussi à votre rapport quotidien' : '') + '.</p>';
    if (favMerges === null) html += '<p class="ws-hint">Réglages par défaut.</p>';
    if (!list.length) {
      html += '<p class="ws-empty">Aucune fusion : le favori affiche chaque contrat séparément.</p>';
    } else {
      html += '<div class="ws-list">' + list.map((m, i) => `<div class="ws-item">
          <div class="ws-item-main">
            <div class="ws-item-name">${esc(m.name)}</div>
            <div class="ws-item-sub">${esc(m.schemes.map(schemeLabel).join(', '))} · ${esc(m.modes.map(modeLabel).join(', '))}</div>
          </div>
          <div class="ws-item-actions">
            <button type="button" class="btn btn-small" data-action="editFavMerge" data-index="${i}">Modifier</button>
            <button type="button" class="btn btn-small btn-danger" data-action="deleteFavMerge" data-index="${i}">Supprimer</button>
          </div>
        </div>`).join('') + '</div>';
    }
    html += '<button type="button" class="btn btn-primary" data-action="newFavMerge">+ Nouvelle fusion</button>';
    if (favMerges !== null) html += ' <button type="button" class="btn" data-action="resetFavMerges">Rétablir les réglages par défaut</button>';
    document.getElementById('modalBody').innerHTML = html;
  }

  // Marques et modes proposes : ceux des types de paiement deja transmis
  // (tout le perimetre, toute la periode), ceux des regles par defaut et
  // ceux deja cites dans une regle.
  async function renderFavMergeEditor(index) {
    favEditing = index;
    const list = favoriteMerges();
    const current = index >= 0 ? list[index] : { name: '', schemes: [], modes: ['CONTACT', 'SANS_CONTACT'] };
    const data = await api('/api/stats/breakdown?by=contract&from=20000101&to=' + ymd(new Date()), { noWorkspace: true });
    const schemes = new Set();
    const modes = new Set(Object.keys(PAYMENT_MODES));
    (data.rows || []).forEach(r => {
      if (!r.key) return;
      const [sc, mo] = String(r.key).split('/');
      schemes.add(sc || '');
      modes.add(mo || '');
    });
    BD_FAVORITE.merges.concat(list).forEach(m => {
      m.schemes.forEach(x => schemes.add(x));
      m.modes.forEach(x => modes.add(x));
    });
    const boxes = (name, values, picked, label) => [...values]
      .sort((a, b) => label(a).localeCompare(label(b), 'fr'))
      .map(v => `<label class="ws-check"><input type="checkbox" name="${name}" value="${esc(v)}"${picked.includes(v) ? ' checked' : ''}>
          <span>${esc(label(v))}</span></label>`).join('');
    document.getElementById('modalTitle').textContent = index >= 0 ? 'Modifier la fusion du favori' : 'Nouvelle fusion du favori';
    document.getElementById('modalBody').innerHTML = `
      <div class="ws-form">
        <label class="ws-name-label" for="favMergeName">Nom affiché</label>
        <input type="text" id="favMergeName" maxlength="60" placeholder="ex. CB / Visa / Mastercard" value="${esc(current.name)}">
        <fieldset class="merge-pick">
          <legend>Marques</legend>
          ${boxes('favScheme', schemes, current.schemes, schemeLabel)}
        </fieldset>
        <fieldset class="merge-pick">
          <legend>Modes de lecture</legend>
          ${boxes('favMode', modes, current.modes, modeLabel)}
        </fieldset>
        <p class="ws-hint">Un contrat (marque + mode) ne peut appartenir qu'à une fusion.</p>
        <div class="ws-form-actions">
          <button type="button" class="btn btn-primary" data-action="saveFavMerge">Enregistrer</button>
          <button type="button" class="btn" data-action="cancelFavMerge">Annuler</button>
          <span class="ws-msg" id="favMergeMsg" role="alert"></span>
        </div>
      </div>`;
    document.getElementById('favMergeName').focus();
  }

  async function storeFavMerges(payload) {
    const saved = await apiSend(FAV_MERGES_URL, 'PUT', payload);
    favMerges = saved && Array.isArray(saved.merges) ? saved.merges : null;
    if (bdFavorite && document.getElementById('section-breakdown').classList.contains('active')) loadBreakdown();
  }

  function backToFavoriteSettings() {
    favEditing = null;
    document.getElementById('modalTitle').textContent = FAV_TITLE;
    renderFavoriteSettings();
  }

  async function saveFavMerge() {
    const msg = document.getElementById('favMergeMsg');
    const name = document.getElementById('favMergeName').value.trim();
    const picked = n => [...document.querySelectorAll(`#modalBody input[name="${n}"]:checked`)].map(i => i.value);
    const schemes = picked('favScheme');
    const modes = picked('favMode');
    if (!name) { msg.textContent = 'Donnez un nom à la fusion.'; return; }
    if (!schemes.length) { msg.textContent = 'Cochez au moins une marque.'; return; }
    if (!modes.length) { msg.textContent = 'Cochez au moins un mode de lecture.'; return; }
    const list = favoriteMerges().slice();
    if (favEditing >= 0) list[favEditing] = { name, schemes, modes };
    else list.push({ name, schemes, modes });
    try {
      await storeFavMerges({ merges: list });
      backToFavoriteSettings();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  async function deleteFavMerge(index) {
    const m = favoriteMerges()[index];
    if (!m || !window.confirm('Supprimer la fusion « ' + m.name + ' » du favori ?')) return;
    await guard('Suppression de la fusion', async () => {
      await storeFavMerges({ merges: favoriteMerges().filter((x, i) => i !== index) });
      renderFavoriteSettings();
    });
  }

  async function resetFavMerges() {
    if (!window.confirm('Rétablir les fusions par défaut du favori ?')) return;
    await guard('Réinitialisation des fusions', async () => {
      await storeFavMerges({ reset: true });
      renderFavoriteSettings();
    });
  }

  // Regroupe des lignes (chemin de groupes, contrat) en un arbre : un
  // groupe par niveau du chemin (profil > commercant > TPE), trie par net,
  // avec son sous-total ; le dernier niveau porte les lignes de contrat
  // (g.lines), les autres leurs sous-groupes (g.children).
  function bdGroups(rows, depth = 0) {
    const map = new Map();
    rows.forEach(r => {
      const p = r.path[depth];
      if (!map.has(p.key)) map.set(p.key, Object.assign({}, p, { depth, path: r.path.slice(0, depth + 1), rows: [] }));
      map.get(p.key).rows.push(r);
    });
    const sum = (lines, f) => lines.reduce((a, r) => a + (r[f] || 0), 0);
    return [...map.values()].map(g => {
      if (depth + 1 < g.rows[0].path.length) g.children = bdGroups(g.rows, depth + 1);
      else g.lines = g.rows.slice().sort((x, y) => y.net - x.net);
      g.subtotal = {};
      BD_SUM_FIELDS.forEach(f => { g.subtotal[f] = sum(g.rows, f); });
      delete g.rows;
      return g;
    }).sort((x, y) => y.subtotal.net - x.subtotal.net);
  }

  // Parcours de l'arbre dans l'ordre d'affichage (ecran et exports).
  function bdWalk(groups, visit) {
    groups.forEach((g, i) => {
      visit.open(g, i);
      if (g.children) bdWalk(g.children, visit);
      else g.lines.forEach(r => visit.line(r, g));
      visit.close(g);
    });
  }

  // Lignes d'un bloc : entete, contenu, sous-total (sans lignes vides).
  const bdBlockSize = g => 2 + (g.children ? g.children.reduce((a, c) => a + bdBlockSize(c), 0) : g.lines.length);

  // Selection d'un groupe pour la liste de ses transactions : profil par
  // ses wsm/wst, puis commercant (by/key) et TPE (sub/subkey, ou by/key
  // s'il est le premier niveau hors profil).
  function bdPathDrill(path) {
    const d = { by: 'contract' };
    path.forEach(p => {
      if (p.level === 'workspace') d.ws = p.ws;
      else if (d.by === 'contract') { d.by = p.level; d.key = p.key; }
      else { d.sub = p.level; d.subkey = p.key; }
    });
    return d;
  }

  // Lignes (chemin, contrat) des niveaux hors profil, sur le perimetre ou,
  // avec wsParams, sur un profil (ses wsm/wst a la place de l'espace actif).
  async function bdFetchRows(levels, qs, wsParams) {
    const opts = wsParams ? { noWorkspace: true } : undefined;
    const extra = wsParams ? '&' + wsParams : '';
    if (!levels.length) {
      const data = await api(`/api/stats/breakdown?by=contract&${qs}${extra}`, opts);
      return { rows: data.rows.map(r => Object.assign({}, r, { contract: r.key, path: [] })), totals: data.totals };
    }
    const sub = levels[1] ? '&sub=' + levels[1] : '';
    const data = await api(`/api/stats/breakdown?by=${levels[0]}${sub}&split=contract&${qs}${extra}`, opts);
    return {
      rows: data.rows.map(r => Object.assign({}, r, { path: [{ level: levels[0], key: r.key, label: r.label, detail: r.detail }]
        .concat(levels[1] ? [{ level: levels[1], key: r.sub_key, label: r.sub_label, detail: r.sub_detail }] : []) })),
      totals: data.totals
    };
  }

  async function renderBreakdown() {
    const levels = bdLevels.slice();
    const byWs = levels[0] === 'workspace';
    const title = bdTitleOf(levels);
    document.getElementById('bdTitle').textContent = title + (bdFavorite ? ' — favori' : '');
    const note = document.getElementById('bdNote');
    const body = document.getElementById('bdBody');
    const foot = document.getElementById('bdFoot');
    const info = document.getElementById('bdInfo');
    const period = bdPeriod();
    const stop = (t, text) => {
      body.innerHTML = bdEmpty(t, text);
      foot.innerHTML = '';
      info.textContent = '';
      bdLast = null;
    };
    if (!period) return stop('Période incomplète', 'Choisissez les deux dates de la période.');
    const [from, to] = period;
    if (from.padEnd(12, '0') > to.padEnd(12, '9')) return stop('Période incohérente', 'La date de début est après la date de fin.');
    const qs = `from=${from}&to=${to}`;
    if (!bdMergesLoaded) {
      // Sans fusions lisibles, la ventilation reste utilisable telle quelle.
      try { await loadMerges(); } catch (e) { bdMergesLoaded = true; }
    }
    // Regles du favori de l'utilisateur ; illisibles, celles par defaut.
    if (!favMergesLoaded) {
      try { await loadFavMerges(); } catch (e) { favMergesLoaded = true; }
    }
    let groups = null, flat = null, totals, totalLabel = 'Total';
    note.hidden = true;

    if (byWs) {
      // Total de reference : tout le perimetre, sans l'espace actif. Les
      // profils peuvent se recouper : on ne les additionne pas.
      const all = await api('/api/stats/breakdown?by=contract&' + qs, { noWorkspace: true });
      totals = all.totals;
      totalLabel = 'Tout le périmètre';
      const results = await Promise.all(workspaces.map(ws => {
        const p = new URLSearchParams({ wsm: ws.merchants.join(','), wst: ws.terminals.join(',') });
        const head = { level: 'workspace', key: ws.id, label: ws.name, detail: wsSummary(ws), ws };
        return bdFetchRows(levels.slice(1), qs, p.toString())
          .then(r => r.rows.map(row => Object.assign(row, { path: [head].concat(row.path) })));
      }));
      const rows = results.flat();
      // Cle de regroupement des fusions : tout le chemin.
      rows.forEach(r => { r.key = r.path.map(p => p.key).join('\u0001'); });
      groups = bdGroups(applyMerges(rows, true));
      note.textContent = 'Un TPE peut appartenir à plusieurs profils : les sous-totaux ne s\'additionnent pas. ' +
        'La part est calculée sur le net de tout le périmètre.';
      note.hidden = false;
    } else if (!levels.length) {
      const data = await bdFetchRows([], qs);
      flat = applyMerges(data.rows, false);
      totals = data.totals;
    } else {
      const data = await bdFetchRows(levels, qs);
      data.rows.forEach(r => { r.key = r.path.map(p => p.key).join('\u0001'); });
      groups = bdGroups(applyMerges(data.rows, true));
      totals = data.totals;
    }
    if (!byWs && activeWorkspace) {
      totalLabel = 'Total de l\'espace';
      note.textContent = 'Limité à l\'espace de travail « ' + activeWorkspace.name + ' ».';
      note.hidden = false;
    }

    const base = totals.net > 0 ? totals.net : 0;
    const shareCell = net => {
      const pct = base > 0 ? Math.max(0, net) / base * 100 : 0;
      return `<td><div class="bd-share"><div class="bd-bar"><span style="width:${pct.toFixed(1)}%"></span></div>
        <span class="bd-pct">${pct.toFixed(1).replace('.', ',')} %</span></div></td>`;
    };
    const figures = r => `
      <td class="amount">${r.count}</td>
      <td class="amount">${r.accepted || 0}</td>
      <td class="amount${r.refused ? ' bd-refused' : ''}">${r.refused || 0}</td>
      <td class="amount">${formatAmount(r.debit)}</td>
      <td class="amount">${r.refund ? formatAmount(r.refund) : '-'}</td>
      <td class="amount">${formatAmount(r.net)}</td>
      <td class="amount">${r.tips ? formatAmount(r.tips) : '-'}</td>`;

    // Une ligne ouvre ses transactions : types de la ligne (tous ceux d'une
    // fusion), dans son groupe (profil, commercant, TPE, cumules) ;
    // sous-total et total sans filtre de type. Un profil passe par ses
    // wsm/wst a la place de l'espace actif, comme la ventilation elle-meme.
    bdDrills = [];
    const allLines = [];
    if (groups) bdWalk(groups, { open() {}, close() {}, line(r) { allLines.push(r); } });
    const anyMerged = (flat || allLines).some(r => r.merged);
    const typesOf = r => r.merged ? r.merged.slice() : [r.contract == null ? '' : String(r.contract)];
    const pathTitle = g => g.path.map(p => p.label || '—').join(' · ');
    // Vue au moment du clic, reprise dans l'entete des exports.
    const view = title + (bdFavorite ? ' (favori)' : '') +
      (!byWs && activeWorkspace ? ' · espace « ' + activeWorkspace.name + ' »' : '') +
      (anyMerged ? ' · fusions appliquées' : '');
    const drillAttr = d => {
      bdDrills.push(Object.assign({ from, to, view }, d));
      return ` data-bd-drill="${bdDrills.length - 1}" tabindex="0" title="Voir les transactions"`;
    };

    const nContracts = new Set((flat || allLines).map(l => l.contract)).size;
    const unit = groups && BD_LEVELS[levels[0]].unit[groups.length > 1 ? 1 : 0];
    info.textContent = `${formatBound(from, false)} – ${formatBound(to, true)} · ${nContracts} contrat${nContracts !== 1 ? 's' : ''}` +
      (groups ? ` · ${groups.length} ${unit}` : '') +
      (anyMerged ? ' · fusions appliquées' : '');

    if ((flat && !flat.length) || (groups && !groups.length)) {
      body.innerHTML = byWs && !workspaces.length
        ? bdEmpty('Aucun profil', 'Créez-en un avec la roue dentée « Espace de travail ».')
        : bdEmpty('Aucune transaction', 'Rien sur cette période.');
    } else if (flat) {
      // Vue a plat : le nombre de TPE sous le type de paiement.
      body.innerHTML = flat.map(r => `<tr class="bd-flat${toneClass(r)}"${drillAttr({ title: rowLabel(r), by: 'contract', contracts: typesOf(r) })}>
        <td class="bd-label">${esc(rowLabel(r))}${r.merged ? `<span class="bd-merge">Fusion : ${esc(mergedList(r))}</span>` : ''}<span class="bd-id">${esc(r.detail || '')}</span></td>
        ${figures(r)}${shareCell(r.net)}</tr>`).join('');
    } else {
      const html = [];
      bdWalk(groups, {
        open(g, i) {
          // En TPE, le libelle serveur porte deja "numero de serie (NLPA)".
          const sub = g.detail || '';
          const name = `${esc(g.label || '—')}${sub ? ` <span class="bd-group-sub">${esc(sub)}</span>` : ''}`;
          if (g.depth === 0) {
            // Ligne vide entre deux groupes de premier niveau : les sections
            // se lisent d'un coup d'oeil, a l'ecran comme imprimees.
            if (i) html.push('<tr class="bd-spacer" aria-hidden="true"><td colspan="9"></td></tr>');
            html.push(`<tr class="bd-group"><td colspan="9">${name}</td></tr>`);
          } else {
            html.push(`<tr class="bd-subgroup bd-d${g.depth}"><td colspan="9"><span class="bd-sublevel">${esc(BD_LEVELS[g.level].group)}</span> ${name}</td></tr>`);
          }
        },
        line(r, g) {
          html.push(`<tr class="bd-line bd-d${g.depth}${toneClass(r)}"${drillAttr(Object.assign(bdPathDrill(g.path),
            { title: pathTitle(g) + ' · ' + rowLabel(r), contracts: typesOf(r) }))}>
            <td class="bd-contract">${esc(rowLabel(r))}${r.merged ? `<span class="bd-merge">Fusion : ${esc(mergedList(r))}</span>` : ''}</td>${figures(r)}${shareCell(r.net)}</tr>`);
        },
        close(g) {
          html.push(`<tr class="bd-subtotal bd-d${g.depth}"${drillAttr(Object.assign(bdPathDrill(g.path), { title: 'Sous-total ' + pathTitle(g) }))}><td>Sous-total ${esc(g.label || '')}</td>${figures(g.subtotal)}${shareCell(g.subtotal.net)}</tr>`);
        }
      });
      body.innerHTML = html.join('');
    }
    // Total : tout ce qui est compte ; par profil, tout le perimetre.
    foot.innerHTML = `<tr${drillAttr({ title: totalLabel, by: 'contract', all: byWs })}><td>${esc(totalLabel)}</td>${figures(totals)}<td></td></tr>`;
    bdLast = { levels, from, to, flat, groups, totals, totalLabel, view, title };
  }

  // --- Transactions d'une ligne de ventilation ---
  // Clic sur une ligne : ses transactions dans la fenetre modale, puis le
  // detail d'une transaction (ticket compris) avec un retour a la liste.
  const BD_TX_LIMIT_NOTE = n => `les ${n} plus récentes sont listées`;
  let bdDrillLast = null; // derniere liste ouverte, pour le retour
  let detailBack = null;  // retour propose par le prochain detail ouvert

  function openBreakdownDrill(index) {
    const d = bdDrills[Number(index)];
    if (!d) return Promise.resolve();
    return guard('Chargement des transactions', () => renderBreakdownDrill(d));
  }

  // Meme selection pour la liste et pour les exports ; seul le plafond
  // change (500 a l'ecran, 10 000 pour un export complet).
  function fetchDrill(d, limit) {
    const p = new URLSearchParams({ by: d.by, from: d.from, to: d.to });
    if (d.key !== undefined && d.key !== null) p.set('key', d.key);
    if (d.sub) { p.set('sub', d.sub); p.set('subkey', d.subkey); }
    if (d.contracts) p.set('contracts', JSON.stringify(d.contracts));
    if (limit) p.set('limit', String(limit));
    let opts;
    if (d.ws) {
      p.set('wsm', d.ws.merchants.join(','));
      p.set('wst', d.ws.terminals.join(','));
      opts = { noWorkspace: true };
    } else if (d.all) {
      opts = { noWorkspace: true };
    }
    return api('/api/stats/breakdown/transactions?' + p, opts);
  }

  async function renderBreakdownDrill(d) {
    const data = await fetchDrill(d);
    bdDrillLast = d;
    const txs = (data && data.transactions) || [];
    const t = (data && data.totals) || { count: 0, net: 0 };
    document.getElementById('modalTitle').textContent = d.title || 'Transactions';
    const tpe = tx => (tx.serial_number || '-') + (tx.nlpa ? ' (' + tx.nlpa + ')' : '');
    let html = `<p class="bd-drill-info">${esc(formatBound(d.from, false))} – ${esc(formatBound(d.to, true))} · ` +
      `${t.count} transaction${t.count !== 1 ? 's' : ''} · net ${esc(formatAmount(t.net))}` +
      (t.count > txs.length ? ` · ${esc(BD_TX_LIMIT_NOTE(txs.length))}` : '') + '</p>';
    if (txs.length) {
      html += `<div class="bd-drill-actions">
        <button type="button" class="btn btn-small" data-drill-export="csv" title="Toutes les transactions de la liste, au format Excel">&darr; Export CSV</button>
        <button type="button" class="btn btn-small" data-drill-export="pdf" title="Toutes les transactions de la liste, en PDF">&darr; Export PDF</button>
      </div>`;
    }
    if (!txs.length) {
      html += '<p class="bd-drill-empty">Aucune transaction.</p>';
    } else {
      html += '<p class="panel-hint">Cliquez une transaction pour ouvrir son détail et son ticket.</p>';
      html += `<div class="table-scroll"><table class="session-tx-table bd-drill-table">
        <thead><tr>
          <th>Date</th><th>TPE</th><th>Commerçant</th><th>Contrat</th><th>Carte</th>
          <th>Type</th><th>Statut</th><th class="amount">Montant</th><th class="amount">Pourboire</th><th>N° auto</th>
        </tr></thead><tbody>` +
        txs.map(tx => `<tr class="session-tx-row bd-tx-row${tx.transaction_status === 'REFUSED' ? ' refused' : ''}"
            data-tx-uuid="${esc(tx.uuid)}" title="Voir le détail de cette transaction">
          <td>${formatDate(tx.date_time)}</td>
          <td class="cell-mono">${esc(tpe(tx))}</td>
          <td>${esc(tx.merchant || tx.id_merchant || '-')}</td>
          <td>${esc(contractLabel(tx.payment_type))}</td>
          <td class="cell-mono">${esc(tx.mean_of_payment || '-')}</td>
          <td>${esc(tx.transaction_type || '-')}</td>
          <td>${statusBadge(tx.transaction_status)}</td>
          <td class="amount">${formatAmount(tx.amount)}</td>
          <td class="amount">${tx.tips_amount > 0 ? formatAmount(tx.tips_amount) : '-'}</td>
          <td class="cell-mono">${esc(tx.authorisation_number || '-')}</td>
        </tr>`).join('') +
        '</tbody></table></div>';
    }
    const modalBody = document.getElementById('modalBody');
    modalBody.innerHTML = html;
    // Pas d'onclick en ligne (CSP) : liaison apres rendu.
    modalBody.querySelectorAll('[data-drill-export]').forEach(btn => btn.addEventListener('click', () =>
      guard('Export des transactions', () => exportDrill(d, btn.dataset.drillExport))));
    // Dix colonnes : fenetre elargie le temps de la liste.
    document.querySelector('#modalOverlay .modal').classList.add('modal-wide');
    document.getElementById('modalOverlay').classList.add('active');
  }

  // --- Exports de la liste (CSV, PDF) ---
  // Toute la selection (jusqu'a 10 000 transactions), relue au moment du
  // clic, avec en tete la vue d'ou elle vient : ligne cliquee, periode,
  // mode de ventilation, favori, espace de travail, fusions.
  const BD_EXPORT_MAX = 10000;

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Nom de fichier : lettres, chiffres et tirets.
  const fileSlug = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'liste';

  function drillColumns() {
    const euros = c => ((c || 0) / 100).toFixed(2).replace('.', ',');
    return [
      { label: 'Date', w: 82, get: tx => formatDate(tx.date_time) },
      { label: 'TPE', w: 62, get: tx => tx.serial_number || '' },
      { label: 'NLPA', w: 30, get: tx => tx.nlpa || '' },
      { label: 'Commerçant', w: 84, get: tx => tx.merchant || '' },
      { label: 'ID commerçant', w: 0, get: tx => tx.id_merchant || '' },
      { label: 'Contrat', w: 118, get: tx => contractLabel(tx.payment_type) },
      { label: 'Carte', w: 70, get: tx => tx.mean_of_payment || '' },
      { label: 'Type', w: 62, get: tx => tx.transaction_type || '' },
      { label: 'Statut', w: 50, get: tx => tx.transaction_status === 'ACCEPTED' ? 'Acceptée'
        : tx.transaction_status === 'REFUSED' ? 'Refusée' : (tx.transaction_status || '') },
      { label: 'Montant', w: 56, num: true, get: tx => euros(tx.amount) },
      { label: 'Pourboire', w: 48, num: true, get: tx => tx.tips_amount > 0 ? euros(tx.tips_amount) : '' },
      { label: 'Net', w: 56, num: true, get: tx => euros(tx.net) },
      { label: 'N° auto', w: 46, get: tx => tx.authorisation_number || '' },
      { label: 'UUID', w: 0, get: tx => tx.uuid || '' }
    ];
  }

  async function exportDrill(d, format) {
    const data = await fetchDrill(d, BD_EXPORT_MAX);
    const txs = (data && data.transactions) || [];
    const t = (data && data.totals) || { count: 0, net: 0 };
    const cols = drillColumns();
    const period = formatBound(d.from, false) + ' – ' + formatBound(d.to, true);
    const summary = `${t.count} transaction${t.count !== 1 ? 's' : ''} · net ${formatAmount(t.net)}` +
      (t.count > txs.length ? ` · ${txs.length} plus récentes exportées` : '');
    const base = `transactions-${fileSlug(d.title)}-${d.from}-${d.to}`;
    if (format === 'csv') {
      // Excel (France) : ";", virgule decimale, BOM UTF-8. Une cellule de
      // donnee commencant par = + - @ serait lue comme une formule : on la
      // neutralise par une apostrophe (montants exclus, ils sont calcules).
      const cell = (v, num) => {
        let s = String(v == null ? '' : v);
        if (!num && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const netCol = cols.findIndex(c => c.label === 'Net');
      const totalRow = cols.map((c, i) => i === 0 ? 'Total (' + t.count + ')'
        : i === netCol ? ((t.net || 0) / 100).toFixed(2).replace('.', ',') : '');
      const lines = [
        [d.title], [d.view], ['Période', period], [summary], [],
        cols.map(c => c.label),
        ...txs.map(tx => cols.map(c => c.get(tx))),
        totalRow
      ].map((l, li) => l.map(v => cell(v, li > 5 && /^-?\d+,\d{2}$/.test(String(v)))));
      const csv = '\ufeff' + lines.map(l => l.join(';')).join('\r\n') + '\r\n';
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), base + '.csv');
      return;
    }
    const pdfCols = cols.filter(c => c.w > 0);
    const pdf = buildPdf({
      title: d.title || 'Transactions',
      lines: [d.view, 'Période : ' + period, summary],
      columns: pdfCols.map(c => ({ label: c.label, width: c.w, right: !!c.num })),
      rows: txs.map(tx => pdfCols.map(c => c.get(tx))),
      total: `Total : ${t.count} transaction${t.count !== 1 ? 's' : ''} · net ${formatAmount(t.net)}`,
      footer: 'Nepting TPE · édité le ' + new Date().toLocaleString('fr-FR')
    });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), base + '.pdf');
  }

  // --- PDF sans dependance (CSP stricte, aucune bibliotheque) ---
  // A4 paysage, polices standard Helvetica (aucune police embarquee),
  // encodage WinAnsi : accents francais et "€" compris, tout autre
  // caractere devient "?". Largeurs Helvetica approchees (chiffres et
  // ponctuation exacts) pour aligner les montants a droite et couper les
  // textes trop longs.
  // Porte en PHP pour les pieces jointes du rapport quotidien
  // (ReportBuilder::pdf() et ::csv() de l'app Nextcloud) : garder alignes.
  const WIN_ANSI_EXTRA = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93,
    '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, 'œ': 0x9C, 'Œ': 0x8C, 'Ÿ': 0x9F, '\u202f': 0x20, '\u00a0': 0x20 };
  function pdfEncode(s) {
    let out = '';
    for (const ch of String(s == null ? '' : s)) {
      const code = ch.codePointAt(0);
      if (WIN_ANSI_EXTRA[ch] !== undefined) out += String.fromCharCode(WIN_ANSI_EXTRA[ch]);
      else if ((code >= 0x20 && code < 0x7F) || (code >= 0xA0 && code <= 0xFF)) out += ch;
      else out += '?';
    }
    return out.replace(/[\\()]/g, m => '\\' + m);
  }
  const HELV_W = { ' ': 278, '\u202f': 278, '\u00a0': 278, ',': 278, '.': 278, '-': 333, '/': 278, ':': 278, '(': 333, ')': 333, '€': 556,
    '#': 556, '°': 400, 'i': 222, 'l': 222, 'j': 222, 't': 278, 'f': 278, 'r': 333, 'I': 278, 'm': 833,
    'w': 722, 'M': 833, 'W': 944 };
  function textWidth(s, size, bold) {
    let w = 0;
    for (const ch of String(s)) {
      w += HELV_W[ch] !== undefined ? HELV_W[ch] : (/[0-9]/.test(ch) ? 556 : (/[A-Z]/.test(ch) ? 667 : 556));
    }
    return w * size / 1000 * (bold ? 1.05 : 1);
  }
  function fitText(s, width, size, bold) {
    s = String(s == null ? '' : s);
    if (textWidth(s, size, bold) <= width) return s;
    while (s.length > 1 && textWidth(s + '…', size, bold) > width) s = s.slice(0, -1);
    return s + '…';
  }

  const PDF_TINTS = { amex: '0.86 0.92 1', cb: '0.87 0.96 0.87' };
  function buildPdf({ title, lines, columns, rows, total, footer, emptyText }) {
    const W = 842, H = 595, M = 36, SIZE = 8, ROW = 13;
    const gap = 6;
    const tableWidth = columns.reduce((a, c) => a + c.width, 0) + gap * (columns.length - 1);
    const scale = Math.min(1, (W - 2 * M) / tableWidth);
    const xs = [];
    let x = M;
    columns.forEach(c => { xs.push(x); x += c.width * scale + gap * scale; });
    const pages = [];
    let ops = [];
    let y = 0;
    const txt = (font, size, tx, ty, s) =>
      ops.push(`BT /${font} ${size} Tf ${tx.toFixed(2)} ${ty.toFixed(2)} Td (${pdfEncode(s)}) Tj ET`);
    const cellText = (c, i, ty, s, bold) => {
      const cw = c.width * scale;
      const v = fitText(s, cw, SIZE, bold);
      const tx = c.right ? xs[i] + cw - textWidth(v, SIZE, bold) : xs[i];
      txt(bold ? 'F2' : 'F1', SIZE, tx, ty, v);
    };
    const header = () => {
      ops.push('0.95 g', `${M} ${(y - 4).toFixed(2)} ${(W - 2 * M).toFixed(2)} ${ROW} re f`, '0 g');
      columns.forEach((c, i) => cellText(c, i, y, c.label, true));
      y -= ROW;
    };
    const newPage = (first) => {
      if (ops.length) pages.push(ops);
      ops = [];
      y = H - M;
      if (first) {
        txt('F2', 13, M, y - 4, title);
        y -= 22;
        lines.filter(Boolean).forEach(l => { txt('F1', 9, M, y, l); y -= 13; });
        y -= 6;
      }
      header();
    };
    newPage(true);
    if (!rows.length) { txt('F1', SIZE, M, y, emptyText || 'Aucune transaction.'); }
    // Ligne : tableau de cellules, ou { cells, bold, fill } pour les
    // entetes de groupe, sous-totaux et total de la ventilation.
    // Un bloc (row.keep lignes a partir de l'entete de groupe : entete,
    // contrats, sous-total) ne se coupe pas : s'il ne tient plus en bas de
    // page, il passe en entier a la page suivante. Avant, un commercant
    // pouvait commencer en bas d'une page et finir sur la suivante. Un bloc
    // plus haut qu'une page entiere s'ecoule normalement.
    const LIMIT = M + 24;
    const PAGE_TOP = H - M - ROW;
    const fits = (top, k) => top - (k - 1) * ROW >= LIMIT;
    rows.forEach((row, idx) => {
      const o = Array.isArray(row) ? null : row;
      if (o && o.spacer) {
        const next = rows[idx + 1];
        const k = (next && next.keep) || 1;
        // Ligne vide : sautee si le bloc suivant change de page (pas de
        // blanc en haut de page).
        if (!fits(y - ROW, k) && fits(PAGE_TOP, k)) newPage(false);
        else y -= ROW;
        return;
      }
      if (o && o.keep && y < PAGE_TOP && !fits(y, o.keep) && fits(PAGE_TOP, o.keep)) newPage(false);
      if (y < LIMIT) newPage(false);
      const atTop = y >= PAGE_TOP;
      const r = Array.isArray(row) ? row : row.cells;
      const bold = !Array.isArray(row) && !!row.bold;
      if (!Array.isArray(row) && row.fill) {
        ops.push('0.95 g', `${M} ${(y - 4).toFixed(2)} ${(W - 2 * M).toFixed(2)} ${ROW} re f`, '0 g');
      }
      // Teinte des fusions (Amex bleu, CB / Visa / Mastercard vert), comme
      // a l'ecran : fond clair, lisible aussi en impression noir et blanc.
      const tint = !Array.isArray(row) && PDF_TINTS[row.tint];
      if (tint) ops.push(tint + ' rg', `${M} ${(y - 4).toFixed(2)} ${(W - 2 * M).toFixed(2)} ${ROW} re f`, '0 g');
      // Trait epais au-dessus d'un groupe (commercant, TPE, profil) et du
      // total : les sections se distinguent aussi sur papier.
      if (!Array.isArray(row) && row.rule && !atTop) {
        ops.push('0.2 G 1.6 w', `${M} ${(y + ROW - 4).toFixed(2)} m ${W - M} ${(y + ROW - 4).toFixed(2)} l S`, '0 G');
      }
      if (!Array.isArray(row) && row.span) {
        txt(bold ? 'F2' : 'F1', SIZE, M, y, fitText(row.span, W - 2 * M, SIZE, bold));
      } else {
        columns.forEach((c, i) => cellText(c, i, y, r[i], bold));
      }
      ops.push('0.85 G 0.4 w', `${M} ${(y - 4).toFixed(2)} m ${W - M} ${(y - 4).toFixed(2)} l S`, '0 G');
      y -= ROW;
    });
    if (total && rows.length) {
      if (y < M + 24) newPage(false);
      txt('F2', 9, M, y - 4, total);
    }
    pages.push(ops);

    // Objets : 1 catalogue, 2 pages, 3-4 polices, puis page + contenu.
    const objs = [];
    const kids = [];
    pages.forEach((p, i) => {
      const n = pages.length;
      const foot = `BT /F1 7 Tf ${M} 20 Td (${pdfEncode(footer + ' · page ' + (i + 1) + '/' + n)}) Tj ET`;
      const content = p.concat(foot).join('\n');
      const pageId = 5 + i * 2;
      kids.push(pageId + ' 0 R');
      objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
      objs[pageId + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
    });
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets = [];
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = out.length;
      out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const xref = out.length;
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` +
      offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // Chaque caractere est deja un octet (WinAnsi) : copie directe.
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
    return bytes;
  }

  // CSV pour Excel (France) : separateur ";", virgule decimale, BOM UTF-8.
  // Memes lignes que l'ecran : contrats, sous-totaux, total.
  function exportBreakdown() {
    if (!bdLast) return;
    const cell = v => {
      const t = String(v == null ? '' : v);
      return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const euros = c => ((c || 0) / 100).toFixed(2).replace('.', ',');
    const nums = r => [r.count, r.accepted || 0, r.refused || 0, euros(r.debit), euros(r.refund), euros(r.net), euros(r.tips)];
    const label = r => rowLabel(r) + (r.merged ? ' (' + mergedList(r) + ')' : '');
    const numHead = ['Transactions', 'Acceptees', 'Refusees', 'Encaissements', 'Remboursements', 'Net', 'Pourboires'];
    let lines;
    if (bdLast.flat) {
      lines = [['Contrat', 'TPE', ...numHead],
        ...bdLast.flat.map(r => [label(r), r.detail, ...nums(r)]),
        [bdLast.totalLabel, '', ...nums(bdLast.totals)]];
    } else {
      // Deux colonnes par niveau (nom, identifiant), dans l'ordre profil >
      // commercant > TPE ; un sous-total laisse vides les niveaux du dessous.
      const lv = bdLast.levels;
      const pathCells = path => lv.flatMap((l, i) => {
        const p = path[i];
        if (!p) return ['', ''];
        return [p.label, l === 'workspace' ? '' : p.key];
      });
      lines = [[...lv.flatMap(l => [BD_LEVELS[l].group, lv.length > 1 ? 'Identifiant ' + BD_LEVELS[l].name : 'Identifiant']), 'Contrat', ...numHead]];
      bdWalk(bdLast.groups, {
        open() {},
        line(r, g) { lines.push([...pathCells(g.path), label(r), ...nums(r)]); },
        close(g) { lines.push([...pathCells(g.path), 'Sous-total', ...nums(g.subtotal)]); }
      });
      lines.push([bdLast.totalLabel, ...pathCells([]).slice(1), '', ...nums(bdLast.totals)]);
    }
    const csv = '\ufeff' + lines.map(l => l.map(cell).join(';')).join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ventilation-contrats-${bdSlugOf(bdLast.levels)}${bdLast.from}-${bdLast.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // PDF de la ventilation affichee : memes lignes que l'ecran (groupes,
  // fusions, sous-totaux, total), vue en entete comme pour les transactions.
  function exportBreakdownPdf() {
    if (!bdLast) return;
    const nums = r => [String(r.count), String(r.accepted || 0), String(r.refused || 0), formatAmount(r.debit),
      r.refund ? formatAmount(r.refund) : '-', formatAmount(r.net), r.tips ? formatAmount(r.tips) : '-'];
    const label = r => rowLabel(r) + (r.merged ? ' (' + mergedList(r) + ')' : '');
    const numCols = ['Trans.', 'Acceptées', 'Refusées', 'Encaissements', 'Rembours.', 'Net', 'Pourboires']
      .map(l => ({ label: l, width: l === 'Trans.' ? 40 : (l.length > 9 ? 66 : 54), right: true }));
    let columns, rows;
    if (bdLast.flat) {
      columns = [{ label: 'Contrat', width: 230 }, { label: 'Détail', width: 110 }, ...numCols];
      rows = bdLast.flat.map(r => ({ cells: [label(r), r.detail || '', ...nums(r)], tint: rowTone(r) }));
    } else {
      columns = [{ label: 'Contrat', width: 340 }, ...numCols];
      rows = [];
      // Sous-groupes decales de trois espaces par niveau ; chaque bloc
      // (keep) reste entier sur sa page s'il y tient, sinon ses sous-blocs.
      const pad = g => '      '.repeat(g.depth);
      bdWalk(bdLast.groups, {
        open(g, i) {
          if (g.depth === 0 && i) rows.push({ spacer: true });
          const ident = g.level === 'workspace' || !g.key || g.key === g.label ? '' : '  ·  ' + g.key;
          rows.push({ span: pad(g) + (g.depth ? BD_LEVELS[g.level].group + ' ' : '') + (g.label || '—') + ident +
            (g.detail && g.detail !== g.key ? '  ·  ' + g.detail : ''), bold: true,
            rule: g.depth === 0 && rows.length > 0, keep: bdBlockSize(g) });
        },
        line(r, g) { rows.push({ cells: [pad(g) + '   ' + label(r), ...nums(r)], tint: rowTone(r) }); },
        close(g) {
          rows.push({ cells: [pad(g) + 'Sous-total' + (g.depth ? ' ' + (g.label || '') : ''), ...nums(g.subtotal)], bold: true, fill: true });
        }
      });
    }
    const totalRow = bdLast.flat ? [bdLast.totalLabel, '', ...nums(bdLast.totals)] : [bdLast.totalLabel, ...nums(bdLast.totals)];
    if (rows.length) rows.push({ cells: totalRow, bold: true, fill: true, rule: !bdLast.flat });
    const t = bdLast.totals;
    const pdf = buildPdf({
      title: 'Ventilation',
      lines: [bdLast.view || bdLast.title, 'Période : ' + formatBound(bdLast.from, false) + ' – ' + formatBound(bdLast.to, true),
        `${t.count} transaction${t.count !== 1 ? 's' : ''} · net ${formatAmount(t.net)}`],
      columns,
      rows,
      emptyText: 'Aucune transaction sur la période.',
      footer: 'Nepting TPE · édité le ' + new Date().toLocaleString('fr-FR')
    });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }),
      `ventilation-contrats-${bdSlugOf(bdLast.levels)}${bdLast.from}-${bdLast.to}.pdf`);
  }

  function initBreakdown() {
    const seg = document.getElementById('bdBy');
    // Sans espaces de travail (hote sans stockage), pas de ventilation par profil.
    if (!WS_URL) seg.querySelector('[data-by="workspace"]').hidden = true;
    // Fusions : masquees si l'hote n'a pas de stockage ; l'interrupteur est
    // memorise par navigateur (confort, sans consequence sur les donnees).
    const mergeOn = document.getElementById('bdMergeOn');
    // Reglage du favori : masque sans stockage (regles par defaut seules).
    if (!FAV_MERGES_URL) document.querySelector('#section-breakdown [data-action="manageFavorite"]').hidden = true;
    if (!MERGES_URL) {
      document.querySelectorAll('#section-breakdown .bd-merge-ctl').forEach(el => { el.hidden = true; });
    } else {
      try { mergeOn.checked = localStorage.getItem(MERGES_OFF_PREF) !== '1'; } catch (e) { /* stockage bloque */ }
      mergeOn.addEventListener('change', () => {
        try { localStorage.setItem(MERGES_OFF_PREF, mergeOn.checked ? '0' : '1'); } catch (e) { /* idem */ }
        loadBreakdown();
      });
    }
    // "Tous les contrats" vide la selection ; les autres boutons se
    // cochent et se decochent, l'ordre d'imbrication restant BD_ORDER.
    const selectLevels = (levels) => {
      bdLevels = BD_ORDER.filter(l => levels.includes(l));
      seg.querySelectorAll('.seg-btn').forEach(b => {
        const on = b.dataset.by === 'contract' ? !bdLevels.length : bdLevels.includes(b.dataset.by);
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    seg.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      setFavorite(false);
      const by = btn.dataset.by;
      selectLevels(by === 'contract' ? []
        : bdLevels.includes(by) ? bdLevels.filter(l => l !== by) : bdLevels.concat(by));
      loadBreakdown();
    });
    const period = document.getElementById('bdPeriod');
    const favBtn = document.getElementById('bdFavorite');
    // Le favori est un raccourci : toucher au regroupement ou a la periode
    // en sort (on ne laisse pas croire qu'il est encore applique).
    function setFavorite(on) {
      bdFavorite = on;
      favBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      favBtn.classList.toggle('active', on);
    }
    favBtn.addEventListener('click', () => {
      if (bdFavorite) {
        setFavorite(false);
      } else {
        setFavorite(true);
        // Les fusions font partie du favori : la case est cochee pour la
        // session, sans changer la preference memorisee.
        document.getElementById('bdMergeOn').checked = true;
        selectLevels(BD_FAVORITE.levels);
        period.value = BD_FAVORITE.period;
        document.querySelectorAll('#section-breakdown .bd-custom').forEach(f => { f.hidden = true; });
      }
      loadBreakdown();
    });
    period.addEventListener('change', () => {
      setFavorite(false);
      const custom = period.value === 'custom';
      document.querySelectorAll('#section-breakdown .bd-custom').forEach(f => { f.hidden = !custom; });
      if (custom && !document.getElementById('bdFrom').value) {
        const [from, to] = [new Date(), new Date()];
        from.setDate(1);
        const iso = d => ymd(d).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
        document.getElementById('bdFrom').value = iso(from);
        document.getElementById('bdTo').value = iso(to);
      }
      loadBreakdown();
    });
    ['bdBody', 'bdFoot'].forEach(id => {
      const el = document.getElementById(id);
      el.addEventListener('click', (e) => {
        const row = e.target.closest('[data-bd-drill]');
        if (row) openBreakdownDrill(row.dataset.bdDrill);
      });
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const row = e.target.closest('[data-bd-drill]');
        if (!row) return;
        e.preventDefault();
        openBreakdownDrill(row.dataset.bdDrill);
      });
    });
    ['bdFrom', 'bdTo'].forEach(id => document.getElementById(id).addEventListener('change', () => {
      setFavorite(false);
      loadBreakdown();
    }));
  }

  // --- Sparklines ---

  // Courbe de tendance sur 12 points, tracee en SVG (aucune bibliotheque, et
  // compatible avec une CSP stricte puisqu'il n'y a pas de script en ligne).
  // La ligne porte la teinte de mise en retrait, le point courant l'accent.
  // La courbe touche desormais les bords bas et lateraux de la tuile : l'aire
  // est ancree sur y = H et le trace part de x = 0. La teinte est passee par
  // la variable --spark, pour que chaque tuile porte la couleur de sa serie.
  function sparklineSvg(values, colorVar) {
    if (!values || values.length < 2) return '';
    // Largeur du viewBox proche de la largeur reelle rendue : l'etirement
    // horizontal reste voisin de 1, donc le point de fin ne s'ovalise pas.
    const W = 240, H = 44, PAD = 3;
    const max = Math.max(...values);
    const min = Math.min(...values);
    const span = max - min || 1;
    const stepX = W / (values.length - 1);

    const points = values.map((v, i) => {
      const x = i * stepX;
      const y = PAD + (H - PAD * 2) * (1 - (v - min) / span);
      return [x, y];
    });

    const line = points.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const area = `0,${H} ${line} ${W},${H}`;
    const last = points[points.length - 1];
    const tint = colorVar ? ` style="--spark:var(${colorVar})"` : '';

    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"${tint}>
      <polygon class="spark-area" points="${area}"></polygon>
      <polyline class="spark-line" vector-effect="non-scaling-stroke" points="${line}"></polyline>
      <circle class="spark-dot" vector-effect="non-scaling-stroke"
              cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.2"></circle>
    </svg>`;
  }

  // Le titre est deja echappe par l'appelant quand il contient des donnees.
  function alertBar(level, title, detail) {
    return `<div class="anomaly-bar${level === 'critical' ? ' critical' : ''}">
      <span class="alert-icon" aria-hidden="true">&#9888;</span>
      <div class="alert-body">
        <div class="alert-title">${title}</div>
        <div class="alert-detail">${detail}</div>
      </div>
    </div>`;
  }

  // Variation par rapport a la veille, pour les tuiles qui portent une serie.
  function deltaChip(current, previous) {
    if (previous === null || previous === undefined || previous === 0 || current === previous) {
      return '<span class="delta delta-flat">&mdash;</span>';
    }
    const pct = (current - previous) / previous * 100;
    const up = pct > 0;
    return `<span class="delta ${up ? 'delta-up' : 'delta-down'}">` +
      `${up ? '↗' : '↘'} ${Math.abs(pct).toFixed(1).replace('.', ',')} %</span>`;
  }

  // --- Theme ---

  function initTheme() {
    // Dans Nextcloud, le theme suit celui de l'utilisateur (body[data-themes]
    // : light, dark, ou default = celui du systeme) ; pas de bouton propre.
    if (IN_NEXTCLOUD) {
      const themes = document.body.dataset.themes || '';
      const dark = themes.includes('dark') ||
        (!themes.includes('light') && window.matchMedia('(prefers-color-scheme: dark)').matches);
      THEME_HOST.classList.toggle('light', !dark);
      return;
    }
    const saved = localStorage.getItem('nepting-theme');
    if (saved === 'light') {
      document.body.classList.add('light');
      document.getElementById('themeToggle').textContent = '\u2600';
    }
  }

  function toggleTheme() {
    const isLight = document.body.classList.toggle('light');
    localStorage.setItem('nepting-theme', isLight ? 'light' : 'dark');
    document.getElementById('themeToggle').textContent = isLight ? '\u2600' : '\u263E';
    // Re-render charts with updated colors if charts tab is active
    if (document.querySelector('.tab.active').dataset.tab === 'stats') {
      loadCharts();
    }
  }

  // Les couleurs des graphiques viennent des memes jetons CSS que le reste de
  // l'interface : un seul endroit a modifier, et le basculement clair/sombre
  // reste coherent.
  function cssVar(name) {
    return getComputedStyle(THEME_HOST).getPropertyValue(name).trim();
  }

  function getChartColors() {
    return {
      surface: cssVar('--surface'),
      grid: cssVar('--gridline'),
      axis: cssVar('--axis'),
      text: cssVar('--text-dim'),
      legend: cssVar('--text-muted'),
      good: cssVar('--good'),
      critical: cssVar('--critical'),
      accent: cssVar('--accent'),
      // Ordre fixe : une serie garde sa teinte quel que soit son rang.
      series: [1, 2, 3, 4, 5, 6].map(i => cssVar('--series-' + i))
    };
  }

  // Chrome commun : grille en filet plein (jamais pointille), axes en retrait,
  // infobulles sur la surface de la carte.
  function chartChrome(colors) {
    return {
      legend: {
        labels: {
          color: colors.legend,
          usePointStyle: true,
          pointStyle: 'circle',
          boxWidth: 8,
          boxHeight: 8,
          padding: 16,
          font: { size: 12 }
        }
      },
      tooltip: {
        backgroundColor: colors.surface,
        titleColor: cssVar('--text'),
        bodyColor: colors.legend,
        borderColor: cssVar('--border-strong'),
        borderWidth: 1,
        padding: 10,
        cornerRadius: 8,
        usePointStyle: true,
        boxPadding: 4
      }
    };
  }

  function axisStyle(colors, extra) {
    return Object.assign({
      border: { color: colors.axis },
      grid: { color: colors.grid, drawTicks: false, lineWidth: 1 },
      ticks: { color: colors.text, font: { size: 11 }, padding: 8 }
    }, extra || {});
  }

  // --- Stats ---

  function loadStats() {
    return guard('Chargement des statistiques', renderStats);
  }

  async function renderStats() {
    const stats = await api('/api/stats');

    // Bandeaux d'anomalie : une icone et un titre portent l'etat, le detail
    // chiffre vient en dessous. La couleur seule ne suffit jamais.
    let anomalyHtml = '';
    // Le dashboard ne lit que les commercants declares en Configuration : sans
    // aucun, tout est vide et il faut dire pourquoi.
    if (stats.merchantCount === 0) {
      anomalyHtml += alertBar('warning', 'Aucun commerçant configuré',
        'Seules les transactions des identifiants commerçant déclarés dans Configuration sont affichées. ' +
        'Ajoutez-en un pour voir ses transactions et ses remises.');
    }
    if (stats.anomalies) {
      if (stats.anomalies.highRefusalRate) {
        anomalyHtml += alertBar('critical', 'Taux de refus eleve',
          `${esc(stats.anomalies.refusalRate)} % des transactions sont refusees ` +
          `(seuil d'alerte : ${stats.anomalies.refusalThreshold} %).`);
      }
      if (stats.anomalies.inactiveTerminals.length > 0) {
        const names = stats.anomalies.inactiveTerminals.map(t => t.pos_alias || t.serial_number).join(', ');
        const plural = stats.anomalies.inactiveTerminals.length > 1;
        anomalyHtml += alertBar('warning',
          `${plural ? 'Terminaux silencieux' : 'Terminal silencieux'} depuis plus de ${stats.anomalies.inactiveThresholdHours} h`,
          esc(names));
      }
    }
    // Alertes de surveillance (sauvegarde, erreurs d'ingestion, disque...) :
    // envoyees par webhook si configure, mais toujours visibles ici.
    (stats.monitoring || []).forEach(a => {
      anomalyHtml += alertBar(a.level === 'critical' ? 'critical' : 'warning', esc(a.title), esc(a.message));
    });
    document.getElementById('anomalyBar').innerHTML = anomalyHtml;

    const issuesCount = document.getElementById('countNotifIssues');
    if (issuesCount) issuesCount.textContent = stats.notificationIssues ? stats.notificationIssues : '';

    const highRefusal = stats.anomalies && stats.anomalies.highRefusalRate;

    const spark = stats.spark || [];
    const sparkCounts = spark.map(d => d.count);
    const sparkAmounts = spark.map(d => d.amount);
    const pct = n => stats.total ? (n / stats.total * 100).toFixed(1).replace('.', ',') + ' %' : '0 %';

    // Comparaison a la veille : les deux derniers points de la serie des 12
    // jours, deja renvoyee par /api/stats (aucun aller-retour supplementaire).
    const last = arr => (arr.length ? arr[arr.length - 1] : null);
    const prev = arr => (arr.length > 1 ? arr[arr.length - 2] : null);

    document.getElementById('statsCards').innerHTML = `
      <article class="kpi" style="--dot:var(--accent)">
        <div class="kpi-label">Transactions</div>
        <div class="kpi-value">${stats.total}</div>
        <div class="kpi-foot">
          ${deltaChip(last(sparkCounts), prev(sparkCounts))}
          <span>${stats.todayTotal} aujourd'hui</span>
        </div>
        ${sparklineSvg(sparkCounts, '--series-1')}
      </article>
      <article class="kpi" style="--dot:var(--good)">
        <div class="kpi-label">Montant net</div>
        <div class="kpi-value">${formatAmount(stats.totalAmount)}</div>
        <div class="kpi-foot">
          ${deltaChip(last(sparkAmounts), prev(sparkAmounts))}
          <span>${formatAmount(stats.todayAmount)} aujourd'hui</span>
        </div>
        ${sparklineSvg(sparkAmounts, '--series-3')}
      </article>
      <article class="kpi" style="--dot:var(--good)">
        <div class="kpi-label">Acceptees</div>
        <div class="kpi-value">${stats.accepted}</div>
        <div class="kpi-foot"><span>${pct(stats.accepted)} des transactions</span></div>
      </article>
      <article class="kpi ${highRefusal ? 'anomaly' : ''}" style="--dot:var(--critical)">
        <div class="kpi-label">Refusees</div>
        <div class="kpi-value">${stats.refused}</div>
        <div class="kpi-foot"><span>${pct(stats.refused)} des transactions</span></div>
        ${highRefusal ? '<span class="warning-icon" title="Seuil de refus depasse">&#9888;</span>' : ''}
      </article>
      <article class="kpi" style="--dot:var(--warning)">
        <div class="kpi-label">Pourboires</div>
        <div class="kpi-value">${formatAmount(stats.tips)}</div>
        <div class="kpi-foot"><span>sur ${stats.tipsCount} transaction${stats.tipsCount > 1 ? 's' : ''}</span></div>
      </article>
      <article class="kpi" style="--dot:var(--purple)">
        <div class="kpi-label">Terminaux actifs</div>
        <div class="kpi-value">${stats.terminals}</div>
        <div class="kpi-foot"><span>ayant transmis au moins une transaction</span></div>
      </article>
    `;

    // Compteur du rail
    const railCount = document.getElementById('countTransactions');
    if (railCount) railCount.textContent = stats.total;

    // New badge
    if (lastSeenTotal !== null && stats.total > lastSeenTotal) {
      const newCount = stats.total - lastSeenTotal;
      const badge = document.getElementById('newBadge');
      badge.textContent = newCount + ' nouvelle' + (newCount > 1 ? 's' : '');
      badge.style.display = 'inline-block';
    }
    lastSeenTotal = stats.total;
  }

  // --- Filters ---

  function loadFilters() {
    return guard('Chargement des filtres', renderFilters);
  }

  async function renderFilters() {
    // Sans le filtre global : sinon les listes ne proposeraient plus que
    // la selection en cours.
    const data = await api('/api/filters', { noFilter: true });
    // Les listes sont rechargees a chaque changement d'espace de travail :
    // on repart de la seule option "Tous" (sinon les valeurs s'empilent).
    ['filterType', 'filterScheme'].forEach(id => {
      const sel = document.getElementById(id);
      while (sel.options.length > 1) sel.remove(1);
    });
    const typeSelect = document.getElementById('filterType');
    data.types.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t; opt.textContent = t;
      typeSelect.appendChild(opt);
    });
    const schemeSelect = document.getElementById('filterScheme');
    data.schemes.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      schemeSelect.appendChild(opt);
    });
    filterMerchants = data.merchants || [];
    filterTerminals = data.terminals;
    // Une coche sur un commercant sorti de la liste (autre espace de
    // travail) filtrerait sur du vide : on ne garde que les presents.
    const known = new Set(filterMerchants.map(m => String(m.id_merchant)));
    setMerchantSelection(selectedMerchants().filter(id => known.has(id)));
  }

  // --- Filtre Commercant a cocher ---
  // Avant : une liste deroulante a choix unique ; desormais plusieurs
  // commercants a la fois. Les identifiants coches vivent dans le champ
  // cache #filterMerchant (separes par des virgules), lu par
  // getFilterParams() et les puces comme n'importe quel autre filtre.
  let filterMerchants = [];

  function merchantName(m) {
    // L'identifiant (17 chiffres) est ce que l'on cherche, le nom ce que
    // l'on reconnait : les deux, nom d'abord.
    const name = m.label || m.merchant;
    return name ? name + ' · ' + m.id_merchant : String(m.id_merchant);
  }

  function selectedMerchants() {
    return document.getElementById('filterMerchant').value.split(',').filter(Boolean);
  }

  // Libelle court d'une selection : le commercant seul, ou leur nombre.
  function merchantSelectionLabel(ids) {
    if (ids.length === 0) return 'Tous';
    if (ids.length === 1) {
      const m = filterMerchants.find(x => String(x.id_merchant) === ids[0]);
      return m ? merchantName(m) : ids[0];
    }
    return ids.length + ' commer\u00e7ants';
  }

  function setMerchantSelection(ids) {
    document.getElementById('filterMerchant').value = ids.join(',');
    renderMerchantPicker();
    fillTerminalFilter();
    renderScopeFilter();
  }

  function renderMerchantPicker() {
    const ids = selectedMerchants();
    const btn = document.getElementById('filterMerchantBtn');
    btn.textContent = merchantSelectionLabel(ids);
    btn.title = ids.length > 1
      ? ids.map(id => { const m = filterMerchants.find(x => String(x.id_merchant) === id); return m ? merchantName(m) : id; }).join('\n')
      : '';
    const list = document.getElementById('filterMerchantList');
    list.innerHTML = filterMerchants.length === 0
      ? '<div class="cc-section-label">Aucun commer\u00e7ant</div>'
      : filterMerchants.map(m => {
        const id = String(m.id_merchant);
        const name = m.label || m.merchant;
        return `<label class="cc-item"><input type="checkbox" value="${esc(id)}"${ids.includes(id) ? ' checked' : ''}>` +
          `<span>${name ? esc(name) + '<small>' + esc(id) + '</small>' : esc(id)}</span></label>`;
      }).join('');
  }

  function toggleMerchantPicker() {
    closeTerminalPicker();
    const menu = document.getElementById('filterMerchantMenu');
    const open = !menu.classList.contains('open');
    menu.classList.toggle('open', open);
    document.getElementById('filterMerchantBtn').setAttribute('aria-expanded', String(open));
  }

  function closeMerchantPicker() {
    const menu = document.getElementById('filterMerchantMenu');
    if (!menu || !menu.classList.contains('open')) return;
    menu.classList.remove('open');
    document.getElementById('filterMerchantBtn').setAttribute('aria-expanded', 'false');
  }

  // Liste des TPE du filtre, restreinte aux commercants coches : proposer
  // un terminal d'un autre commercant ne pourrait donner qu'une liste vide.
  let filterTerminals = [];
  // Enseigne d'un commercant : libelle de Configuration, sinon nom transmis
  // par Nepting, sinon l'identifiant.
  function merchantBrand(idMerchant, fallback) {
    const m = filterMerchants.find(x => String(x.id_merchant) === String(idMerchant));
    return (m && (m.label || m.merchant)) || fallback || (idMerchant ? String(idMerchant) : '');
  }

  // Remise : l'ISN donne merchantName = identifiant court ("2583") et
  // merchantLabel = nom. Avant, la colonne Commercant affichait l'identifiant ;
  // desormais le libelle de Configuration, sinon le nom du commercant.
  function sessionMerchant(s) {
    return merchantBrand(s.id_merchant, s.merchant_label || s.merchant_name);
  }

  // TPE d'une remise : numero de serie suivi du NLPA entre parentheses,
  // comme dans la liste des transactions.
  function sessionTerminal(s) {
    const serial = s.terminal_identification;
    if (!serial) return '';
    const t = filterTerminals.find(x => x.serial_number === serial);
    return t && t.nlpa ? serial + ' (' + t.nlpa + ')' : serial;
  }

  // Filtre Terminal a cocher (avant : liste deroulante a choix unique).
  // Les TPE proposes sont ceux des commercants coches, classes par enseigne
  // (un intitule par enseigne, ordre alphabetique) puis par nom.
  function selectedTerminals() {
    return document.getElementById('filterTerminal').value.split(',').filter(Boolean);
  }

  function availableTerminals() {
    const merchants = selectedMerchants();
    return filterTerminals.filter(t => merchants.length === 0 || merchants.includes(String(t.id_merchant)));
  }

  function terminalLabel(t) {
    return terminalName(t) + (t.serial_number && terminalName(t) !== t.serial_number ? ' · ' + t.serial_number : '');
  }

  function terminalSelectionLabel(serials) {
    if (serials.length === 0) return 'Tous';
    if (serials.length === 1) {
      const t = filterTerminals.find(x => x.serial_number === serials[0]);
      return t ? terminalLabel(t) + ' · ' + merchantBrand(t.id_merchant, t.merchant) : serials[0];
    }
    return serials.length + ' TPE';
  }

  function setTerminalSelection(serials) {
    document.getElementById('filterTerminal').value = serials.join(',');
    renderTerminalPicker();
    renderScopeFilter();
  }

  function fillTerminalFilter() {
    // Un TPE coche dont le commercant vient d'etre decoche ne peut plus que
    // vider la liste : il est retire de la selection.
    const known = new Set(availableTerminals().map(t => t.serial_number));
    const kept = selectedTerminals().filter(s => known.has(s));
    document.getElementById('filterTerminal').value = kept.join(',');
    renderTerminalPicker();
  }

  function renderTerminalPicker() {
    const picked = selectedTerminals();
    const btn = document.getElementById('filterTerminalBtn');
    btn.textContent = terminalSelectionLabel(picked);
    btn.title = picked.length > 1
      ? picked.map(sn => { const t = filterTerminals.find(x => x.serial_number === sn); return t ? terminalLabel(t) : sn; }).join('\n')
      : '';
    const byName = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' });
    const groups = new Map();
    availableTerminals().forEach(t => {
      const brand = merchantBrand(t.id_merchant, t.merchant) || 'Sans enseigne';
      if (!groups.has(brand)) groups.set(brand, []);
      groups.get(brand).push(t);
    });
    const list = document.getElementById('filterTerminalList');
    list.innerHTML = groups.size === 0
      ? '<div class="cc-section-label">Aucun TPE</div>'
      : [...groups.keys()].sort(byName).map(brand =>
        `<div class="cc-section-label">${esc(brand)}</div>` +
        groups.get(brand).sort((a, b) => byName(terminalName(a) || '', terminalName(b) || '')).map(t => {
          const sn = String(t.serial_number);
          const name = terminalName(t);
          return `<label class="cc-item"><input type="checkbox" value="${esc(sn)}"${picked.includes(sn) ? ' checked' : ''}>` +
            `<span>${name && name !== sn ? esc(name) + '<small>' + esc(sn) + '</small>' : esc(sn)}</span></label>`;
        }).join('')).join('');
  }

  function toggleTerminalPicker() {
    closeMerchantPicker();
    const menu = document.getElementById('filterTerminalMenu');
    const open = !menu.classList.contains('open');
    menu.classList.toggle('open', open);
    document.getElementById('filterTerminalBtn').setAttribute('aria-expanded', String(open));
  }

  function closeTerminalPicker() {
    const menu = document.getElementById('filterTerminalMenu');
    if (!menu || !menu.classList.contains('open')) return;
    menu.classList.remove('open');
    document.getElementById('filterTerminalBtn').setAttribute('aria-expanded', 'false');
  }

  function getFilterParams() {
    const params = new URLSearchParams();
    params.set('page', currentPage);
    params.set('limit', 50);
    const status = document.getElementById('filterStatus').value;
    const type = document.getElementById('filterType').value;
    const scheme = document.getElementById('filterScheme').value;
    const dateFrom = document.getElementById('filterDateFrom').value;
    const dateTo = document.getElementById('filterDateTo').value;
    const search = document.getElementById('filterSearch').value.trim();
    if (status) params.set('status', status);
    if (type) params.set('type', type);
    if (scheme) params.set('scheme', scheme);
    if (dateFrom) params.set('dateFrom', dateToNepting(dateFrom));
    if (dateTo) params.set('dateTo', dateToNeptingEnd(dateTo));
    if (search) params.set('search', search);
    if (currentSort.column) {
      params.set('sortBy', currentSort.column);
      params.set('sortDir', currentSort.dir);
    }
    return params.toString();
  }

  // --- Puces de filtres actifs ---
  // Une fois la barre de filtres remplie, rien ne rappelait ce qui etait
  // effectivement applique : les listes deroulantes se lisent une par une.

  const FILTER_LABELS = {
    filterStatus: 'Statut',
    filterType: 'Type',
    filterScheme: 'Reseau',
    filterDateFrom: 'Depuis',
    filterDateTo: 'Jusqu\'au',
    filterSearch: 'Recherche'
  };

  // Le libelle affiche doit etre celui de l'interface, pas la valeur envoyee
  // a l'API (ACCEPTED, 20260902...).
  function filterChipValue(id, value) {
    if (id === 'filterStatus') {
      return value === 'ACCEPTED' ? 'Acceptees' : value === 'REFUSED' ? 'Refusees' : value;
    }
    if (id === 'filterDateFrom' || id === 'filterDateTo') {
      const parts = value.split('-');
      return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : value;
    }
    return value;
  }

  function renderFilterChips() {
    const container = document.getElementById('filterChips');
    if (!container) return;

    const chips = Object.keys(FILTER_LABELS).map(id => {
      const el = document.getElementById(id);
      const value = el ? String(el.value || '').trim() : '';
      return { id, value };
    }).filter(f => f.value);

    if (chips.length === 0) {
      container.hidden = true;
      container.innerHTML = '';
      return;
    }

    container.hidden = false;
    container.innerHTML = '<span class="chips-label">Filtres actifs</span>' + chips.map(f =>
      `<span class="chip"><b>${FILTER_LABELS[f.id]}</b> ${esc(filterChipValue(f.id, f.value))}` +
      `<button type="button" data-action="clearFilter" data-filter="${f.id}"` +
      ` title="Retirer ce filtre" aria-label="Retirer le filtre ${FILTER_LABELS[f.id]}">&times;</button></span>`
    ).join('');
  }

  function clearFilter(id) {
    const el = document.getElementById(id);
    if (!el || !(id in FILTER_LABELS)) return;
    el.value = '';
    applyFilters();
  }

  function applyFilters() {
    currentPage = 1;
    loadTransactions();
  }

  function resetFilters() {
    document.getElementById('filterStatus').value = '';
    document.getElementById('filterType').value = '';
    document.getElementById('filterScheme').value = '';
    // Le filtre global (commercant, terminal) a son propre bouton
    // "Effacer le filtre" : Reinitialiser ne vide que les filtres de la liste.
    document.getElementById('filterDateFrom').value = '';
    document.getElementById('filterDateTo').value = '';
    document.getElementById('filterSearch').value = '';
    currentPage = 1;
    currentSort = { column: null, dir: 'desc' };
    updateSortIndicators();
    loadTransactions();
  }

  // --- Sorting ---

  function handleSort(column) {
    if (currentSort.column === column) {
      currentSort.dir = currentSort.dir === 'desc' ? 'asc' : 'desc';
    } else {
      currentSort.column = column;
      currentSort.dir = 'desc';
    }
    currentPage = 1;
    updateSortIndicators();
    loadTransactions();
  }

  function updateSortIndicators() {
    document.querySelectorAll('th.sortable').forEach(th => {
      th.classList.remove('sort-asc', 'sort-desc');
      if (th.dataset.sort === currentSort.column) {
        th.classList.add('sort-' + currentSort.dir);
      }
    });
  }

  // --- Transactions table ---

  // Pendant un rechargement on attenue le rendu precedent au lieu de vider le
  // tableau : pas de clignotement ni de saut de mise en page toutes les 30 s.
  function withPendingState(bodyId, fn) {
    const body = document.getElementById(bodyId);
    if (body && body.children.length > 0) body.classList.add('is-loading');
    return Promise.resolve(fn()).finally(() => {
      if (body) body.classList.remove('is-loading');
    });
  }

  function loadTransactions() {
    return guard('Chargement des transactions', () => withPendingState('txBody', renderTransactions));
  }

  async function renderTransactions() {
    // Hide new badge when user loads transactions
    const badge = document.getElementById('newBadge');
    if (badge) badge.style.display = 'none';

    const data = await api('/api/transactions?' + getFilterParams());
    const tbody = document.getElementById('txBody');
    const cols = getVisibleColumnDefs();
    const colCount = cols.length;

    if (data.transactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${colCount}">
        <div class="empty-state">
          <div class="icon">&#128179;</div>
          <h3>Aucune transaction</h3>
          <p>Les transactions apparaitront ici en temps reel</p>
        </div>
      </td></tr>`;
    } else {
      tbody.innerHTML = data.transactions.map(tx => {
        const cells = cols.map((col, i) => {
          const attrs = [];
          if (col.className) attrs.push(`class="${col.className}"`);
          if (col.style) attrs.push(`style="${col.style}"`);
          if (col.titleFn) attrs.push(`title="${esc(col.titleFn(tx))}"`);
          // Marqueur de remarque dans la premiere colonne affichee, quelle
          // qu'elle soit (la colonne Date peut etre masquee).
          return `<td ${attrs.join(' ')}>${col.render(tx)}${i === 0 ? noteFlag(tx.note_count) : ''}</td>`;
        }).join('');
        // Le lisere de severite rend le refus visible sans avoir a parcourir
        // la ligne jusqu'a la colonne Statut.
        const refused = tx.transaction_status === 'REFUSED' ? ' class="refused"' : '';
        return `<tr data-tx-uuid="${esc(tx.uuid)}"${refused}>${cells}</tr>`;
      }).join('');
    }

    document.getElementById('txInfo').textContent = `${data.total} transaction${data.total !== 1 ? 's' : ''}`;
    renderFilterChips();
    renderPagination('txPagination', data.page, data.pages, (p) => { currentPage = p; loadTransactions(); });
  }

  // --- CSV export ---

  function exportCSV() {
    const params = getFilterParams();
    window.location.href = apiUrl(withWorkspace('/api/transactions/export?' + params));
  }

  // --- Transaction detail modal ---

  function showDetail(uuid) {
    if (!uuid) return Promise.resolve();
    return guard('Chargement de la transaction', () => renderDetail(uuid));
  }

  async function renderDetail(uuid) {
    const tx = await api('/api/transactions/' + encodeURIComponent(uuid));
    if (!tx || tx.error) return;

    document.getElementById('modalTitle').textContent = 'Transaction ' + (tx.uuid || '').slice(0, 12) + '...';

    let html = '<div class="detail-grid">';

    // Le ticket commercant passe en tete : c'est ce que l'on vient chercher en
    // cliquant une transaction (justificatif). Avant, il etait relegue sous
    // six blocs techniques et ne pouvait pas etre enregistre.
    html += merchantTicketSection(tx);
    html += `<div class="detail-section notes-section" id="txNotes" data-uuid="${esc(tx.uuid)}">${notesHtml(tx.uuid, tx.notes || [])}</div>`;
    detailNotes = { uuid: tx.uuid, notes: tx.notes || [] };

    html += `<div class="detail-section">
      <h4>Transaction</h4>
      ${detailRow('UUID', tx.uuid)}
      ${detailRow('ID', tx.transaction_id)}
      ${detailRow('Type', tx.transaction_type)}
      ${detailRow('Statut', tx.transaction_status)}
      ${detailRow('Detail statut', detailedStatusLabel(tx.transaction_detailed_status))}
      ${detailRow('Date locale', formatDate(tx.date_time))}
      ${detailRow('Date GMT', formatDate(tx.date_time_gmt))}
      ${detailRow('Date systeme', tx.system_date_time_iso)}
      ${detailRow('Mode saisie', tx.input_mode)}
      ${detailRow('Hors ligne', tx.offline ? 'Oui' : 'Non')}
      ${detailRow('Test', tx.test_transaction ? 'Oui' : 'Non')}
    </div>`;

    html += `<div class="detail-section">
      <h4>Montants</h4>
      ${detailRow('Montant', formatAmount(tx.amount))}
      ${detailRow('Pourboire', formatAmount(tx.tips_amount))}
      ${detailRow('Don', formatAmount(tx.donation_amount))}
      ${detailRow('Devise', tx.currency + ' (' + tx.currency_code + ')')}
    </div>`;

    html += `<div class="detail-section">
      <h4>Carte</h4>
      ${detailRow('PAN masque', tx.mean_of_payment)}
      ${detailRow('Expiration', tx.mean_of_payment_expiration_date)}
      ${detailRow('BIN8', tx.bin8)}
      ${detailRow('Reseau', tx.scheme)}
      ${detailRow('Marque', tx.id_brand)}
      ${detailRow('AID', tx.aid)}
      ${detailRow('Banque', tx.bank_code)}
      ${detailRow('Pays emetteur', tx.issuer_country_code)}
    </div>`;

    html += `<div class="detail-section">
      <h4>Autorisation</h4>
      ${detailRow('Numero', tx.authorisation_number)}
      ${detailRow('Code reponse', tx.authorisation_response_code)}
      ${detailRow('Details', tx.authorisation_response_details)}
    </div>`;

    html += `<div class="detail-section">
      <h4>Terminal</h4>
      ${detailRow('Modele', tx.model)}
      ${detailRow('N serie', tx.serial_number)}
      ${detailRow('Alias', tx.pos_alias)}
      ${tx.serial_number ? `<div class="detail-row"><span class="label"></span><span class="val"><button type="button" class="btn btn-small" data-action="terminalInfo" data-serial="${esc(tx.serial_number)}">Fiche du TPE</button></span></div>` : ''}
      ${detailRow('Fabricant', tx.terminal_manufacturer_id)}
      ${detailRow('Caissier', tx.cashier_id)}
    </div>`;

    html += `<div class="detail-section">
      <h4>Commercant</h4>
      ${detailRow('Nom', tx.merchant)}
      ${detailRow('Identifiant', tx.merchant_identifier)}
      ${detailRow('ID', tx.id_merchant)}
      ${detailRow('Contrat', tx.merchant_contract)}
      ${detailRow('Ref commercant', tx.merchant_transaction_identifier)}
      ${detailRow('Enseigne', tx.brand_label)}
      ${detailRow('Magasin', tx.store_label)}
    </div>`;

    if (tx.customer_ticket) {
      html += `<div class="detail-section ticket-section">
        <h4>Ticket client</h4>
        <div class="ticket">${esc(tx.customer_ticket)}</div>
      </div>`;
    }

    html += '</div>';

    const back = detailBack;
    detailBack = null;
    if (back) {
      html = '<button type="button" class="btn btn-small detail-back">&larr; Retour à la liste</button>' + html;
    }

    const body = document.getElementById('modalBody');
    document.querySelector('#modalOverlay .modal').classList.remove('modal-wide');
    body.innerHTML = html;
    if (back) body.querySelector('.detail-back').addEventListener('click', () => {
      guard('Chargement des transactions', () => renderBreakdownDrill(back));
    });
    // Pas d'onclick en ligne (CSP script-src 'self') : liaison apres rendu.
    const save = body.querySelector('[data-ticket-action="save"]');
    if (save) save.addEventListener('click', () => saveTicket(tx));
    const print = body.querySelector('[data-ticket-action="print"]');
    if (print) print.addEventListener('click', () => printTicket(tx, print));
    document.getElementById('modalOverlay').classList.add('active');
  }

  // --- Remarques sur une transaction ---
  // Ecrites depuis le detail, signees par l'utilisateur authentifie (compte
  // Nextcloud, ou compte du dashboard autonome) : l'auteur est pose par le
  // serveur, jamais par ce client. Seul l'auteur voit le bouton Supprimer
  // ("mine"), le serveur le verifie de son cote.
  const NOTE_MAX_LENGTH = 2000;
  let detailNotes = null;

  function noteFlag(count) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    const label = n + ' remarque' + (n > 1 ? 's' : '');
    return ` <span class="note-flag" title="${label}" aria-label="${label}">&#128172;${n > 1 ? ' ' + n : ''}</span>`;
  }

  function notesHtml(uuid, notes) {
    const list = notes.length
      ? '<ul class="note-list">' + notes.map(n => `<li class="note">
          <div class="note-meta"><strong>${esc(n.author || '?')}</strong><span>${esc(formatUtc(n.created_at))}</span>${n.mine
            ? `<button type="button" class="link-btn note-delete" data-action="deleteNote" data-id="${esc(String(n.id))}">Supprimer</button>` : ''}</div>
          <div class="note-body">${esc(n.body)}</div>
        </li>`).join('') + '</ul>'
      : '<p class="note-empty">Aucune remarque pour cette transaction.</p>';
    return `<h4>Remarques${notes.length ? ' (' + notes.length + ')' : ''}</h4>
      ${list}
      <div class="note-form">
        <label class="sr-only" for="noteInput">Nouvelle remarque</label>
        <textarea id="noteInput" rows="2" maxlength="${NOTE_MAX_LENGTH}" placeholder="Ajouter une remarque…" title="Visible par les utilisateurs ayant accès à cette transaction"></textarea>
        <button type="button" class="btn btn-small btn-primary" data-action="addNote">Ajouter la remarque</button>
      </div>`;
  }

  function refreshNotes() {
    if (!detailNotes) return;
    const box = document.getElementById('txNotes');
    if (box && box.dataset.uuid === detailNotes.uuid) box.innerHTML = notesHtml(detailNotes.uuid, detailNotes.notes);
    // Le marqueur de la ligne suit sans recharger la liste.
    document.querySelectorAll('#txBody tr[data-tx-uuid]').forEach(tr => {
      if (tr.dataset.txUuid !== detailNotes.uuid) return;
      const cell = tr.querySelector('td');
      if (!cell) return;
      const old = cell.querySelector('.note-flag');
      if (old) old.remove();
      cell.insertAdjacentHTML('beforeend', noteFlag(detailNotes.notes.length));
    });
  }

  function notesPath(uuid) {
    return '/api/transactions/' + encodeURIComponent(uuid) + '/notes';
  }

  async function addNote() {
    const input = document.getElementById('noteInput');
    if (!detailNotes || !input) return;
    const body = input.value.trim();
    if (!body) { input.focus(); return; }
    const target = detailNotes;
    await guard('Ajout de la remarque', async () => {
      const note = await apiSend(notesPath(target.uuid), 'POST', { body });
      if (note && note.id) target.notes.push(note);
      if (target === detailNotes) refreshNotes();
    });
  }

  async function deleteNote(id) {
    if (!detailNotes || !window.confirm('Supprimer cette remarque ?')) return;
    const target = detailNotes;
    await guard('Suppression de la remarque', async () => {
      await apiSend(notesPath(target.uuid) + '/' + encodeURIComponent(id), 'DELETE');
      target.notes = target.notes.filter(n => String(n.id) !== String(id));
      if (target === detailNotes) refreshNotes();
    });
  }

  // --- Ticket commercant : affichage, enregistrement, impression ---

  function merchantTicketSection(tx) {
    if (!tx.merchant_ticket) {
      return `<div class="detail-section ticket-section merchant-ticket">
        <h4>Ticket commercant</h4>
        <p class="ticket-missing">Ticket non transmis par le terminal pour cette transaction.</p>
      </div>`;
    }
    return `<div class="detail-section ticket-section merchant-ticket">
      <div class="ticket-head">
        <h4>Ticket commercant</h4>
        <div class="ticket-actions">
          <button type="button" class="btn btn-small" data-ticket-action="save" title="Telecharger le ticket au format texte">Enregistrer (.txt)</button>
          <button type="button" class="btn btn-small" data-ticket-action="print" title="Imprimer, ou choisir Enregistrer au format PDF">Imprimer / PDF</button>
        </div>
      </div>
      <div class="ticket">${esc(tx.merchant_ticket)}</div>
    </div>`;
  }

  // Nom de fichier stable et sans caractere exotique : date locale du TPE +
  // identifiant de transaction (a defaut le debut de l'UUID).
  function ticketFileName(tx, ext) {
    const day = String(tx.date_time || '').replace(/\D/g, '').slice(0, 12);
    const id = String(tx.transaction_id || tx.uuid || 'transaction').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40);
    return `ticket-commercant-${day ? day + '-' : ''}${id}.${ext}`;
  }

  // En-tete ajoute au fichier : le ticket brut ne nomme pas toujours le
  // commercant ni la date complete, utiles pour classer le justificatif.
  function ticketText(tx) {
    const lines = [
      'Commercant : ' + (tx.merchant || tx.id_merchant || '-'),
      'Date : ' + formatDate(tx.date_time),
      'Montant : ' + formatAmount(tx.amount) + ' (' + (tx.transaction_type || '-') + ', ' + (tx.transaction_status || '-') + ')',
      'Transaction : ' + (tx.transaction_id || '-') + ' / ' + (tx.uuid || '-'),
      ''.padEnd(32, '-'),
      tx.merchant_ticket
    ];
    return lines.join('\n') + '\n';
  }

  function saveTicket(tx) {
    // BOM UTF-8 : le Bloc-notes Windows affiche alors correctement les accents.
    const blob = new Blob(['\ufeff' + ticketText(tx).replace(/\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = ticketFileName(tx, 'txt');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Impression dans un iframe cache plutot que window.print() : la page
  // (dashboard ou Nextcloud) n'est pas imprimee, seul le ticket l'est, et le
  // dialogue du navigateur propose "Enregistrer au format PDF". Le contenu
  // est insere par textContent : aucune donnee de notification n'est
  // interpretee comme du HTML.
  function printTicket(tx, trigger) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"><title></title></head><body></body></html>');
    doc.close();
    doc.title = ticketFileName(tx, 'pdf').replace(/\.pdf$/, '');
    const style = doc.createElement('style');
    style.textContent = '@page{margin:12mm}body{margin:0;font:12px/1.45 "Courier New",monospace;color:#000}' +
      'pre{white-space:pre-wrap;margin:0;max-width:80mm}';
    doc.head.appendChild(style);
    const pre = doc.createElement('pre');
    pre.textContent = ticketText(tx);
    doc.body.appendChild(pre);
    const cleanup = () => setTimeout(() => frame.remove(), 500);
    frame.contentWindow.addEventListener('afterprint', cleanup);
    frame.contentWindow.focus();
    frame.contentWindow.print();
    // Le focus reste sinon dans l'iframe : Echap ne fermerait plus la fiche.
    window.focus();
    if (trigger) trigger.focus();
    // Navigateurs sans afterprint : retrait differe.
    setTimeout(cleanup, 60000);
  }

  // --- Session detail modal ---

  function showSessionDetail(id) {
    if (!id) return Promise.resolve();
    return guard('Chargement de la remise', () => renderSessionDetail(id));
  }

  async function renderSessionDetail(id) {
    const safeId = encodeURIComponent(id);
    const [s, txData] = await Promise.all([
      api('/api/sessions/' + safeId),
      api('/api/sessions/' + safeId + '/transactions')
    ]);
    if (!s || s.error) return;

    document.getElementById('modalTitle').textContent = 'Session ' + (s.session_number || '') + ' - ' + sessionTerminal(s);

    let html = '<div class="detail-grid">';

    html += `<div class="detail-section">
      <h4>Session</h4>
      ${detailRow('Numero session', s.session_number)}
      ${detailRow('Sequence', s.sequence_number)}
      ${detailRow('Terminal', sessionTerminal(s))}
      ${s.terminal_raw && s.terminal_raw !== s.terminal_identification ? detailRow('Identifiant ISN', s.terminal_raw) : ''}
      ${detailRow('Date session', formatDate(s.session_date_time))}
      ${detailRow('Premiere TX', formatDate(s.first_transaction_time))}
      ${detailRow('Derniere TX', formatDate(s.last_transaction_time))}
      ${detailRow('Statut', s.status)}
    </div>`;

    html += `<div class="detail-section">
      <h4>Volumes</h4>
      ${detailRow('Total TX', s.nb_trs)}
      ${detailRow('Debits', s.nb_debit)}
      ${detailRow('Remboursements', s.nb_refund)}
      ${detailRow('Abandons', s.nb_debit_abandonned)}
      ${detailRow('Annulations debit', s.nb_reversal_debit)}
      ${detailRow('Annulations credit', s.nb_reversal_refund)}
    </div>`;

    html += `<div class="detail-section">
      <h4>Montants</h4>
      ${detailRow('Total debits', formatAmount(s.total_amount_debit))}
      ${detailRow('Total remboursements', formatAmount(s.total_amount_refund))}
      ${detailRow('Total annul. debit', formatAmount(s.total_amount_reversal_debit))}
      ${detailRow('Total annul. credit', formatAmount(s.total_amount_reversal_refund))}
      ${detailRow('Devise', s.currency)}
    </div>`;

    const r = s.reconciliation;
    if (r && r.status !== 'inconnu') {
      const verdict = r.status === 'ok' ? 'Concorde'
        : r.status === 'absent' ? 'Aucune transaction recue' : 'Ecart : ' + reconGapText(r);
      html += `<div class="detail-section">
        <h4>Rapprochement avec les transactions</h4>
        ${detailRow('Transactions recues', r.tx_count)}
        ${detailRow('Debits recus', formatAmount(r.debit))}
        ${detailRow('Remboursements recus', formatAmount(r.refund))}
        ${detailRow('Resultat', verdict)}
      </div>`;
    }

    html += `<div class="detail-section">
      <h4>Commercant</h4>
      ${detailRow('Nom', sessionMerchant(s))}
      ${s.merchant_name && s.merchant_name !== sessionMerchant(s) ? detailRow('Identifiant', s.merchant_name) : ''}
      ${detailRow('Contrat', s.merchant_contract)}
      ${detailRow('MCC', s.merchant_category_code)}
      ${detailRow('ID', s.id_merchant)}
      ${detailRow('Enseigne', s.brand_label)}
    </div>`;

    // Transactions list
    const txs = (txData && txData.transactions) || [];
    html += `<div class="detail-section ticket-section">
      <h4>Transactions associees (${txs.length})</h4>`;
    if (txs.length > 0) {
      html += '<p class="panel-hint" style="margin-bottom:8px">Cliquez une transaction pour ouvrir son detail</p>';
      html += `<div style="overflow-x:auto"><table class="session-tx-table">
        <thead><tr>
          <th>Date</th><th class="amount">Montant</th><th class="amount">Pourboire</th><th>Type</th>
          <th>Statut</th><th>Reseau</th><th>Carte</th><th>Saisie</th>
          <th><span class="sr-only">Ouvrir</span></th>
        </tr></thead><tbody>`;
      txs.forEach(tx => {
        const refused = tx.transaction_status === 'REFUSED' ? ' refused' : '';
        html += `<tr class="session-tx-row${refused}" data-tx-uuid="${esc(tx.uuid)}"
                     title="Voir le detail de cette transaction">
          <td>${formatDate(tx.date_time)}</td>
          <td class="amount">${formatAmount(tx.amount)}</td>
          <td class="amount">${tx.tips_amount > 0 ? formatAmount(tx.tips_amount) : '-'}</td>
          <td>${esc(tx.transaction_type) || '-'}</td>
          <td>${statusBadge(tx.transaction_status)}</td>
          <td>${esc(tx.scheme) || '-'}</td>
          <td class="cell-mono">${esc(tx.mean_of_payment) || '-'}</td>
          <td>${esc(tx.input_mode) || '-'}</td>
          ${SESSION_OPEN_CELL}
        </tr>`;
      });
      html += '</tbody></table></div>';
    } else {
      html += '<p style="color:var(--text-dim);font-size:13px;padding:12px 0">Aucune transaction trouvee pour ce terminal sur cette periode</p>';
    }
    html += '</div>';

    if (s.full_receipt) {
      html += `<div class="detail-section ticket-section">
        <h4>Ticket de telecollecte</h4>
        <div class="ticket">${esc(s.full_receipt)}</div>
      </div>`;
    }

    html += '</div>';

    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modalOverlay').classList.add('active');
  }

  function detailRow(label, value) {
    const v = value != null && value !== '' && value !== 'null' ? esc(String(value)) : '-';
    return `<div class="detail-row"><span class="label">${esc(label)}</span><span class="val">${v}</span></div>`;
  }

  function closeModal() {
    document.getElementById('modalOverlay').classList.remove('active');
    document.querySelector('#modalOverlay .modal').classList.remove('modal-wide');
  }

  // --- Sessions ---

  function toggleSessSplit() {
    sessSplitByApp = !sessSplitByApp;
    const btn = document.getElementById('sessSplitBtn');
    if (btn) btn.classList.toggle('active', sessSplitByApp);
    renderSessionThead();
    loadSessions();
  }

  // Le nombre de transactions est le vrai point d'entree vers leur liste :
  // on le presente comme une action et non comme un chiffre de plus.
  function sessionTxCount(s) {
    const n = s.nb_trs || 0;
    if (!n) return '<span style="color:var(--text-dim)">0</span>';
    return `<span class="tx-count">${n}</span>`;
  }

  // La derniere colonne ne porte pas de donnee : elle signale que la ligne
  // s'ouvre. Sans elle, rien n'indiquait qu'une remise est cliquable, alors
  // que c'est le seul chemin vers ses transactions.
  const SESSION_OPEN_CELL =
    '<td class="row-open" aria-hidden="true">&rsaquo;</td>';

  // Rapprochement remise / transactions (calcule par l'API). Rien n'est
  // affiche quand tout concorde : seul l'ecart merite l'attention. Le badge
  // vit dans la cellule Statut, presente dans les trois gabarits de ligne, pour
  // ne pas ajouter une colonne a garder alignee.
  function reconGapText(r) {
    const parts = [];
    if (r.debit_gap) parts.push('debits : ' + formatAmount(r.debit_gap));
    if (r.refund_gap) parts.push('remboursements : ' + formatAmount(r.refund_gap));
    return parts.join(', ');
  }

  function reconBadge(r) {
    if (!r || (r.status !== 'ecart' && r.status !== 'absent')) return '';
    const title = r.status === 'absent'
      ? 'Aucune transaction recue pour cette remise : les IPN sont peut-etre perdues'
      : 'Ecart entre la remise et les transactions recues (' + reconGapText(r) + ')';
    const label = r.status === 'absent' ? 'Sans IPN' : 'Ecart';
    return `<span class="badge badge-warn recon-badge" title="${esc(title)}">${label}</span>`;
  }

  function renderSessionThead() {
    const thead = document.getElementById('sessThead');
    const scheme = sessSplitByApp ? '<th>Reseau</th>' : '';
    thead.innerHTML =
      '<tr><th>Date</th><th>Session</th><th>Terminal</th><th>Commercant</th>' + scheme +
      '<th class="amount">Nb TX</th><th class="amount">Debit</th>' +
      '<th class="amount">Remboursement</th><th>Statut</th>' +
      '<th><span class="sr-only">Ouvrir</span></th></tr>';
  }

  function loadSessions() {
    return guard('Chargement des remises', () => withPendingState('sessBody', renderSessions));
  }

  async function renderSessions() {
    let url = '/api/sessions?page=' + sessPage + '&limit=50';
    if (sessSplitByApp) url += '&splitByApp=1';
    const data = await api(url);
    const tbody = document.getElementById('sessBody');
    const colCount = sessSplitByApp ? 10 : 9;
    const openHint = 'Voir le detail de la remise et ses transactions';

    if (data.sessions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${colCount}">
        <div class="empty-state">
          <div class="icon">&#128230;</div>
          <h3>Aucune remise</h3>
          <p>Les sessions de reglement apparaitront ici</p>
        </div>
      </td></tr>`;
    } else if (sessSplitByApp) {
      let html = '';
      data.sessions.forEach(s => {
        const apps = s.applications || [];
        if (apps.length > 0) {
          // One row per application
          apps.forEach((app, i) => {
            const isFirst = i === 0;
            html += `<tr class="sess-app-row" data-session-id="${esc(s.id)}" title="${openHint}">
              <td>${isFirst ? formatDate(s.session_date_time) : ''}</td>
              <td>${isFirst ? esc(s.session_number) : ''}</td>
              <td>${isFirst ? (esc(sessionTerminal(s)) || '-') : ''}</td>
              <td>${isFirst ? (esc(sessionMerchant(s)) || '-') : ''}</td>
              <td><span class="badge badge-scheme">${esc(app.scheme)}</span></td>
              <td class="amount">${app.nb_trs}</td>
              <td class="amount">${formatAmount(app.total_debit)}</td>
              <td class="amount">${formatAmount(app.total_refund)}</td>
              <td>${isFirst ? (esc(s.status) || '-') + reconBadge(s.reconciliation) : ''}</td>
              ${isFirst ? SESSION_OPEN_CELL : '<td></td>'}
            </tr>`;
          });
        } else {
          // No application data - show session totals as fallback
          html += `<tr data-session-id="${esc(s.id)}" title="${openHint}">
            <td>${formatDate(s.session_date_time)}</td>
            <td>${esc(s.session_number)}</td>
            <td>${esc(sessionTerminal(s)) || '-'}</td>
            <td>${esc(sessionMerchant(s)) || '-'}</td>
            <td><span style="color:var(--text-dim)">-</span></td>
            <td class="amount">${sessionTxCount(s)}</td>
            <td class="amount">${formatAmount(s.total_amount_debit)}</td>
            <td class="amount">${formatAmount(s.total_amount_refund)}</td>
            <td>${esc(s.status) || '-'}${reconBadge(s.reconciliation)}</td>
            ${SESSION_OPEN_CELL}
          </tr>`;
        }
      });
      tbody.innerHTML = html;
    } else {
      tbody.innerHTML = data.sessions.map(s => `
        <tr data-session-id="${esc(s.id)}" title="${openHint}">
          <td>${formatDate(s.session_date_time)}</td>
          <td>${esc(s.session_number)}</td>
          <td>${esc(sessionTerminal(s)) || '-'}</td>
          <td>${esc(sessionMerchant(s)) || '-'}</td>
          <td class="amount">${sessionTxCount(s)}</td>
          <td class="amount">${formatAmount(s.total_amount_debit)}</td>
          <td class="amount">${formatAmount(s.total_amount_refund)}</td>
          <td>${esc(s.status) || '-'}${reconBadge(s.reconciliation)}</td>
          ${SESSION_OPEN_CELL}
        </tr>
      `).join('');
    }

    document.getElementById('sessInfo').textContent = `${data.total} remise${data.total !== 1 ? 's' : ''}`;
    const sessCount = document.getElementById('countSessions');
    if (sessCount) sessCount.textContent = data.total;
    renderPagination('sessPagination', data.page, data.pages, (p) => { sessPage = p; loadSessions(); });
  }

  // --- Journal des notifications ---

  // created_at vient de SQLite en UTC sans fuseau ("2026-12-04 09:15:00").
  function formatUtc(value) {
    if (!value) return '-';
    const d = new Date(String(value).replace(' ', 'T') + 'Z');
    return isNaN(d) ? String(value) : d.toLocaleString('fr-FR');
  }

  function formatSize(bytes) {
    if (!bytes) return '-';
    return bytes < 1024 ? bytes + ' o' : (bytes / 1024).toFixed(1).replace('.', ',') + ' Ko';
  }

  function notifResult(n) {
    if (n.http_status !== 200) {
      return `<span class="status status-ko">${esc(n.processing_notes) || 'Erreur'}</span>`;
    }
    if (n.issue) {
      return '<span class="status status-ko">Aucune transaction exploitable</span>';
    }
    return `<span class="cell-mono">${esc(n.processing_notes) || '-'}</span>`;
  }

  function loadNotifications() {
    return guard('Chargement du journal', () => withPendingState('notifBody', renderNotifications));
  }

  async function renderNotifications() {
    let url = '/api/notifications?page=' + notifPage + '&limit=50';
    const type = document.getElementById('notifType').value;
    if (type) url += '&type=' + encodeURIComponent(type);
    if (notifIssuesOnly) url += '&issues=1';
    const data = await api(url);
    const tbody = document.getElementById('notifBody');

    if (data.notifications.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7">
        <div class="empty-state">
          <div class="icon">&#9776;</div>
          <h3>${notifIssuesOnly ? 'Rien a regarder' : 'Aucune notification'}</h3>
          <p>${notifIssuesOnly ? 'Aucun rejet, aucune erreur, aucune notification vide' : 'Les notifications recues de Nepting apparaitront ici'}</p>
        </div>
      </td></tr>`;
    } else {
      tbody.innerHTML = data.notifications.map(n => `
        <tr class="${n.issue ? 'notif-issue' : ''}">
          <td>${esc(formatUtc(n.created_at))}</td>
          <td><span class="badge">${esc(n.notification_type)}</span></td>
          <td class="cell-mono">${esc(n.http_status)}</td>
          <td>${notifResult(n)}</td>
          <td class="cell-mono">${esc(n.source_ip) || '-'}</td>
          <td class="amount">${formatSize(n.size)}</td>
          <td class="notif-actions">
            ${n.replayable ? `<button class="btn btn-small" data-action="showNotification" data-id="${esc(n.id)}">Voir</button>
            <button class="btn btn-small btn-info" data-action="replayNotification" data-id="${esc(n.id)}">Rejouer</button>` : ''}
          </td>
        </tr>
      `).join('');
    }

    document.getElementById('notifInfo').textContent =
      `${data.total} notification${data.total !== 1 ? 's' : ''}` +
      (data.issueCount ? ` dont ${data.issueCount} a regarder` : '');
    const count = document.getElementById('countNotifIssues');
    if (count) count.textContent = data.issueCount ? data.issueCount : '';
    renderPagination('notifPagination', data.page, data.pages, (p) => { notifPage = p; loadNotifications(); });
  }

  function toggleNotifIssues() {
    notifIssuesOnly = !notifIssuesOnly;
    document.getElementById('notifIssuesBtn').classList.toggle('active', notifIssuesOnly);
    notifPage = 1;
    loadNotifications();
  }

  function showNotification(id) {
    return guard('Chargement de la notification', async () => {
      const n = await api('/api/notifications/' + encodeURIComponent(id));
      let pretty = n.raw_body || '';
      try { pretty = JSON.stringify(JSON.parse(n.raw_body), null, 2); } catch (e) { /* corps brut */ }

      document.getElementById('modalTitle').textContent =
        'Notification ' + n.notification_type + ' #' + n.id;
      document.getElementById('modalBody').innerHTML = `
        <div class="detail-grid">
          <div class="detail-section">
            <h4>Reception</h4>
            ${detailRow('Recue le', formatUtc(n.created_at))}
            ${detailRow('Source', n.source_ip)}
            ${detailRow('Reponse HTTP', n.http_status)}
            ${detailRow('Resultat', n.processing_notes)}
          </div>
          <div class="detail-section ticket-section">
            <h4>Contenu recu</h4>
            <pre class="raw-json">${esc(pretty)}</pre>
            <div style="margin-top:12px">
              <button class="btn btn-small btn-info" data-action="replayNotification" data-id="${esc(n.id)}">Rejouer cette notification</button>
            </div>
          </div>
        </div>`;
      document.getElementById('modalOverlay').classList.add('active');
    });
  }

  // Le rejeu re-ingere la notification dans la base locale (upsert par fusion :
  // sans risque de doublon). Il n'envoie rien vers l'exterieur.
  function replayNotification(id) {
    if (!window.confirm('Rejouer la notification #' + id + ' ? Elle sera re-ingeree dans la base.')) {
      return Promise.resolve();
    }
    return guard('Rejeu de la notification', async () => {
      const r = await apiSend('/api/replay/' + encodeURIComponent(id), 'POST');
      const detail = r.sessionId !== undefined
        ? `remise ${r.sessionId}, ${r.txInserted || 0} transaction(s) ajoutee(s), ${r.txUpdated || 0} mise(s) a jour`
        : `${r.inserted || 0} transaction(s) ajoutee(s), ${r.updated || 0} mise(s) a jour`;
      window.alert('Notification #' + id + ' rejouee : ' + detail + '.');
      await Promise.all([loadNotifications(), loadStats()]);
    });
  }

  // --- Charts ---

  function loadCharts() {
    return guard('Chargement des graphiques', renderCharts);
  }

  // Chart.js mesure le canvas a la creation : si une carte est restee en mode
  // tableau, son canvas est masque et le graphique naitrait avec une taille
  // nulle. On repasse donc toutes les cartes en mode graphique avant de tracer.
  function resetChartTables() {
    document.querySelectorAll('.chart-container.showing-table')
      .forEach(card => card.classList.remove('showing-table'));
    document.querySelectorAll('.chart-table.open')
      .forEach(table => table.classList.remove('open'));
    document.querySelectorAll('[data-action="toggleChartTable"]').forEach(btn => {
      btn.classList.remove('active');
      btn.textContent = 'Tableau';
    });
  }

  async function renderCharts() {
    resetChartTables();
    const [daily, schemes, terminals] = await Promise.all([
      api('/api/stats/daily?days=30'),
      api('/api/stats/schemes'),
      api('/api/stats/terminals')
    ]);

    const colors = getChartColors();
    const chrome = chartChrome(colors);

    // --- Volume quotidien : colonnes empilees ---
    // Accepte / refuse est un etat, pas une identite : ce sont les couleurs de
    // statut (reservees), jamais des teintes de serie.
    const dailyData = daily.slice().reverse();
    const dailyLabels = dailyData.map(d => d.day.slice(6, 8) + '/' + d.day.slice(4, 6));

    if (chartDaily) chartDaily.destroy();
    chartDaily = new Chart(document.getElementById('chartDaily'), {
      type: 'bar',
      data: {
        labels: dailyLabels,
        datasets: [
          {
            label: 'Acceptees',
            data: dailyData.map(d => d.accepted),
            backgroundColor: colors.good
          },
          {
            label: 'Refusees',
            data: dailyData.map(d => d.refused),
            backgroundColor: colors.critical
          }
        ].map(ds => Object.assign(ds, {
          // Ecart de 2px dans la couleur de la surface : c'est le blanc qui
          // separe les segments, pas un contour dessine autour des marques.
          borderColor: colors.surface,
          borderWidth: 2,
          borderRadius: 4,
          borderSkipped: false,
          maxBarThickness: 24
        }))
      },
      options: {
        // Le canvas vit dans un conteneur de hauteur fixe (.chart-box) :
        // conserver le ratio ferait deborder ou ecraser le graphique.
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: axisStyle(colors, { stacked: true, grid: { display: false } }),
          y: axisStyle(colors, { stacked: true, beginAtZero: true })
        },
        plugins: chrome
      }
    });

    renderChartTable('tableDaily',
      ['Jour', 'Acceptees', 'Refusees', 'Total'],
      dailyData.map(d => [
        d.day.slice(6, 8) + '/' + d.day.slice(4, 6) + '/' + d.day.slice(0, 4),
        d.accepted, d.refused, d.count
      ]), [1, 2, 3]);

    // --- Repartition par reseau : barres horizontales ---
    // Comparer quatre a six parts se fait mieux le long d'un axe commun que sur
    // des arcs, dont on juge mal les angles. Au-dela de 6 classes les teintes
    // adjacentes se confondent, la queue est donc repliee sur "Autres".
    const MAX_SLICES = 6;
    let sliceData = schemes.slice(0, MAX_SLICES).map(s => ({ scheme: s.scheme, count: s.count }));
    if (schemes.length > MAX_SLICES) {
      const rest = schemes.slice(MAX_SLICES).reduce((sum, s) => sum + s.count, 0);
      sliceData = sliceData.slice(0, MAX_SLICES - 1);
      sliceData.push({ scheme: 'Autres', count: rest + schemes[MAX_SLICES - 1].count });
    }

    if (chartSchemes) chartSchemes.destroy();
    chartSchemes = new Chart(document.getElementById('chartSchemes'), {
      type: 'bar',
      data: {
        labels: sliceData.map(s => s.scheme),
        datasets: [{
          label: 'Transactions',
          data: sliceData.map(s => s.count),
          // La couleur suit le reseau, jamais son rang : un filtre qui change
          // le nombre de barres ne doit pas repeindre les survivantes.
          backgroundColor: sliceData.map((s, i) => colors.series[i]),
          borderRadius: 4,
          borderSkipped: false,
          maxBarThickness: 22
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: axisStyle(colors, { beginAtZero: true }),
          y: axisStyle(colors, { grid: { display: false } })
        },
        // Une barre par reseau, chacune etiquetee sur l'axe : la legende
        // repeterait l'axe.
        plugins: { legend: { display: false }, tooltip: chrome.tooltip }
      }
    });

    const schemeTotal = schemes.reduce((sum, s) => sum + s.count, 0) || 1;
    renderChartTable('tableSchemes',
      ['Reseau', 'Transactions', 'Part', 'Montant net'],
      schemes.map(s => [
        s.scheme, s.count,
        (s.count / schemeTotal * 100).toFixed(1).replace('.', ',') + ' %',
        formatAmount(s.amount)
      ]), [1, 2, 3]);

    // --- Activite par terminal : barres horizontales ---
    // Une seule serie : une seule couleur pour toutes les barres, et pas de
    // legende (le titre dit deja ce qui est trace).
    if (chartTerminals) chartTerminals.destroy();
    chartTerminals = new Chart(document.getElementById('chartTerminals'), {
      type: 'bar',
      data: {
        labels: terminals.map(t => terminalName(t)),
        datasets: [{
          label: 'Transactions',
          data: terminals.map(t => t.count),
          backgroundColor: colors.series[0],
          borderRadius: 4,
          maxBarThickness: 24
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: axisStyle(colors, { beginAtZero: true }),
          y: axisStyle(colors, { grid: { display: false } })
        },
        plugins: { legend: { display: false }, tooltip: chrome.tooltip }
      }
    });

    // Nom cliquable : ouvre la fiche du TPE. Enseigne en fin de ligne.
    renderChartTable('tableTerminals',
      ['Terminal', 'N. serie', 'Transactions', 'Montant net', 'Enseigne'],
      terminals.map(t => [
        { html: `<button type="button" class="link-btn" data-action="terminalInfo" data-serial="${esc(t.serial_number)}">${esc(terminalName(t))}</button>` },
        t.serial_number, t.count, formatAmount(t.amount), merchantBrand(t.id_merchant) || '-'
      ]), [2, 3]);
  }

  // Jumeau tabulaire de chaque graphique : aucune valeur n'est accessible
  // uniquement par la couleur ou par une infobulle.
  // numeric : indices des colonnes chiffrees, alignees a droite (montants,
  // nombres, parts) pour se lire en colonne.
  function renderChartTable(id, headers, rows, numeric = []) {
    const container = document.getElementById(id);
    if (!container) return;
    if (rows.length === 0) {
      container.innerHTML = '<p style="font-size:13px;color:var(--text-dim)">Aucune donnee</p>';
      return;
    }
    const cls = i => (numeric.includes(i) ? ' class="amount"' : '');
    container.innerHTML = '<table><thead><tr>' +
      headers.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('') +
      '</tr></thead><tbody>' +
      // { html } : cellule deja echappee par l'appelant (bouton, lien).
      rows.map(r => '<tr>' + r.map((c, i) => `<td${cls(i)}>${c && typeof c === 'object' ? c.html : esc(c)}</td>`).join('') + '</tr>').join('') +
      '</tbody></table>';
  }

  function toggleChartTable(button) {
    const container = document.getElementById(button.dataset.chartTable);
    const card = button.closest('.chart-container');
    if (!container || !card) return;
    const open = container.classList.toggle('open');
    card.classList.toggle('showing-table', open);
    button.classList.toggle('active', open);
    button.textContent = open ? 'Graphique' : 'Tableau';
  }

  // --- Pagination ---

  function renderPagination(containerId, page, pages, callback) {
    const container = document.getElementById(containerId);
    if (pages <= 1) { container.innerHTML = ''; return; }

    container.innerHTML = `
      <button ${page <= 1 ? 'disabled' : ''} data-page="${page - 1}">&laquo; Prec</button>
      <span class="page-info">Page ${page} / ${pages}</span>
      <button ${page >= pages ? 'disabled' : ''} data-page="${page + 1}">Suiv &raquo;</button>
    `;

    container.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = parseInt(btn.dataset.page);
        if (p >= 1 && p <= pages) callback(p);
      });
    });
  }

  // --- Tabs ---

  // Le rail ne dit pas ou l'on se trouve une fois la page defilee : l'en-tete
  // reprend donc la section courante.
  const TAB_TITLES = {
    transactions: ['Suivi', 'Transactions'],
    sessions: ['Suivi', 'Remises'],
    stats: ['Suivi', 'Statistiques'],
    breakdown: ['Suivi', 'Ventilations'],
    notifications: ['Administration', 'Journal des notifications'],
    settings: ['Administration', 'Configuration']
  };

  function initTabs() {
    document.querySelectorAll('.tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('section-' + tab.dataset.tab).classList.add('active');

        // Le filtre global ne concerne pas le journal ni la configuration.
        document.getElementById('scopeFilters').hidden = ['notifications', 'settings'].includes(tab.dataset.tab);
        closeMerchantPicker();
        closeTerminalPicker();

        const title = TAB_TITLES[tab.dataset.tab];
        if (title) {
          document.getElementById('pageEyebrow').textContent = title[0];
          document.getElementById('pageTitle').textContent = title[1];
        }

        if (tab.dataset.tab === 'sessions') loadSessions();
        if (tab.dataset.tab === 'stats') loadCharts();
        if (tab.dataset.tab === 'breakdown') loadBreakdown();
        if (tab.dataset.tab === 'notifications') loadNotifications();
        if (tab.dataset.tab === 'settings') loadSettings();
      });
    });
  }

  // --- Auto-refresh ---

  function startRefresh() {
    refreshTimer = setInterval(() => {
      loadStats();
      const activeTab = document.querySelector('.tab.active').dataset.tab;
      if (activeTab === 'transactions') {
        loadTransactions();
      } else if (activeTab === 'sessions') {
        loadSessions();
      } else if (activeTab === 'breakdown') {
        loadBreakdown();
      } else if (activeTab === 'notifications') {
        loadNotifications();
      }
      // Charts don't auto-refresh (no need, they show historical data)
      updateTimestamp();
    }, REFRESH_INTERVAL);
  }

  function updateTimestamp() {
    document.getElementById('lastUpdate').textContent =
      'MAJ ' + new Date().toLocaleTimeString('fr-FR');
  }

  // --- Logout ---

  function logout() {
    window.location.href = '/logout';
  }

  // --- Keyboard ---

  function initKeyboard() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeColumnChooser();
        closeMerchantPicker();
        closeTerminalPicker();
        closeModal();
      }
    });
    document.getElementById('modalOverlay').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeModal();
    });
    document.getElementById('filterSearch').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyFilters();
    });
    document.getElementById('filterTerminalList').addEventListener('change', () => {
      setTerminalSelection([...document.querySelectorAll('#filterTerminalList input:checked')].map(i => i.value));
      onScopeFilterChange();
    });
    document.getElementById('filterMerchantList').addEventListener('change', () => {
      setMerchantSelection([...document.querySelectorAll('#filterMerchantList input:checked')].map(i => i.value));
      onScopeFilterChange();
    });
    document.addEventListener('click', (e) => {
      const picker = document.getElementById('filterMerchantPicker');
      if (picker && !picker.contains(e.target)) closeMerchantPicker();
      const tPicker = document.getElementById('filterTerminalPicker');
      if (tPicker && !tPicker.contains(e.target)) closeTerminalPicker();
    });
    document.addEventListener('click', (e) => {
      const wrapper = document.getElementById('columnChooserWrapper');
      if (wrapper && !wrapper.contains(e.target)) {
        closeColumnChooser();
      }
    });
  }

  // --- Delegation d'evenements ---
  // Les gestionnaires etaient poses en attributs onclick="App.x('...')", ce qui
  // melait donnees et code (une apostrophe dans un uuid ou un id commercant
  // suffisait a injecter du JavaScript) et interdisait toute CSP stricte.
  // Tout passe desormais par des attributs data-* et des ecouteurs delegues.

  const ACTIONS = {
    applyFilters: () => applyFilters(),
    resetFilters: () => resetFilters(),
    clearFilter: (el) => clearFilter(el.dataset.filter),
    resetColumns: () => resetColumns(),
    toggleColumnChooser: () => toggleColumnChooser(),
    toggleMerchantPicker: () => toggleMerchantPicker(),
    clearMerchantPicker: () => { setMerchantSelection([]); onScopeFilterChange(); },
    clearScopeFilter: () => clearScopeFilter(),
    toggleTheme: () => toggleTheme(),
    toggleSessSplit: () => toggleSessSplit(),
    exportCSV: () => exportCSV(),
    logout: () => logout(),
    closeModal: () => closeModal(),
    addMerchant: () => addMerchant(),
    toggleNotifIssues: () => toggleNotifIssues(),
    showNotification: (el) => showNotification(el.dataset.id),
    replayNotification: (el) => replayNotification(el.dataset.id),
    deleteMerchant: (el) => deleteMerchant(el.dataset.id),
    merchantInfo: (el) => showMerchantInfo(el.dataset.merchantId, el.dataset.merchantLabel),
    terminalInfo: (el) => showTerminalInfo(el.dataset.serial),
    terminalInfoSelected: () => showTerminalInfo(selectedTerminals()[0]),
    toggleTerminalPicker: () => toggleTerminalPicker(),
    clearTerminalPicker: () => { setTerminalSelection([]); onScopeFilterChange(); },
    txDetail: (el) => showDetail(el.dataset.uuid),
    addNote: () => addNote(),
    deleteNote: (el) => deleteNote(el.dataset.id),
    sessionDetail: (el) => showSessionDetail(Number(el.dataset.id)),
    toggleChartTable: (el) => toggleChartTable(el),
    exportBreakdown: () => exportBreakdown(),
    exportBreakdownPdf: () => exportBreakdownPdf(),
    manageMerges: () => openMergeManager(),
    newMerge: () => guard('Chargement des contrats', () => renderMergeEditor(-1)),
    editMerge: (el) => guard('Chargement des contrats', () => renderMergeEditor(Number(el.dataset.index))),
    cancelMerge: () => { mergeEditing = null; document.getElementById('modalTitle').textContent = 'Fusions de contrats'; renderMergeManager(); },
    saveMerge: () => saveMerge(),
    deleteMerge: (el) => deleteMerge(Number(el.dataset.index)),
    manageFavorite: () => openFavoriteSettings(),
    newFavMerge: () => guard('Chargement des contrats', () => renderFavMergeEditor(-1)),
    editFavMerge: (el) => guard('Chargement des contrats', () => renderFavMergeEditor(Number(el.dataset.index))),
    cancelFavMerge: () => backToFavoriteSettings(),
    saveFavMerge: () => saveFavMerge(),
    deleteFavMerge: (el) => deleteFavMerge(Number(el.dataset.index)),
    resetFavMerges: () => resetFavMerges(),
    manageWorkspaces: () => openWorkspaceManager(),
    newWorkspace: () => guard('Chargement des commerçants', () => renderWorkspaceEditor(null)),
    editWorkspace: (el) => guard('Chargement des commerçants', () =>
      renderWorkspaceEditor(workspaces.find(w => String(w.id) === el.dataset.id))),
    cancelWorkspace: () => openWorkspaceManager(),
    saveWorkspace: () => saveWorkspace(),
    deleteWorkspace: (el) => deleteWorkspace(el.dataset.id),
    useWorkspace: (el) => switchWorkspace(el.dataset.id).then(renderWorkspaceManager)
  };

  function initActions() {
    document.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        const handler = ACTIONS[actionEl.dataset.action];
        if (handler) {
          e.preventDefault();
          handler(actionEl);
        }
        return;
      }

      const sortEl = e.target.closest('th.sortable[data-sort]');
      if (sortEl) {
        handleSort(sortEl.dataset.sort);
        return;
      }

      // Un lien "Remise" a l'interieur d'une ligne de transaction doit ouvrir
      // la remise, pas la transaction.
      const sessionEl = e.target.closest('[data-session-id]');
      if (sessionEl) {
        e.preventDefault();
        showSessionDetail(sessionEl.dataset.sessionId);
        return;
      }

      const txEl = e.target.closest('[data-tx-uuid]');
      if (txEl) {
        e.preventDefault();
        const uuid = txEl.dataset.txUuid;
        // Depuis les transactions d'une ventilation, le detail propose un
        // retour a la liste.
        detailBack = txEl.classList.contains('bd-tx-row') ? bdDrillLast : null;
        // Depuis le detail d'une remise : on referme avant d'ouvrir la
        // transaction, pour reutiliser la meme fenetre modale.
        if (txEl.classList.contains('session-tx-row')) {
          closeModal();
          setTimeout(() => showDetail(uuid), 200);
        } else {
          showDetail(uuid);
        }
      }
    });

    const notifType = document.getElementById('notifType');
    if (notifType) {
      notifType.addEventListener('change', () => { notifPage = 1; loadNotifications(); });
    }

    const passwordForm = document.getElementById('passwordForm');
    if (passwordForm) {
      passwordForm.addEventListener('submit', (e) => {
        e.preventDefault();
        changePassword();
      });
    }
  }

  // --- Settings ---

  function loadSettings() {
    return guard('Chargement de la configuration', renderSettings);
  }

  async function renderSettings() {
    const [merchants, monitoring] = await Promise.all([
      api('/api/merchants'),
      api('/api/monitoring')
    ]);

    const merchantsBody = document.getElementById('merchantsBody');
    if (merchants.length === 0) {
      merchantsBody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--text-dim)">Aucun ID commercant configure</td></tr>';
    } else {
      merchantsBody.innerHTML = merchants.map(m => `
        <tr>
          <td>${esc(m.label) || '-'}</td>
          <td style="font-family:monospace">${esc(m.merchant_id)}</td>
          <td><button class="btn btn-info btn-small" data-action="merchantInfo"
              data-merchant-id="${esc(m.merchant_id)}"
              data-merchant-label="${esc(m.label || m.merchant_id)}">&#9432; Info TPE</button></td>
          <td><button class="btn btn-danger btn-small" data-action="deleteMerchant"
              data-id="${esc(m.id)}">Supprimer</button></td>
        </tr>
      `).join('');
    }

    renderMonitoring(monitoring);
  }

  const HEALTH_LABELS = {
    database: ['Base de donnees', { ok: 'Lisible', error: 'Illisible' }],
    disk: ['Espace disque', { ok: 'Suffisant', low: 'Faible' }],
    backup: ['Sauvegarde', { ok: 'A jour', none: 'Aucune', stale: 'En retard', failed: 'En echec' }],
    ingestion: ['Reception Nepting', { ok: 'Acceptee', rejecting: 'Cle API refusee' }]
  };
  const DAY_NAMES = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];

  // Etat de sante, reglages des alertes et liste des sauvegardes (jusque-la
  // accessibles seulement par curl sur /api/backups). Remplace le panneau des
  // "serveurs Nepting", table retiree faute d'avoir jamais servi.
  function renderMonitoring(m) {
    const health = Object.entries(HEALTH_LABELS).map(([key, [label, states]]) => {
      const state = m.health.checks[key];
      // Backoffice plus ancien que le front (deploiement en cours) : pas de case vide.
      if (state === undefined) return '';
      const cls = state === 'ok' ? 'status-ok' : (state === 'none' ? 'status-unknown' : 'status-ko');
      return `<div class="health-item">
        <div class="label">${label}</div>
        <span class="status ${cls}">${esc(states[state] || state)}</span>
      </div>`;
    }).join('');

    const c = m.config;
    const silence = c.silenceHours
      ? `apres ${c.silenceHours} h sans notification, de ${c.activeHours.start} h a ${c.activeHours.end} h (${c.activeDays.map(d => DAY_NAMES[d]).join(', ')})`
      : 'desactivee (ALERT_SILENCE_HOURS)';

    const files = m.backups.files;
    const backupRows = files.length === 0
      ? '<tr><td colspan="3" style="text-align:center;color:var(--text-dim)">Aucune sauvegarde</td></tr>'
      : files.map(f => `<tr>
          <td class="cell-mono">${esc(f.file)}</td>
          <td>${esc(new Date(f.mtime).toLocaleString('fr-FR'))}</td>
          <td class="amount">${formatSize(f.size)}</td>
        </tr>`).join('');

    document.getElementById('monitoringBody').innerHTML = `
      <div class="health-grid">${health}</div>
      <div class="monitoring-section">
        <h3>Alertes</h3>
        ${detailRow('Envoi', c.webhookConfigured ? 'Webhook configure (ALERT_WEBHOOK_URL)' : 'Aucun webhook : alertes visibles ici et dans les logs seulement')}
        ${detailRow('Verification', 'toutes les ' + c.checkMinutes + ' min')}
        ${detailRow('Silence des TPE', silence)}
        ${detailRow('Seuil disque', c.diskMinFreeMb + ' Mo libres')}
        ${detailRow('Alertes en cours', m.alerts.length ? m.alerts.map(a => a.title).join(', ') : 'aucune')}
      </div>
      <div class="monitoring-section">
        <h3>Sauvegardes</h3>
        <p class="hint">Quotidienne a ${esc(m.backups.hour)} h, conservee ${esc(m.backups.retentionDays)} jours (la plus recente toujours gardee).</p>
        ${m.backups.lastFailure ? `<p class="settings-msg error">Dernier echec : ${esc(m.backups.lastFailure.error)}</p>` : ''}
        <table class="settings-table">
          <thead><tr><th>Fichier</th><th>Date</th><th class="amount">Taille</th></tr></thead>
          <tbody>${backupRows}</tbody>
        </table>
      </div>`;
  }

  // Les mutations ignoraient totalement le resultat de fetch : un rejet du
  // serveur (validation, session expiree) passait inapercu.
  function addMerchant() {
    return guard('Ajout du commercant', async () => {
      const merchantId = document.getElementById('merchantId').value.trim();
      const label = document.getElementById('merchantLabel').value.trim();
      if (!merchantId) return;
      await apiSend('/api/merchants', 'POST', { merchantId, label });
      document.getElementById('merchantId').value = '';
      document.getElementById('merchantLabel').value = '';
      await renderSettings();
    });
  }

  function deleteMerchant(id) {
    return guard('Suppression du commercant', async () => {
      await apiSend('/api/merchants/' + encodeURIComponent(id), 'DELETE');
      await renderSettings();
    });
  }

  // --- Fiche terminal ---
  // Tout ce qui concerne un TPE : identite et commercant, activite des 30
  // derniers jours, 20 dernieres transactions, 10 dernieres remises avec
  // leur rapprochement. Ouverte depuis le tableau Terminaux, le detail d'une
  // transaction ou le bouton "Fiche" du filtre Terminal.
  function showTerminalInfo(serial) {
    if (!serial) return Promise.resolve();
    return guard('Chargement du TPE', () => renderTerminalInfo(serial));
  }

  async function renderTerminalInfo(serial) {
    // Sans espace ni filtre : la fiche montre le TPE entier (le perimetre de
    // l'utilisateur s'applique toujours cote serveur).
    const t = await api('/api/terminals/' + encodeURIComponent(serial), { noWorkspace: true });
    const name = terminalName(t);
    document.getElementById('modalTitle').textContent = 'Fiche TPE - ' + name;
    const l30 = t.last30 || {};
    const rate = l30.count ? (l30.refused / l30.count * 100).toFixed(1).replace('.', ',') + ' %' : '-';
    const merchant = (t.label || t.merchant || '') + (t.id_merchant ? ' · ' + t.id_merchant : '');

    let html = '<div class="detail-grid">';
    html += `<div class="detail-section"><h4>Terminal</h4>
      ${detailRow('N serie', t.serial_number)}
      ${detailRow('Modele', t.model)}
      ${detailRow('Alias', t.pos_alias)}
      ${detailRow('NLPA', t.nlpa)}
      ${detailRow('Application', t.application_name)}
      ${detailRow('Commerçant', merchant)}
      ${detailRow('Première transaction', t.first_transaction ? formatDate(t.first_transaction) : '')}
      ${detailRow('Dernière transaction', t.last_transaction ? formatDate(t.last_transaction) : '')}
    </div>`;
    html += `<div class="detail-section"><h4>30 derniers jours</h4>
      ${detailRow('Transactions', l30.count || 0)}
      ${detailRow('Acceptées', l30.accepted || 0)}
      ${detailRow('Refusées', (l30.refused || 0) + ' (' + rate + ')')}
      ${detailRow('Montant net', formatAmount(l30.net || 0))}
      ${detailRow('Jours d\'activité', l30.active_days || 0)}
    </div>`;
    html += '</div>';

    html += '<div class="detail-section"><h4>Dernières transactions</h4>';
    if (!t.transactions.length) {
      html += '<p class="ws-empty">Aucune transaction.</p>';
    } else {
      html += '<div class="table-scroll"><table class="session-tx-table"><thead><tr><th>Date</th><th class="amount">Montant</th>' +
        '<th>Type</th><th>Statut</th><th>Mode paiement</th></tr></thead><tbody>' +
        t.transactions.map(tx => `<tr class="clickable" data-action="txDetail" data-uuid="${esc(tx.uuid)}">
          <td>${formatDate(tx.date_time)}</td><td class="amount">${formatAmount(tx.amount)}</td>
          <td>${esc(tx.transaction_type) || '-'}</td><td>${statusBadge(tx.transaction_status)}</td>
          <td>${esc(paymentModeLabel(tx))}</td></tr>`).join('') +
        '</tbody></table></div>';
    }
    html += '</div>';

    html += '<div class="detail-section"><h4>Dernières remises</h4>';
    if (!t.sessions.length) {
      html += '<p class="ws-empty">Aucune remise reçue pour ce TPE.</p>';
    } else {
      html += '<div class="table-scroll"><table class="session-tx-table"><thead><tr><th>Date</th><th>Remise</th>' +
        '<th class="amount">Nb TX</th><th class="amount">Débit</th><th class="amount">Remboursement</th><th>Statut</th></tr></thead><tbody>' +
        t.sessions.map(s => `<tr class="clickable" data-action="sessionDetail" data-id="${Number(s.id)}">
          <td>${formatDate(s.session_date_time)}</td><td>${esc(s.session_number)}</td>
          <td class="amount">${esc(s.nb_trs)}</td><td class="amount">${formatAmount(s.total_amount_debit || 0)}</td>
          <td class="amount">${formatAmount(s.total_amount_refund || 0)}</td>
          <td>${esc(s.status) || '-'}${reconBadge(s.reconciliation)}</td></tr>`).join('') +
        '</tbody></table></div>';
    }
    html += '</div>';

    document.querySelector('#modalOverlay .modal').classList.add('modal-wide');
    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modalOverlay').classList.add('active');
  }

  function showMerchantInfo(merchantId, label) {
    return guard('Chargement des TPE', () => renderMerchantInfo(merchantId, label));
  }

  async function renderMerchantInfo(merchantId, label) {
    const info = await api('/api/merchants/' + encodeURIComponent(merchantId) + '/info');

    document.getElementById('modalTitle').textContent = 'Info TPE - ' + (label || merchantId);

    let html = '<div class="merchant-info-summary">';
    html += `<div class="stat-card" style="margin-bottom:20px">
      <div class="label">Nombre de TPE</div>
      <div class="value">${info.tpe_count}</div>
      <div class="sub">pour le commercant ${esc(merchantId)}</div>
    </div>`;
    html += '</div>';

    if (info.tpes.length === 0) {
      html += '<div class="empty-state" style="padding:30px"><div class="icon">&#128179;</div><h3>Aucun TPE trouve</h3><p>Aucune transaction enregistree pour ce commercant</p></div>';
    } else {
      html += '<table style="width:100%;border-collapse:collapse">';
      html += '<thead><tr>';
      html += '<th>Terminal</th><th>Modele</th><th>N Serie</th><th>Transactions</th><th>Derniere TX</th><th>Application Payment</th>';
      html += '</tr></thead><tbody>';
      info.tpes.forEach(t => {
        const appInfo = [];
        if (t.application_name) appInfo.push(esc(t.application_name));
        if (t.application_version) appInfo.push('v' + esc(t.application_version));
        const appStr = appInfo.length > 0 ? appInfo.join(' ') : '<span style="color:var(--text-dim)">-</span>';

        html += `<tr>
          <td>${esc(t.pos_alias) || '-'}</td>
          <td>${esc(t.model) || '-'}</td>
          <td style="font-family:monospace;font-size:12px">${esc(t.serial_number)}</td>
          <td>${t.tx_count}</td>
          <td>${formatDate(t.last_transaction)}</td>
          <td>${appStr}</td>
        </tr>`;
      });
      html += '</tbody></table>';
    }

    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modalOverlay').classList.add('active');
  }

  async function changePassword() {
    const msgEl = document.getElementById('passwordMsg');
    const oldPassword = document.getElementById('oldPassword').value;
    const newPassword = document.getElementById('newPassword').value;
    const confirmPassword = document.getElementById('confirmPassword').value;

    if (!oldPassword || !newPassword || !confirmPassword) {
      msgEl.textContent = 'Veuillez remplir tous les champs';
      msgEl.className = 'settings-msg error';
      return;
    }
    if (newPassword !== confirmPassword) {
      msgEl.textContent = 'Les mots de passe ne correspondent pas';
      msgEl.className = 'settings-msg error';
      return;
    }

    try {
      await apiSend('/change-password', 'POST', { oldPassword, newPassword });
      msgEl.textContent = 'Mot de passe modifie avec succes';
      msgEl.className = 'settings-msg success';
      document.getElementById('oldPassword').value = '';
      document.getElementById('newPassword').value = '';
      document.getElementById('confirmPassword').value = '';
    } catch (e) {
      msgEl.textContent = e.message || 'Erreur lors du changement';
      msgEl.className = 'settings-msg error';
    }
  }

  // --- Init ---

  async function init() {
    initTheme();
    initTabs();
    initKeyboard();
    initActions();
    loadVisibleColumns();
    renderTransactionThead();
    initWorkspaces();
    initBreakdown();
    // L'espace actif doit etre connu avant le premier chargement ; une liste
    // indisponible n'empeche pas le dashboard de s'afficher (tout le
    // perimetre).
    await guard('Chargement des préférences', loadViewPreferences);
    await guard('Chargement des espaces de travail', loadWorkspaces);
    // Les listes du filtre d'abord : le filtre enregistre n'est reapplique
    // qu'aux commercants et TPE encore presents, avant le premier chargement.
    await loadFilters();
    restoreScopeFilter();
    // guard() absorbe deja les erreurs : un appel en echec n'empeche plus les
    // deux autres de s'afficher.
    await Promise.all([loadStats(), loadTransactions()]);
    updateTimestamp();
    startRefresh();
  }

  document.addEventListener('DOMContentLoaded', init);

  // Expose uniquement ce qui reste utile depuis la console ; l'interface ne
  // depend plus de cet objet global.
  return {
    applyFilters, resetFilters, showDetail, showSessionDetail,
    closeModal, exportCSV, toggleTheme, logout, handleSort,
    changePassword, addMerchant, deleteMerchant,
    showNotification, replayNotification,
    showMerchantInfo,
    toggleColumnChooser, resetColumns,
    toggleSessSplit
  };
})();
