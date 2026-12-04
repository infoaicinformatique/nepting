// Lecture sans perte des identifiants Nepting au-dela de 2^53.
const test = require('node:test');
const assert = require('node:assert/strict');
const { quoteUnsafeIntegers, parsePreciseJson } = require('../services/precise-json');

test('un entier au-dela de 2^53 arrive en texte exact', () => {
  const body = parsePreciseJson('{"transactionId":72178301107438593}');
  assert.equal(body.transactionId, '72178301107438593');
});

test('les petits entiers, decimaux et exposants restent des nombres', () => {
  const body = parsePreciseJson('{"amount":826,"rate":1.5,"big":1e20,"neg":-12}');
  assert.deepEqual(body, { amount: 826, rate: 1.5, big: 1e20, neg: -12 });
});

test('2^53 - 1 reste un nombre, 2^53 + 1 passe en texte', () => {
  const body = parsePreciseJson('[9007199254740991,9007199254740993]');
  assert.deepEqual(body, [9007199254740991, '9007199254740993']);
});

test('un entier negatif hors limite garde son signe', () => {
  assert.equal(parsePreciseJson('{"x":-72178301107438593}').x, '-72178301107438593');
});

test('un nombre dans une chaine, meme apres un guillemet echappe, est intact', () => {
  const text = '{"p":"ref \\"x\\" 99999999999999999999","n":99999999999999999999}';
  assert.deepEqual(parsePreciseJson(text), { p: 'ref "x" 99999999999999999999', n: '99999999999999999999' });
});

test('un antislash final dans une chaine ne fait pas sortir de la chaine', () => {
  const text = '{"a":"c:\\\\","b":72178301107438593}';
  assert.deepEqual(parsePreciseJson(text), { a: 'c:\\', b: '72178301107438593' });
});

test('le texte sans grand entier est rendu tel quel', () => {
  const text = '{"a":[1,2,{"b":"c"}],"d":null,"e":true}';
  assert.equal(quoteUnsafeIntegers(text), text);
});
