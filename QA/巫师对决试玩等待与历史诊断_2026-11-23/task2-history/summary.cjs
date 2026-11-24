'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { gunzipSync } = require('node:zlib');
const { MiB } = require('../../巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs');

const windowMs = 10_000;
const minimumSamples = 50;
const maxGapMs = 500;
const canvasStepMs = 25;
const mib = bytes => Number((bytes / MiB).toFixed(3));
const inRange = (rows, start, end) => rows.filter(row => row[0] >= start && row[0] < end);
const nonnegative = value => Number.isFinite(value) && value >= 0;

function checkCoverage(rows, start, end) {
  const before = rows.findLastIndex(([time]) => time <= start);
  const after = rows.findIndex(([time]) => time >= end);
  assert.ok(Number.isFinite(start) && Number.isFinite(end) && start < end && before >= 0 && after > before,
    '采样须覆盖窗口起止边界');
  let maxObservedGapMs = 0;
  for (let i = before; i <= after; i++) {
    assert.ok(Number.isFinite(rows[i][0]) && nonnegative(rows[i][1]), '无效的堆采样');
    if (i === before) continue;
    const gap = rows[i][0] - rows[i - 1][0];
    assert.ok(gap > 0 && gap <= maxGapMs, '采样间隔须大于 0 且不超过 500ms');
    maxObservedGapMs = Math.max(maxObservedGapMs, gap);
  }
  return maxObservedGapMs;
}

function rangeStats(rows, start, end) {
  assert.equal(end - start, windowMs, '完整窗口应为 10 秒');
  const maxObservedGapMs = checkCoverage(rows, start, end);
  const selected = inRange(rows, start, end);
  assert.ok(selected.length >= minimumSamples, `完整 10 秒窗口样本不足：${selected.length}`);
  const values = selected.map(row => row[1]);
  return { samples: selected.length, maxObservedGapMs, lowBytes: Math.min(...values), highBytes: Math.max(...values),
    lowMiB: mib(Math.min(...values)), highMiB: mib(Math.max(...values)) };
}

function completeWindows(rows, start, end) {
  const count = Math.floor((end - start) / windowMs);
  assert.ok(count >= 2, '至少需要两个在结局之前完整结束的 10 秒窗口');
  return Array.from({ length: count }, (_, i) =>
    rangeStats(rows, start + i * windowMs, start + (i + 1) * windowMs));
}

function openingStats(timeline, game) {
  const anchors = new Map();
  const times = new Map([['click', game.start], ['open+25ms', game.start + 25],
    ['open+50ms', game.start + 50], ['first-frame', game.first]]);
  for (const [time, used, duration, label] of game.openingSamples) {
    assert.ok(times.has(label) && !anchors.has(label), '开局锚点名称无效或重复');
    const earliest = times.get(label);
    const latest = Math.min(earliest + maxGapMs, game.first + maxGapMs, game.end);
    assert.ok(Number.isFinite(time) && time >= earliest - 1 && time <= latest && nonnegative(used)
      && nonnegative(duration) && duration <= maxGapMs, '开局锚点读数无效或迟到：' + label);
    if (label.startsWith('open+')) assert.ok(earliest < game.first, '开局延时锚点应安排在首帧前');
    anchors.set(label, { time, used, label });
  }
  assert.ok(anchors.has('click') && anchors.has('first-frame'), '开局须有点击和首帧锚点');
  return [
    ...inRange(timeline, game.start, game.first).map(([time, used]) => ({ time, used, label: '100ms-periodic' })),
    ...anchors.values(),
  ].sort((a, b) => a.time - b.time);
}

function releaseChecks(game) {
  const released = game.released;
  const pool = released?.sharedPool;
  const residency = released?.debug?.residency;
  const transport = residency?.transport;
  const stage = residency?.metadata?.stageCache;
  const zeroValues = [released?.canvas?.width, released?.canvas?.height, pool?.imageBytes, pool?.responseBytes,
    pool?.activeLoads, pool?.leaseCount, pool?.requestCount, transport?.inputBytes, transport?.activeLoads,
    transport?.queued, stage?.retainedBytes, stage?.constructingBytes, released?.debug?.variants?.bytes];
  const retainedResourceCountersAllZero = zeroValues.every(value => value === 0);
  const { playerReferenceCleared, poolReferenceCleared, fixtureReferenceCleared } = game.releaseMarks;
  const passed = retainedResourceCountersAllZero && released?.status === 'destroyed'
    && isDeepStrictEqual(residency?.faults, [])
    && [playerReferenceCleared, poolReferenceCleared, fixtureReferenceCleared].every(value => value === true);
  return { retainedResourceCountersAllZero, playerApiCleared: playerReferenceCleared, poolReferenceCleared,
    fixtureReferenceCleared, passed };
}

function normalizeBrowserClock(game, offset) {
  return { ...game, start: game.start + offset, first: game.first + offset, end: game.end + offset,
    ruleEnd: game.ruleEnd == null ? null : game.ruleEnd + offset,
    releaseMarks: { ...game.releaseMarks, leave: game.releaseMarks.leave + offset,
      discarded: game.releaseMarks.discarded + offset } };
}

