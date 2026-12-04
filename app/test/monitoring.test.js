// Calculs de la surveillance : plages d'activite et silence des notifications.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../services/monitoring');

const WEEKDAYS = m.parseDays('1-6');
const HOURS = { start: 8, end: 20 };
const local = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const H = 3600 * 1000;

test('parseHourRange lit "8-20" et retombe sur le defaut si invalide', () => {
  assert.deepEqual(m.parseHourRange('7-22'), { start: 7, end: 22 });
  assert.deepEqual(m.parseHourRange(' 9 - 18 '), { start: 9, end: 18 });
  assert.deepEqual(m.parseHourRange('20-8'), { start: 8, end: 20 });
  assert.deepEqual(m.parseHourRange('n\'importe quoi'), { start: 8, end: 20 });
  assert.deepEqual(m.parseHourRange(undefined), { start: 8, end: 20 });
});

test('parseDays accepte plages et listes, 0 = dimanche', () => {
  assert.deepEqual([...m.parseDays('1-5')], [1, 2, 3, 4, 5]);
  assert.deepEqual([...m.parseDays('0,6')], [0, 6]);
  assert.deepEqual([...m.parseDays('1-3,5')], [1, 2, 3, 5]);
  assert.deepEqual([...m.parseDays('9')], [1, 2, 3, 4, 5, 6]);
});

test('silence desactive quand ALERT_SILENCE_HOURS vaut 0', () => {
  assert.equal(m.silenceStatus({ lastMs: 0, now: local(2026, 12, 2, 12), hours: 0,
    activeHours: HOURS, activeDays: WEEKDAYS }), null);
});

test('hors plage (dimanche, ou la nuit) : etat inchange', () => {
  // 6 decembre 2026 = dimanche
  assert.equal(m.silenceStatus({ lastMs: 0, now: local(2026, 12, 6, 12), hours: 2,
    activeHours: HOURS, activeDays: WEEKDAYS }), null);
  assert.equal(m.silenceStatus({ lastMs: 0, now: local(2026, 12, 2, 22), hours: 2,
    activeHours: HOURS, activeDays: WEEKDAYS }), null);
});

test('le silence se compte depuis l\'ouverture, pas depuis la veille au soir', () => {
  const lastMs = local(2026, 12, 1, 19); // mardi 19 h
  const base = { lastMs, hours: 2, activeHours: HOURS, activeDays: WEEKDAYS };
  // Mercredi 9 h : 1 h depuis l'ouverture, pas d'alerte malgre 14 h de silence.
  assert.equal(m.silenceStatus({ ...base, now: local(2026, 12, 2, 9) }).silent, false);
  // Mercredi 10 h 30 : 2 h 30 depuis l'ouverture.
  const late = m.silenceStatus({ ...base, now: local(2026, 12, 2, 10, 30) });
  assert.equal(late.silent, true);
  assert.equal(late.silentMinutes, 150);
});

test('une notification recente en journee leve le silence', () => {
  const now = local(2026, 12, 2, 15);
  assert.equal(m.silenceStatus({ lastMs: now - 0.5 * H, now, hours: 2,
    activeHours: HOURS, activeDays: WEEKDAYS }).silent, false);
  assert.equal(m.silenceStatus({ lastMs: now - 3 * H, now, hours: 2,
    activeHours: HOURS, activeDays: WEEKDAYS }).silent, true);
});

test('healthCheck lit reellement la base', () => {
  const h = m.healthCheck();
  assert.equal(h.checks.database, 'ok');
  assert.ok(['ok', 'degraded'].includes(h.status));
});
