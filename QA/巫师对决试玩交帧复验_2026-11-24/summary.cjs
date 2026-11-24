'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { LIMITS } = require('../../games/wizard/public/frame-residency');
const { MiB, heapWindows } = require('../巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs');

function read(name, id, { handpainted = true } = {}) {
  const report = JSON.parse(gunzipSync(fs.readFileSync(path.join(__dirname, 'raw', name + '.json.gz'))));
  assert.equal(report.completed, true);
  assert.deepEqual(report.errors, []);
  assert.equal(report.cases.length, 1);
  const [row] = report.cases;
  assert.equal(row.id, id);
  assert.deepEqual(row.viewport, { width: 1280, height: 1000 });
  assert.equal(row.deviceScaleFactor, 1);
  assert.equal(report.native.mode, 'ordinary-entry');
  assert.equal(report.native.htmlOverride, false);
  assert.equal(report.native.scriptOverride, false);
  assert.equal(report.experimentOverride, null);
  assert.deepEqual(report.model.limits, LIMITS);
  assert.deepEqual(row.errors, []);
  assert.deepEqual(row.consoleErrors, []);
  assert.ok(row.requestFailures.every(r => r.error === 'net::ERR_ABORTED'));
  assert.ok(['browserClosed', 'serverExited', 'chromeExited', 'temporaryDatabaseDirectoryRemoved']
    .every(key => report.cleanup[key] === true));
  const { debug, sharedPool } = row.afterLong;
  const { transport, metadata, faults, variantBytes } = debug.residency;
  assert.equal(metadata.groups.some(key => key.startsWith('handpainted-wizard-')), handpainted);
  assert.ok(metadata.groups.some(key => key.startsWith('pixel-wizard-')));
  assert.deepEqual(faults, []);
  assert.equal(transport.overruns, 0);
  const released = row.released || row.reopens[0].released;
  const close = released.debug.residency;
  assert.equal(released.status, 'destroyed');
  assert.ok([released.canvas.width, released.canvas.height, released.sharedPool.imageBytes,
    released.sharedPool.responseBytes, released.sharedPool.leaseCount, released.sharedPool.requestCount,
    close.transport.inputBytes, close.transport.activeLoads, close.transport.queued,
    close.metadata.stageCache.retainedBytes, close.metadata.stageCache.constructingBytes,
    released.debug.variants.bytes].every(value => value === 0));
  const limits = [[sharedPool.peakImageBytes, LIMITS.imageBytes], [metadata.stageCache.peakBytes, 2 * MiB],
    [transport.peakInputBytes, LIMITS.responseBytes], [transport.peakActive, 2], [variantBytes, LIMITS.variantBytes],
    [debug.variants.auxPeakBytes, LIMITS.variantBytes], [debug.canvas.bytes, 3840 * 2160 * 4]];
  assert.equal(metadata.stageCache.limitBytes, 2 * MiB);
  assert.ok(limits.every(([value, limit]) => Number.isFinite(value) && value >= 0 && value <= limit));
  return { report, row };
}

function growthGate(mode, bytes) {
  assert.ok(mode === 'live' || mode === 'replay');
  assert.ok(Number.isFinite(bytes));
  const growthLimitMiB = mode === 'live' ? 5 : 2;
  return { growthLimitMiB, growthPass: bytes <= growthLimitMiB * MiB };
}

function timing(mode, expectedMs, actualMs, cpu, gap, heap, baseline, openingPeak) {
  assert.ok(Number.isFinite(actualMs) && actualMs > 0);
  const { timeline } = heap;
  const duration = timeline.at(-1)[0] - timeline[0][0];
  const gaps = timeline.slice(1).map((sample, i) => sample[0] - timeline[i][0]);
  const w = heapWindows(timeline, baseline);
  assert.ok(duration >= actualMs - 250 && duration <= actualMs + 2000);
  assert.ok(w.full.length === Math.floor(duration / 10000) && gaps.every(gap => gap > 0 && gap <= 500));
  const speed = expectedMs / actualMs;
  const peak = Math.max(openingPeak, heap.peak.usedSize - baseline);
  const total = 2 * (LIMITS.imageBytes + 3840 * 2160 * 4 + LIMITS.variantBytes) + LIMITS.responseBytes + peak;
  return { actualMs, speed, speedPass: speed >= 0.95, cpuP95Ms: cpu, gapP95Ms: gap,
    frameBudgetPass: Number.isFinite(cpu) && cpu <= 8.3 && Number.isFinite(gap) && gap <= 33.4,
    heapFirstLowMiB: w.firstLow / MiB, heapLastLowMiB: w.lastLow / MiB, growthMiB: w.growth / MiB,
    ...growthGate(mode, w.growth), windows: w.full.length,
    peakMiB: peak / MiB, modeledTotalMiB: total / MiB,
    resourceBudgetPass: peak <= LIMITS.auxiliaryJsBytes && total <= LIMITS.totalBytes };
}

function summarizeLive(live) {
  assert.equal(live.row.games.length, 1);
  const [game] = live.row.games;
  assert.equal(game.simulationTick, 900);
  assert.match(game.resultText, /时间到/);
  assert.deepEqual(game.pauses, []);
  assert.deepEqual(game.errors, []);
  assert.deepEqual(game.actions.map(a => [a.targetTick, a.key]), live.row.workload.actions);
  assert.ok(game.actions.every(a => a.beforeKeyTick === a.targetTick));
  assert.deepEqual(game.releases.toSorted(), live.row.workload.spells.toSorted());
  return timing('live', 90000, game.ruleWallMs, game.cpuP95Ms, game.paintGapP95Ms,
    live.row.heap, live.row.idleHeap, live.row.openingHeap.jsPeakDelta);
}

function summarizeAcceptance({ pixelLive = false } = {}) {
  const live = read('live-long', 'live-handpainted-desktop');
  const replay = read('replay-long', 'handpainted-desktop');
  assert.deepEqual(live.row.native.sha256, replay.row.native.sha256);
  assert.equal(live.report.resourceVersion, replay.report.resourceVersion);
  assert.equal(live.report.chrome, replay.report.chrome);

  const record = replay.row.longPlayback;
  assert.equal(record.endTick, 900);
  assert.equal(record.speed, 1);
  assert.equal(record.startMediaMs, 0);
  assert.equal(record.end.mediaMs, 91200);
  assert.equal(record.result.integrityOk, true);
  const watch = timing('replay', 91200, record.nativeWallMs, record.cpuP95Ms, record.paintGapP95Ms,
    record.heap, replay.row.openingHeap.initial.usedSize, replay.row.openingHeap.jsPeakDelta);
  const result = { chrome: live.report.chrome, testedBase: live.report.native.commit,
    renderSha256: live.row.native.sha256['/games/wizard/render.js'], live: summarizeLive(live), replay: watch };
  if (pixelLive) {
    const pixel = read('pixel-live-long', 'live-pixel-desktop', { handpainted: false });
    assert.deepEqual(pixel.row.native.sha256, live.row.native.sha256);
    assert.equal(pixel.report.resourceVersion, live.report.resourceVersion);
    result.pixelLive = { commit: pixel.report.native.commit, chrome: pixel.report.chrome, ...summarizeLive(pixel) };
  }
  return result;
}

module.exports = { growthGate, summarizeAcceptance };
if (require.main === module) console.log(JSON.stringify(
  summarizeAcceptance({ pixelLive: process.argv.includes('--pixel-live') }), null, 2));