function clockBounds(game) {
  // Click() begins on the Node clock before the click reaches Chrome. The
  // browser's click/first-frame marks are both sent before Node issues CDP.
  // Thus these observations bracket a constant offset without assuming
  // that the two performance.timeOrigin values have the same epoch estimate.
  const marks = game.openingSamples.filter(item => item[3] === 'click' || item[3] === 'first-frame');
  assert.equal(marks.length, 2);
  const lower = game.driverStart - game.start;
  const upper = Math.min(...marks.map(([received, , duration, label]) =>
    received - duration - (label === 'click' ? game.start : game.first)));
  assert.ok(Number.isFinite(lower) && Number.isFinite(upper) && upper >= lower && upper - lower <= 150,
    '页面与采样器时钟不能可靠对齐');
  return { lower, upper, chosen: upper };
}

function formalSensitivity(row, game, bounds) {
  // The window origin changes only when another periodic sample moves to
  // before the click. Include both sides of each boundary in the bracket.
  const offsets = new Set([bounds.lower, bounds.upper]);
  const possibleBases = [row.timeline.findLast(([time]) => time <= game.start + bounds.lower)?.[0]];
  for (const [at] of row.timeline) {
    const delta = at - game.start;
    if (delta >= bounds.lower && delta <= bounds.upper) {
      possibleBases.push(at);
      offsets.add(delta);
      if (delta - 0.001 >= bounds.lower) offsets.add(delta - 0.001);
    }
  }
  for (const base of possibleBases) {
    if (!Number.isFinite(base)) continue;
    const countAtUpper = Math.floor((game.end + bounds.upper - base) / windowMs);
    const boundary = base + countAtUpper * windowMs - game.end;
    if (boundary >= bounds.lower && boundary <= bounds.upper) {
      offsets.add(boundary);
      if (boundary - 0.001 >= bounds.lower) offsets.add(boundary - 0.001);
    }
  }
  const growth = [...offsets].map(offset => {
    const base = row.timeline.findLast(([at]) => at <= game.start + offset);
    assert.ok(base, '候选时钟偏差下缺少开局前采样');
    const count = Math.floor((game.end + offset - base[0]) / windowMs);
    assert.ok(count >= 2);
    return rangeStats(row.timeline, base[0] + (count - 1) * windowMs, base[0] + count * windowMs).lowBytes
      - rangeStats(row.timeline, base[0], base[0] + windowMs).lowBytes;
  });
  const min = Math.min(...growth), max = Math.max(...growth);
  return { minMiB: mib(min), maxMiB: mib(max), thresholdStable: max <= 2 * MiB || min > 2 * MiB };
}

function computeGame(row, game) {
  if (game.driverStart == null) return computeAlignedGame(row, game); // Synthetic unit-test data.
  const bounds = clockBounds(game);
  const aligned = computeAlignedGame(row, normalizeBrowserClock(game, bounds.chosen));
  const sensitivity = formalSensitivity(row, game, bounds);
  aligned.clockAlignment = { ...bounds, ...sensitivity };
  if (!sensitivity.thresholdStable) {
    aligned.passed = false;
    aligned.wholeGame.passed2MiB = null;
  }
  return aligned;
}

