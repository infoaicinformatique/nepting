const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const db = require('./database');

// Les sauvegardes vivent a cote de la base, donc dans le volume Docker
// nepting_data : elles survivent a un rebuild de l'image.
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(db.DB_PATH), 'backups');
const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS) || 7;

// parseInt renvoie NaN (et non undefined) quand la variable est absente : un
// `?? 2` ne rattrapait donc jamais le defaut. BACKUP_HOUR valait NaN, d'ou une
// date de planification invalide, un delai NaN, un setTimeout immediat, et une
// sauvegarde qui rebouclait sans fin jusqu'a saturer le volume.
function readHour(value, fallback) {
  const hour = Number.parseInt(value, 10);
  return Number.isInteger(hour) ? Math.min(23, Math.max(0, hour)) : fallback;
}

const BACKUP_HOUR = readHour(process.env.BACKUP_HOUR, 2);

// Meme convention que les sauvegardes manuelles deja presentes.
const FILE_RE = /^nepting-(\d{8})-\d{6}\.sqlite$/;

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

// Horodatage en heure locale (TZ du conteneur), comme le reste de l'appli.
function stamp(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function dayPrefix(date) {
  return stamp(date).slice(0, 8);
}

// Plus recente en premier.
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter(f => FILE_RE.test(f))
    .map(f => {
      const stat = fs.statSync(path.join(BACKUP_DIR, f));
      return { file: f, size: stat.size, mtime: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.file.localeCompare(a.file));
}

function hasBackupForToday() {
  const today = dayPrefix(new Date());
  return listBackups().some(b => b.file.match(FILE_RE)[1] === today);
}

// La plus recente est toujours conservee : mieux vaut une sauvegarde perimee
// que pas de sauvegarde du tout si le service est reste arrete longtemps.
function pruneOldBackups() {
  const backups = listBackups();
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const deleted = [];

  for (const backup of backups.slice(1)) {
    if (Date.parse(backup.mtime) >= cutoff) continue;
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, backup.file));
      deleted.push(backup.file);
    } catch (err) {
      logger.warn('Backup cleanup failed', { file: backup.file, error: err.message });
    }
  }

  if (deleted.length > 0) {
    logger.info('Old backups removed', { deleted: deleted.length, retentionDays: RETENTION_DAYS });
  }
  return deleted.length;
}

// Dernier echec, efface par la sauvegarde reussie suivante. Avant, un echec
// ne laissait qu'une ligne de log : personne ne le voyait avant d'avoir
// besoin de restaurer. services/monitoring.js le lit pour /health et les
// alertes.
let lastFailure = null;

// Sauvegarde a chaud via l'API backup de SQLite : coherente meme si des
// ecritures arrivent pendant la copie, contrairement a un cp du fichier en WAL.
async function runBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const target = path.join(BACKUP_DIR, `nepting-${stamp(new Date())}.sqlite`);
  // Ecriture sous .tmp puis rename : un backup interrompu ne laisse jamais un
  // fichier tronque qui passerait pour valide.
  const tmp = `${target}.tmp`;

  try {
    await db.backupTo(tmp);
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.existsSync(tmp) && fs.unlinkSync(tmp); } catch { /* rien a nettoyer */ }
    logger.error('Backup failed', { error: err.message });
    lastFailure = { at: new Date().toISOString(), error: err.message };
    return null;
  }

  lastFailure = null;

  logger.info('Backup created', { file: path.basename(target), size: fs.statSync(target).size });
  pruneOldBackups();
  return target;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function msUntilNextRun() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(BACKUP_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const delay = next - now;
  // Filet de securite : un delai non fini ou nul replanifierait immediatement,
  // donc en boucle. Mieux vaut une sauvegarde a la mauvaise heure qu'un
  // conteneur qui copie la base en continu.
  return Number.isFinite(delay) && delay > 0 ? delay : ONE_DAY_MS;
}

// Replanifie a chaque execution plutot qu'un setInterval de 24h : l'heure reste
// juste au passage a l'heure d'ete/hiver.
function scheduleNextRun() {
  const delay = msUntilNextRun();
  setTimeout(() => {
    runBackup().finally(scheduleNextRun);
  }, delay).unref();
  logger.info('Next backup scheduled', { inMinutes: Math.round(delay / 60000), hour: BACKUP_HOUR });
}

function start() {
  // Rattrapage : si le conteneur a passe l'heure planifiee a l'arret, on prend
  // une sauvegarde au demarrage. Idempotent, une seule par jour.
  if (!hasBackupForToday()) {
    runBackup().catch(err => logger.error('Startup backup failed', { error: err.message }));
  }
  scheduleNextRun();
}

// Etat resume pour la surveillance : la plus recente et le dernier echec.
function getStatus() {
  const latest = listBackups()[0] || null;
  return { latest, lastFailure };
}

module.exports = {
  start, runBackup, listBackups, pruneOldBackups, getStatus,
  BACKUP_DIR, RETENTION_DAYS, BACKUP_HOUR
};
