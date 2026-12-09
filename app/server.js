const express = require('express');
const crypto = require('crypto');
const path = require('path');
const logger = require('./services/logger');
const db = require('./services/database');
const backup = require('./services/backup');
const monitoring = require('./services/monitoring');
const { parsePreciseJson } = require('./services/precise-json');
const { ingestTransaction, ingestSession, dashboardRouter } = require('./routes/api');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_MAX_AGE_HOURS = parseInt(process.env.SESSION_MAX_AGE_HOURS) || 24;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_HOURS * 3600 * 1000;
const MIN_PASSWORD_LENGTH = parseInt(process.env.MIN_PASSWORD_LENGTH) || 8;

// --- Verifications de demarrage (fail-closed) ---

if (!SESSION_SECRET || SESSION_SECRET === 'change-me-please') {
  logger.error('SESSION_SECRET absent ou laisse a sa valeur par defaut : demarrage refuse');
  process.exit(1);
}
if (!process.env.API_KEY) {
  // Avant, une API_KEY absente desactivait silencieusement toute
  // authentification sur les endpoints d'ingestion.
  logger.error('API_KEY absente : les endpoints d\'ingestion seraient ouverts, demarrage refuse');
  process.exit(1);
}

db.bootstrapPassword();

// Derriere Nginx Proxy Manager : sans cela req.ip vaut l'IP du proxy et
// X-Forwarded-For, lu brut, etait falsifiable (contournement du rate limit et
// pollution des journaux).
const rawTrustProxy = process.env.TRUST_PROXY;
const TRUST_PROXY = !rawTrustProxy
  ? 1
  : (/^\d+$/.test(rawTrustProxy) ? parseInt(rawTrustProxy, 10) : rawTrustProxy);
app.set('trust proxy', TRUST_PROXY);
app.disable('x-powered-by');

// Les identifiants Nepting (transactionId, idMerchant de l'ISN) depassent
// 2^53 : JSON.parse les arrondissait (72178301107438593 devenait
// 72178301107438600). On garde le corps brut des notifications pour le
// relire sans perte dans preciseJsonBody.
const INGEST_PATHS = new Set(['/api/transactions', '/api/sessions']);
app.use(express.json({
  limit: '5mb',
  verify: (req, res, buf) => {
    if (req.method === 'POST' && INGEST_PATHS.has(req.path)) req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true }));

// --- En-tetes de securite ---

// Integration dans un portail (Nextcloud, app "External sites") : le dashboard
// refusait tout affichage en cadre (frame-ancestors 'none'), protection contre
// le clickjacking. FRAME_ANCESTORS liste les seules origines autorisees a
// l'afficher ; vide, le refus reste la regle. Chaque entree est validee
// (schema + hote, sans chemin) : une valeur libre finirait telle quelle dans
// l'en-tete CSP.
function parseFrameAncestors(value) {
  if (!value) return [];
  return String(value).split(/[\s,]+/).filter(Boolean).filter(origin => {
    const ok = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(origin);
    if (!ok) logger.warn('FRAME_ANCESTORS : origine ignoree (https://hote attendu)', { origin });
    return ok;
  });
}
const FRAME_ANCESTORS = parseFrameAncestors(process.env.FRAME_ANCESTORS);
const FRAMING_ALLOWED = FRAME_ANCESTORS.length > 0;
if (FRAMING_ALLOWED) logger.info('Affichage en cadre autorise', { origins: FRAME_ANCESTORS });

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    // Les gabarits du dashboard posent des attributs style= en ligne.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    FRAMING_ALLOWED ? `frame-ancestors 'self' ${FRAME_ANCESTORS.join(' ')}` : "frame-ancestors 'none'"
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // X-Frame-Options ne sait pas autoriser une origine tierce (ALLOW-FROM est
  // abandonne) : il n'est envoye que lorsque tout cadre est refuse.
  if (!FRAMING_ALLOWED) res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// --- Session token helpers (HMAC-signed cookies) ---

function b64urlEncode(str) {
  return Buffer.from(str, 'utf8').toString('base64url');
}

function sign(payloadStr) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadStr).digest('hex');
}

