import test from "node:test";
import assert from "node:assert/strict";
import { fitPanel, isTap } from "../src/maximize.js";

test("panelen fyller hela ytan efter skalning, utan att något beskärs", () => {
  for (const [w, h] of [[618, 385], [408, 300]]) {
    const f = fitPanel(w, h, 1280, 736);
    assert.ok(f.scale > 1);
    assert.ok(Math.abs(f.width * f.scale - 1280) < 1e-6);
    assert.ok(Math.abs(f.height * f.scale - 736) < 1e-6);
    assert.ok(f.width >= w - 1e-6 && f.height >= h - 1e-6);
  }
});

test("krymper aldrig, och tål en panel utan mått", () => {
  assert.equal(fitPanel(2000, 2000, 1280, 736).scale, 1);
  assert.deepEqual(fitPanel(0, 0, 1280, 736), { scale: 1, width: 1280, height: 736 });
});

test("ett tryck får darra lite, en dragning är inget tryck", () => {
  assert.equal(isTap({ x: 100, y: 100 }, { x: 104, y: 97 }), true);
  assert.equal(isTap({ x: 100, y: 100 }, { x: 140, y: 100 }), false);
});
