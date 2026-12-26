const express = require('express');
const db = require('../services/database');
const backup = require('../services/backup');
const monitoring = require('../services/monitoring');
const logger = require('../services/logger');
const workspaces = require('../services/workspaces');

// --- Ingestion handlers (applied with apiKeyAuth + rateLimit in server.js) ---

// Le journal etait ecrit AVANT le traitement avec un statut 200 code en dur,
// puis une seconde fois en cas d'echec : chaque erreur laissait deux lignes
// dont une marquee "succes". On journalise desormais une seule fois, avec le
// statut reellement renvoye.
function logSafely(type, body, ip, status, notes) {
  try {
    db.logNotification(type, body, ip, status, notes);
  } catch (err) {
    logger.error('Journalisation de la notification impossible', { error: err.message, type });
  }
}

function ingestTransaction(req, res) {
  const sourceIp = req.ip;
  try {
    const result = db.ingestIPN(req.body);
    logSafely('IPN', req.body, sourceIp, 200,
      `inserted=${result.inserted} updated=${result.updated} total=${result.total}`);
    logger.info('IPN ingested', {
      inserted: result.inserted, updated: result.updated, total: result.total, ip: sourceIp
    });
    // "status":"true" est la reponse attendue par l'IPN en mode simple
    // (spec : 2xx + Content-Type json + ce corps, sinon rejeu manuel).
    res.json({ status: 'true', success: true, ...result });
  } catch (err) {
    logger.error('IPN ingestion failed', { error: err.message, ip: sourceIp });
    logSafely('IPN', req.body, sourceIp, 500, err.message);
    // 5xx volontaire : Nepting rejoue automatiquement pendant 4h.
    res.status(500).json({ success: false, error: err.message });
  }
}

function ingestSession(req, res) {
  const sourceIp = req.ip;
  try {
    const result = db.ingestISN(req.body);
    logSafely('ISN', req.body, sourceIp, 200,
      `sessionId=${result.sessionId} txInserted=${result.txInserted} txUpdated=${result.txUpdated}`);
    logger.info('ISN ingested', {
      sessionId: result.sessionId, txInserted: result.txInserted, txUpdated: result.txUpdated, ip: sourceIp
    });
    res.json({ status: 'true', success: true, ...result });
  } catch (err) {
    logger.error('ISN ingestion failed', { error: err.message, ip: sourceIp });
    logSafely('ISN', req.body, sourceIp, 500, err.message);
    res.status(500).json({ success: false, error: err.message });
  }
}

// --- Dashboard router (protected by dashboardAuth in server.js) ---

const dashboardRouter = express.Router();

// Normalise une saisie du formulaire de configuration : chaine, sans espaces
// superflus, bornee en longueur.
function cleanText(value, maxLength) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.slice(0, maxLength);
}

const EXPORT_MAX_ROWS = parseInt(process.env.EXPORT_MAX_ROWS) || 50000;
const MAX_PAGE_SIZE = parseInt(process.env.MAX_PAGE_SIZE) || 500;

// Le nombre de lignes par page n'etait pas borne : ?limit=5000000 chargeait
// toute la table en memoire. L'export CSV reste le chemin prevu pour les gros
// volumes, plafonne par EXPORT_MAX_ROWS.
function pageParams(query, defaultLimit = 50) {
  const page = Math.max(1, parseInt(query.page) || 1);
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(query.limit) || defaultLimit));
  return { page, limit };
}

// Une cellule commencant par = + - @ (ou une tabulation) est interpretee comme
// une formule par Excel et LibreOffice. Les valeurs viennent des notifications :
// on les neutralise par une apostrophe, qui n'apparait pas a l'affichage.
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

