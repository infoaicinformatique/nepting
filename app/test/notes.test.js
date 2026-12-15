// Remarques sur les transactions : ecriture, lecture, suppression par
// l'auteur seul, compteur de la liste et respect du perimetre.
const { tx, MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');

declareMerchant(db);
db.ingestIPN({ transactionList: [
  tx('n-1', { dateTime: '20261205100000', amount: 1000 }),
  tx('n-2', { dateTime: '20261205110000', amount: 500 })
] });

const alice = { id: 'nc:alice', name: 'Alice Martin' };
const bob = { id: 'nc:bob', name: 'Bob' };

test('ajout et lecture dans l\'ordre, auteur conserve', () => {
  const first = db.addTransactionNote('n-1', alice, 'Client rembourse en especes');
  const second = db.addTransactionNote('n-1', bob, 'Vu avec le gerant');
  assert.ok(first.id < second.id);
  const notes = db.listTransactionNotes('n-1');
  assert.deepEqual(notes.map(n => [n.author_id, n.author_name, n.body]), [
    ['nc:alice', 'Alice Martin', 'Client rembourse en especes'],
    ['nc:bob', 'Bob', 'Vu avec le gerant']
  ]);
  assert.ok(notes[0].created_at);
});

test('la liste des transactions porte le nombre de remarques', () => {
  const rows = db.getTransactions({ limit: 10 }).transactions;
  const byUuid = Object.fromEntries(rows.map(r => [r.uuid, r.note_count]));
  assert.equal(byUuid['n-1'], 2);
  assert.equal(byUuid['n-2'], 0);
});

test('seul l\'auteur supprime sa remarque', () => {
  const note = db.addTransactionNote('n-2', alice, 'A verifier');
  assert.equal(db.deleteTransactionNote('n-2', note.id, bob.id), 'forbidden');
  // Identifiant d'une autre transaction : introuvable, pas supprime.
  assert.equal(db.deleteTransactionNote('n-1', note.id, alice.id), 'missing');
  assert.equal(db.listTransactionNotes('n-2').length, 1);
  assert.equal(db.deleteTransactionNote('n-2', note.id, alice.id), 'deleted');
  assert.equal(db.listTransactionNotes('n-2').length, 0);
});

test('hors perimetre, la transaction (et donc ses remarques) est invisible', () => {
  db.withScope(['AUTRE'], () => {
    assert.equal(db.getTransaction('n-1'), undefined);
  });
  db.withScope([MERCHANT], () => {
    assert.equal(db.getTransaction('n-1').uuid, 'n-1');
  });
});
