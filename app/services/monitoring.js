const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const db = require('./database');
const backup = require('./backup');

// Surveillance de l'application : etat de sante (/health) et alertes sortantes.
//
// Avant, /health repondait "ok" sans toucher a la base : un SQLite verrouille
// ou un disque plein laissait le conteneur "healthy" pendant que chaque
// notification partait en 500. Et les anomalies (sauvegarde en echec, cle API
// refusee, plus aucune notification) n'etaient visibles qu'en ouvrant le
// dashboard : un week-end sans n8n se decouvrait le lundi, apres la fin des
// 4 h de rejeu automatique de Nepting.
//
// Les alertes partent en POST JSON vers ALERT_WEBHOOK_URL (typiquement un
// webhook n8n qui les relaie par mail ou Teams). Sans URL, elles sont
// seulement journalisees et affichees dans le dashboard.

function intEnv(name, fallback) {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) ? n : fallback;
}

// "8-20" : de 8 h a 20 h (fin exclue), heure locale du conteneur.
function parseHourRange(value, fallback = { start: 8, end: 20 }) {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(String(value ?? ''));
  if (!m) return fallback;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (start > 23 || end > 24 || start >= end) return fallback;
  return { start, end };
}

// "1-6" (lundi a samedi) ou "1,2,3,4,5" ; 0 = dimanche, comme Date#getDay.
function parseDays(value, fallback = [1, 2, 3, 4, 5, 6]) {
  const text = String(value ?? '').trim();
  const days = new Set();
  for (const part of text.split(',')) {
    const range = /^\s*(\d)\s*(?:-\s*(\d))?\s*$/.exec(part);
    if (!range) return new Set(fallback);
    const a = Number(range[1]);
    const b = range[2] === undefined ? a : Number(range[2]);
    if (a > 6 || b > 6 || a > b) return new Set(fallback);
    for (let d = a; d <= b; d++) days.add(d);
  }
  return days.size ? days : new Set(fallback);
}

const config = {
  webhookUrl: process.env.ALERT_WEBHOOK_URL || null,
  webhookToken: process.env.ALERT_WEBHOOK_TOKEN || null,
  checkMinutes: Math.max(1, intEnv('ALERT_CHECK_MINUTES', 5)),
  // 0 = desactive. Desactive par defaut : avec une activite TPE irreguliere,
  // une alerte de silence sonnerait en permanence.
  silenceHours: Math.max(0, intEnv('ALERT_SILENCE_HOURS', 0)),
  activeHours: parseHourRange(process.env.ALERT_ACTIVE_HOURS),
  activeDays: parseDays(process.env.ALERT_ACTIVE_DAYS),
  diskMinFreeMb: Math.max(0, intEnv('ALERT_DISK_MIN_FREE_MB', 500)),
  // Remise manquante : a partir de cette heure (locale), les transactions
  // acceptees de la veille doivent etre couvertes par une remise (la
  // telecollecte des TPE a lieu la nuit).
  sessionHour: Math.min(23, Math.max(0, intEnv('ALERT_SESSION_HOUR', 9))),
  // Remise en ecart : remises recues ces N derniers jours.
  sessionGapDays: 3,
  // Silence par TPE, pendant la plage d'activite ; 0 = desactive. Distinct
  // de ALERT_SILENCE_HOURS (plus aucune notification, tous TPE confondus).
  terminalSilenceHours: Math.max(0, intEnv('ALERT_TERMINAL_SILENCE_HOURS', 0)),
  // Sauvegarde quotidienne : au-dela de 26 h, celle du jour a ete manquee.
  backupMaxAgeHours: 26
};

// Silence des notifications, mesure uniquement pendant la plage d'activite :
// le compteur repart du debut de la plage du jour, sans quoi l'alerte
// partirait des l'ouverture apres chaque nuit ou dimanche.
// Renvoie null hors plage (l'etat de l'alerte reste inchange).
function silenceStatus({ lastMs, now, hours, activeHours, activeDays }) {
  if (!hours) return null;
  const date = new Date(now);
  if (!activeDays.has(date.getDay())) return null;
  const hour = date.getHours();
  if (hour < activeHours.start || hour >= activeHours.end) return null;
  const windowStart = new Date(date.getFullYear(), date.getMonth(), date.getDate(),
    activeHours.start, 0, 0).getTime();
  const reference = Math.max(lastMs || 0, windowStart);
  const silentMs = now - reference;
  return { silent: silentMs > hours * 3600 * 1000, silentMinutes: Math.round(silentMs / 60000) };
}

// --- Etat de sante ---

