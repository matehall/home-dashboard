// Elkostnad för elbil och hus per dag, månad och år.
// Pris (inkl. moms): t.o.m. 2026-11-30 rörligt avtal (spotpris + 6,925 rörliga kostnader + 6,0 fasta påslag, öre ex. moms, × 1,25),
// därefter kvartspris (spotpris × 1,25 + påslag) per kvart. Siffrorna för det gamla avtalet kommer från oktoberfakturan.
// Gamla avtalet använder månadens snittspotpris, inte kvartspriset. Saknas månadssnittet används oktoberfakturans 61,8 öre.
// Spotpriset i databasen är utan moms (elprisetjustnu.se), så moms läggs på här.
// Påslag: 7,5 öre avtal − 3,75 öre rabatt (24 mån, t.o.m. 2028-11-30) + 0,1 öre elcertifikat, inkl. moms.
// Elnät (Umeå Energi Elnät, 20 A, novemberfakturan 2026): överföringsavgift 18,1 öre/kWh, energiskatt 36 öre/kWh med avdrag −9,6 öre/kWh
// (alla ex. moms) och säkringsavgift 3 276 kr/år ex. moms. Elhandelns månadsavgift 49 kr inkl. moms (gratis dec–feb under nya avtalet).
// Fasta avgifter (säkring, månadsavgift) fördelas lika över dygnets kvartar och läggs på huset (inte bilen), bara för kvartar med husdata.
// Elnätets tariff och skattesatsen kan ändras vid årsskiftet: uppdatera konstanterna nedan då.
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
const OLD_FALLBACK_SPOT = 36.503; // oktoberfakturans snitt, används när månadssnittet saknas
const VAT = 1.25;
const DISCOUNT_UNTIL = '2028-12-01'; // första datum utan rabatt (Stockholm-datum)
const ELCERT_ORE = 0.1;
const MARKUP_ORE = 7.5;
const DISCOUNT_ORE = 3.75;
const TRANSFER_ORE = 18.1 * VAT; // överföringsavgift, öre/kWh inkl. moms
const TAX_ORE = (36 - 9.6) * VAT; // energiskatt efter avdrag, öre/kWh inkl. moms
const FUSE_KR_YEAR = 3276 * VAT; // säkringsavgift, kr/år inkl. moms (fakturan räknar dagar / 365)
const RETAIL_FEE_KR = 49; // elhandelns månadsavgift inkl. moms
const RETAIL_FEE_FREE_FROM = '2026-12-01'; // nya avtalet: gratis första 3 månaderna
const RETAIL_FEE_PAID_FROM = '2027-03-01';
// Elhandel: energi, paslag, manadsavgift. Elnät: overforing, skatt, sakring (energiskatten debiteras av nätbolaget).
const PARTS = ['energi', 'paslag', 'manadsavgift', 'overforing', 'skatt', 'sakring'];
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

// Elhandelspris för en kvart i öre/kWh inkl. moms, uppdelat: { energi (spot med moms), paslag }. null om spotpris saknas när det behövs.
// monthAvg: Map 'YYYY-MM' → månadssnitt (monthlyAverages(spot)); behövs bara för tiden före kvartspris-avtalet.
function priceParts(ts, spot, monthAvg = monthlyAverages(spot)) {
  const ore = spot.get(ts);
  if (stockholmDate(ts) < FIXED_UNTIL) {
    const m = stockholmDate(ts).slice(0, 7);
    const avg = OLD_MONTH_SPOT[m] ?? monthAvg.get(m) ?? OLD_FALLBACK_SPOT;
    return { energi: avg * VAT, paslag: (OLD_VAR_ORE + OLD_MARKUP_ORE) * VAT };
  }
  if (ore === undefined || ore === null) return null;
  const discount = stockholmDate(ts) < DISCOUNT_UNTIL ? DISCOUNT_ORE : 0;
  return { energi: ore * VAT, paslag: MARKUP_ORE + ELCERT_ORE - discount };
}

