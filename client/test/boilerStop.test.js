import test from "node:test";
import assert from "node:assert/strict";
import { boilerStopped } from "../src/boilerStop.js";
import { trendOf, TREND_CFG } from "../src/trend.js";

const MIN = 60000;
const NOW = 1_000_000_000;
// Ett värde var 11:e sekund, värdet ges av fn(minuter bakåt).
const series = (fn, minutes = 15) => {
  const out = [];
  for (let t = minutes * MIN; t >= 0; t -= 11000) out.push({ ts: NOW - t, value: fn(t / MIN) });
  return out;
};
const stopped = (s) => boilerStopped(s, NOW, trendOf(s, NOW, TREND_CFG.rok_temp));

test("fortsatt fall under normal botten larmar", () => {
  assert.equal(stopped(series((m) => 54 + 0.6 * m)), true);
});

test("normal botten mellan eldningar larmar inte", () => {
  assert.equal(stopped(series((m) => 60.3 + 0.8 * m)), false);
});

test("under gränsen kortare än tre minuter larmar inte", () => {
  assert.equal(stopped(series((m) => 58.5 + 0.5 * m)), false); // passerade gränsen för 2 minuter sedan
});

test("kall panna som ligger stilla fortsätter larma", () => {
  assert.equal(stopped(series(() => 41)), true);
});

test("stigande temperatur släcker larmet även under gränsen", () => {
  assert.equal(stopped(series((m) => 50 - 1 * Math.min(m, 10))), false);
});

test("för få eller gamla värden larmar inte", () => {
  assert.equal(boilerStopped([], NOW, null), false);
  assert.equal(boilerStopped(series(() => 41).filter((r) => r.ts < NOW - 5 * MIN), NOW, null), false);
});