function computeAlignedGame(row, game) {
  assert.equal(row.mode, 'memory');
  assert.equal(game.result.simulationTick, 900);
  assert.ok([game.start, game.first, game.end, game.releaseMarks.leave, game.releaseMarks.discarded].every(Number.isFinite)
    && game.start < game.first && game.first < game.end);
  assert.ok(game.releaseMarks.leave >= game.end);
  assert.ok(game.releaseMarks.discarded >= game.releaseMarks.leave);
  const timeline = row.timeline;
  const pre = rangeStats(timeline, game.start - windowMs, game.start);
  const base = timeline.findLast(sample => sample[0] <= game.start);
  const endpoint = timeline.find(sample => sample[0] >= game.end);
  assert.ok(base && endpoint);
  const maxSamplingGapMs = checkCoverage(timeline, base[0], game.end);
  const windows = completeWindows(timeline, base[0], game.end);
  const aligned = completeWindows(timeline, game.first, game.end);
  const release0 = rangeStats(timeline, game.releaseMarks.discarded, game.releaseMarks.discarded + windowMs);
  const release1 = rangeStats(timeline, game.releaseMarks.discarded + windowMs,
    game.releaseMarks.discarded + 2 * windowMs);
  const opening = openingStats(timeline, game);
  const openingGaps = opening.slice(1).map((sample, index) => sample.time - opening[index].time);
  const firstLow = windows[0].lowBytes;
  const lastLow = windows.at(-1).lowBytes;
  const growthBytes = lastLow - firstLow;
  const playMs = game.ruleEnd == null ? game.playMs : game.ruleEnd - game.first;
  const speed = game.ruleEnd == null ? game.speed : 90_000 / playMs;
  const perf = game.result.frameStats;
  const limits = row.page.limits;
  const openingPeak = Math.max(...opening.map(sample => sample.used));
  const fullPeak = Math.max(openingPeak, ...timeline.filter(([time]) => time >= base[0] && time <= game.end)
    .map(([, used]) => used));
  const openingPeakDeltaBytes = openingPeak - base[1];
  const fullPeakDeltaBytes = fullPeak - base[1];
  assert.deepEqual(limits, { imageBytes: 24 * MiB, variantBytes: 2 * MiB, responseBytes: 2 * MiB,
    auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB }, '原始记录须使用正式资源预算');
  const graphicsAllowanceBytes = 2 * (limits.imageBytes + 3840 * 2160 * 4 + limits.variantBytes);
  const fixedAllowanceBytes = graphicsAllowanceBytes + limits.responseBytes;
  const conservativeTotalBytes = fixedAllowanceBytes + fullPeakDeltaBytes;
  const auxiliaryPass = openingPeakDeltaBytes <= limits.auxiliaryJsBytes && fullPeakDeltaBytes <= limits.auxiliaryJsBytes;
  const totalPass = conservativeTotalBytes <= limits.totalBytes;
  const { sharedPool, debug } = game.beforeLeave;
  const { metadata, transport, faults } = debug.residency;
  const resourcePeaks = { imagePoolBytes: sharedPool.peakImageBytes, imagePoolLimitBytes: sharedPool.maxBytes,
    stageCachePeakBytes: metadata.stageCache.peakBytes, stageCacheLimitBytes: metadata.stageCache.limitBytes,
    inputPeakBytes: transport.peakInputBytes, inputLimitBytes: transport.maxInputBytes };
  const resourcePass = [
    [resourcePeaks.imagePoolBytes, resourcePeaks.imagePoolLimitBytes, limits.imageBytes],
    [resourcePeaks.stageCachePeakBytes, resourcePeaks.stageCacheLimitBytes, 2 * MiB],
    [resourcePeaks.inputPeakBytes, resourcePeaks.inputLimitBytes, 2 * MiB],
  ].every(([peak, limit, expected]) => limit === expected && nonnegative(peak) && peak <= limit);
  const positive = value => Number.isFinite(value) && value > 0;
  const p95Pass = positive(perf?.frameGapP95UpperMs) && perf.frameGapP95UpperMs <= 33.4
    && positive(perf?.frameCpuP95UpperMs) && perf.frameCpuP95UpperMs <= 8.3;
  const frameSamplesVerified = Number.isInteger(perf?.gapCount) && perf.gapCount > 0
    && perf.frames === perf.gapCount + 1 && Number.isInteger(perf.cpuCount) && perf.cpuCount > 0;
  const speedVerified = Number.isFinite(game.ruleEnd) && game.ruleEnd > game.first && game.ruleEnd <= game.end
    && Number.isFinite(game.playMs) && Math.abs(game.playMs - playMs) < 0.001
    && Number.isFinite(game.speed) && Math.abs(game.speed - speed) < 1e-6;
  const performancePass = positive(speed) && speed >= 0.95 && p95Pass && auxiliaryPass && totalPass && resourcePass;
  const release = releaseChecks(game);
  const passed2MiB = growthBytes <= 2 * MiB;
  return {
    passed: performancePass && frameSamplesVerified && speedVerified && isDeepStrictEqual(faults, [])
      && release.passed && passed2MiB,
    startEpochMs: game.start, firstFrameEpochMs: game.first, ruleEndEpochMs: game.ruleEnd, endEpochMs: game.end,
    clickToFirstFrameMs: Number((game.first - game.start).toFixed(3)), playMs: Number(playMs.toFixed(3)),
    speed: Number(speed.toFixed(4)), performance: { ...perf, speedLimit: 0.95, frameGapP95LimitMs: 33.4,
      frameCpuP95LimitMs: 8.3, jsAuxiliaryLimitMiB: mib(limits.auxiliaryJsBytes),
      jsOpeningPeakDeltaMiB: mib(openingPeakDeltaBytes), jsFullPeakDeltaMiB: mib(fullPeakDeltaBytes),
      conservativeTotalMiB: mib(conservativeTotalBytes), conservativeTotalLimitMiB: mib(limits.totalBytes),
      graphicsAllowanceMiB: mib(graphicsAllowanceBytes), fixedAllowanceMiB: mib(fixedAllowanceBytes),
      auxiliaryBudgetPassed: auxiliaryPass, conservativeTotalPassed: totalPass, resourceBudgetPassed: resourcePass,
      frameSamplesVerified, speedVerified, passedWithoutWideningLimits: performancePass },
    preClickWindow: pre, preClickBaselineBytes: base[1], preClickBaselineMiB: mib(base[1]),
    opening: { samples: opening.length, clickSamples: game.openingSamples.filter(sample => sample[3] === 'click').length,
      firstFrameSamples: game.openingSamples.filter(sample => sample[3] === 'first-frame').length,
      maxObservedGapMs: Number(Math.max(...openingGaps).toFixed(3)),
      peakUsedBytes: Math.max(...opening.map(sample => sample.used)),
      peakMiB: mib(Math.max(...opening.map(sample => sample.used))),
      peakDeltaFromPreClickBaselineMiB: mib(Math.max(...opening.map(sample => sample.used)) - base[1]),
      samples: opening.map(sample => ({ atMsFromClick: Number((sample.time - game.start).toFixed(3)), label: sample.label,
        usedMiB: mib(sample.used) })),
      limitation: '点击至首帧通常不足 100ms；周期采样加点击/25ms/50ms/首帧事件点，仍不能排除事件间瞬时峰值。'},
    wholeGame: { fullWindows: windows.length, firstLowMiB: mib(firstLow),
      lastLowMiB: mib(lastLow), growthMiB: mib(growthBytes), passed2MiB,
      maxUsedMiB: mib(fullPeak), peakDeltaFromPreClickBaselineMiB: mib(fullPeak - base[1]),
      samplingStartFromClickMs: Number((base[0] - game.start).toFixed(3)), endpointAfterEndMs: Number((endpoint[0] - game.end).toFixed(3)),
      maxSamplingGapMs: Number(maxSamplingGapMs.toFixed(3)), lowsMiB: windows.map(window => window.lowMiB) },
    firstFrameAligned: { windows: aligned.length, firstLowMiB: aligned[0].lowMiB,
      lastLowMiB: aligned.at(-1).lowMiB, growthMiB: mib(aligned.at(-1).lowBytes - aligned[0].lowBytes),
      lowsMiB: aligned.map(item => item.lowMiB) },
    afterReferencesCleared: { fromDiscard0to10s: release0, fromDiscard10to20s: release1,
      leftAtLeave0to10s: rangeStats(timeline, game.releaseMarks.leave, game.releaseMarks.leave + windowMs),
      ...release,
      explicitGcUsed: false, heapSnapshotUsed: false,
      limitation: '自然低点接近仅说明本轮窗口内观测到回落；不能据此证明所有历史对象已被 GC 或排除泄漏。'},
    history: game.historyBeforeLeave,
    historyStillReadableWhileDestroyedApiWasDeliberatelyHeld: game.storageAfterDestroyWhileHeld,
    resourcePeaks,
    workloadDigest: { seed: game.result.seed, seedCalls: game.result.seedCalls, inputs: game.result.inputs,
      eventCount: game.result.events.count, eventRollingHash: game.result.events.rollingHash,
      eventTypes: game.result.events.types, rng: game.result.events.rng, final: game.result.final },
  };
}

