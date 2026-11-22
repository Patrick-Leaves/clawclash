'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { runHarness } = require('../harness-run.cjs');
const { heapWindows, mib } = require('../heap-windows.cjs');

const sequence = ['off', 'next', 'next', 'off'];
const revision = '9a4b984d493ec70998c344f4d25dccb4f8569522';
const minimumRate = 0.95;
const normalDuration = 91_200;
const args = process.argv.slice(2);
const summarize = args.includes('--summarize');
const select = args.includes('--select');
assert.ok(args.every(arg => ['--summarize', '--select'].includes(arg)), '用法：node run.cjs [--summarize] [--select]');
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const p95 = values => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : 0;

function inspect(mode, report, earlier, poolMiB, stageKiB) {
  const [c] = report.cases;
  assert.equal(report.completed, true);
  assert.equal(report.revision, revision);
  assert.deepEqual(report.errors, []);
  for (const key of ['browserClosed', 'serverExited', 'chromeExited', 'temporaryDatabaseDirectoryRemoved']) {
    assert.equal(report.cleanup[key], true, key);
  }
  assert.equal(report.cases.length, 1);
  assert.deepEqual(report.experimentOverride, { poolMiB, stageKiB, prefetch: mode });
  assert.deepEqual(report.replay, earlier.replay);
  assert.deepEqual(c.fixture, earlier.cases[0].fixture);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.consoleErrors, []);
  const long = c.longPlayback;
  assert.equal(long.result.integrityOk, true);
  assert.equal(long.end.mediaMs, normalDuration);
  assert.equal(long.endTick, 900);
  assert.equal(long.speed, 1);
  assert.ok(Number.isFinite(long.wallMs) && long.wallMs > 0, '缺少有效的整局播放耗时');
  assert.equal(long.prefetch.mode, mode);
  assert.deepEqual(long.prefetch.failures, []);
  if (mode === 'next' && poolMiB >= 24 && stageKiB === 2048) {
    assert.ok(long.prefetch.stages > 0 && long.prefetch.images > 0, '没有完成提前加载');
    assert.ok(long.prefetch.examples.some(item => item.finishedAtMediaMs < item.futureMs), '没有在目标时间前完成');
  } else if (mode === 'off') {
    assert.equal(long.prefetch.jobs + long.prefetch.stages + long.prefetch.images, 0);
  }
  const { stageCache } = c.afterLong.debug.residency.metadata;
  const pool = c.afterLong.sharedPool;
  const { transport } = c.afterLong.debug.residency;
  assert.equal(pool.maxBytes, poolMiB * 1024 ** 2);
  assert.equal(stageCache.limitBytes, stageKiB * 1024);
  assert.equal(transport.maxInputBytes, 2 * 1024 ** 2);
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

function runStyle(style, poolMiB, stageKiB, modes, out, stopOnFail = false) {
  const pair = 'pool' + poolMiB + '-stage' + stageKiB;
  const previous = read(path.join(__dirname, '..', 'raw', 'experiment', style + '-desktop-' + pair + '.json.gz'));
  const rows = [];
  for (const [index, mode] of modes.entries()) {
    const name = style + '-' + (index + 1) + '-' + mode;
    const output = path.join(out, name + '.json.gz');
    if (!summarize) runHarness(name, ['--matrix', '--long-only', '--layout=desktop', '--only=' + style, '--pool-mib=' + poolMiB,
      '--stage-kib=' + stageKiB, '--prefetch=' + mode, '--revision=' + revision], out);
    if (!fs.existsSync(output)) break;
    const report = read(output);
    const row = inspect(mode, report, previous, poolMiB, stageKiB);
    rows.push({ ...row, report, mode });
    const { c, long, pool, stageCache, transport, rate } = row;
    if (summarize) {
      const windows = heapWindows(long.heap.timeline, c.openingHeap.initial.usedSize);
      const metrics = long.prefetch;
      console.log(pair, name, JSON.stringify({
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
    } else console.log(pair, name, JSON.stringify({ wallMs: long.wallMs, speed: rate, waits: long.coldSteps }));
    assert.equal(report.chrome, previous.chrome);
    assert.deepEqual(report.graphicsContext, previous.graphicsContext);
    assert.equal(report.resourceVersion, previous.resourceVersion);
    const originalIndex = mode === 'off' ? 1 : 2;
    const original = read(path.join(__dirname, 'raw', style + '-' + originalIndex + '-' + mode + '.json.gz'));
    const changed = Object.entries(report.sourceDigests).filter(([key, value]) => value !== original.sourceDigests[key]).map(([key]) => key);
    const expectedChanges = [];
    if (poolMiB !== 32) expectedChanges.push('frame-residency');
    if (stageKiB !== 2048) expectedChanges.push('streamed-assets');
    assert.deepEqual(changed.sort(), expectedChanges);
    const previousRun = rows.slice(0, -1).find(previousRow => previousRow.mode === mode);
    if (previousRun) assert.deepEqual(report.sourceDigests, previousRun.report.sourceDigests);
    const off = rows.find(previousRow => previousRow.mode === 'off');
    if (mode === 'next' && off) {
      const prefetchChanges = Object.entries(report.sourceDigests)
        .filter(([key, value]) => value !== off.report.sourceDigests[key])
        .map(([key]) => key).sort();
      assert.deepEqual(prefetchChanges, ['director', 'frame-residency', 'render', 'streamed-assets']);
    }
    if (stopOnFail && rate < minimumRate) return false;
  }
  if (rows.length < modes.length) return null;
  return rows.filter(row => row.mode === 'next').every(row => row.rate >= minimumRate);
}

const raw = path.join(__dirname, 'raw');
const styles = ['handpainted', 'pixel'];
function selectPair() {
  const retest = styles.map(style => runStyle(style, 24, 2048, sequence, path.join(raw, 'selection', 'pool24-stage2048')));
  if (retest.includes(null)) {
    console.log('24 MiB / 2048 KiB 的两套完整 A-B-B-A 记录尚未齐备');
    return 2;
  }
  const order = [[8, 512], [8, 2048], [16, 512], [16, 2048], [24, 512], [24, 2048], [32, 512], [32, 2048]];
  for (const [poolMiB, stageKiB] of order) {
    const isRetest = poolMiB === 24 && stageKiB === 2048;
    const isOriginal = poolMiB === 32 && stageKiB === 2048;
    const results = isRetest ? retest : [];
    if (!isRetest) {
      for (const style of styles) {
        const out = isOriginal ? raw : path.join(raw, 'selection', 'pool' + poolMiB + '-stage' + stageKiB);
        const passed = runStyle(style, poolMiB, stageKiB, isOriginal ? sequence : ['next', 'next'], out, !isOriginal);
        results.push(passed);
        if (passed !== true) break;
      }
    }
    console.log('缓存候选', poolMiB, stageKiB, results);
    if (results.every(result => result === true)) {
      console.log('已证实的最小组合', poolMiB, 'MiB /', stageKiB, 'KiB');
      return 0;
    }
    if (!results.includes(false)) {
      console.log('此组合证据尚未齐备');
      return 2;
    }
  }
  return 2;
}

if (select) {
  process.exitCode = selectPair();
} else {
  const mixedPassed = runStyle('handpainted', 32, 2048, sequence, raw);
  console.log('手绘混合提前加载两次均过门槛', mixedPassed);
  if (mixedPassed) console.log('像素提前加载两次均过门槛', runStyle('pixel', 32, 2048, sequence, raw));
}