function createSessionToken(username) {
  const payload = JSON.stringify({ user: username, ts: Date.now() });
  return b64urlEncode(payload) + '.' + sign(payload);
}

function verifySessionToken(token) {
  if (!token) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx === -1) return null;
  const b64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);

  let payloadStr;
  try {
    payloadStr = Buffer.from(b64, 'base64url').toString('utf8');
  } catch (e) {
    return null;
  }

  const expected = sign(payloadStr);
  // timingSafeEqual leve une RangeError si les longueurs different : un cookie
  // tronque ou non hexadecimal renvoyait une 500 sur toutes les pages, y
  // compris la redirection vers le login.
  const sigBuf = Buffer.from(sig, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  let session;
  try {
    session = JSON.parse(payloadStr);
  } catch (e) {
    return null;
  }
  if (!session || typeof session.user !== 'string' || typeof session.ts !== 'number') return null;

  // Expiration reellement verifiee cote serveur : le Max-Age du cookie n'est
  // qu'une indication au navigateur.
  const age = Date.now() - session.ts;
  if (!Number.isFinite(age) || age < 0 || age > SESSION_MAX_AGE_MS) return null;

  // Tout jeton emis avant le dernier changement de mot de passe est revoque.
  if (session.ts < db.getPasswordChangedAt()) return null;

  return session;
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  header.split(';').forEach(c => {
    const idx = c.indexOf('=');
    if (idx === -1) return;
    const k = c.slice(0, idx).trim();
    const v = c.slice(idx + 1).trim();
    if (!k) return;
    try {
      cookies[k] = decodeURIComponent(v);
    } catch (e) {
      cookies[k] = v;
    }
  });
  return cookies;
}

function sessionCookie(req, token, maxAgeSeconds) {
  // Dans un cadre d'un autre site (Nextcloud), un cookie SameSite=Strict n'est
  // jamais renvoye : la connexion reussissait puis retombait aussitot sur la
  // page de login. Quand FRAME_ANCESTORS est renseigne, le cookie passe donc
  // en SameSite=None, qui exige Secure, et Partitioned (CHIPS) pour que les
  // navigateurs qui bloquent les cookies tiers l'acceptent, cloisonne au site
  // qui affiche le cadre. La protection CSRF repose alors sur sameOriginOnly.
  if (FRAMING_ALLOWED) {
    return `session=${token}; Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=${maxAgeSeconds}`;
  }
  const secure = req.secure || process.env.COOKIE_SECURE === '1';
  return `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}` +
    (secure ? '; Secure' : '');
}

// --- Lecture sans perte des grands entiers (POST ingestion endpoints) ---

// quoteUnsafeIntegers vit dans services/precise-json.js (teste unitairement).

function preciseJsonBody(req, res, next) {
  // express.json a deja valide le JSON : ce second passage ne peut pas echouer
  // sur un corps qu'il a accepte.
  if (req.rawBody) req.body = parsePreciseJson(req.rawBody.toString('utf8'));
  // Monte apres apiKeyAuth, qui a pu lire la cle dans ce champ. n8n le
  // retirait avant de relayer ; il transmet desormais le corps brut (seul moyen
  // de garder les identifiants exacts), c'est donc ici qu'on l'ote avant que
  // le corps soit stocke dans notification_log.
  if (req.body && typeof req.body === 'object') delete req.body.apitoken;
  next();
}

// --- API key auth middleware (POST ingestion endpoints) ---

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// La cle peut arriver de trois facons : l'en-tete x-api-key et le champ
// apitoken du corps viennent des specs IPN/ISN, Authorization: Bearer est le
// contrat annonce par .env.example et le plan. Seuls les deux premiers etaient
// lus : un appelant configure en Bearer prenait un 503, donc 4 h de rejeu
// automatique puis un rejeu manuel.
function extractApiKey(req) {
  const header = req.headers['x-api-key'];
  if (header) return header;

  const auth = req.headers.authorization;
  if (auth) {
    const bearer = /^Bearer\s+(.+)$/i.exec(String(auth).trim());
    if (bearer) return bearer[1];
  }

  return req.body && req.body.apitoken;
}

