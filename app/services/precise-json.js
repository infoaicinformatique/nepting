// Lecture sans perte des grands entiers des notifications Nepting.
//
// Extrait de server.js pour etre teste unitairement (test/precise-json.test.js) :
// server.js demarre le serveur des qu'on le charge.

// Met entre guillemets, hors chaines, tout entier que Number ne represente pas
// exactement : il arrive alors en String et database.js le stocke tel quel.
// Les decimaux et les petits entiers restent des nombres.
const NUMBER_TOKEN = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y;
function quoteUnsafeIntegers(text) {
  let out = '';
  let start = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c !== '-' && (c < '0' || c > '9')) continue;
    NUMBER_TOKEN.lastIndex = i;
    const m = NUMBER_TOKEN.exec(text);
    if (!m) continue;
    const token = m[0];
    if (!m[1] && !m[2] && !Number.isSafeInteger(Number(token))) {
      out += text.slice(start, i) + '"' + token + '"';
      start = i + token.length;
    }
    i += token.length - 1;
  }
  return out + text.slice(start);
}

function parsePreciseJson(text) {
  return JSON.parse(quoteUnsafeIntegers(text));
}

module.exports = { quoteUnsafeIntegers, parsePreciseJson };