function summarizeMemoryRun(run) {
  assert.equal(run.mode, 'memory');
  assert.equal(run.completed, true);
  assert.deepEqual(run.cleanup, { serverExited: true, temporaryDatabaseRemoved: true, chromeExited: true });
  const grouped = Object.groupBy(run.rows, row => row.arm);
  assert.equal(grouped.original?.length, 1);
  assert.equal(grouped.candidate?.length, 1);
  const byArm = {};
  for (const arm of ['original', 'candidate']) {
    const row = grouped[arm][0];
    assert.equal(row.games.length, 2);
    assert.equal(row.errors.length, 0);
    assert.equal(row.consoleErrors.length, 0);
    byArm[arm] = { row, games: row.games.map(game => computeGame(row, game)) };
    const first = row.games[0].result;
    assert.ok(Array.isArray(first.events.rng) && first.events.rng.every(Number.isInteger), '须保留引擎随机结果');
    assert.deepEqual([row.games[1].result.seed, row.games[1].result.seedCalls], [first.seed, first.seedCalls]);
    assert.deepEqual(row.games[1].result.inputs, first.inputs, `${arm} 同页连续两局输入必须相同`);
    assert.deepEqual(row.games[1].result.events, first.events, `${arm} 同页连续两局规则事件摘要必须相同`);
    assert.deepEqual(row.games[1].result.state, first.state, `${arm} 同页连续两局终局必须相同`);
    assert.deepEqual(row.games[1].result.final, first.final, `${arm} 同页连续两局终局数值必须相同`);
  }
  for (let i = 0; i < 2; i++) {
    const a = byArm.original.row.games[i].result;
    const b = byArm.candidate.row.games[i].result;
    assert.deepEqual([a.seed, a.seedCalls], [b.seed, b.seedCalls]);
    assert.deepEqual(b.inputs, a.inputs, '原版与候选的真实数字键输入必须完全一致');
    assert.deepEqual(b.events, a.events, '原版与候选的全部事件滚动校验与类型计数必须一致');
    assert.deepEqual(b.state, a.state, '原版与候选的结局必须完全一致');
    assert.deepEqual(b.final, a.final, '原版与候选的终局血量/专注/位置必须完全一致');
  }
  return {
    passed: byArm.candidate.games.every(game => game.passed)
      && byArm.original.games.every(game => game.performance.frameSamplesVerified && game.performance.speedVerified
        && game.afterReferencesCleared.passed),
    style: run.rows[0].style, chrome: run.chrome, commit: run.commit, branch: run.branch,
    viewport: run.viewport, sampleIntervalMs: run.memoryIntervalMs,
    samplerGapP95Ms: byArm.original.row.sampleGapP95Ms, samplerGapMaxMs: byArm.original.row.sampleGapMaxMs,
    sourceIntegrity: { pageScripts: byArm.original.row.page.sha256,
      pageScriptsCandidate: byArm.candidate.row.page.sha256,
      transformOriginal: byArm.original.row.renderTransform, transformCandidate: byArm.candidate.row.renderTransform },
    workload: run.workload, byArm,
    pairedDeltas: byArm.original.games.map((original, i) => {
      const candidate = byArm.candidate.games[i];
      return { repetition: i + 1,
        peakDeltaMiB_candidateMinusOriginal: Number((candidate.wholeGame.peakDeltaFromPreClickBaselineMiB - original.wholeGame.peakDeltaFromPreClickBaselineMiB).toFixed(3)),
        wholeGameGrowthMiB_candidateMinusOriginal: Number((candidate.wholeGame.growthMiB - original.wholeGame.growthMiB).toFixed(3)),
        firstWindowLowMiB_candidateMinusOriginal: Number((candidate.wholeGame.firstLowMiB - original.wholeGame.firstLowMiB).toFixed(3)),
        lastWindowLowMiB_candidateMinusOriginal: Number((candidate.wholeGame.lastLowMiB - original.wholeGame.lastLowMiB).toFixed(3)),
        postRelease10to20LowMiB_candidateMinusOriginal: Number((candidate.afterReferencesCleared.fromDiscard10to20s.lowMiB - original.afterReferencesCleared.fromDiscard10to20s.lowMiB).toFixed(3)),
      };
    }),
  };
}