function diskFreeBytes(dir) {
  try {
    const st = fs.statfsSync(dir);
    return st.bavail * st.bsize;
  } catch (err) {
    return null;
  }
}

function backupState() {
  const { latest, lastFailure } = backup.getStatus();
  if (lastFailure) return { state: 'failed', detail: lastFailure.error, latest };
  if (!latest) return { state: 'none', latest };
  const ageHours = (Date.now() - Date.parse(latest.mtime)) / 3600000;
  if (ageHours > config.backupMaxAgeHours) return { state: 'stale', ageHours, latest };
  return { state: 'ok', latest };
}

// Volontairement sans chemin ni detail : /health n'exige pas de session.
function healthCheck() {
  let database = 'ok';
  try {
    db.ping();
  } catch (err) {
    database = 'error';
    logger.error('Health check : base illisible', { error: err.message });
  }

  const free = diskFreeBytes(path.dirname(db.DB_PATH));
  const disk = free !== null && free < config.diskMinFreeMb * 1024 * 1024 ? 'low' : 'ok';
  const backupCheck = backupState().state;
  // Cle API refusee : le service tourne mais n'enregistre plus rien. Avant,
  // /health restait "ok" pendant toute la panne du 09/12/2026.
  let ingestion = 'ok';
  if (database === 'ok') {
    try {
      if (db.recentIngestErrors(10 * 60).rejected > 0) ingestion = 'rejecting';
    } catch (err) { /* base illisible : deja signale */ }
  }

  let status = 'ok';
  if (database !== 'ok') status = 'error';
  else if (disk !== 'ok' || ingestion !== 'ok' || !['ok', 'none'].includes(backupCheck)) status = 'degraded';

  return {
    status,
    checks: { database, disk, backup: backupCheck, ingestion },
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  };
}

// --- Alertes ---

const ALERT_TITLES = {
  database: 'Base de donnees illisible',
  apikey: 'Cle API refusee',
  ingestion: 'Notifications Nepting en erreur',
  silence: 'Aucune notification recue',
  backup: 'Sauvegarde en defaut',
  disk: 'Espace disque faible',
  remise_manquante: 'Remise manquante',
  remise_ecart: 'Remise en ecart',
  tpe_silence: 'TPE silencieux'
};

// Alertes par TPE ou par remise : une cle par objet ("remise_manquante:SN1"),
// pour qu'un deuxieme TPE en defaut envoie son propre message au lieu de se
// fondre dans l'alerte deja ouverte du premier.
function alertTitle(key, alert) {
  return (alert && alert.title) || ALERT_TITLES[key] || ALERT_TITLES[key.split(':')[0]] || key;
}

function euros(cents) {
  return (Number(cents || 0) / 100).toFixed(2).replace('.', ',') + ' EUR';
}

// AAAAMMJJHHMMSS (heure locale du TPE) -> JJ/MM/AAAA HH:MM
function neptingDate(dt) {
  const v = String(dt || '');
  if (v.length < 8) return v || '?';
  return `${v.slice(6, 8)}/${v.slice(4, 6)}/${v.slice(0, 4)}` + (v.length >= 12 ? ` ${v.slice(8, 10)}:${v.slice(10, 12)}` : '');
}

function terminalLabel(t) {
  const name = t.pos_alias || t.serial_number || t.term;
  const serial = t.serial_number && t.serial_number !== name ? ' ' + t.serial_number : '';
  return name + serial + (t.nlpa ? ` (${t.nlpa})` : '');
}

// Derniere evaluation (pour le dashboard) et dernier etat effectivement notifie.
let current = new Map();
const notified = new Map();
// Titre envoye au declenchement, repris au retour a la normale d'une alerte
// par TPE ou par remise (il nomme le TPE).
const sentTitles = new Map();
const startedAt = Date.now();