function apiKeyAuth(req, res, next) {
  const apiKey = process.env.API_KEY;
  const provided = extractApiKey(req);
  if (!safeEqual(provided, apiKey)) {
    logger.warn('Invalid API key', { ip: req.ip, path: req.path });
    // La trace est conservee sans le corps du message : un appelant non
    // authentifie ne doit pas pouvoir remplir la base.
    try {
      db.logNotification(req.path.includes('sessions') ? 'ISN' : 'IPN', null, req.ip, 503,
        'Rejet : cle API invalide ou absente');
    } catch (e) {
      logger.error('Impossible de journaliser le rejet', { error: e.message });
    }
    // 503 et non 401 : d'apres les specs IPN/ISN, tout code 300-499 fait
    // conserver la notification pour un rejeu MANUEL (intervention du support),
    // alors qu'un 5xx declenche le rejeu automatique toutes les minutes pendant
    // 4h. Une cle mal configuree ne doit pas faire perdre les transactions.
    return res.status(503).json({ error: 'Ingestion indisponible' });
  }
  next();
}

// --- Rate limiting middleware (in-memory) ---

const RATE_LIMIT_WINDOW = 60000;
const RATE_LIMIT_MAX = parseInt(process.env.RATE_LIMIT_MAX) || 120;
const LOGIN_RATE_LIMIT_MAX = parseInt(process.env.LOGIN_RATE_LIMIT_MAX) || 10;
const LOGIN_RATE_LIMIT_WINDOW = 15 * 60000;

function createRateLimiter({ windowMs, max, onLimit }) {
  const hits = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now - entry.start > windowMs) hits.delete(key);
    }
  }, windowMs).unref();

  return function rateLimit(req, res, next) {
    const key = req.ip;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) {
      entry = { start: now, count: 0 };
      hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > max) {
      logger.warn('Rate limit exceeded', { ip: key, path: req.path });
      return onLimit(req, res);
    }
    next();
  };
}

// Sur l'ingestion : 503 plutot que 429, pour la meme raison que ci-dessus
// (un 4xx fait sortir la notification du rejeu automatique de Nepting).
const ingestRateLimit = createRateLimiter({
  windowMs: RATE_LIMIT_WINDOW,
  max: RATE_LIMIT_MAX,
  onLimit: (req, res) => res.status(503).json({ error: 'Trop de requetes, reessayez' })
});

const loginRateLimit = createRateLimiter({
  windowMs: LOGIN_RATE_LIMIT_WINDOW,
  max: LOGIN_RATE_LIMIT_MAX,
  onLimit: (req, res) => res.redirect('/login.html?error=rate')
});

// --- Dashboard auth middleware ---

function dashboardAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const session = verifySessionToken(cookies.session);
  if (session && session.user) {
    req.session = session;
    return next();
  }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not authenticated' });
  res.redirect('/login.html');
}

// Defense en profondeur au-dessus de SameSite=Strict : on refuse une requete
// mutante dont l'Origin annonce un autre site.
function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // Sec-Fetch-Site est pose par le navigateur et ne peut pas etre falsifie par
  // une page : s'il est present, seule une requete de la meme origine passe.
  // Indispensable des que le cookie est en SameSite=None (FRAME_ANCESTORS).
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') {
    logger.warn('Requete inter-sites refusee', { site, path: req.path });
    return res.status(403).json({ error: 'Origine non autorisee' });
  }
  const origin = req.headers.origin;
  if (!origin) return next();
  const expected = `${req.protocol}://${req.headers.host}`;
  if (origin !== expected) {
    logger.warn('Origine croisee refusee', { origin, expected, path: req.path });
    return res.status(403).json({ error: 'Origine non autorisee' });
  }
  next();
}

// =============================================
// ROUTE REGISTRATION ORDER
// =============================================

