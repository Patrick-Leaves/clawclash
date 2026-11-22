'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { runHarness } = require('../harness-run.cjs');
const { heapWindows, mib } = require('../heap-windows.cjs');

const out = path.join(__dirname, 'raw');
const sequence = ['off', 'next', 'next', 'off'];
const revision = '9a4b984d493ec70998c344f4d25dccb4f8569522';
const minimumRate = 0.95;
const normalDuration = 91_200;
const [action, ...extras] = process.argv.slice(2);
assert.ok(!extras.length && ['', '--summarize'].includes(action || ''), '用法：node run.cjs [--summarize]');
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const p95 = values => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : 0;

function inspect(style, index, report, earlier) {
  const mode = sequence[index];
  const [c] = report.cases;
  assert.equal(report.completed, true);
  assert.equal(report.revision, revision);
  assert.deepEqual(report.errors, []);
  for (const key of ['browserClosed', 'serverExited', 'chromeExited', 'temporaryDatabaseDirectoryRemoved']) {
    assert.equal(report.cleanup[key], true, key);
  }
  assert.equal(report.cases.length, 1);
  assert.deepEqual(report.experimentOverride, { poolMiB: 32, stageKiB: 2048, prefetch: mode });
  assert.deepEqual(c.fixture, earlier.cases[0].fixture);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.consoleErrors, []);
  const long = c.longPlayback;
  assert.equal(long.result.integrityOk, true);
  assert.equal(long.end.mediaMs, normalDuration);
  assert.equal(long.endTick, 900);
  assert.equal(long.speed, 1);
  assert.equal(long.prefetch.mode, mode);
  assert.deepEqual(long.prefetch.failures, []);
  if (mode === 'next') {
    assert.ok(long.prefetch.stages > 0 && long.prefetch.images > 0, '没有完成提前加载');
    assert.ok(long.prefetch.examples.some(item => item.finishedAtMediaMs < item.futureMs), '没有在目标时间前完成');
  } else {
    assert.equal(long.prefetch.jobs + long.prefetch.stages + long.prefetch.images, 0);
  }
  const { stageCache } = c.afterLong.debug.residency.metadata;
  const pool = c.afterLong.sharedPool;
  const { transport } = c.afterLong.debug.residency;
  assert.equal(pool.maxBytes, 32 * 1024 ** 2);
  assert.equal(stageCache.limitBytes, 2048 * 1024);
  assert.ok(pool.peakImageBytes <= pool.maxBytes);
  assert.ok(stageCache.peakBytes <= stageCache.limitBytes);
  assert.ok(transport.peakInputBytes <= transport.maxInputBytes);
  const { released } = c.reopens[0];
  assert.equal(released.sharedPool.imageBytes, 0);
  assert.equal(released.debug.residency.metadata.stageCache.retainedBytes, 0);
  assert.equal(released.debug.residency.metadata.stageCache.constructingBytes, 0);
  assert.equal(released.debug.residency.transport.inputBytes, 0);
  assert.deepEqual(c.afterLong.debug.residency.faults, []);
  return { c, long, pool, stageCache, transport, rate: normalDuration / long.wallMs };
}

function runStyle(style) {
  const previous = read(path.join(__dirname, '..', 'raw', 'experiment', style + '-desktop-pool32-stage2048.json.gz'));
  const rows = [];
  for (const [index, mode] of sequence.entries()) {
    const name = style + '-' + (index + 1) + '-' + mode;
    const output = path.join(out, name + '.json.gz');
    if (!action) runHarness(name, ['--matrix', '--long-only', '--layout=desktop', '--only=' + style, '--pool-mib=32',
      '--stage-kib=2048', '--prefetch=' + mode, '--revision=' + revision], out);
    if (!fs.existsSync(output)) break;
    const report = read(output);
    const row = inspect(style, index, report, previous);
    rows.push({ ...row, report, mode });
    if (action) {
      const { c, long, pool, stageCache, transport, rate } = row;
      const windows = heapWindows(long.heap.timeline, c.openingHeap.initial.usedSize);
      const metrics = long.prefetch;
      console.log(name, JSON.stringify({
        wallMs: long.wallMs, rate, passed: rate >= minimumRate, frameCount: long.frames,
        waits: long.coldSteps, totalWaitMs: Math.round(long.coldWaitTotalMs), waitP95Ms: long.coldWaitP95Ms,
        paintGapP95Ms: long.paintGapP95Ms, paintGapMaxMs: long.paintGapMaxMs, cpuP95Ms: long.cpuP95Ms,
        png: long.fetches.png, json: long.fetches.json,
        imagePeakMiB: mib(pool.peakImageBytes), stagePeakKiB: stageCache.peakBytes / 1024,
        stageRetainedKiB: stageCache.retainedBytes / 1024, stageEvictions: stageCache.evictions,
        inputPeakMiB: mib(transport.peakInputBytes), jsPeakMiB: mib(long.jsPeakDeltaFromIdle),
        firstWindowLowMiB: mib(windows.firstLow), lastWindowLowMiB: mib(windows.lastLow),
        prefetchJobs: metrics.jobs, stagesWarmed: metrics.stages, imagesWarmed: metrics.images,
        prefetchSkips: metrics.skips, metadataOverlap: metrics.metadataOverlap || 0, sampleP95Ms: p95(metrics.sampleCpuMs),
      }));
    } else console.log(name, JSON.stringify({ wallMs: row.long.wallMs, speed: row.rate, waits: row.long.coldSteps }));
  }
  if (rows.length < sequence.length) return null;
  for (const row of rows) {
    assert.equal(row.report.chrome, rows[0].report.chrome);
    assert.deepEqual(row.report.graphicsContext, rows[0].report.graphicsContext);
    assert.equal(row.report.resourceVersion, rows[0].report.resourceVersion);
    const changed = Object.entries(row.report.sourceDigests).filter(([key, value]) => value !== rows[0].report.sourceDigests[key]).map(([key]) => key);
    assert.deepEqual(changed.sort(), row.mode === 'next' ? ['director', 'frame-residency', 'render', 'streamed-assets'] : []);
  }
  assert.deepEqual(rows[1].report.sourceDigests, rows[2].report.sourceDigests);
  return rows.filter(row => row.mode === 'next').every(row => row.rate >= minimumRate);
}

const mixedPassed = runStyle('handpainted');
if (mixedPassed) {
  const pixelsPassed = runStyle('pixel');
  console.log('像素提前加载两次均过门槛', pixelsPassed);
} else {
  console.log('手绘混合提前加载两次均过门槛', mixedPassed);
}
