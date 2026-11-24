'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { rangeStats, computeGame, summarizeMemoryRun, summarizeVisualRun, rowsToMarkdown } = require('./summary.cjs');

const MiB = 2 ** 20;
const cleanup = { serverExited: true, temporaryDatabaseRemoved: true, chromeExited: true };

function memoryCase() {
  const timeline = [];
  for (let t = 0; t <= 120_700; t += 100) {
    const bytes = (t === 100_000 ? 2 : t < 10_200 ? 10 : t < 100_450 ? 11 : t < 110_450 ? 7 : 8) * MiB;
    timeline.push([t, bytes, 0, 0, 1]);
  }
  const game = {
    start: 10_000, first: 10_080, ruleEnd: 99_900, end: 99_950, playMs: 89_820, speed: 90_000 / 89_820,
    openingSamples: [[10_002, 12 * MiB, 1, 'click'], [10_026, 12 * MiB, 1, 'open+25ms'],
      [10_051, 12 * MiB, 1, 'open+50ms'], [10_081, 13 * MiB, 1, 'first-frame']],
    result: { simulationTick: 900, state: { over: { reason: 'time' } }, final: { over: { reason: 'time' } },
      seed: 417031, seedCalls: 1, inputs: [], events: { count: 1, rollingHash: 'a-b', types: { chant: 1 }, rng: [] },
      frameStats: { frames: 5000, gapCount: 4999, cpuCount: 5000, frameGapP95UpperMs: 17, frameCpuP95UpperMs: 2 } },
    releaseMarks: { leave: 100_300, discarded: 100_450, playerReferenceCleared: true,
      poolReferenceCleared: true, fixtureReferenceCleared: true },
    beforeLeave: { sharedPool: { peakImageBytes: 1, maxBytes: 24 * MiB }, debug: { residency: {
      faults: [], metadata: { stageCache: { peakBytes: 1, limitBytes: 2 * MiB } },
      transport: { peakInputBytes: 1, maxInputBytes: 2 * MiB } } } },
    released: { status: 'destroyed', canvas: { width: 0, height: 0 },
      sharedPool: { imageBytes: 0, responseBytes: 0, activeLoads: 0, leaseCount: 0, requestCount: 0 },
      debug: { variants: { bytes: 0 }, residency: { faults: [], transport: { inputBytes: 0, activeLoads: 0, queued: 0 },
        metadata: { stageCache: { retainedBytes: 0, constructingBytes: 0 } } } } },
    historyBeforeLeave: { rows: 901, archiveBytes: 100, cacheEntries: 4, lastInputExtraBytes: 0,
      maxAppliedDeltas: 15, reconstructionBufferBytes: 90 },
  };
  const row = { arm: 'original', style: 'pixel', mode: 'memory', timeline, errors: [], consoleErrors: [],
    games: [game, structuredClone(game)], page: { limits: { imageBytes: 24 * MiB, variantBytes: 2 * MiB,
      responseBytes: 2 * MiB, auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB } } };
  return { row, game };
}

function visualCase() {
  const capture = { targetTick: 12, observedTick: 12, sceneMs: 1200, mediaMs: 1250, tailMs: 0,
    phase: 'playing', width: 800, height: 600, sha256: 'a'.repeat(64) };
  const original = { arm: 'original', mode: 'visual', style: 'pixel', page: {},
    renderTransform: { canonicalVisualStepMs: 25 },
    games: [{ result: { inputs: [], seed: 417031, seedCalls: 1, state: { over: { reason: 'time' } }, final: {},
      events: { count: 1, rng: [] }, allEvents: [{ eventId: 1, type: 'chant' }],
      decisionLog: [[0, 'a', null, null]] }, rawCanvasCaptures: [capture] }] };
  const candidate = { ...structuredClone(original), arm: 'candidate' };
  return { mode: 'visual', completed: true, cleanup, rows: [original, candidate], workload: { visualTicks: [12] } };
}

