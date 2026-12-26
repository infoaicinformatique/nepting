// Fusions du favori reglables par utilisateur : validation des regles
// marque + mode et rangement du dashboard autonome (null = regles par
// defaut du client).
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');
const { normalizeFavoriteMerges } = require('../services/workspaces');

test('regles normalisees : majuscules, doublons retires, mode inconnu accepte', () => {
  const out = normalizeFavoriteMerges({ merges: [
    { name: '  CB   et Visa ', schemes: ['cb', 'VISA', 'CB'], modes: ['contact', 'SANS_CONTACT', ''] }
  ] });
  assert.deepEqual(out, [{ name: 'CB et Visa', schemes: ['CB', 'VISA'], modes: ['CONTACT', 'SANS_CONTACT', ''] }]);
  assert.deepEqual(normalizeFavoriteMerges({ merges: [] }), []);
  assert.equal(normalizeFavoriteMerges({ reset: true }), null);
});

test('regles refusees : nom, marque, mode, separateur, chevauchement', () => {
  const bad = merges => assert.throws(() => normalizeFavoriteMerges({ merges }));
  assert.throws(() => normalizeFavoriteMerges({}), /Liste de fusions attendue/);
  bad([{ name: '', schemes: ['CB'], modes: ['CONTACT'] }]);
  bad([{ name: 'x'.repeat(61), schemes: ['CB'], modes: ['CONTACT'] }]);
  bad([{ name: 'A', schemes: [], modes: ['CONTACT'] }]);
  bad([{ name: 'A', schemes: ['CB'], modes: [] }]);
  bad([{ name: 'A', schemes: ['CB/CONTACT'], modes: ['PISTE'] }]);
  assert.throws(() => normalizeFavoriteMerges({ merges: [
    { name: 'A', schemes: ['CB', 'VISA'], modes: ['CONTACT'] },
    { name: 'B', schemes: ['VISA'], modes: ['CONTACT', 'PISTE'] }
  ] }), /« B » et « A » couvrent tous deux VISA\/CONTACT/);
  // Meme marque, modes differents : pas de chevauchement.
  assert.equal(normalizeFavoriteMerges({ merges: [
    { name: 'A', schemes: ['CB'], modes: ['CONTACT'] },
    { name: 'B', schemes: ['CB'], modes: ['PISTE'] }
  ] }).length, 2);
});

test('rangement autonome : null tant que rien n est regle, puis retour au defaut', () => {
  assert.equal(db.getFavoriteMerges(), null);
  const rules = [{ name: 'Amex', schemes: ['AMEX'], modes: ['CONTACT'] }];
  db.setFavoriteMerges(rules);
  assert.deepEqual(db.getFavoriteMerges(), rules);
  db.setFavoriteMerges([]);
  assert.deepEqual(db.getFavoriteMerges(), []);
  db.setFavoriteMerges(null);
  assert.equal(db.getFavoriteMerges(), null);
});