// CSV export (must be before :uuid route)
dashboardRouter.get('/transactions/export', (req, res) => {
  try {
    const result = db.getTransactions({
      page: 1,
      limit: EXPORT_MAX_ROWS,
      status: req.query.status || null,
      type: req.query.type || null,
      scheme: req.query.scheme || null,
      merchant: req.query.merchant || null,
      terminal: req.query.terminal || null,
      dateFrom: req.query.dateFrom || null,
      dateTo: req.query.dateTo || null,
      search: req.query.search || null,
      // Le tri choisi dans l'interface etait envoye mais ignore ici.
      sortBy: req.query.sortBy || null,
      sortDir: req.query.sortDir || 'desc'
    });

    // L'export etait tronque silencieusement au-dela de la limite.
    if (result.total > result.transactions.length) {
      logger.warn('Export CSV tronque', { exported: result.transactions.length, total: result.total });
      res.setHeader('X-Export-Truncated', String(result.total - result.transactions.length));
    }

    const headers = ['Date', 'UUID', 'Montant (cts)', 'Pourboire (cts)', 'Type', 'Statut',
      'Statut Detail', 'Reseau', 'Carte', 'Saisie', 'Terminal', 'Modele', 'Commercant', 'Autorisation'];
    const rows = result.transactions.map(tx => [
      tx.date_time, tx.uuid, tx.amount, tx.tips_amount, tx.transaction_type,
      tx.transaction_status, tx.transaction_detailed_status, tx.scheme,
      tx.mean_of_payment, tx.input_mode, tx.serial_number, tx.model,
      tx.merchant, tx.authorisation_number
    ]);

    const csvContent = [headers, ...rows]
      .map(row => row.map(csvCell).join(';'))
      .join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="transactions_' + new Date().toISOString().slice(0, 10) + '.csv"');
    res.send('\uFEFF' + csvContent);
  } catch (err) {
    logger.error('Export CSV failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/transactions', (req, res) => {
  try {
    const result = db.getTransactions({
      ...pageParams(req.query),
      status: req.query.status || null,
      type: req.query.type || null,
      scheme: req.query.scheme || null,
      merchant: req.query.merchant || null,
      terminal: req.query.terminal || null,
      dateFrom: req.query.dateFrom || null,
      dateTo: req.query.dateTo || null,
      search: req.query.search || null,
      sortBy: req.query.sortBy || null,
      sortDir: req.query.sortDir || 'desc'
    });
    res.json(result);
  } catch (err) {
    logger.error('GET transactions failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/transactions/:uuid', (req, res) => {
  try {
    const tx = db.getTransaction(req.params.uuid);
    if (!tx) return res.status(404).json({ error: 'Transaction not found' });
    const me = noteAuthor(req);
    tx.notes = db.listTransactionNotes(tx.uuid).map(n => publicNote(n, me));
    res.json(tx);
  } catch (err) {
    logger.error('GET transaction failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// --- Remarques sur une transaction ---
// Auteur authentifie : l'utilisateur Nextcloud relaye par l'app (uid +
// nom affiche, voir serviceAuth) ou le compte de session du dashboard
// autonome. Jamais une valeur fournie par le corps de la requete.
function noteAuthor(req) {
  if (req.service) {
    return req.service.user ? { id: 'nc:' + req.service.user, name: req.service.userName || req.service.user } : null;
  }
  const user = req.session && req.session.user;
  return user ? { id: 'local:' + user, name: user } : null;
}

// author_id ne sort pas : le client recoit seulement "mine" pour afficher
// le bouton de suppression.
function publicNote(note, me) {
  return {
    id: note.id,
    author: note.author_name || note.author_id.replace(/^[a-z]+:/, ''),
    created_at: note.created_at,
    body: note.body,
    mine: !!me && note.author_id === me.id
  };
}

dashboardRouter.post('/transactions/:uuid/notes', (req, res) => {
  const author = noteAuthor(req);
  if (!author) return res.status(403).json({ error: 'Auteur non identifie' });
  const body = typeof (req.body && req.body.body) === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'Remarque vide' });
  if (body.length > db.NOTE_MAX_LENGTH) {
    return res.status(400).json({ error: `Remarque trop longue (${db.NOTE_MAX_LENGTH} caracteres maximum)` });
  }
  try {
    const tx = db.getTransaction(req.params.uuid);
    if (!tx) return res.status(404).json({ error: 'Transaction not found' });
    const note = db.addTransactionNote(tx.uuid, author, body);
    // Jamais le texte de la remarque dans les logs : il peut citer un porteur.
    logger.info('Remarque ajoutee', { uuid: tx.uuid, note: note.id, author: author.id });
    res.status(201).json(publicNote(note, author));
  } catch (err) {
    logger.error('POST note failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.delete('/transactions/:uuid/notes/:id', (req, res) => {
  const author = noteAuthor(req);
  if (!author) return res.status(403).json({ error: 'Auteur non identifie' });
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Identifiant invalide' });
  try {
    const tx = db.getTransaction(req.params.uuid);
    if (!tx) return res.status(404).json({ error: 'Transaction not found' });
    const result = db.deleteTransactionNote(tx.uuid, id, author.id);
    if (result === 'missing') return res.status(404).json({ error: 'Remarque introuvable' });
    if (result === 'forbidden') return res.status(403).json({ error: 'Seul l\'auteur peut supprimer sa remarque' });
    logger.info('Remarque supprimee', { uuid: tx.uuid, note: id, author: author.id });
    res.json({ success: true });
  } catch (err) {
    logger.error('DELETE note failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/sessions', (req, res) => {
  try {
    const result = db.getSessions({
      ...pageParams(req.query),
      splitByApp: req.query.splitByApp === '1'
    });
    res.json(result);
  } catch (err) {
    logger.error('GET sessions failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/sessions/:id', (req, res) => {
  try {
    const session = db.getSession(parseInt(req.params.id));
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json(session);
  } catch (err) {
    logger.error('GET session failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/sessions/:id/transactions', (req, res) => {
  try {
    const session = db.getSession(parseInt(req.params.id));
    if (!session) return res.status(404).json({ error: 'Session not found' });
    const transactions = db.getSessionTransactions(parseInt(req.params.id));
    res.json({ transactions, total: transactions.length });
  } catch (err) {
    logger.error('GET session transactions failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/stats', (req, res) => {
  try {
    const stats = db.getStats();
    const terminalData = db.getStatsTerminals();

    const refusalThreshold = parseInt(process.env.REFUSAL_RATE_THRESHOLD) || 30;
    const inactiveHours = parseInt(process.env.TERMINAL_INACTIVE_HOURS) || 4;
    const refusalRate = stats.total > 0 ? (stats.refused / stats.total * 100) : 0;

    const now = Date.now();
    const inactiveTerminals = terminalData.filter(t => {
      // date_time est l'heure locale du terminal : neptingToMillis l'interprete
      // dans le fuseau du serveur (TZ), sinon un decalage de 2h en France
      // faussait un seuil exprime en heures.
      const ms = db.neptingToMillis(t.last_transaction);
      if (ms === null) return false;
      return (now - ms) / (1000 * 60 * 60) > inactiveHours;
    });

    // Serie des 12 derniers jours pour les sparklines des tuiles KPI,
    // renvoyee avec les stats pour eviter un second aller-retour.
    stats.spark = db.getSparkline({ days: 12 });

    stats.anomalies = {
      highRefusalRate: refusalRate > refusalThreshold,
      refusalRate: refusalRate.toFixed(1),
      refusalThreshold,
      inactiveTerminals: inactiveTerminals.map(t => ({
        serial_number: t.serial_number,
        pos_alias: t.pos_alias,
        last_transaction: t.last_transaction
      })),
      inactiveThresholdHours: inactiveHours
    };
    // Alertes de surveillance en cours (sauvegarde, erreurs d'ingestion...) :
    // le bandeau du dashboard les montre aussi, webhook configure ou non.
    // L'app Nextcloud (req.service) sert les equipes du client : l'etat du
    // serveur et le journal technique ne les concernent pas.
    if (!req.service) {
      stats.monitoring = monitoring.activeAlerts();
      // Compteur du rail "Journal" : notifications a regarder.
      stats.notificationIssues = db.countNotificationIssues();
    }

    res.json(stats);
  } catch (err) {
    logger.error('GET stats failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/stats/daily', (req, res) => {
  try {
    res.json(db.getStatsDaily({ days: parseInt(req.query.days) || 30 }));
  } catch (err) {
    logger.error('GET stats/daily failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/stats/schemes', (req, res) => {
  try {
    res.json(db.getStatsSchemes());
  } catch (err) {
    logger.error('GET stats/schemes failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/stats/terminals', (req, res) => {
  try {
    res.json(db.getStatsTerminals());
  } catch (err) {
    logger.error('GET stats/terminals failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Ventilation de la periode par TPE, commercant ou contrat. Periode en heure
// locale du terminal : jours AAAAMMJJ, ou minutes AAAAMMJJHHMM pour une
// periode a cheval sur deux jours (service de 06:30 a 06:30), bornes
// incluses. 400 si absente ou incoherente.
const BREAKDOWN_BOUND = /^\d{8}(?:([01]\d|2[0-3])[0-5]\d)?$/;
dashboardRouter.get('/stats/breakdown', (req, res) => {
  const { by, from, to, split, sub } = req.query;
  if (split !== undefined && split !== 'contract') {
    return res.status(400).json({ error: 'Parametre split : contract' });
  }
  if (!['terminal', 'merchant', 'contract'].includes(by)) {
    return res.status(400).json({ error: 'Parametre by : terminal, merchant ou contract' });
  }
  // Second niveau : TPE sous commercant (ventilation multiple).
  if (sub !== undefined && (sub !== 'terminal' || by !== 'merchant')) {
    return res.status(400).json({ error: 'Parametre sub : terminal, avec by=merchant' });
  }
  const valid = BREAKDOWN_BOUND.test(from || '') && BREAKDOWN_BOUND.test(to || '');
  const bounds = valid ? db.breakdownBounds(from, to) : null;
  if (!valid || bounds.from > bounds.to) {
    return res.status(400).json({ error: 'Periode invalide (from et to au format AAAAMMJJ ou AAAAMMJJHHMM)' });
  }
  try {
    res.json(db.getBreakdown({ by, from, to, split, sub }));
  } catch (err) {
    logger.error('GET stats/breakdown failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Transactions d'une ligne de ventilation (clic sur une ligne de la
// rubrique Ventilations). key : TPE ou commercant du groupe ; contracts :
// tableau JSON des types de paiement (une fusion en regroupe plusieurs),
// absent pour un sous-total ou le total. Memes bornes que /stats/breakdown.
const BREAKDOWN_TX_MAX = 10000;
dashboardRouter.get('/stats/breakdown/transactions', (req, res) => {
  const { by, key, sub, subkey, from, to } = req.query;
  if (!['terminal', 'merchant', 'contract'].includes(by)) {
    return res.status(400).json({ error: 'Parametre by : terminal, merchant ou contract' });
  }
  if (sub !== undefined && (sub !== 'terminal' || by !== 'merchant')) {
    return res.status(400).json({ error: 'Parametre sub : terminal, avec by=merchant' });
  }
  if (subkey !== undefined && (typeof subkey !== 'string' || subkey.length > 64 || sub === undefined)) {
    return res.status(400).json({ error: 'Parametre subkey invalide' });
  }
  const valid = BREAKDOWN_BOUND.test(from || '') && BREAKDOWN_BOUND.test(to || '');
  const bounds = valid ? db.breakdownBounds(from, to) : null;
  if (!valid || bounds.from > bounds.to) {
    return res.status(400).json({ error: 'Periode invalide (from et to au format AAAAMMJJ ou AAAAMMJJHHMM)' });
  }
  let contracts;
  if (req.query.contracts !== undefined) {
    try { contracts = JSON.parse(req.query.contracts); } catch (e) { contracts = null; }
    if (!Array.isArray(contracts) || contracts.length > 100 ||
        !contracts.every(c => typeof c === 'string' && c.length <= 64)) {
      return res.status(400).json({ error: 'Parametre contracts : tableau JSON de types de paiement' });
    }
  }
  if (key !== undefined && (typeof key !== 'string' || key.length > 64)) {
    return res.status(400).json({ error: 'Parametre key invalide' });
  }
  // limit : 500 pour l'affichage, jusqu'a 10 000 pour les exports (CSV,
  // PDF) qui doivent couvrir toute la selection.
  const limit = req.query.limit === undefined ? 500 : parseInt(req.query.limit, 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > BREAKDOWN_TX_MAX) {
    return res.status(400).json({ error: 'Parametre limit : 1 a ' + BREAKDOWN_TX_MAX });
  }
  try {
    res.json(db.getBreakdownTransactions({ by, key, sub, subkey, contracts, from, to, limit }));
  } catch (err) {
    logger.error('GET stats/breakdown/transactions failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/filters', (req, res) => {
  try {
    res.json(db.getFilterOptions());
  } catch (err) {
    logger.error('GET filters failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Notification log + replay
dashboardRouter.get('/notifications', (req, res) => {
  try {
    const result = db.getNotifications({
      ...pageParams(req.query),
      type: req.query.type || null,
      issues: req.query.issues === '1'
    });
    res.json(result);
  } catch (err) {
    logger.error('GET notifications failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Detail d'une notification, corps compris (apitoken deja retire a
// l'ingestion par preciseJsonBody).
dashboardRouter.get('/notifications/:id', (req, res) => {
  try {
    const notif = db.getNotification(parseInt(req.params.id));
    if (!notif) return res.status(404).json({ error: 'Notification not found' });
    res.json(notif);
  } catch (err) {
    logger.error('GET notification failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.post('/replay/:id', (req, res) => {
  try {
    const notif = db.getNotification(parseInt(req.params.id));
    if (!notif) return res.status(404).json({ error: 'Notification not found' });
    if (!notif.raw_body) {
      // Les rejets d'authentification sont traces sans leur corps.
      return res.status(400).json({ error: 'Notification sans contenu rejouable' });
    }

    let body;
    try {
      body = JSON.parse(notif.raw_body);
    } catch (e) {
      return res.status(400).json({ error: 'Contenu de la notification illisible (JSON invalide)' });
    }
    let result;
    if (notif.notification_type === 'IPN') {
      result = db.ingestIPN(body);
    } else if (notif.notification_type === 'ISN') {
      result = db.ingestISN(body);
    } else {
      return res.status(400).json({ error: 'Unknown notification type' });
    }

    logger.info('Notification replayed', { id: req.params.id, type: notif.notification_type });
    res.json({ success: true, ...result });
  } catch (err) {
    logger.error('Replay failed', { error: err.message, id: req.params.id });
    res.status(500).json({ error: err.message });
  }
});

// --- Merchants CRUD ---

dashboardRouter.get('/merchants', (req, res) => {
  try {
    res.json(db.getMerchants());
  } catch (err) {
    logger.error('GET merchants failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.post('/merchants', (req, res) => {
  try {
    const merchantId = cleanText(req.body.merchantId, 64);
    const label = cleanText(req.body.label, 128);
    if (!merchantId) return res.status(400).json({ error: 'merchantId is required' });
    const result = db.addMerchant(merchantId, label);
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    // Doublon : erreur de saisie, pas de defaillance du service.
    if (err.code === 'DUPLICATE' || /UNIQUE constraint failed/.test(err.message)) {
      return res.status(409).json({ error: 'Cet identifiant commercant est deja enregistre' });
    }
    logger.error('POST merchants failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// --- Espaces de travail (dashboard autonome ; Nextcloud a les siens) ---

dashboardRouter.get('/workspaces', (req, res) => {
  res.json({ workspaces: db.listWorkspaces() });
});

function workspaceError(res, err) {
  res.status(400).json({ error: err.message });
}

dashboardRouter.post('/workspaces', (req, res) => {
  let ws;
  try { ws = workspaces.normalizeWorkspace(req.body); } catch (err) { return workspaceError(res, err); }
  if (db.countWorkspaces() >= workspaces.MAX_WORKSPACES) {
    return res.status(400).json({ error: `${workspaces.MAX_WORKSPACES} espaces maximum` });
  }
  res.status(201).json(db.createWorkspace(ws));
});

dashboardRouter.put('/workspaces/:id', (req, res) => {
  let ws;
  try { ws = workspaces.normalizeWorkspace(req.body); } catch (err) { return workspaceError(res, err); }
  const updated = db.updateWorkspace(parseInt(req.params.id, 10), ws);
  if (!updated) return res.status(404).json({ error: 'Espace introuvable' });
  res.json(updated);
});

dashboardRouter.delete('/workspaces/:id', (req, res) => {
  if (!db.deleteWorkspace(parseInt(req.params.id, 10))) {
    return res.status(404).json({ error: 'Espace introuvable' });
  }
  res.json({ success: true });
});

// --- Fusions de contrats (dashboard autonome ; Nextcloud a les siennes) ---

dashboardRouter.get('/contract-merges', (req, res) => {
  res.json({ merges: db.getContractMerges() });
});

dashboardRouter.put('/contract-merges', (req, res) => {
  let merges;
  try { merges = workspaces.normalizeMerges(req.body); } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  db.setContractMerges(merges);
  res.json({ merges });
});

// --- Fusions du favori (dashboard autonome ; Nextcloud : par utilisateur) ---

dashboardRouter.get('/favorite-merges', (req, res) => {
  res.json({ merges: db.getFavoriteMerges() });
});

dashboardRouter.put('/favorite-merges', (req, res) => {
  let merges;
  try { merges = workspaces.normalizeFavoriteMerges(req.body); } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  db.setFavoriteMerges(merges);
  res.json({ merges });
});

// --- Preferences d'affichage (dashboard autonome ; Nextcloud a les siennes) ---

dashboardRouter.get('/view-preferences', (req, res) => {
  res.json(db.getViewPreferences());
});

dashboardRouter.put('/view-preferences', (req, res) => {
  let prefs;
  try { prefs = workspaces.normalizePreferences(req.body); } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  db.setViewPreferences(prefs);
  res.json(prefs);
});

// Fiche d'un TPE (numero de serie) : identite, 30 derniers jours,
// dernieres transactions et remises. Hors perimetre = introuvable.
dashboardRouter.get('/terminals/:serial', (req, res) => {
  try {
    const detail = db.getTerminalDetail(String(req.params.serial));
    if (!detail) return res.status(404).json({ error: 'Terminal introuvable' });
    res.json(detail);
  } catch (err) {
    logger.error('GET terminal failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.get('/merchants/:merchantId/info', (req, res) => {
  try {
    // Hors perimetre (commercant non declare, ou non attribue a l'utilisateur
    // Nextcloud) : meme reponse qu'un commercant inconnu.
    if (!db.isMerchantVisible(req.params.merchantId)) {
      return res.status(404).json({ error: 'Commercant introuvable' });
    }
    const info = db.getMerchantInfo(req.params.merchantId);
    res.json(info);
  } catch (err) {
    logger.error('GET merchant info failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

dashboardRouter.delete('/merchants/:id', (req, res) => {
  try {
    db.deleteMerchant(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    logger.error('DELETE merchant failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// --- Backups ---

// Lecture seule : permet de verifier depuis le dashboard que la sauvegarde
// quotidienne tourne, sans passer par un docker exec.
dashboardRouter.get('/backups', (req, res) => {
  try {
    res.json({
      directory: backup.BACKUP_DIR,
      retentionDays: backup.RETENTION_DAYS,
      backups: backup.listBackups()
    });
  } catch (err) {
    logger.error('GET backups failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// Alertes en cours seules, pour l'app Nextcloud qui les envoie par e-mail aux
// administrateurs (sans ALERT_WEBHOOK_URL, personne n'etait prevenu). Route de
// service lue par la tache de fond, jamais relayee aux utilisateurs (absente
// de la liste blanche d'ApiController.php, volontairement).
dashboardRouter.get('/monitoring/alerts', (req, res) => {
  res.json({ alerts: monitoring.activeAlerts() });
});

// Etat de sante, alertes en cours et reglages de la surveillance, pour la page
// Configuration.
dashboardRouter.get('/monitoring', (req, res) => {
  try {
    res.json({
      health: monitoring.healthCheck(),
      alerts: monitoring.activeAlerts(),
      config: monitoring.publicConfig(),
      backups: {
        retentionDays: backup.RETENTION_DAYS,
        hour: backup.BACKUP_HOUR,
        lastFailure: backup.getStatus().lastFailure,
        files: backup.listBackups()
      }
    });
  } catch (err) {
    logger.error('GET monitoring failed', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

module.exports = { ingestTransaction, ingestSession, dashboardRouter };