test('完整窗口验证首尾覆盖、内部缺测和半开区间', () => {
  const timeline = Array.from({ length: 101 }, (_, i) => [i * 100, i === 100 ? 0 : 123]);
  const stats = rangeStats(timeline, 0, 10_000);
  assert.equal(stats.samples, 100);
  assert.equal(stats.lowBytes, 123);
  for (const incomplete of [
    timeline.slice(0, 50), timeline.slice(8), timeline.filter(([t]) => t < 3000 || t > 3700),
  ]) assert.throws(() => rangeStats(incomplete, 0, 10_000), /覆盖|间隔/);
});

test('结局后采样不补整窗或参与整局峰值', () => {
  const { row, game } = memoryCase();
  row.timeline.find(([time]) => time === 100_000)[1] = 70 * MiB;
  const metrics = computeGame(row, game);
  assert.equal(metrics.wholeGame.fullWindows, 8);
  assert.equal(metrics.wholeGame.lastLowMiB, 11);
  assert.equal(metrics.wholeGame.maxUsedMiB, 13);
  assert.equal(metrics.firstFrameAligned.firstLowMiB, 10);
  assert.equal(metrics.firstFrameAligned.lastLowMiB, 11);
});

test('缺失、重复或迟到的必需开局锚点不能通过', () => {
  for (const change of [
    samples => samples.shift(),
    samples => samples.push(samples[0].slice()),
    samples => { samples[0][0] += 700; },
  ]) {
    const { row, game } = memoryCase();
    change(game.openingSamples);
    assert.throws(() => computeGame(row, game), /开局|锚点|点击/);
  }
});

test('同页浏览器时间基准偏移 60ms 时，按点击和首帧握手对齐，不把点击后读数当基线', () => {
  const { row, game } = memoryCase();
  const expected = computeGame(row, game);
  game.driverStart = game.start - 21;
  for (const key of ['start', 'first', 'ruleEnd', 'end']) game[key] += 60;
  for (const key of ['leave', 'discarded']) game.releaseMarks[key] += 60;
  const measured = computeGame(row, game);
  assert.equal(measured.clockAlignment.chosen, -60);
  assert.equal(measured.clockAlignment.thresholdStable, true);
  assert.deepEqual(measured.wholeGame, expected.wholeGame);
  assert.deepEqual(measured.firstFrameAligned, expected.firstFrameAligned);
  assert.deepEqual(measured.afterReferencesCleared, expected.afterReferencesCleared);
});

test('901 标识第 900 步的结局收尾，不要求不存在的规则第 901 步', () => {
  const run = visualCase();
  run.workload.visualTicks = [900, 901];
  for (const { games: [game] } of run.rows) {
    const [frame] = game.rawCanvasCaptures;
    game.rawCanvasCaptures = [
      { ...frame, targetTick: 900, sceneMs: 90_000, mediaMs: 90_000, tailMs: 0, phase: 'ending' },
      { ...frame, targetTick: 901, sceneMs: 90_000, mediaMs: 91_200, tailMs: 1_200, phase: 'ended' },
    ];
  }
  assert.equal(summarizeVisualRun(run).passed, true);
  run.rows[1].games[0].rawCanvasCaptures[1].phase = 'ending';
  assert.equal(summarizeVisualRun(run).passed, false);
});

test('总预算含开局高点，缺失 P95 不能通过', () => {
  const { row, game } = memoryCase();
  game.openingSamples[0][1] = 90 * MiB;
  const over = computeGame(row, game).performance;
  assert.equal(over.jsFullPeakDeltaMiB, 80);
  assert.equal(over.conservativeTotalMiB, 197.281);
  assert.equal(over.auxiliaryBudgetPassed, false);
  assert.equal(over.conservativeTotalPassed, false);
  game.openingSamples[0][1] = 12 * MiB;
  game.result.frameStats.frameGapP95UpperMs = null;
  assert.equal(computeGame(row, game).performance.passedWithoutWideningLimits, false);
});

