'use strict';

// Isolated component measurement. Each child uses the same real inputs and
// the natural collector. Browser opening/painting is measured separately.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const H = require('../../test/helpers/wizard-presentation-storage');
const P = require('../../games/wizard/public/presentation');
const D = require('../../games/wizard/public/director');
const History = require('../../games/wizard/public/snapshot-history');

function quantiles(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * .95) - 1], max: sorted.at(-1) };
}

function measure(mode) {
  const replay = H.replayFor('dense900', 'b');
  const createTrack = initial => P.createTrack(initial, { createSnapshotHistory: mode === 'compact' ? History.create : undefined });
  const start = performance.now();
  const track = H.build({ createTrack }, replay);
  const events = track.events();
  const director = D.createPlayback({ events, endTick: track.endTick(), speed: 'smart' });
  const buildMs = performance.now() - start;
  const scenes = [], seeks = [], digest = crypto.createHash('sha256');
  // Visit all 901 rule boundaries in a reproducible nonsequential order,
  // with freshly reconstructed positions, then visit every event at -1/0/+1ms.
  for (let i = 0; i <= 900; i++) scenes.push(director.sceneToMedia((i * 137 % 901) * 100));
  for (const event of events) {
    const at = director.eventMediaMs(event.eventId);
    scenes.push(at - 1, at, at + 1);
  }
  const heapBefore = process.memoryUsage();
  let heapPeak = heapBefore.heapUsed, backingPeak = heapBefore.arrayBuffers;
  for (const scene of scenes) {
    const begin = performance.now();
    director.seekMedia(scene);
    const frame = track.sample(director.position(), null, director);
    seeks.push(performance.now() - begin);
    const usage = process.memoryUsage();
    heapPeak = Math.max(heapPeak, usage.heapUsed);
    backingPeak = Math.max(backingPeak, usage.arrayBuffers);
    digest.update(JSON.stringify(frame));
  }
  return { mode, endHash: replay.endHash, frames: scenes.length, buildMs, rebuildMs: quantiles(seeks),
    frameDigest: digest.digest('hex'), snapshotStorage: track.snapshotStorage(),
    sampledWholeProcessHeapIncrease: heapPeak - heapBefore.heapUsed,
    sampledWholeProcessBackingIncrease: backingPeak - heapBefore.arrayBuffers };
}

if (process.argv[2] === 'worker') {
  console.log(JSON.stringify(measure(process.argv[3])));
} else {
  const runs = [];
  for (let repeat = 0; repeat < 3; repeat++) for (const mode of ['original', 'compact']) {
    const child = spawnSync(process.execPath, [__filename, 'worker', mode], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    runs.push(JSON.parse(child.stdout));
  }
  assert.equal(new Set(runs.map(run => run.frameDigest)).size, 1);
  console.log(JSON.stringify({ node: process.version, runs }, null, 2));
}