// 1. Health check (unauthenticated)
// Avant : "ok" en dur, sans toucher a la base. Desormais la base est
// reellement lue (503 si elle ne repond pas, le conteneur passe unhealthy) ;
// disque bas ou sauvegarde en defaut donnent "degraded" en 200, pour ne pas
// faire basculer le healthcheck sur un probleme qui n'empeche pas l'ingestion.
app.get('/health', (req, res) => {
  const health = monitoring.healthCheck();
  res.status(health.status === 'error' ? 503 : 200).json(health);
});

// 2. Login page assets (unauthenticated)
app.get('/login.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
app.use('/css', express.static(path.join(__dirname, 'public', 'css')));
app.get('/js/login.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'js', 'login.js'));
});

// 3. Login/logout endpoints (unauthenticated, mais limites en debit)
app.post('/login', loginRateLimit, (req, res) => {
  const { username, password } = req.body;
  const authUser = process.env.AUTH_USER || 'admin';

  if (username === authUser && db.verifyPassword(password)) {
    const token = createSessionToken(username);
    res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_MAX_AGE_HOURS * 3600));
    return res.redirect('/');
  }
  logger.warn('Echec de connexion', { ip: req.ip, user: String(username || '').slice(0, 64) });
  res.redirect('/login.html?error=1');
});

app.get('/logout', (req, res) => {
  res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
  res.redirect('/login.html');
});

// 4. Ingestion endpoints (API key + rate limit, no dashboard auth)
app.post('/api/transactions', ingestRateLimit, apiKeyAuth, preciseJsonBody, ingestTransaction);
app.post('/api/sessions', ingestRateLimit, apiKeyAuth, preciseJsonBody, ingestSession);

// 5. Dashboard auth for everything below
app.use(dashboardAuth);
app.use(sameOriginOnly);

// 6. Change password (protected)
app.post('/change-password', (req, res) => {
  const { oldPassword, newPassword } = req.body;

  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: 'Ancien et nouveau mot de passe requis' });
  }
  if (!db.verifyPassword(oldPassword)) {
    logger.warn('Changement de mot de passe refuse : ancien mot de passe incorrect', { ip: req.ip });
    return res.status(403).json({ error: 'Ancien mot de passe incorrect' });
  }
  if (String(newPassword).length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({
      error: `Le nouveau mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caracteres`
    });
  }
  if (newPassword === oldPassword) {
    return res.status(400).json({ error: 'Le nouveau mot de passe doit etre different de l\'ancien' });
  }

  // Stocke hache dans la base, donc dans le volume Docker : le changement
  // survit au redemarrage, contrairement a l'ecriture dans /app/.env qui
  // echouait silencieusement.
  db.setPassword(newPassword);

  // setPassword revoque toutes les sessions : on en redonne une a l'auteur du
  // changement pour ne pas le deconnecter.
  const token = createSessionToken(req.session.user);
  res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_MAX_AGE_HOURS * 3600));

  logger.info('Password changed successfully', { user: req.session.user, ip: req.ip });
  res.json({ success: true });
});

// 7. Protected static files
app.use(express.static(path.join(__dirname, 'public')));

// 8. Protected dashboard API routes
app.use('/api', dashboardRouter);

// 9. Gestionnaire d'erreurs : toute exception non rattrapee donne une reponse
// JSON propre plutot qu'une trace Express.
app.use((err, req, res, next) => {
  logger.error('Erreur non rattrapee', { error: err.message, path: req.path });
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Erreur interne' });
});

// --- Startup ---

// Data retention cleanup on startup + every 24h
db.cleanupOldNotifications();
setInterval(() => db.cleanupOldNotifications(), 24 * 60 * 60 * 1000).unref();

// Sauvegarde quotidienne de la base (rattrapage au demarrage si besoin)
backup.start();

// Etat de sante et alertes sortantes (ALERT_WEBHOOK_URL)
monitoring.start();

const server = app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Nepting backoffice started on port ${PORT}`, {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  });
});

// La base est fermee explicitement : sans cela le WAL n'est pas replie a
// l'arret. SQLite le rejoue au demarrage suivant, mais toute la procedure de
// sauvegarde/restauration repose sur ce fichier, autant le laisser propre.
function shutdown(signal) {
  logger.info('Arret demande', { signal });
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