function summarizeVisualRun(run) {
  assert.equal(run.mode, 'visual');
  assert.equal(run.completed, true);
  const cleanupPassed = isDeepStrictEqual(run.cleanup,
    { serverExited: true, temporaryDatabaseRemoved: true, chromeExited: true });
  const original = run.rows.find(row => row.arm === 'original');
  const candidate = run.rows.find(row => row.arm === 'candidate');
  assert.ok(original && candidate);
  const a = original.games[0].result;
  const b = candidate.games[0].result;
  const inputsEqual = Array.isArray(a.inputs) && isDeepStrictEqual(a.inputs, b.inputs)
    && Number.isInteger(a.seed) && a.seed === b.seed && a.seedCalls === 1 && b.seedCalls === 1;
  const allRuleEventsEqual = Array.isArray(a.allEvents) && a.allEvents.length > 0
    && a.allEvents.length === a.events.count && a.allEvents.length === b.events.count
    && isDeepStrictEqual(a.allEvents, b.allEvents);
  const rngEqual = Array.isArray(a.events.rng) && a.events.rng.every(Number.isInteger)
    && isDeepStrictEqual(a.events.rng, b.events.rng);
  const decisionsEqual = Array.isArray(a.decisionLog) && a.decisionLog.length > 0
    && isDeepStrictEqual(a.decisionLog, b.decisionLog);
  const finalStateEqual = !!a.state && !!a.final && isDeepStrictEqual(a.state, b.state)
    && isDeepStrictEqual(a.final, b.final);
  const canonicalClock = original.renderTransform?.canonicalVisualStepMs === canvasStepMs
    && candidate.renderTransform?.canonicalVisualStepMs === canvasStepMs;
  const oldCaptures = original.games[0].rawCanvasCaptures;
  const newCaptures = candidate.games[0].rawCanvasCaptures;
  const oldFrames = new Map(oldCaptures.map(frame => [frame.targetTick, frame]));
  const newFrames = new Map(newCaptures.map(frame => [frame.targetTick, frame]));
  const ticks = run.workload.visualTicks;
  const expectedTicks = captures => isDeepStrictEqual(captures.map(frame => frame.targetTick).sort((x, y) => x - y), ticks);
  const allTargetsCaptured = ticks.length > 0 && expectedTicks(oldCaptures) && expectedTicks(newCaptures);
  const matches = ticks.map(tick => {
    const oldFrame = oldFrames.get(tick) ?? null;
    const newFrame = newFrames.get(tick) ?? null;
    // 901 is a selector for the post-900-step terminal canvas, not tick 901.
    const expectedSceneMs = Math.min(tick, 900) * 100;
    const expectedPhase = tick === 901 ? 'ended' : tick === 900 ? 'ending' : 'playing';
    const sameClockPosition = !!oldFrame && !!newFrame && oldFrame.sceneMs === expectedSceneMs
      && ['sceneMs', 'mediaMs', 'tailMs'].every(key => nonnegative(oldFrame[key]) && oldFrame[key] === newFrame[key])
      && oldFrame.phase === expectedPhase && newFrame.phase === expectedPhase
      && (tick !== 901 || oldFrame.tailMs > 0);
    const sameCanvasSize = !!oldFrame && !!newFrame && ['width', 'height'].every(key =>
      Number.isInteger(oldFrame[key]) && oldFrame[key] > 0 && oldFrame[key] === newFrame[key]);
    const samePixelSha256 = !!oldFrame && !!newFrame && /^[a-f0-9]{64}$/.test(oldFrame.sha256)
      && oldFrame.sha256 === newFrame.sha256;
    return { targetTick: tick, original: oldFrame, candidate: newFrame,
      sameClockPosition, sameCanvasSize, samePixelSha256,
      passed: canonicalClock && sameClockPosition && sameCanvasSize && samePixelSha256 };
  });
  const passed = cleanupPassed && canonicalClock && inputsEqual && allRuleEventsEqual && rngEqual && decisionsEqual && finalStateEqual
    && allTargetsCaptured && matches.every(match => match.passed);
  return { style: run.rows[0].style, chrome: run.chrome, commit: run.commit,
    passed, cleanupPassed, canonicalClock, allTargetsCaptured,
    eventCount: a.events.count, eventTypes: a.events.types, eventHash: a.events.rollingHash,
    allRuleEventsEqual, rngEqual, decisionsEqual, inputsEqual, finalStateEqual,
    eventListsSha256: allRuleEventsEqual
      ? require('node:crypto').createHash('sha256').update(JSON.stringify(a.allEvents)).digest('hex') : null,
    capturesPerArm: { original: oldCaptures, candidate: newCaptures }, matches,
    sourceDigests: { original: original.page.sha256, candidate: candidate.page.sha256 },
  };
}