function evaluate(now = Date.now()) {
  const results = new Map();

  try {
    db.ping();
    results.set('database', { firing: false });
  } catch (err) {
    results.set('database', { firing: true, level: 'critical', message: err.message });
  }

  // Fenetre un peu plus large que l'intervalle : une erreur tombee entre deux
  // passages ne doit pas echapper.
  try {
    const errors = db.recentIngestErrors(config.checkMinutes * 60 + 30);
    // Refus de cle : alerte a part, qui dit quoi corriger.
    results.set('apikey', errors.rejected > 0
      ? {
        firing: true, level: 'critical',
        message: `${errors.rejected} notification(s) refusee(s) ces ${config.checkMinutes} dernieres minutes : ` +
          'cle API invalide, plus rien n\'est enregistre. Verifier que API_KEY (.env du backoffice) et ' +
          'NEPTING_API_KEY (n8n) sont identiques, puis recreer le conteneur (docker compose up -d nepting). ' +
          'Nepting rejoue pendant 4 h, au-dela il faut demander un rejeu manuel.'
      }
      : { firing: false });
    const others = errors.n - errors.rejected;
    results.set('ingestion', others > 0
      ? {
        firing: true, level: 'critical',
        message: `${others} notification(s) en erreur ces ${config.checkMinutes} dernieres minutes` +
          (errors.sample ? ` (${errors.sample})` : '') +
          '. Nepting rejoue pendant 4 h : voir le journal des notifications.'
      }
      : { firing: false });
  } catch (err) { /* base illisible : deja couvert par l'alerte database */ }

  try {
    const silence = silenceStatus({
      lastMs: db.lastAcceptedNotificationMillis(), now,
      hours: config.silenceHours, activeHours: config.activeHours, activeDays: config.activeDays
    });
    if (silence) {
      results.set('silence', silence.silent
        ? {
          firing: true, level: 'warning',
          message: `Aucune notification acceptee depuis ${Math.floor(silence.silentMinutes / 60)} h ` +
            `${silence.silentMinutes % 60} min pendant la plage d'activite. Verifier n8n et les TPE.`
        }
        : { firing: false });
    } else if (current.has('silence')) {
      results.set('silence', current.get('silence'));
    }
  } catch (err) { /* idem */ }

  // Une requete en echec ne doit pas faire croire a un retour a la normale :
  // les alertes de sa famille restent en l'etat.
  const carry = prefix => {
    for (const [key, a] of current) if (key.startsWith(prefix)) results.set(key, a);
  };

  try {
    const d = new Date(now);
    const day = d.getHours() >= config.sessionHour ? d : new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    db.terminalsMissingSession(db.localDayPrefix(day) + '000000').forEach(r => {
      const label = terminalLabel(r);
      results.set('remise_manquante:' + r.term, {
        firing: true, level: 'warning', title: `Remise manquante (${label})`,
        message: `TPE ${label} : ${r.tx_count} transaction(s) acceptee(s) depuis le ${neptingDate(r.first_tx)} ` +
          `(${euros(r.debit)} encaisses) sans remise recue ; derniere remise couvrant jusqu'au ` +
          `${neptingDate(r.covered_to)}. Verifier la telecollecte du TPE, puis demander a Nepting le rejeu ` +
          'de la notification de fin de session.'
      });
    });
  } catch (err) {
    logger.error('Surveillance des remises en echec', { error: err.message });
    carry('remise_manquante:');
  }

  try {
    db.recentSessionIssues(config.sessionGapDays).forEach(r => {
      const rc = r.reconciliation;
      const detail = rc.status === 'absent'
        ? 'aucune transaction recue pour cette remise'
        : [rc.debit_gap ? `ecart de ${euros(rc.debit_gap)} sur les encaissements` : '',
          rc.refund_gap ? `ecart de ${euros(rc.refund_gap)} sur les remboursements` : '']
          .filter(Boolean).join(', ');
      results.set('remise_ecart:' + r.id, {
        firing: true, level: 'warning',
        title: `Remise en ecart (TPE ${r.terminal_identification}, remise ${r.session_number})`,
        message: `Remise ${r.session_number} du TPE ${r.terminal_identification} du ` +
          `${neptingDate(r.session_date_time)} : ${detail} (${rc.tx_count} transaction(s) recue(s)). ` +
          'Des notifications de transaction manquent : voir le journal, puis demander a Nepting leur rejeu.'
      });
    });
  } catch (err) {
    logger.error('Rapprochement des remises en echec', { error: err.message });
    carry('remise_ecart:');
  }

  if (config.terminalSilenceHours) {
    try {
      let outside = false;
      db.terminalsLastActivity(14, new Date(now)).forEach(t => {
        const st = silenceStatus({
          lastMs: db.neptingToMillis(t.last_transaction), now,
          hours: config.terminalSilenceHours, activeHours: config.activeHours, activeDays: config.activeDays
        });
        if (!st) { outside = true; return; }
        if (!st.silent) return;
        const label = terminalLabel(t);
        results.set('tpe_silence:' + t.serial_number, {
          firing: true, level: 'warning', title: `TPE silencieux (${label})`,
          message: `TPE ${label} : aucune transaction depuis le ${neptingDate(t.last_transaction)}, ` +
            `soit plus de ${config.terminalSilenceHours} h pendant la plage d'activite. ` +
            'Verifier que le TPE est allume et connecte.'
        });
      });
      // Hors plage d'activite : rien n'est mesure, l'etat reste inchange
      // (meme regle que l'alerte de silence globale).
      if (outside) carry('tpe_silence:');
    } catch (err) {
      logger.error('Surveillance des TPE en echec', { error: err.message });
      carry('tpe_silence:');
    }
  }

  const b = backupState();
  if (b.state === 'failed') {
    results.set('backup', { firing: true, level: 'critical', message: `Derniere sauvegarde en echec : ${b.detail}` });
  } else if (b.state === 'stale') {
    results.set('backup', {
      firing: true, level: 'critical',
      message: `Derniere sauvegarde vieille de ${Math.round(b.ageHours)} h (${b.latest.file}).`
    });
  } else if (b.state === 'none' && now - startedAt > 3600 * 1000) {
    results.set('backup', { firing: true, level: 'critical', message: 'Aucune sauvegarde presente.' });
  } else {
    results.set('backup', { firing: false });
  }

  const free = diskFreeBytes(path.dirname(db.DB_PATH));
  results.set('disk', free !== null && free < config.diskMinFreeMb * 1024 * 1024
    ? {
      firing: true, level: 'critical',
      message: `${Math.round(free / 1048576)} Mo libres sur le volume de donnees (seuil ${config.diskMinFreeMb} Mo).`
    }
    : { firing: false });

  current = results;
  return results;
}