test('每种 P95 都须有真实采样计数', () => {
  const { row, game } = memoryCase();
  assert.equal(computeGame(row, game).passed, true);
  game.result.frameStats.cpuCount = 0;
  assert.equal(computeGame(row, game).passed, false);
});

test('速度与首帧到规则终点的时长一致，收尾动画不计入', () => {
  const { row, game } = memoryCase();
  assert.equal(computeGame(row, game).playMs, 89_820);
  assert.equal(computeGame(row, game).performance.speedVerified, true);
  game.playMs = game.end - game.first;
  assert.equal(computeGame(row, game).performance.speedVerified, false);
});

test('资源预算及离场判定从原始证据重算', () => {
  const { row, game } = memoryCase();
  assert.equal(computeGame(row, game).afterReferencesCleared.retainedResourceCountersAllZero, true);
  game.released.debug.residency.transport.queued = 1;
  game.releaseMarks.fixtureReferenceCleared = false;
  game.beforeLeave.sharedPool.peakImageBytes = 25 * MiB;
  const metrics = computeGame(row, game);
  assert.equal(metrics.afterReferencesCleared.retainedResourceCountersAllZero, false);
  assert.equal(metrics.afterReferencesCleared.passed, false);
  assert.equal(metrics.performance.passedWithoutWideningLimits, false);
  assert.equal(metrics.passed, false);
});

test('同画布时钟与像素才通过，任一字段缺失或不等时保留对照', () => {
  assert.equal(summarizeVisualRun(visualCase()).passed, true);
  for (const [key, value] of Object.entries({ sceneMs: 1225, mediaMs: 1275, tailMs: 25,
    phase: 'ending', width: 799, height: 599, sha256: 'b'.repeat(64) })) {
    const run = visualCase();
    run.rows[1].games[0].rawCanvasCaptures[0][key] = value;
    const summary = summarizeVisualRun(run);
    assert.equal(summary.passed, false, key);
    assert.equal(summary.matches[0].candidate[key], value);
  }
  const missing = visualCase();
  for (const row of missing.rows) delete row.games[0].rawCanvasCaptures[0].tailMs;
  assert.equal(summarizeVisualRun(missing).passed, false);
  missing.rows[1].games[0].rawCanvasCaptures = [];
  assert.equal(summarizeVisualRun(missing).matches[0].candidate, null);
  const noncanonical = visualCase();
  noncanonical.rows[1].renderTransform.canonicalVisualStepMs = null;
  assert.equal(summarizeVisualRun(noncanonical).passed, false);
});

test('双方引擎随机结果和实际决策不等时保留画面但不给通过', () => {
  for (const change of [
    result => result.events.rng.push(1),
    result => result.decisionLog.push([0, 'b', null, null]),
  ]) {
    const run = visualCase();
    change(run.rows[1].games[0].result);
    const summary = summarizeVisualRun(run);
    assert.equal(summary.passed, false);
    assert.equal(summary.matches[0].samePixelSha256, true);
  }
});

test('报告显示首帧对齐首末低点、两个离场区间以及未通过画面', () => {
  const { row } = memoryCase();
  const candidate = { ...structuredClone(row), arm: 'candidate' };
  const summary = summarizeMemoryRun({ mode: 'memory', completed: true, cleanup, rows: [row, candidate] });
  const visual = visualCase();
  visual.rows[1].games[0].rawCanvasCaptures[0].sha256 = 'b'.repeat(64);
  const report = rowsToMarkdown([summary], [summarizeVisualRun(visual)], []);
  assert.match(report, /首帧对齐首窗.*末窗/);
  assert.match(report, /10\.000\s*→\s*11\.000/);
  assert.match(report, /释放后 0–10 秒低–高 MiB/);
  assert.match(report, /7\.000–7\.000.*8\.000–8\.000/);
  assert.match(report, /画面对照未通过/);
});
