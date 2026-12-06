const test = require('node:test');
const assert = require('node:assert');
const { priceOre, buildQuarters, buildReport } = require('../cost');
const { stockholmMidnight } = require('../consumption');

const Q = 15 * 60 * 1000;

test('gamla avtalet (spotpris + påslag) t.o.m. 2026-11-30, kvartspris från 1/12 (Stockholm-datum)', () => {
  const lastFixed = Date.UTC(2026, 10, 30, 22, 45); // 23:45 lokal tid 30/11
  const firstVar = Date.UTC(2026, 10, 30, 23, 0);   // 00:00 lokal tid 1/12
  const spot = new Map([[firstVar, 100]]);
  const avg = new Map([['2026-11', 53.6]]);
  assert.ok(Math.abs(priceOre(lastFixed, spot, avg) - (53.6 + 6.925 + 6) * 1.25) < 1e-9); // 83,16 öre: månadssnitt, inte kvartspris
  assert.ok(Math.abs(priceOre(lastFixed - 40 * 24 * 3600 * 1000, spot, avg) - (36.503 + 12.925) * 1.25) < 1e-9); // oktoberfakturan
  assert.ok(Math.abs(priceOre(Date.UTC(2026, 8, 15), spot, avg) - 61.785) < 1e-9); // okänd månad: reserv
  assert.ok(Math.abs(priceOre(firstVar, spot) - 128.85) < 1e-9); // 100 × 1,25 + 3,85
  assert.strictEqual(priceOre(firstVar + Q, spot), null); // spotpris saknas
});

test('hus = hus - bil, minst 0, bil null utan mätvärde', () => {
  const ts = Date.UTC(2026, 10, 10, 12);
  const [a] = buildQuarters([{ ts, value: 4 }], [{ ts, value: 6 }], new Map());
  assert.strictEqual(a.bilKwh, 1);
  assert.strictEqual(a.husKwh, 0.5);
  const [b] = buildQuarters([{ ts, value: 7 }], [{ ts, value: 6 }], new Map());
  assert.strictEqual(b.husKwh, 0);
  const [c] = buildQuarters([], [{ ts, value: 2 }], new Map());
  assert.strictEqual(c.bilKwh, null);
});

test('rapport: dagskostnad med gamla avtalets spotpris', () => {
  const now = Date.UTC(2026, 10, 10, 12);
  const start = stockholmMidnight('2026-11-10');
  const rows = Array.from({ length: 4 }, (_, i) => ({ ts: start + i * Q, value: 4 })); // 4 kW i en timme = 4 kWh
  const nov = stockholmMidnight('2026-11-01'); // hela novembers spotpris (2880 kvartar à 50 öre) ger månadssnittet
  const spot = new Map(Array.from({ length: 2880 }, (_, i) => [nov + i * Q, 50])); // (50 + 6,925 + 6) × 1,25 = 78,656 öre
  spot.set(start, 500); // en avvikande kvart ändrar bara månadssnittet marginellt; priset är ändå månadssnittet
  const r = buildReport(buildQuarters([], rows, spot), now);
  assert.strictEqual(r.today.hus.kwh, 4);
  assert.strictEqual(r.today.hus.kr, 3.15);
  assert.strictEqual(r.today.bil, null);
  assert.strictEqual(r.days.length, 30);
  assert.strictEqual(r.months.length, 12);
  assert.strictEqual(r.month.hus.kr, 3.15);
});

test('DST-dygn har 92 respektive 100 kvartar', () => {
  assert.strictEqual((stockholmMidnight('2026-03-30') - stockholmMidnight('2026-03-29')) / Q, 92);
  assert.strictEqual((stockholmMidnight('2026-10-26') - stockholmMidnight('2026-10-25')) / Q, 100);
});

test('ofullständigt flaggas när spotpris saknas efter 1/12', () => {
  const ts = stockholmMidnight('2026-12-02');
  const r = buildReport(buildQuarters([], [{ ts, value: 4 }], new Map()), ts + 3600000);
  assert.strictEqual(r.today.incomplete, true);
  assert.strictEqual(r.today.hus.kr, 0);
});

test('spotpris får moms, rabatten upphör 2028-12-01', () => {
  const t1 = stockholmMidnight('2026-12-01');
  assert.ok(Math.abs(priceOre(t1, new Map([[t1, 51.521]])) - 68.25125) < 1e-9);
  const last = stockholmMidnight('2028-11-30');
  const after = stockholmMidnight('2028-12-01');
  assert.ok(Math.abs(priceOre(last, new Map([[last, 100]])) - 128.85) < 1e-9);
  assert.ok(Math.abs(priceOre(after, new Map([[after, 100]])) - 132.6) < 1e-9);
});
