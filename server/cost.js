// Elkostnad för elbil och hus per dag, månad och år.
// Pris (inkl. moms): t.o.m. 2026-11-30 rörligt avtal (spotpris + 6,925 rörliga kostnader + 6,0 fasta påslag, öre ex. moms, × 1,25),
// därefter kvartspris (spotpris × 1,25 + påslag) per kvart. Siffrorna för det gamla avtalet kommer från oktoberfakturan.
// Gamla avtalet använder månadens snittspotpris, inte kvartspriset. Saknas månadssnittet används oktoberfakturans 61,8 öre.
// Spotpriset i databasen är utan moms (elprisetjustnu.se), så moms läggs på här.
// Påslag: 7,5 öre avtal − 3,75 öre rabatt (24 mån, t.o.m. 2028-11-30) + 0,1 öre elcertifikat, inkl. moms.
// Månadsavgiften (49 kr, gratis första 3 mån) ingår inte.
// Zen mäter hela huset inklusive laddaren, så huset räknas som hus_effekt − ev_effekt (minst 0).
// Energi per kvart = medeleffekt (kW) × 0,25, samma metod som consumption.js.
const { stockholmDate, addDays, stockholmMidnight } = require('./consumption');

const QUARTER_MS = 15 * 60 * 1000;
const FIXED_UNTIL = '2026-12-01'; // första datum med kvartspris-avtalet (Stockholm-datum)
const OLD_VAR_ORE = 6.925; // rörliga kostnader (elcertifikat, balansansvar, volympåslag, ursprungsgarantier, SVK), ex. moms
const OLD_MARKUP_ORE = 6.0; // fasta påslag, ex. moms
// Gamla avtalet debiterade månadens snittspotpris (SE2, ex. moms) för alla kvartar. Fakturerade månader anges här;
// övriga månader räknas ur spotpriserna i databasen om de är fullständiga (minst 95 % av kvartarna).
const OLD_MONTH_SPOT = { '2026-10': 36.503, '2026-11': 53.61 }; // oktoberfakturan; elprisetjustnu.se ger 36,52, tabellen på skekraft.se 42,8 (stämmer inte med fakturan)
const OLD_FALLBACK_ORE = (36.503 + OLD_VAR_ORE + OLD_MARKUP_ORE) * 1.25; // oktoberfakturan: 61,8 öre inkl. moms, utan månadsavgift
const VAT = 1.25;
const DISCOUNT_UNTIL = '2028-12-01'; // första datum utan rabatt (Stockholm-datum)
const ELCERT_ORE = 0.1;
const MARKUP_ORE = 7.5;
const DISCOUNT_ORE = 3.75;
const HOUSE_SENSOR = process.env.CONSUMPTION_SENSOR || 'hus_effekt';
const EV_SENSOR = 'ev_effekt';
const CACHE_MS = 60 * 1000;

// Månadens snittspotpris (öre ex. moms) ur kvartspriser: Map 'YYYY-MM' → snitt, bara för nästan fullständiga månader.
function monthlyAverages(spot) {
  const acc = new Map();
  for (const [ts, ore] of spot) {
    const k = stockholmDate(ts).slice(0, 7);
    const a = acc.get(k) || { sum: 0, n: 0 };
    a.sum += ore; a.n += 1;
    acc.set(k, a);
  }
  const out = new Map();
  for (const [k, a] of acc) {
    const [y, m] = k.split('-').map(Number);
    if (a.n >= 0.95 * new Date(Date.UTC(y, m, 0)).getUTCDate() * 96) out.set(k, a.sum / a.n);
  }
  return out;
}

// Öre/kWh för en kvart, eller null om spotpris saknas när det behövs.
// monthAvg: Map 'YYYY-MM' → månadssnitt (monthlyAverages(spot)); behövs bara för tiden före kvartspris-avtalet.
function priceOre(ts, spot, monthAvg = monthlyAverages(spot)) {
  const ore = spot.get(ts);
  if (stockholmDate(ts) < FIXED_UNTIL) {
    const m = stockholmDate(ts).slice(0, 7);
    const avg = OLD_MONTH_SPOT[m] ?? monthAvg.get(m);
    return avg === undefined ? OLD_FALLBACK_ORE : (avg + OLD_VAR_ORE + OLD_MARKUP_ORE) * VAT;
  }
  if (ore === undefined || ore === null) return null;
  const discount = stockholmDate(ts) < DISCOUNT_UNTIL ? DISCOUNT_ORE : 0;
  return ore * VAT + MARKUP_ORE + ELCERT_ORE - discount;
}

