'use strict';

// Espaces de travail : selections nommees de commercants et de terminaux,
// entre lesquelles l'utilisateur bascule dans le dashboard. Un espace ne
// donne aucun droit : il filtre a l'interieur du perimetre (commercants
// declares, ou attribues a l'utilisateur Nextcloud).
//
// Sur le fil, l'espace actif voyage en parametres de requete et non en
// en-tete : l'export CSV est une navigation (window.location) qui ne peut
// pas porter d'en-tete, et le proxy de l'app Nextcloud relaie deja la
// chaine de requete.
//   wsm = identifiants commercant separes par des virgules
//   wst = numeros de serie de terminaux separes par des virgules
// La presence de l'un des deux active le filtre.

const MERCHANT_RE = /^[0-9A-Za-z_-]{1,64}$/;
// Les numeros de serie Nepting peuvent etre masques ("000*****279") : on
// accepte tout sauf separateurs et caracteres de controle. Les valeurs ne
// sont jamais concatenees au SQL (parametres lies).
const TERMINAL_RE = /^[^,\s\u0000-\u001f]{1,64}$/;
const MAX_ITEMS = 200;
const MAX_NAME = 60;
const MAX_WORKSPACES = 50;

function splitList(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) value = value.join(',');
  return String(value).split(',').map(v => v.trim()).filter(Boolean);
}

function uniq(list) {
  return [...new Set(list)];
}

// Lit l'espace actif d'une requete. { view: null } = pas d'espace ;
// { error } = parametres invalides (400).
function parseViewQuery(query) {
  const merchants = splitList(query && query.wsm);
  const terminals = splitList(query && query.wst);
  if (merchants === null && terminals === null) return { view: null };
  const m = uniq(merchants || []);
  const t = uniq(terminals || []);
  if (m.length > MAX_ITEMS || t.length > MAX_ITEMS ||
      !m.every(v => MERCHANT_RE.test(v)) || !t.every(v => TERMINAL_RE.test(v))) {
    return { error: 'Espace de travail invalide' };
  }
  return { view: { merchants: m, terminals: t } };
}

