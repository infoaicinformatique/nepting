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

module.exports = { parseViewQuery, normalizeWorkspace, MAX_WORKSPACES };
