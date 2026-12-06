import test from "node:test";
import assert from "node:assert/strict";
import { totalCost, partsOf, sumOf, toggleGroup, PART_META, ALL_GROUPS } from "../src/costTotal.js";

const side = (v) => (v === null ? null : { kwh: v, kr: v, parts: { energi: v } });
const pt = (key, bil, hus) => ({ key, bil: side(bil), hus: side(hus), incomplete: false });

const cost = {
  today: pt("2026-12-06", 0, 1),
  month: pt("2026-12", 10, 20),
  days: [pt("2026-11-30", 5, 5), pt("2026-12-01", 2, 4), pt("2026-12-02", 4, 6), pt("2026-12-06", 0, 1)],
  months: [pt("2026-10", 31, 31), pt("2026-11", 60, 60), pt("2026-12", 10, 20)],
};

test("snitt per dag räknas på avslutade dagar i månaden, inte pågående dag eller förra månaden", () => {
  const t = totalCost(cost);
  assert.equal(t.avgPerDay, 8); // (6 + 10) / 2
  assert.equal(t.today, 1);
  assert.equal(t.month, 30);
});

test("prognos = hittills + snitt × återstående dagar", () => {
  assert.equal(totalCost(cost).forecast, 30 + 8 * 25);
});

test("tidigare månader delas på sina dagar, pågående månad använder avslutade dagar", () => {
  const m = totalCost(cost).months;
  assert.equal(m[0].avg, 62 / 31);
  assert.equal(m[1].avg, 120 / 30);
  assert.equal(m[2].current, true);
  assert.equal(m[2].avg, 8);
});

test("första dagen i månaden faller tillbaka på dagens belopp", () => {
  const c = { ...cost, today: pt("2026-12-01", 1, 2), days: [pt("2026-11-30", 1, 1), pt("2026-12-01", 1, 2)] };
  assert.equal(totalCost(c).avgPerDay, 3);
});

test("månad utan data ger null, inte 0", () => {
  const c = { ...cost, months: [pt("2026-10", null, null), pt("2026-12", 10, 20)] };
  assert.equal(totalCost(c).months[0].avg, null);
});

test("saknat svar ger null", () => assert.equal(totalCost(null), null));

const full = (kind, v) => ({ kwh: 1, kr: 6 * v, parts: { energi: v, paslag: v, manadsavgift: kind === "hus" ? v : 0, overforing: v, skatt: v, sakring: kind === "hus" ? v : 0 } });

test("kostnadsdelar för bil och hus summeras per del", () => {
  const p = partsOf({ key: "x", bil: full("bil", 1), hus: full("hus", 2) });
  assert.deepEqual(p, { energi: 3, paslag: 3, manadsavgift: 2, overforing: 3, skatt: 3, sakring: 2 });
  assert.equal(partsOf({ key: "x", bil: null, hus: null }), null);
  assert.deepEqual(PART_META.map((m) => m.key), ["energi", "paslag", "manadsavgift", "overforing", "skatt", "sakring"]);
});

test("elhandel och elnät kan väljas var för sig", () => {
  const point = { key: "x", bil: full("bil", 1), hus: full("hus", 2) };
  assert.equal(sumOf(point), 3 + 3 + 2 + 3 + 3 + 2); // allt
  assert.equal(sumOf(point, ["handel"]), 3 + 3 + 2); // energi + påslag + månadsavgift
  assert.equal(sumOf(point, ["nat"]), 3 + 3 + 2); // överföring + skatt + säkring
  assert.deepEqual(Object.keys(partsOf(point, ["nat"])), ["overforing", "skatt", "sakring"]);
  assert.equal(sumOf(point, ["handel"], "bil"), 1 + 1 + 0);
  assert.equal(sumOf({ key: "x", bil: null, hus: null }, ["nat"]), null);
});

test("toggleGroup växlar en grupp men låter minst en vara vald", () => {
  assert.deepEqual(toggleGroup(ALL_GROUPS, "nat"), ["handel"]);
  assert.deepEqual(toggleGroup(["handel"], "nat"), ["handel", "nat"]);
  assert.deepEqual(toggleGroup(["handel"], "handel"), ["handel"]); // sista gruppen kan inte stängas av
});

test("totalCost följer valda grupper och ger månadens delar och en delpost per dag", () => {
  const c = { ...cost, month: { key: "2026-12", bil: null, hus: full("hus", 2), incomplete: false }, today: { key: "2026-12-06", bil: null, hus: full("hus", 1), incomplete: false },
    days: [{ key: "2026-12-05", bil: null, hus: full("hus", 1), incomplete: false }] };
  const all = totalCost(c);
  assert.equal(all.month, 12);
  assert.equal(all.monthParts.energi, 2);
  assert.equal(all.dayParts[0].parts.sakring, 1);
  assert.equal(all.dayParts[0].total, 6);
  const nat = totalCost(c, 6, ["nat"]);
  assert.equal(nat.month, 6);
  assert.equal(nat.today, 3);
  assert.equal(nat.dayParts[0].total, 3);
  assert.equal(nat.monthParts.energi, undefined);
});
