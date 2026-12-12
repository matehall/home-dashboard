const test = require('node:test');
const assert = require('node:assert');

// db.js kräver sqlite3, som inte alltid är installerat lokalt.
let db = null;
process.env.DASHBOARD_DB = ':memory:';
try { db = require('../db'); } catch (err) { if (err.code !== 'MODULE_NOT_FOUND') throw err; }
const opts = { skip: db ? false : 'sqlite3 saknas' };

test('senaste värde och enhet per sensor', opts, async () => {
  await db.insertReading('b', 't/b', 1, 'kW', 1000);
  await db.insertReading('a', 't/a', 2, '°C', 2000);
  await db.insertReading('a', 't/a', 3, '°C', 3000);
  const latest = await db.getLatest();
  assert.deepStrictEqual(latest.map((r) => [r.sensor, r.value, r.ts]), [['a', 3, 3000], ['b', 1, 1000]]);
  assert.deepStrictEqual(await db.getSensors(), [{ sensor: 'a', unit: '°C' }, { sensor: 'b', unit: 'kW' }]);
});

test('elpriser läggs in och uppdateras', opts, async () => {
  const rows = Array.from({ length: 700 }, (_, i) => ({ ts: i, ore: i }));
  await db.upsertPrices('SE2', rows);
  await db.upsertPrices('SE2', [{ ts: 5, ore: 99 }]);
  const stored = await db.getPrices('SE2', 0, 1000);
  assert.strictEqual(stored.length, 700);
  assert.strictEqual(stored[5].ore, 99);
});