function rowsToMarkdown(memoryRuns, visualRuns, rawFiles, issues = []) {
  const trialGames = memoryRuns.flatMap(row => row.byArm.candidate.games);
  const deltas = memoryRuns.flatMap(row => row.pairedDeltas.map(pair => pair.wholeGameGrowthMiB_candidateMinusOriginal));
  const passCount = trialGames.filter(game => game.wholeGame.passed2MiB === true).length;
  const lines = [
    '# 巫师试玩复用回放紧凑历史内存对照 · 任务 2', '',
    ...(trialGames.length ? [
      `**紧凑历史候选正式 2 MiB 门槛：${passCount}/${trialGames.length} 局通过。** ` +
        `和同美术同局序的原版相比，整页低点增长变化为 ${Math.min(...deltas).toFixed(3)} 至 ${Math.max(...deltas).toFixed(3)} MiB（负值表示有节省）。` +
        (passCount === 0 ? '本轮不建议把紧凑历史接入正式试玩。' : ''), '',
    ] : []),
    `**报告生成：** ${new Date().toISOString()}  `,
    '**范围：** 仅 `/g/wizard` 正常试玩页的隔离候选；生产源码未修改，未推送、未部署。', '',
    '## 测试状态', '',
    `- 内存组：已复算 ${memoryRuns.length}/2 种美术，候选两局均达门槛 ${memoryRuns.filter(run => run.passed).length}/2。`,
    `- 无内存采样画面对照：已复算 ${visualRuns.length}/2 种美术，通过 ${visualRuns.filter(run => run.passed).length}/2。`,
    '- Chrome 正式门槛保持原值：整段堆低点增长 ≤2 MiB、速度 ≥0.95×、帧间隔 P95 ≤33.4ms、处理 P95 ≤8.3ms、JS 辅助堆峰值 ≤48 MiB、保守总量 ≤192 MiB；图片池 24 MiB、阶段缓存 2 MiB、输入 2 MiB。本报告不放宽门槛。',
    '- 原始曲线不截图、不主动 GC、不生成堆快照。离场低点接近不等于证明无泄漏。', '',
  ];
  for (const issue of issues) lines.push(`- 证据未通过：${issue}`);
  for (const summary of memoryRuns) {
    lines.push(`## ${summary.style === 'pixel' ? '像素' : '手绘混合'}内存对照`, '',
      `Chrome ${summary.chrome}；提交 ${summary.commit}；桌面 1280×1000、DPR 1；每个条件连续两局。`, '',
      '| 条件 / 局数 | 点击前低–高 MiB | 点击到首帧峰值 / 增量 MiB | 整场堆峰值增量 MiB | 首窗低点 → 末窗低点 MiB | 增长 / 2 MiB | 首帧对齐首窗 → 末窗低点（增长）MiB | 速度 | 帧间隔 / 处理 P95 上界 ms | JS / 48 MiB；保守总量 / 192 MiB | 释放后 0–10 秒低–高 MiB | 释放后 10–20 秒低–高 MiB | 离场证据 | 本局门槛 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|');
    for (const arm of ['original', 'candidate']) {
      const { row, games } = summary.byArm[arm];
      for (let i = 0; i < games.length; i++) {
        const m = games[i];
        const { fromDiscard0to10s, fromDiscard10to20s } = m.afterReferencesCleared;
        const formatRange = range => `${range.lowMiB.toFixed(3)}–${range.highMiB.toFixed(3)}`;
        const p95 = value => Number.isFinite(value) ? value.toFixed(1) : '缺测';
        lines.push(`| ${arm === 'original' ? '原版' : '紧凑历史候选'} ${i + 1} | ${formatRange(m.preClickWindow)} | ${m.opening.peakMiB.toFixed(3)} / ${m.opening.peakDeltaFromPreClickBaselineMiB.toFixed(3)} | ${m.wholeGame.peakDeltaFromPreClickBaselineMiB.toFixed(3)} | ${m.wholeGame.firstLowMiB.toFixed(3)} → ${m.wholeGame.lastLowMiB.toFixed(3)} | ${m.wholeGame.growthMiB.toFixed(3)} / ${m.wholeGame.passed2MiB ? '通过' : '未通过'} | ${m.firstFrameAligned.firstLowMiB.toFixed(3)} → ${m.firstFrameAligned.lastLowMiB.toFixed(3)}（${m.firstFrameAligned.growthMiB.toFixed(3)}） | ${m.speed.toFixed(4)}× | ${p95(m.performance.frameGapP95UpperMs)} / ${p95(m.performance.frameCpuP95UpperMs)} | ${m.performance.jsFullPeakDeltaMiB.toFixed(3)}/${m.performance.jsAuxiliaryLimitMiB.toFixed(0)}；${m.performance.conservativeTotalMiB.toFixed(3)}/${m.performance.conservativeTotalLimitMiB.toFixed(0)} MiB（${m.performance.auxiliaryBudgetPassed ? 'JS通过' : 'JS未通过'}，${m.performance.conservativeTotalPassed ? '总量通过' : '总量未通过'}，${m.performance.resourceBudgetPassed ? '子预算通过' : '子预算未通过'}） | ${formatRange(fromDiscard0to10s)} | ${formatRange(fromDiscard10to20s)} | ${m.afterReferencesCleared.passed ? '通过' : '未通过'} | ${m.passed ? '通过' : '未通过'} |`);
      }
    }
    lines.push('', '### 历史容器与释放证据', '',
      `- 原版每局保留 ${summary.byArm.original.games[0].history.rows} 个完整快照数组位置（字节数未对该私有数组单独测量）。`,
      `- 候选容器：${summary.byArm.candidate.games.map((game, index) => `第${index + 1}局 ${game.history.archiveBytes} B 归档，${game.history.rows} 行，最多 ${game.history.cacheEntries} 条缓存，末项额外输入 ${game.history.lastInputExtraBytes} B，最大重建 ${game.history.maxAppliedDeltas} 个差量，重建缓冲 ${game.history.reconstructionBufferBytes} B`).join('；')}。`,
      '- 该历史容器保留整局 901 个索引，不在局内剪枝；每 16 项设完整检查点、差量不比整份更小时回退为完整检查点、最多 4 个读缓存、最多 15 个差量回放。候选被销毁但诊断 API 暂时强引用时，历史仍可读；随后明确将页面播放器、资源池与夹具引用置空并核对资源计数归零。浏览器没有主动 GC，因此对象是否已物理回收不能被直接断言。',
      '- 复用容器统计是容器自身的精确字节/行数证据；Chrome 堆峰值与末端低点是整页测量。两者不是同一个量，不能简单相减分摊“省下来的字节”。', '',
      '- 页面与采样进程的计时零点可能不同。用开局命令发出时刻给偏差下界，用点击和首帧通知抵达后发起读堆的时刻给偏差上界；逐局纠正开局、首帧和离场时点，原始记录未改。下列是扫描可行偏差范围后得到的正式增长范围，门槛不因时钟取值而改变才作判定：' +
        ['original', 'candidate'].flatMap(arm => summary.byArm[arm].games.map((game, index) => {
          const clock = game.clockAlignment;
          return clock ? ` ${arm === 'original' ? '原版' : '候选'}${index + 1}：偏差 ${clock.lower.toFixed(1)} 到 ${clock.upper.toFixed(1)} ms，增长 ${clock.minMiB.toFixed(3)}–${clock.maxMiB.toFixed(3)} MiB（${clock.thresholdStable ? '判定稳定' : '判定不确定'}）` : '';
        })).filter(Boolean).join('；') + '。', '',
      '### 同美术候选减原版（逐局配对）', '',
      '| 局 | 整场峰值增量差 MiB | 全段低点增长差 MiB | 首窗低点差 MiB | 末窗低点差 MiB | 离场 10–20 秒低点差 MiB |',
      '|---:|---:|---:|---:|---:|---:|');
    for (const pair of summary.pairedDeltas) lines.push(`| ${pair.repetition} | ${pair.peakDeltaMiB_candidateMinusOriginal >= 0 ? '+' : ''}${pair.peakDeltaMiB_candidateMinusOriginal.toFixed(3)} | ${pair.wholeGameGrowthMiB_candidateMinusOriginal >= 0 ? '+' : ''}${pair.wholeGameGrowthMiB_candidateMinusOriginal.toFixed(3)} | ${pair.firstWindowLowMiB_candidateMinusOriginal >= 0 ? '+' : ''}${pair.firstWindowLowMiB_candidateMinusOriginal.toFixed(3)} | ${pair.lastWindowLowMiB_candidateMinusOriginal >= 0 ? '+' : ''}${pair.lastWindowLowMiB_candidateMinusOriginal.toFixed(3)} | ${pair.postRelease10to20LowMiB_candidateMinusOriginal >= 0 ? '+' : ''}${pair.postRelease10to20LowMiB_candidateMinusOriginal.toFixed(3)} |`);
    lines.push('');
  }
  for (const summary of visualRuns) {
    const status = passed => passed ? '通过' : '未通过';
    const clockLabel = frame => frame
      ? `${frame.sceneMs ?? '缺测'} / ${frame.mediaMs ?? '缺测'} / ${frame.tailMs ?? '缺测'} / ${frame.phase ?? '缺测'}` : '缺测';
    lines.push(`## ${summary.style === 'pixel' ? '像素' : '手绘混合'}无采样画面对照`, '',
      `- **画面对照${status(summary.passed)}**。固定 25 ms 时钟${status(summary.canonicalClock)}，目标帧覆盖${status(summary.allTargetsCaptured)}，运行清理${status(summary.cleanupPassed)}。`,
      `- 引擎原始事件逐值对照${status(summary.allRuleEventsEqual)}（原版 ${summary.eventCount} 个），随机结果${status(summary.rngEqual)}，双方决策${status(summary.decisionsEqual)}，输入与种子${status(summary.inputsEqual)}，终局${status(summary.finalStateEqual)}。`,
      `- 共同的原始事件 SHA-256：${summary.eventListsSha256 ?? '未取得'}。`, '',
      '| 画面语义 / 目标 tick | 原版场景 / 播放 / 收尾 ms / 阶段 | 候选场景 / 播放 / 收尾 ms / 阶段 | 同时点 | 同尺寸 | 同像素哈希 | 单帧验收 |',
      '|---|---|---|---|---|---|---|');
    for (const match of summary.matches) lines.push(`| ${match.original?.semanticLabel ?? match.candidate?.semanticLabel ?? '目标画面'} / ${match.targetTick} | ${clockLabel(match.original)} | ${clockLabel(match.candidate)} | ${match.sameClockPosition ? '是' : '否'} | ${match.sameCanvasSize ? '是' : '否'} | ${match.samePixelSha256 ? '是' : '否'} | ${status(match.passed)} |`);
    lines.push('', '缺帧、时点不一致、尺寸或像素哈希不同均保留在对照中。', '');
  }
  lines.push('## 实现与采样边界', '',
    '- 原普通页面已经按序加载 `snapshot-history.js`，回放 `createTrack` 已使用它；原试玩没有传入该工厂，`presentation.js` 因而保留 901 个共享快照数组位置。候选仅在隔离响应中给试玩 `createTrack` 传入同一工厂，并给两组添加对称诊断字段；除渲染器诊断改写外，页面脚本、资源上限、页面 HTML、规则和正式运行时逻辑均保持不变。',
    '- 同一固定种子 417031、同一 `qa-dense` 训练对手、六咒和原有实际数字键计划；每局必须到规则 tick 900、时间到结局。',
    '- 约每 100 ms 读一次浏览器已用 JS 堆，点击与首帧单独取样，首帧较晚时再取 +25 ms、+50 ms 探针。整场与总预算计入开局观测高点。',
    '- 试玩速度按首帧到第 900 步提交的时长折算，堆曲线继续记录到结局回调。画面对照独立使用 25 ms 固定步长和完整规则日志。',
    '- 完整 10 秒窗口至少 50 点，起止须有采样覆盖，相邻间隔最多 500 ms。正式窗口从点击前最近采样起算并截止结局，首帧对齐低点另列。',
    '- 帧 P95 采用固定大小直方图、不留逐帧对象，报告分箱上界；CPU 桶宽 0.1ms，帧间隔桶宽 1ms。这项探针本身很轻，但内存结果仍应与前次同机运行条件比较。',
    '- 仅测当前 Windows 本机 Chrome 桌面环境；不代表手机、低配设备或 GPU/合成器独立内存。候选若不能重复改善堆曲线、保持速度和帧上限、同时规则及关键帧核验无差异，不建议接入普通入口。', '',
    '- 本次只替换每步最终快照容器，没有替换轨迹的其他记录（移动、事件、索引、法术状态等）。整页留下的增长仍未能拆到这些数据、每帧临时对象或浏览器回收波动；不能把它们归咎于某一层。', '',
    '## 运行命令与预计时间', '',
    '顺序执行以保持本机单车道；短测约半分钟，单种美术的原版＋候选各两局内存组约 8 分钟，单种美术无采样画面对照约 1.5–2 分钟。每完成一个原版/候选组，控制台会立即打印该组独立原始记录路径。', '',
    '```powershell',
    "Set-Location 'E:\\github\\clawclash'",
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/run.cjs" --smoke',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/run.cjs" --art=pixel',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.cjs"',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/run.cjs" --visual --art=pixel',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.cjs"',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/run.cjs" --art=handpainted',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.cjs"',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/run.cjs" --visual --art=handpainted',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.cjs"',
    '```', '',
    '每组运行前再次核对前台没有其他 Chrome/重型 QA 在跑。若浏览器不可达、页面异常或采样不完整，命令会失败并把已完成检查点保存在 `raw/`；不要将失败记录当作通过。', '',    '## 原始记录与复算', '',
    '每个 `.json.gz` 文件包含整页脚本摘要、双局输入与事件摘要、CDP 堆样本、窗口计算所需时间戳、资源释放计数和清理结果；visual 文件另含完整事件对象和关键帧像素哈希。', '',
    '```powershell',
    'Set-Location \'E:\\github\\clawclash\'',
    'node "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.cjs"',
    'node --test "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/summary.test.cjs" "QA/巫师对决试玩等待与历史诊断_2026-11-23/task2-history/task2-offline.test.cjs"',
    '```', '', '原始文件：', ...rawFiles.map(file => `- \`${path.relative(process.cwd(), file).replaceAll('\\', '/')}\``), '',
    '---', '', '**自动生成**：重新运行 `summary.cjs` 会从当前 `raw/` 中选取每种美术最新的完整组并重写本报告。也可将各组的原始文件路径分别作为参数传入。'
  );
  return lines.join('\n');
}

