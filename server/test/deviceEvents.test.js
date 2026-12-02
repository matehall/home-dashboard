const test = require('node:test');
const assert = require('node:assert');
const { parseDeviceEvent, summarizeEvents } = require('../deviceEvents');

const NOW = Date.parse('2026-12-02T20:00:00Z');
const HOUR = 3600000;

test('parseDeviceEvent: godkänner en bootrapport och rensar fälten', () => {
  const e = parseDeviceEvent({ device: ' kiosk ', kind: 'boot', ts: NOW - HOUR, prevEndTs: NOW - 2 * HOUR, wifiErrors: '7', note: ' hej ' }, NOW);
  assert.deepStrictEqual(e, { device: 'kiosk', kind: 'boot', ts: NOW - HOUR, prevEndTs: NOW - 2 * HOUR, wifiErrors: 7, durationS: null, note: 'hej' });
});

test('parseDeviceEvent: nekar saknade eller ogiltiga fält', () => {
  assert.match(parseDeviceEvent(null, NOW).error, /object/);
  assert.match(parseDeviceEvent({ kind: 'boot', ts: NOW }, NOW).error, /device/);
  assert.match(parseDeviceEvent({ device: 'k', kind: 'x', ts: NOW }, NOW).error, /kind/);
  assert.match(parseDeviceEvent({ device: 'k', kind: 'boot' }, NOW).error, /ts/);
  assert.match(parseDeviceEvent({ device: 'k', kind: 'boot', ts: 'abc' }, NOW).error, /ts/);
});

test('parseDeviceEvent: tid långt i framtiden eller för gammal nekas (felställd klocka)', () => {
  assert.match(parseDeviceEvent({ device: 'k', kind: 'boot', ts: NOW + HOUR }, NOW).error, /range/);
  assert.match(parseDeviceEvent({ device: 'k', kind: 'boot', ts: NOW - 31 * 24 * HOUR }, NOW).error, /range/);
});

test('parseDeviceEvent: prevEndTs efter händelsen ignoreras, saknad siffra blir null', () => {
  const e = parseDeviceEvent({ device: 'k', kind: 'net-outage', ts: NOW, prevEndTs: NOW + 1, durationS: null, wifiErrors: '' }, NOW);
  assert.strictEqual(e.prevEndTs, null);
  assert.strictEqual(e.durationS, null);
  assert.strictEqual(e.wifiErrors, null);
});

test('summarizeEvents: räknar bara omstarter och hittar den senaste', () => {
  const ev = [
    { kind: 'boot', ts: NOW - HOUR },
    { kind: 'net-outage', ts: NOW - 30 * 60000 },
    { kind: 'boot', ts: NOW - 3 * 24 * HOUR },
    { kind: 'boot', ts: NOW - 20 * 24 * HOUR },
  ];
  assert.deepStrictEqual(summarizeEvents(ev, NOW), { lastBootTs: NOW - HOUR, boots24h: 1, boots7d: 2 });
  assert.deepStrictEqual(summarizeEvents([], NOW), { lastBootTs: null, boots24h: 0, boots7d: 0 });
});
