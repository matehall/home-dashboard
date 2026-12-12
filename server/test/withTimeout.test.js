const test = require('node:test');
const assert = require('node:assert');
const { withTimeout } = require('../withTimeout');

test('ger resultatet när löftet hinner klart', async () => {
  assert.strictEqual(await withTimeout(Promise.resolve(7), 1000, 'för sent'), 7);
});

test('kastar när löftet aldrig blir klart', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 10, () => 'hängde vid x'), /hängde vid x/);
});