// Valide le corps d'une creation / modification. Leve une erreur dont le
// message est affichable.
function normalizeWorkspace(body) {
  const name = String((body && body.name) || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('Nom requis');
  if (name.length > MAX_NAME) throw new Error(`Nom trop long (${MAX_NAME} caracteres maximum)`);
  const asList = v => (Array.isArray(v) ? v : []).map(x => String(x).trim()).filter(Boolean);
  const merchants = uniq(asList(body.merchants));
  const terminals = uniq(asList(body.terminals));
  if (!merchants.length && !terminals.length) {
    throw new Error('Choisir au moins un commercant ou un terminal');
  }
  if (merchants.length > MAX_ITEMS || terminals.length > MAX_ITEMS) {
    throw new Error(`${MAX_ITEMS} elements maximum`);
  }
  if (!merchants.every(v => MERCHANT_RE.test(v)) || !terminals.every(v => TERMINAL_RE.test(v))) {
    throw new Error('Identifiant de commercant ou de terminal invalide');
  }
  return { name, merchants, terminals };
}

// --- Fusions de contrats (rubrique Ventilations) ---
// Une fusion regroupe plusieurs contrats sous un seul libelle (ex. "CB" pour
// les contrats CB contact et CB sans contact). Purement d'affichage : les
// sommes sont additives, le client agrege les lignes deja calculees. Un
// contrat ne peut appartenir qu'a une fusion.
const MAX_MERGES = 50;
const MAX_MERGED = 50;

function normalizeMerges(body) {
  const list = body && Array.isArray(body.merges) ? body.merges : null;
  if (!list) throw new Error('Liste de fusions attendue');
  if (list.length > MAX_MERGES) throw new Error(`${MAX_MERGES} fusions maximum`);
  const seen = new Set();
  return list.map(m => {
    const name = String((m && m.name) || '').replace(/\s+/g, ' ').trim();
    if (!name) throw new Error('Nom de fusion requis');
    if (name.length > MAX_NAME) throw new Error(`Nom trop long (${MAX_NAME} caracteres maximum)`);
    // '' designe les transactions sans contrat : fusionnable aussi.
    const contracts = uniq((Array.isArray(m.contracts) ? m.contracts : []).map(c => String(c).trim()));
    if (contracts.length < 2) throw new Error(`« ${name} » : choisir au moins deux contrats`);
    if (contracts.length > MAX_MERGED) throw new Error(`${MAX_MERGED} contrats maximum par fusion`);
    contracts.forEach(c => {
      if (c && !TERMINAL_RE.test(c)) throw new Error('Numero de contrat invalide');
      if (seen.has(c)) throw new Error(`Le contrat ${c || 'Sans contrat'} est dans deux fusions`);
      seen.add(c);
    });
    return { name, contracts };
  });
}

// --- Fusions du favori ---
// Le favori fusionne par regles marque + mode (ex. CB / Visa / Mastercard en
// contact et sans contact), pas par liste de types : une marque apparue
// depuis entre dans la fusion sans rien reconfigurer. Avant, ces regles
// etaient figees dans le code (BD_FAVORITE) ; desormais chaque utilisateur
// regle les siennes, valables pour tous ses etablissements. null = regles
// par defaut (celles du code), [] = favori sans fusion.
// Marque et mode tels que PAYMENT_TYPE les ecrit : majuscules, '_' pour
// les espaces, jamais '/' (separateur du type). '' = absent (mode inconnu).
const RULE_TOKEN_RE = /^[^,\/\s\u0000-\u001f]{0,40}$/;

function normalizeFavoriteMerges(body) {
  if (body && body.reset === true) return null;
  const list = body && Array.isArray(body.merges) ? body.merges : null;
  if (!list) throw new Error('Liste de fusions attendue');
  if (list.length > MAX_MERGES) throw new Error(`${MAX_MERGES} fusions maximum`);
  const seen = new Map();
  const tokens = (v, what, name) => {
    const items = uniq((Array.isArray(v) ? v : []).map(x => String(x == null ? '' : x).trim().toUpperCase()));
    if (!items.length) throw new Error(`« ${name} » : choisir au moins ${what}`);
    if (items.length > MAX_MERGED) throw new Error(`${MAX_MERGED} valeurs maximum par fusion`);
    if (!items.every(x => RULE_TOKEN_RE.test(x))) throw new Error('Marque ou mode invalide');
    return items;
  };
  return list.map(m => {
    const name = String((m && m.name) || '').replace(/\s+/g, ' ').trim();
    if (!name) throw new Error('Nom de fusion requis');
    if (name.length > MAX_NAME) throw new Error(`Nom trop long (${MAX_NAME} caracteres maximum)`);
    const schemes = tokens(m.schemes, 'une marque', name);
    const modes = tokens(m.modes, 'un mode de lecture', name);
    // Un type de paiement (marque + mode) dans deux fusions : la premiere
    // l'emporterait sans que l'utilisateur le voie.
    schemes.forEach(sc => modes.forEach(mo => {
      const key = sc + '/' + mo;
      if (seen.has(key)) throw new Error(`« ${name} » et « ${seen.get(key)} » couvrent tous deux ${key}`);
      seen.set(key, name);
    }));
    return { name, schemes, modes };
  });
}

// --- Preferences d'affichage ---
// Filtre global Commercant / Terminal et espace de travail retrouves a la
// connexion suivante. Avant, le filtre etait perdu a chaque rechargement et
// l'espace n'etait retenu que par navigateur (localStorage). Les valeurs
// sont revalidees au chargement par le client (un commercant ou un TPE sorti
// du perimetre est ignore) : ici, seule la forme est controlee.
const WS_ID_RE = /^[0-9A-Za-z_-]{0,64}$/;

function normalizePreferences(body) {
  const b = body && typeof body === 'object' ? body : {};
  const workspace = String(b.workspace == null ? '' : b.workspace).trim();
  if (!WS_ID_RE.test(workspace)) throw new Error('Espace de travail invalide');
  const merchants = uniq((Array.isArray(b.merchants) ? b.merchants : []).map(x => String(x).trim()).filter(Boolean));
  if (merchants.length > MAX_ITEMS || !merchants.every(v => MERCHANT_RE.test(v))) {
    throw new Error('Identifiant de commercant invalide');
  }
  // terminals : TPE coches (plusieurs depuis la 1.4.18) ; terminal : choix
  // unique des versions precedentes, encore accepte.
  const rawTerminals = Array.isArray(b.terminals) ? b.terminals : (b.terminal ? [b.terminal] : []);
  const terminals = uniq(rawTerminals.map(x => String(x).trim()).filter(Boolean));
  if (terminals.length > MAX_ITEMS || !terminals.every(v => TERMINAL_RE.test(v))) {
    throw new Error('Identifiant de terminal invalide');
  }
  return { workspace, merchants, terminals };
}

module.exports = { parseViewQuery, normalizeWorkspace, normalizeMerges, normalizeFavoriteMerges, normalizePreferences, MAX_WORKSPACES };