function main() {
  const rawDir = path.join(__dirname, 'raw');
  const supplied = process.argv.slice(2).map(file => path.resolve(file));
  const files = supplied.length ? supplied : (fs.existsSync(rawDir) ? fs.readdirSync(rawDir)
    .filter(file => file.endsWith('.json.gz')).map(file => path.join(rawDir, file)) : []);
  const valid = [], issues = [];
  for (const file of files) {
    try {
      const run = JSON.parse(gunzipSync(fs.readFileSync(file)));
      if (!run.completed || run.failure) {
        if (supplied.length) issues.push(`${path.basename(file)} · 运行未完成，原始记录保留。`);
        continue;
      }
      valid.push({ file, run });
    } catch (error) {
      issues.push(`${path.basename(file)} · ${error.message.split('\n')[0]}`);
    }
  }
  const latest = (mode, style) => valid.filter(item => item.run.mode === mode && item.run.rows.some(row => row.style === style))
    .toSorted((a, b) => b.run.finished.localeCompare(a.run.finished))[0];
  const memoryRuns = [], visualRuns = [], rawFiles = new Set(supplied);
  for (const style of ['pixel', 'handpainted']) {
    for (const [mode, summarize, results] of [
      ['memory', summarizeMemoryRun, memoryRuns], ['visual', summarizeVisualRun, visualRuns],
    ]) {
      const item = latest(mode, style);
      if (!item) continue;
      rawFiles.add(item.file);
      try {
        results.push(summarize({ ...item.run, rows: item.run.rows.filter(row => row.style === style) }));
      } catch (error) {
        issues.push(`${style} / ${mode} · ${path.basename(item.file)} · ${error.message.split('\n')[0]}`);
      }
    }
  }
  const sourceFiles = [...rawFiles];
  const report = rowsToMarkdown(memoryRuns, visualRuns, sourceFiles, issues);
  const reportPath = path.join(__dirname, '报告.md');
  fs.writeFileSync(reportPath, report + '\n');
  console.log(JSON.stringify({ report: reportPath, memoryStyles: memoryRuns.map(row => row.style),
    visualStyles: visualRuns.map(row => row.style), sourceFiles, issues }, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}
module.exports = { rangeStats, computeGame, summarizeMemoryRun, summarizeVisualRun, rowsToMarkdown };
