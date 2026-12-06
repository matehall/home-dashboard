import test from "node:test";
import assert from "node:assert/strict";
import { totalCost } from "../src/costTotal.js";

const pt = (key, bil, hus) => ({ key, bil: bil === null ? null : { kwh: bil, kr: bil }, hus: hus === null ? null : { kwh: hus, kr: hus }, incomplete: false });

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
