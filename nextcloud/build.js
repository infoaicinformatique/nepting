#!/usr/bin/env node
// Assemble l'app Nextcloud "nepting" a partir des sources du dashboard.
//
// Le front n'existe qu'une fois (app/public) : ce script en derive l'app
// plutot que d'en garder une copie qui divergerait.
//   - js/app.js et js/chart.umd.min.js : copies telles quelles ;
//   - css/nepting.css : style.css dont chaque regle est cantonnee a
//     #nepting-root (sans cela, ses regles sur body, table, * ou :root
//     restylaient l'interface de Nextcloud), suivi de src/nextcloud.css ;
//   - templates/main.php : le <body> d'index.html, sans les elements
//     marques data-standalone-only (journal, configuration, theme,
//     deconnexion), enveloppe dans #nepting-root.
//
// Usage : node nextcloud/build.js   ->  nextcloud/build/nepting/ et
//         nextcloud/build/nepting-<version>.tar.gz (a extraire dans apps/)
// Aucune dependance : Node seul.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC_APP = path.join(__dirname, 'nepting');
const SRC_EXTRA = path.join(__dirname, 'src');
const PUBLIC = path.join(ROOT, 'app', 'public');
const OUT_DIR = path.join(__dirname, 'build');
const OUT = path.join(OUT_DIR, 'nepting');
const SCOPE = '#nepting-root';

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

// --- CSS : cantonnement a #nepting-root ---

function scopeSelector(sel) {
  sel = sel.trim();
  if (!sel) return sel;
  if (sel === ':root' || sel === 'body' || sel === 'html') return SCOPE;
  if (sel === '*') return `${SCOPE}, ${SCOPE} *`;
  const body = /^body(\.[\w-]+)?(.*)$/.exec(sel);
  if (body) return SCOPE + (body[1] || '') + body[2];
  if (sel.startsWith(':root')) return SCOPE + sel.slice(5);
  return `${SCOPE} ${sel}`;
}

// Decoupe une liste de selecteurs sur les virgules de premier niveau.
function splitSelectors(prelude) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of prelude) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

// Lit le bloc {...} qui commence a `start` (accolade ouvrante) ; renvoie
// l'indice de l'accolade fermante correspondante.
function blockEnd(css, start) {
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') { depth--; if (depth === 0) return i; }
  }
  throw new Error('CSS : accolade non fermee a ' + start);
}

function scopeCss(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open === -1) { out += css.slice(i); break; }
    const prelude = css.slice(i, open).trim();
    const end = blockEnd(css, open);
    const inner = css.slice(open + 1, end);
    if (/^@(media|supports)/.test(prelude)) {
      out += `${prelude} {\n${scopeCss(inner)}}\n`;
    } else if (/^@(-webkit-)?keyframes/.test(prelude)) {
      // Noms prefixes : "pulse" ou "fade" peuvent exister cote Nextcloud.
      out += `${prelude.replace(/keyframes\s+/, 'keyframes nepting-')} {${inner}}\n`;
    } else if (prelude.startsWith('@')) {
      out += `${prelude} {${inner}}\n`;
    } else {
      out += `${splitSelectors(prelude).map(scopeSelector).join(', ')} {${inner}}\n`;
    }
    i = end + 1;
  }
  return out;
}

function buildCss() {
  const raw = fs.readFileSync(path.join(PUBLIC, 'css', 'style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const keyframes = [...raw.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]);
  let scoped = scopeCss(raw);
  for (const name of keyframes) {
    scoped = scoped.replace(new RegExp(`(animation(?:-name)?\\s*:[^;]*?)\\b${name}\\b`, 'g'), `$1nepting-${name}`);
  }
  const extra = fs.readFileSync(path.join(SRC_EXTRA, 'nextcloud.css'), 'utf8');
  return '/* Genere par nextcloud/build.js depuis app/public/css/style.css : ne pas modifier. */\n' +
    scoped + '\n' + extra;
}

// --- Gabarit : corps d'index.html sans les elements data-standalone-only ---

function removeMarked(html) {
  for (;;) {
    const m = /<([a-z][a-z0-9]*)\b[^>]*\sdata-standalone-only\b[^>]*>/i.exec(html);
    if (!m) return html;
    const tag = m[1].toLowerCase();
    const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
    re.lastIndex = m.index;
    let depth = 0, end = -1, t;
    while ((t = re.exec(html))) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    if (end === -1) throw new Error('Gabarit : <' + tag + '> non ferme');
    html = html.slice(0, m.index) + html.slice(end);
  }
}

function buildTemplate() {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const body = /<body[^>]*>([\s\S]*?)<script/i.exec(html);
  if (!body) throw new Error('index.html : <body> introuvable');
  let inner = removeMarked(body[1]).replace(/<!--[\s\S]*?-->/g, '');
  if (inner.includes('<?')) throw new Error('index.html contient "<?" : refuse dans un gabarit PHP');
  return `<?php
// Genere par nextcloud/build.js depuis app/public/index.html : ne pas modifier.
/** @var array $_ */
?>
<div id="nepting-root" data-mode="nextcloud" data-api-base="<?php p($_['apiBase']); ?>" data-workspaces-url="<?php p($_['workspacesUrl']); ?>" data-merges-url="<?php p($_['mergesUrl']); ?>" data-favorite-merges-url="<?php p($_['favoriteMergesUrl']); ?>" data-prefs-url="<?php p($_['prefsUrl']); ?>">
${inner.trim()}
</div>
`;
}

// --- Assemblage ---

function main() {
  const info = fs.readFileSync(path.join(SRC_APP, 'appinfo', 'info.xml'), 'utf8');
  const version = /<version>([^<]+)<\/version>/.exec(info)[1];

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  copyDir(SRC_APP, OUT);
  fs.mkdirSync(path.join(OUT, 'js'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'css'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'templates'), { recursive: true });

  fs.copyFileSync(path.join(PUBLIC, 'js', 'app.js'), path.join(OUT, 'js', 'app.js'));
  fs.copyFileSync(path.join(PUBLIC, 'js', 'vendor', 'chart.umd.min.js'), path.join(OUT, 'js', 'chart.umd.min.js'));
  fs.writeFileSync(path.join(OUT, 'css', 'nepting.css'), buildCss());
  fs.writeFileSync(path.join(OUT, 'templates', 'main.php'), buildTemplate());

  const tarball = path.join(OUT_DIR, `nepting-${version}.tar.gz`);
  execFileSync('tar', ['czf', tarball, '-C', OUT_DIR, 'nepting']);
  console.log(`App Nextcloud ${version} : ${path.relative(ROOT, OUT)}/ et ${path.relative(ROOT, tarball)}`);
}

main();
