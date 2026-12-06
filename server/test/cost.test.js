const test = require('node:test');
const assert = require('node:assert');
const { priceOre, priceParts, dailyFixedKr, buildQuarters, buildReport } = require('../cost');
const { stockholmMidnight } = require('../consumption');

const Q = 15 * 60 * 1000;

test('gamla avtalet (spotpris + påslag) t.o.m. 2026-11-30, kvartspris från 1/12 (Stockholm-datum)', () => {
  const lastFixed = Date.UTC(2026, 10, 30, 22, 45); // 23:45 lokal tid 30/11
  const firstVar = Date.UTC(2026, 10, 30, 23, 0);   // 00:00 lokal tid 1/12
  const spot = new Map([[firstVar, 100]]);
  const avg = new Map([['2026-11', 53.61]]);
  assert.ok(Math.abs(priceOre(lastFixed, spot, avg) - (53.61 + 6.925 + 6) * 1.25) < 1e-9); // 83,16 öre: månadssnitt, inte kvartspris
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
  const spot = new Map(); // november är fakturerad (53,61 öre): (53,61 + 6,925 + 6) × 1,25 = 83,17 öre/kWh
  const r = buildReport(buildQuarters([], rows, spot), now);
  assert.strictEqual(r.today.hus.kwh, 4);
  // elhandel 3,33 + överföring 0,91 + skatt 1,32 + fasta avgifter 0,54 (säkring 11,22 kr + månadsavgift 49/30 kr per dygn, 4 av 96 kvartar)
  assert.strictEqual(r.today.hus.kr, 6.09);
  assert.deepStrictEqual(r.today.hus.parts, { energi: 2.68, paslag: 0.65, manadsavgift: 0.07, overforing: 0.91, skatt: 1.32, sakring: 0.47 });
  assert.strictEqual(r.today.bil, null);
  assert.strictEqual(r.days.length, 30);
  assert.strictEqual(r.months.length, 12);
  assert.strictEqual(r.month.hus.kr, 6.09);
});

test('DST-dygn har 92 respektive 100 kvartar', () => {
  assert.strictEqual((stockholmMidnight('2026-03-30') - stockholmMidnight('2026-03-29')) / Q, 92);
  assert.strictEqual((stockholmMidnight('2026-10-26') - stockholmMidnight('2026-10-25')) / Q, 100);
});

test('ofullständigt flaggas när spotpris saknas efter 1/12', () => {
  const ts = stockholmMidnight('2026-12-02');
  const r = buildReport(buildQuarters([], [{ ts, value: 4 }], new Map()), ts + 3600000);
  assert.strictEqual(r.today.incomplete, true);
  // energi och påslag saknas, men nät (0,23), skatt (0,33) och fasta avgifter (säkring 11,22 kr / 96; månadsavgiften är gratis i december) räknas
  assert.deepStrictEqual(r.today.hus.parts, { energi: 0, paslag: 0, manadsavgift: 0, overforing: 0.23, skatt: 0.33, sakring: 0.12 });
});

test('elnätsfakturan för november 2026 (1 727 kWh) stämmer med nät, skatt och säkringsavgift inkl. moms: 1 297,00 kr', () => {
  const start = stockholmMidnight('2026-11-01');
  const kw = 1727 / (30 * 24);
  const rows = Array.from({ length: 30 * 96 }, (_, i) => ({ ts: start + i * Q, value: kw }));
  const r = buildReport(buildQuarters([], rows, new Map()), stockholmMidnight('2026-12-01') - 1);
  const p = r.month.hus.parts;
  const elnat = p.overforing + p.skatt + p.sakring;
  assert.ok(Math.abs(p.manadsavgift - 49) < 0.01); // elhandelns månadsavgift under gamla avtalet
  assert.ok(Math.abs(r.month.hus.kwh - 1727) < 0.01);
  assert.ok(Math.abs(elnat - 1297) < 0.5, `elnät ${elnat}`); // fakturan avrundar skatten (621,58 mot 621,72)
});

test('månadsavgiften är gratis dec–feb och 49 kr/mån därefter', () => {
  assert.deepStrictEqual(dailyFixedKr('2026-12-15'), { sakring: 4095 / 365, manadsavgift: 0 });
  assert.ok(Math.abs(dailyFixedKr('2027-03-10').manadsavgift - 49 / 31) < 1e-9);
  assert.ok(Math.abs(dailyFixedKr('2026-11-10').manadsavgift - 49 / 30) < 1e-9);
  assert.strictEqual(priceParts(stockholmMidnight('2026-12-02'), new Map()), null);
});

test('spotpris får moms, rabatten upphör 2028-12-01', () => {
  const t1 = stockholmMidnight('2026-12-01');
  assert.ok(Math.abs(priceOre(t1, new Map([[t1, 51.521]])) - 68.25125) < 1e-9);
  const last = stockholmMidnight('2028-11-30');
  const after = stockholmMidnight('2028-12-01');
  assert.ok(Math.abs(priceOre(last, new Map([[last, 100]])) - 128.85) < 1e-9);
  assert.ok(Math.abs(priceOre(after, new Map([[after, 100]])) - 132.6) < 1e-9);
});

test('elnätsfakturan för oktober 2026 (1 535 kWh) stämmer: 1 201,88 kr inkl. moms', () => {
  const start = stockholmMidnight('2026-10-01');
  const quarters = (stockholmMidnight('2026-11-01') - start) / Q; // 31 dygn, 2 976 kvartar (en timme extra vid vintertid)
  const kw = 1535 / (quarters / 4);
  const rows = Array.from({ length: quarters }, (_, i) => ({ ts: start + i * Q, value: kw }));
  const r = buildReport(buildQuarters([], rows, new Map()), stockholmMidnight('2026-11-01') - 1);
  const p = r.month.hus.parts;
  const elnat = p.overforing + p.skatt + p.sakring;
  assert.ok(Math.abs(r.month.hus.kwh - 1535) < 0.01);
  assert.ok(Math.abs(elnat - 1201.88) < 0.5, `elnät ${elnat}`);
});
