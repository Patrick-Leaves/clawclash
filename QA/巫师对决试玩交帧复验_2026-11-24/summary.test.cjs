'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { growthGate, summarizeAcceptance } = require('./summary.cjs');

const MiB = 1024 ** 2;

test('only desktop live acceptance raises the single-game growth limit to 5 MiB', () => {
  for (const [mode, limit] of [['live', 5 * MiB], ['replay', 2 * MiB]]) {
    assert.deepEqual(growthGate(mode, limit), { growthLimitMiB: limit / MiB, growthPass: true });
    assert.equal(growthGate(mode, limit + 1).growthPass, false);
  }
  assert.throws(() => growthGate('unknown', 0));
});

test('existing same-version recordings are regraded without altering the measured heap growth', () => {
  const { live, replay } = summarizeAcceptance();
  assert.ok(live.growthMiB > 2 && live.growthMiB < 5);
  assert.equal(live.growthLimitMiB, 5);
  assert.equal(live.growthPass, true);
  assert.equal(replay.growthLimitMiB, 2);
  assert.equal(replay.growthPass, true);
});