// evRows/houseRows: [{ ts, value (kW) }] per kvart. spot: Map ts → öre/kWh.
// Returnerar kvartar { ts, bilKwh, husKwh, ore } där bilKwh/husKwh är null om mätvärde saknas.
function buildQuarters(evRows, houseRows, spot) {
  const ev = new Map(evRows.map((r) => [r.ts, r.value]));
  const house = new Map(houseRows.map((r) => [r.ts, r.value]));
  const monthAvg = monthlyAverages(spot);
  const all = [...new Set([...ev.keys(), ...house.keys()])].sort((a, b) => a - b);
  return all.map((ts) => {
    const e = ev.get(ts);
    const h = house.get(ts);
    return {
      ts,
      bilKwh: e === undefined ? null : e * 0.25,
      husKwh: h === undefined ? null : Math.max(0, h - (e ?? 0)) * 0.25,
      ore: priceOre(ts, spot, monthAvg),
    };
  });
}

// Summerar kvartar per nyckel. Ger { [key]: { bil: {kwh, kr}|null, hus: {...}|null, incomplete } }.
function aggregate(quarters, keyOf) {
  const out = new Map();
  for (const q of quarters) {
    const key = keyOf(q.ts);
    const slot = out.get(key) || { bil: null, hus: null, incomplete: false };
    for (const [kind, kwh] of [['bil', q.bilKwh], ['hus', q.husKwh]]) {
      if (kwh === null) continue;
      slot[kind] = slot[kind] || { kwh: 0, kr: 0 };
      slot[kind].kwh += kwh;
      if (q.ore === null) slot.incomplete = true;
      else slot[kind].kr += (kwh * q.ore) / 100;
    }
    out.set(key, slot);
  }
  return out;
}

const round = (p) => (p ? { kwh: Math.round(p.kwh * 1000) / 1000, kr: Math.round(p.kr * 100) / 100 } : null);
const point = (key, slot) => ({ key, bil: round(slot?.bil), hus: round(slot?.hus), incomplete: slot?.incomplete ?? false });

function monthsBack(month, n) { // 'YYYY-MM' n månader bakåt
  let [y, m] = month.split('-').map(Number);
  m -= n;
  while (m < 1) { m += 12; y -= 1; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

// Bygger svaret från färdiga kvartar (ren funktion, testas utan databas).
function buildReport(quarters, now) {
  const today = stockholmDate(now);
  const byDay = aggregate(quarters, (ts) => stockholmDate(ts));
  const byMonth = aggregate(quarters, (ts) => stockholmDate(ts).slice(0, 7));
  const byYear = aggregate(quarters, (ts) => stockholmDate(ts).slice(0, 4));

  const days = [];
  for (let i = 29; i >= 0; i--) { const k = addDays(today, -i); days.push(point(k, byDay.get(k))); }
  const thisMonth = today.slice(0, 7);
  const months = [];
  for (let i = 11; i >= 0; i--) { const k = monthsBack(thisMonth, i); months.push(point(k, byMonth.get(k))); }
  const thisYear = today.slice(0, 4);
  const firstYear = Math.min(Number(thisYear), ...[...byYear.keys()].map(Number));
  const years = [];
  for (let y = firstYear; y <= Number(thisYear); y++) years.push(point(String(y), byYear.get(String(y))));

  return {
    ts: now,
    today: point(today, byDay.get(today)),
    month: point(thisMonth, byMonth.get(thisMonth)),
    days, months, years,
  };
}

let cache = null;
async function getCost(now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  const db = require('./db'); // laddas här så att de rena funktionerna kan testas utan SQLite
  const from = stockholmMidnight(`${Number(stockholmDate(now).slice(0, 4)) - 4}-01-01`);
  const to = stockholmMidnight(addDays(stockholmDate(now), 1));
  const area = (process.env.ELECTRICITY_AREA || '').toUpperCase();
  const [ev, house, prices] = await Promise.all([
    db.getQuarterAverages(EV_SENSOR, from, to),
    db.getQuarterAverages(HOUSE_SENSOR, from, to),
    area ? db.getPrices(area, from, to) : [],
  ]);
  const spot = new Map(prices.map((p) => [p.ts, p.ore]));
  const value = buildReport(buildQuarters(ev, house, spot), now);
  cache = { at: now, value };
  return value;
}

module.exports = { getCost, priceOre, buildQuarters, aggregate, buildReport, OLD_FALLBACK_ORE, VAT, QUARTER_MS };