async function send(key, alert) {
  const state = alert.firing ? 'firing' : 'resolved';
  const title = alertTitle(key, alert);
  const text = alert.firing
    ? `[Nepting] ${title} : ${alert.message}`
    : `[Nepting] Retour a la normale : ${title}`;

  if (alert.firing) logger.warn('Alerte declenchee', { alert: key, message: alert.message });
  else logger.info('Alerte levee', { alert: key });

  if (!config.webhookUrl) return true;

  const headers = { 'content-type': 'application/json' };
  if (config.webhookToken) headers.authorization = 'Bearer ' + config.webhookToken;
  try {
    const res = await fetch(config.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source: 'nepting-backoffice', alert: key, state,
        level: alert.level || 'info', title, message: alert.message || null, text,
        at: new Date().toISOString()
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return true;
  } catch (err) {
    // Etat non memorise : l'envoi sera retente au passage suivant.
    logger.error('Envoi de l\'alerte impossible', { alert: key, error: err.message });
    return false;
  }
}

async function tick() {
  const results = evaluate();
  for (const [key, alert] of results) {
    const was = notified.get(key) || false;
    if (alert.firing === was) continue;
    if (await send(key, alert)) {
      notified.set(key, alert.firing);
      if (alert.firing) sentTitles.set(key, alertTitle(key, alert));
    }
  }
  // Alertes par TPE ou par remise : la cle disparait au retour a la normale
  // au lieu de passer a firing:false.
  for (const [key, was] of notified) {
    if (!was || results.has(key)) continue;
    if (await send(key, { firing: false, title: sentTitles.get(key) || alertTitle(key) })) {
      notified.delete(key);
      sentTitles.delete(key);
    }
  }
}

// Alertes en cours, pour le bandeau du dashboard.
function activeAlerts() {
  return Array.from(current.entries())
    .filter(([, a]) => a.firing)
    .map(([key, a]) => ({ key, level: a.level, title: alertTitle(key, a), message: a.message }));
}

function publicConfig() {
  return {
    webhookConfigured: !!config.webhookUrl,
    checkMinutes: config.checkMinutes,
    silenceHours: config.silenceHours,
    activeHours: config.activeHours,
    activeDays: Array.from(config.activeDays).sort(),
    diskMinFreeMb: config.diskMinFreeMb,
    sessionHour: config.sessionHour,
    terminalSilenceHours: config.terminalSilenceHours
  };
}

function start() {
  // Premier passage differe : laisse la sauvegarde de rattrapage du demarrage
  // se terminer avant d'evaluer son etat.
  setTimeout(() => {
    tick().catch(err => logger.error('Surveillance en echec', { error: err.message }));
    setInterval(() => {
      tick().catch(err => logger.error('Surveillance en echec', { error: err.message }));
    }, config.checkMinutes * 60 * 1000).unref();
  }, 60 * 1000).unref();
  logger.info('Surveillance demarree', {
    webhook: !!config.webhookUrl, checkMinutes: config.checkMinutes, silenceHours: config.silenceHours
  });
}

module.exports = {
  start, tick, evaluate, healthCheck, activeAlerts, publicConfig,
  parseHourRange, parseDays, silenceStatus
};