// Öre/kWh för elhandeln (energi + påslag), eller null om spotpris saknas när det behövs.
function priceOre(ts, spot, monthAvg = monthlyAverages(spot)) {
  const p = priceParts(ts, spot, monthAvg);
  return p ? p.energi + p.paslag : null;
}

const daysInMonth = (date) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();

// Fasta avgifter per dygn (kr inkl. moms): säkringsavgift (elnät) och elhandelns månadsavgift fördelad på månadens dagar.
function dailyFixedKr(date) {
  const feeFree = date >= RETAIL_FEE_FREE_FROM && date < RETAIL_FEE_PAID_FROM;
  return { sakring: FUSE_KR_YEAR / 365, manadsavgift: feeFree ? 0 : RETAIL_FEE_KR / daysInMonth(date) };
}

// Fasta kostnader (kr) för en kvart: dygnets belopp delat på dygnets kvartar (92 och 100 vid sommar-/vintertid).
function quarterFixedKr(ts) {
  const date = stockholmDate(ts);
  const quarters = (stockholmMidnight(addDays(date, 1)) - stockholmMidnight(date)) / QUARTER_MS;
  const d = dailyFixedKr(date);
  return { sakring: d.sakring / quarters, manadsavgift: d.manadsavgift / quarters };
}

// evRows/houseRows: [{ ts, value (kW) }] per kvart. spot: Map ts → öre/kWh.
// Returnerar kvartar { ts, bilKwh, husKwh, price: {energi, paslag}|null (öre/kWh), fastKr { sakring, manadsavgift } (kr, bara om husdata finns) }.
// bilKwh/husKwh är null om mätvärde saknas.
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
      price: priceParts(ts, spot, monthAvg),
      fastKr: h === undefined ? { sakring: 0, manadsavgift: 0 } : quarterFixedKr(ts),
    };
  });
}

// Summerar kvartar per nyckel. Ger { [key]: { bil: {kwh, kr, parts}|null, hus: {...}|null, incomplete } }.
// parts = kr per kostnadsdel (energi, paslag, manadsavgift, overforing, skatt, sakring); kr är summan. Saknas spotpris för en kvart
// utelämnas energi och påslag för den (och dagen flaggas incomplete), medan nät, skatt och fasta avgifter räknas.
function aggregate(quarters, keyOf) {
  const out = new Map();
  for (const q of quarters) {
    const key = keyOf(q.ts);
    const slot = out.get(key) || { bil: null, hus: null, incomplete: false };
    for (const [kind, kwh] of [['bil', q.bilKwh], ['hus', q.husKwh]]) {
      if (kwh === null) continue;
      const t = slot[kind] || (slot[kind] = { kwh: 0, kr: 0, parts: Object.fromEntries(PARTS.map((n) => [n, 0])) });
      t.kwh += kwh;
      const fixed = kind === 'hus' ? q.fastKr : { sakring: 0, manadsavgift: 0 };
      const add = { overforing: (kwh * TRANSFER_ORE) / 100, skatt: (kwh * TAX_ORE) / 100, sakring: fixed.sakring, manadsavgift: fixed.manadsavgift };
      if (q.price) { add.energi = (kwh * q.price.energi) / 100; add.paslag = (kwh * q.price.paslag) / 100; } else slot.incomplete = true;
      for (const [n, v] of Object.entries(add)) { t.parts[n] += v; t.kr += v; }
    }
    out.set(key, slot);
  }
  return out;
}

const r2 = (v) => Math.round(v * 100) / 100;
const round = (p) => (p ? { kwh: Math.round(p.kwh * 1000) / 1000, kr: r2(p.kr), parts: Object.fromEntries(PARTS.map((n) => [n, r2(p.parts[n])])) } : null);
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

module.exports = { getCost, priceOre, priceParts, dailyFixedKr, PARTS, buildQuarters, aggregate, buildReport, VAT, QUARTER_MS };
