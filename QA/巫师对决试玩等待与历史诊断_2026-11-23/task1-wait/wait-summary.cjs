'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const zlib = require('node:zlib');

const SPEED_TARGET = 0.95;
const RULE_MS = 90_000;
const FRAME_GAP_LIMIT_MS = 33.4;
const FRAME_WORK_LIMIT_MS = 8.3;

function unionDuration(intervals, clipStart = -Infinity, clipEnd = Infinity) {
  const sorted = intervals.map(([start, end]) => [Math.max(start, clipStart), Math.min(end, clipEnd)])
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0, left = null, right = null;
  for (const [start, end] of sorted) {
    if (left === null) { left = start; right = end; }
    else if (start <= right) right = Math.max(right, end);
    else { total += right - left; left = start; right = end; }
  }
  return left === null ? 0 : total + right - left;
}

function phaseIntervals(operation) {
  const marks = operation.marks || {};
  const pairs = [
    [operation.kind === 'json' ? (operation.url.includes('/stages/') ? 'stage-request' : 'group-request') : 'image-request',
      marks.requestStart, marks.downloadDone],
    ['resource-verify', marks.downloadDone, marks.verified],
    [operation.kind === 'json' ? (operation.url.includes('/stages/') ? 'stage-parse' : 'group-parse') : 'image-decode',
      marks.parseStart ?? marks.decodeStart, marks.parseEnd ?? marks.decodeEnd],
  ];
  return pairs.filter(([, start, end]) => Number.isFinite(start) && Number.isFinite(end) && end >= start)
    .map(([category, start, end]) => ({ waitId: operation.waitId, category, start, end, url: operation.url }));
}

function waitBoundaries(wait) {
  const submit = Number.isFinite(wait.submitAt) ? Math.max(wait.start, Math.min(wait.commitAt, wait.submitAt)) : wait.commitAt;
  const ready = Number.isFinite(wait.readyAt) ? Math.max(wait.start, Math.min(submit, wait.readyAt)) : submit;
  return { ready, submit };
}

function activeCategory(operations, start, end) {
  const categories = operations.filter(op => op.start < end && op.end > start).map(op => op.category).sort();
  return categories.length > 1 ? `parallel-overlap:${categories.join('+')}` : categories[0] || 'unattributed';
}

function partitionWait(wait, inputOperations) {
  const totalMs = Math.max(0, wait.commitAt - wait.start);
  const { ready: readyAt, submit: submitAt } = waitBoundaries(wait);
  const operations = inputOperations.flatMap(op => op.marks ? phaseIntervals(op) : [op])
    .filter(op => op.waitId === wait.id && op.end > wait.start && op.start < readyAt)
    .map(op => ({ ...op, start: Math.max(wait.start, op.start), end: Math.min(readyAt, op.end) }))
    .filter(op => op.end > op.start);
  const boundaries = [...new Set([wait.start, readyAt, ...operations.flatMap(op => [op.start, op.end])])].sort((a, b) => a - b);
  const byCategory = Object.create(null);
  let coveredMs = 0;
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1], end = boundaries[i];
    if (!(end > start)) continue;
    const category = activeCategory(operations, start, end);
    byCategory[category] = (byCategory[category] || 0) + end - start;
    if (category !== 'unattributed') coveredMs += end - start;
  }
  if (submitAt > readyAt) byCategory['ready-to-frame'] = submitAt - readyAt;
  if (wait.commitAt > submitAt) byCategory['canvas-submit'] = wait.commitAt - submitAt;
  const sumMs = Object.values(byCategory).reduce((sum, n) => sum + n, 0);
  if (Math.abs(sumMs - totalMs) > 1e-6) throw Error(`wait partition does not close: ${wait.id} (${sumMs} vs ${totalMs})`);
  return { id: wait.id, tick: wait.tick, start: wait.start, readyAt: wait.readyAt ?? null,
    submitAt: wait.submitAt ?? null, commitAt: wait.commitAt, totalMs, coveredMs,
    unattributedMs: byCategory.unattributed || 0, byCategory };
}

function summarizeWaits(waits, clipStart = -Infinity, clipEnd = Infinity) {
  const intervals = waits.filter(wait => Number.isFinite(wait.start) && Number.isFinite(wait.commitAt))
    .map(wait => [Math.max(clipStart, wait.start), Math.min(clipEnd, wait.commitAt)])
    .filter(([start, end]) => end > start);
  const totalMs = unionDuration(intervals);
  const individualMs = intervals.map(([start, end]) => end - start);
  const overlapMs = individualMs.reduce((sum, n) => sum + n, 0) - totalMs;
  return { totalMs, longestPauseMs: Math.max(0, ...individualMs), overlapMs,
    intervalCount: intervals.length, intervals: intervals.map(([start, end]) => ({ start, end, durationMs: end - start })) };
}

function percentile(samples, fraction = 0.95) {
  const sorted = samples.filter(Number.isFinite).toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] : null;
}

function ruleWindow(game) {
  const { firstFrameAt = game.startAt, ruleEndAt = game.endAt } = game;
  const waitWindowEndAt = game.smoke ? game.endAt : ruleEndAt;
  const available = Number.isFinite(firstFrameAt) && Number.isFinite(waitWindowEndAt) && waitWindowEndAt >= firstFrameAt;
  return { firstFrameAt, ruleEndAt, waitWindowEndAt, available };
}

function summarizeGame(game, traceWaits = game.trace?.waits || []) {
  const { firstFrameAt, ruleEndAt, waitWindowEndAt, available } = ruleWindow(game);
  const ruleWallMs = available && !game.smoke ? ruleEndAt - firstFrameAt : null;
  const waits = available ? summarizeWaits(traceWaits, firstFrameAt, waitWindowEndAt) : null;
  const preRuleWaits = Number.isFinite(firstFrameAt) ? summarizeWaits(traceWaits, -Infinity, firstFrameAt) : null;
  const gaps = (game.frameGaps || []).filter(Number.isFinite);
  const work = game.frameWorkMs || [];
  const maxGapMs = gaps.length ? Math.max(...gaps) : null;
  const gapP95Ms = percentile(gaps);
  const workP95Ms = percentile(work);
  const speed = ruleWallMs > 0 ? RULE_MS / ruleWallMs : null;
  return { startAt: game.startAt, firstFrameAt, ruleEndAt, endAt: game.endAt, waitWindowEndAt,
    openingToFirstFrameMs: Number.isFinite(firstFrameAt) && Number.isFinite(game.startAt) ? firstFrameAt - game.startAt : null,
    outcomeTailMs: Number.isFinite(ruleEndAt) && Number.isFinite(game.endAt) ? game.endAt - ruleEndAt : null,
    ruleWallMs, speed, speedPass: speed != null && speed >= SPEED_TARGET,
    playbackWaitMs: waits?.totalMs ?? null, longestPlaybackWaitMs: waits?.longestPauseMs ?? null,
    overlappingWaitMsRemoved: waits?.overlapMs ?? null, openingWaitMs: preRuleWaits?.totalMs ?? null,
    committedFrames: gaps.length + (gaps.length ? 1 : 0),
    commitGapP95Ms: gapP95Ms, maxCommitGapMs: maxGapMs,
    commitGapPass: gapP95Ms != null && gapP95Ms <= FRAME_GAP_LIMIT_MS,
    frameWorkP95Ms: workP95Ms,
    frameWorkPass: workP95Ms != null && workP95Ms <= FRAME_WORK_LIMIT_MS,
    thresholds: { speed: SPEED_TARGET, frameGapMs: FRAME_GAP_LIMIT_MS, frameWorkMs: FRAME_WORK_LIMIT_MS },
    perWait: waits?.intervals ?? [] };
}

function summarizeResources(resources) {
  const snapshots = resources || {};
  const imagePeak = snapshots.imagePeakBytes ?? null;
  const stagePeak = snapshots.stagePeakBytes ?? null;
  const inputPeak = snapshots.inputPeakBytes ?? null;
  return { imagePeakBytes: imagePeak, imageLimitBytes: snapshots.imageLimitBytes ?? null,
    imagePass: imagePeak == null || snapshots.imageLimitBytes == null ? null : imagePeak <= snapshots.imageLimitBytes,
    stagePeakBytes: stagePeak, stageLimitBytes: snapshots.stageLimitBytes ?? null,
    stagePass: stagePeak == null || snapshots.stageLimitBytes == null ? null : stagePeak <= snapshots.stageLimitBytes,
    inputPeakBytes: inputPeak, inputLimitBytes: snapshots.inputLimitBytes ?? null,
    inputPass: inputPeak == null || snapshots.inputLimitBytes == null ? null : inputPeak <= snapshots.inputLimitBytes,
    maxConcurrentRequests: snapshots.maxConcurrentRequests ?? null };
}

function partitionWaitSet(waits, inputOperations) {
  const valid = waits.filter(wait => Number.isFinite(wait.start) && Number.isFinite(wait.commitAt) && wait.commitAt > wait.start);
  const operations = inputOperations.flatMap(op => op.marks ? phaseIntervals(op) : [op]);
  const boundaries = new Set();
  for (const wait of valid) {
    const { ready: readyAt, submit: submitAt } = waitBoundaries(wait);
    boundaries.add(wait.start); boundaries.add(readyAt); boundaries.add(submitAt); boundaries.add(wait.commitAt);
    for (const op of operations) if (op.waitId === wait.id && op.end > wait.start && op.start < readyAt) {
      boundaries.add(Math.max(wait.start, op.start)); boundaries.add(Math.min(readyAt, op.end));
    }
  }
  const points = [...boundaries].sort((a, b) => a - b);
  const byCategory = Object.create(null);
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1], end = points[i];
    if (!(end > start)) continue;
    const activeWaits = valid.filter(wait => wait.start < end && wait.commitAt > start);
    if (!activeWaits.length) continue;
    let category;
    if (activeWaits.length > 1) category = 'overlapping-waits';
    else {
      const wait = activeWaits[0];
      const { ready, submit } = waitBoundaries(wait);
      if (start >= submit) category = 'canvas-submit';
      else if (start >= ready) category = 'ready-to-frame';
      else {
        category = activeCategory(operations.filter(op => op.waitId === wait.id), start, end);
      }
    }
    byCategory[category] = (byCategory[category] || 0) + end - start;
  }
  const totalMs = unionDuration(valid.map(wait => [wait.start, wait.commitAt]));
  const attributedMs = Object.values(byCategory).reduce((sum, value) => sum + value, 0);
  if (Math.abs(attributedMs - totalMs) > 1e-6) throw Error(`wait-set partition does not close: ${attributedMs} vs ${totalMs}`);
  return { totalMs, byCategory };
}

function manifestIntervals(events, waits) {
  const pending = new Map();
  const intervals = [];
  for (const event of events) {
    if (typeof event.url !== 'string' || !Number.isFinite(event.at)) continue;
    if (event.kind === 'manifest-parse-start') {
      const starts = pending.get(event.url) || [];
      starts.push(event);
      pending.set(event.url, starts);
    } else if (event.kind === 'manifest-parse-end') {
      const starts = pending.get(event.url);
      const index = starts?.findIndex(start => start.at <= event.at
        && (start.waitId == null || event.waitId == null || start.waitId === event.waitId));
      if (index == null || index < 0) continue;
      const [start] = starts.splice(index, 1);
      let waitId = start.waitId ?? event.waitId;
      if (waitId == null) {
        // Older trace events record only URL and time. Attribute only when one wait can own the parse.
        const owners = waits.filter(wait => wait.start < event.at && waitBoundaries(wait).ready > start.at);
        if (owners.length === 1) waitId = owners[0].id;
      }
      if (waitId != null && event.at > start.at) {
        intervals.push({ waitId, category: 'manifest-parse', url: event.url, start: start.at, end: event.at });
      }
    }
  }
  return intervals;
}

function attributeRun(run) {
  if (!run.game) return null;
  const { firstFrameAt, waitWindowEndAt, available } = ruleWindow(run.game);
  if (!available) return null;
  const trace = run.trace ?? run.game.trace ?? {};
  const waits = (trace.waits || []).filter(wait => Number.isFinite(wait.start) && Number.isFinite(wait.commitAt)
    && wait.commitAt > wait.start);
  const clipped = waits.map(wait => ({ ...wait, start: Math.max(wait.start, firstFrameAt),
    commitAt: Math.min(wait.commitAt, waitWindowEndAt) })).filter(wait => wait.commitAt > wait.start);
  const operations = [
    ...(trace.operations || []).flatMap(phaseIntervals),
    ...(trace.queues || []).filter(queue => Number.isFinite(queue.start) && Number.isFinite(queue.end) && queue.end > queue.start)
      .map(queue => ({ ...queue, category: 'queue' })),
    ...manifestIntervals(trace.events || [], waits),
  ];
  const perWait = clipped.map(wait => partitionWait(wait, operations));
  const exclusive = partitionWaitSet(clipped, operations);
  const ordered = Object.entries(exclusive.byCategory).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const waitSummary = summarizeWaits(waits, firstFrameAt, waitWindowEndAt);
  return { totalPlaybackWaitMs: exclusive.totalMs, longestPauseMs: waitSummary.longestPauseMs,
    overlapRemovedMs: waitSummary.overlapMs, categoriesMs: Object.fromEntries(ordered),
    ranking: ordered.map(([category, ms]) => ({ category, ms })), waits: perWait,
    ruleWindowWaitIntervals: waitSummary.intervals };
}

function fixtureEvidence(run) {
  const fixture = run.game?.fixture;
  if (!Array.isArray(fixture?.inputs) || !Array.isArray(fixture.events) || (fixture.final == null && !run.game.smoke)) return null;
  return [fixture.inputs, fixture.events, fixture.final ?? null];
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function summarizeRaw(run) {
  const trace = run.trace ?? run.game?.trace;
  const game = run.game ? summarizeGame(run.game, trace?.waits) : null;
  const attribution = attributeRun(run);
  const resources = summarizeResources(run.resources);
  const inputs = run.game?.fixture?.inputs;
  const expectedInputs = run.workload?.actions || [];
  const evidence = fixtureEvidence(run);
  const fixtureHash = evidence ? digest(evidence) : null;
  const storedHashes = [run.fixtureHash, run.game?.fixtureHash].filter(hash => hash != null);
  const fixtureHashMatches = fixtureHash != null && storedHashes.length ? storedHashes.every(hash => hash === fixtureHash) : null;
  const ruleEventsHash = Array.isArray(trace?.ruleEvents) ? digest(trace.ruleEvents) : null;
  const ruleEventsHashMatches = run.ruleEventsHash == null ? null : ruleEventsHash === run.ruleEventsHash;
  const result = run.game?.fixture?.final;
  const failure = run.failure ?? null;
  const errors = [...(run.errors || []), ...(run.pageErrors || []), ...(run.game?.runtimeErrors || []), ...(run.game?.fixture?.errors || [])];
  const failedRequests = (run.requestFailures || []).filter(row => row.error !== 'net::ERR_ABORTED');
  let status = 'incomplete';
  if (failure || errors.length || failedRequests.length || fixtureHashMatches === false || ruleEventsHashMatches === false) {
    status = 'failed';
  } else if (evidence && attribution && Array.isArray(trace?.waits)) {
    if (run.game.smoke) status = 'smoke';
    else if (game.ruleWallMs > 0) status = 'complete';
  }
  return { case: run.case, style: run.style, condition: run.condition, pair: run.pair ?? null,
    status, failure, fixtureHash, fixtureHashMatches, ruleEventsHash, ruleEventsHashMatches,
    exactRulesSteps: run.game?.simulationTick ?? null,
    exactActionCount: inputs?.length ?? null, expectedActionCount: expectedInputs.length,
    exactInputTicks: inputs?.every(input => input.tick === input.scheduled) ?? null,
    terminalReason: result?.over?.reason ?? null, terminalHp: result?.hp ?? null,
    game, attribution, resources, errors, failedRequests };
}

function summarizeRuns(runs) {
  const rows = runs.map(summarizeRaw);
  const evidence = runs.map(fixtureEvidence);
  for (const [index, row] of rows.entries()) {
    if (row.condition !== 'candidate') continue;
    const comparisons = [];
    for (const [baselineIndex, baseline] of rows.entries()) {
      if (baseline.condition !== 'baseline' || row.pair == null || row.pair !== baseline.pair
        || row.style == null || row.style !== baseline.style) continue;
      const comparable = evidence[index] && evidence[baselineIndex];
      const inputsMatch = comparable ? isDeepStrictEqual(evidence[index][0], evidence[baselineIndex][0]) : null;
      const eventsMatch = comparable ? isDeepStrictEqual(evidence[index][1], evidence[baselineIndex][1]) : null;
      const resultMatches = comparable ? isDeepStrictEqual(evidence[index][2], evidence[baselineIndex][2]) : null;
      const hasRuleEvents = row.ruleEventsHash != null;
      const baselineHasRuleEvents = baseline.ruleEventsHash != null;
      const ruleEventsMatch = hasRuleEvents && baselineHasRuleEvents ? row.ruleEventsHash === baseline.ruleEventsHash : null;
      let status = 'unverified';
      if (row.status === 'complete' && baseline.status === 'complete') {
        if (!inputsMatch || !eventsMatch || !resultMatches || ruleEventsMatch === false) status = 'mismatch';
        else if (hasRuleEvents === baselineHasRuleEvents) status = 'match';
      }
      comparisons.push({ baselineIndex, inputsMatch, eventsMatch, resultMatches, ruleEventsMatch, status });
    }
    row.baselineComparisons = comparisons;
    row.pairStatus = !comparisons.length ? 'unpaired'
      : comparisons.some(comparison => comparison.status === 'mismatch') ? 'mismatch'
        : comparisons.every(comparison => comparison.status === 'match') ? 'match' : 'unverified';
  }
  const totals = Object.create(null);
  for (const row of rows) {
    if (row.status !== 'complete') continue;
    for (const [category, ms] of Object.entries(row.attribution.categoriesMs)) {
      totals[category] = (totals[category] || 0) + ms;
    }
  }
  return { rows, rankedWaitCategories: Object.entries(totals).sort((a, b) => b[1] - a[1])
    .map(([category, ms]) => ({ category, ms })) };
}

function readRaw(file) {
  const data = fs.readFileSync(file);
  return JSON.parse(file.endsWith('.gz') ? zlib.gunzipSync(data).toString('utf8') : data.toString('utf8'));
}

function main() {
  const files = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  if (!files.length) throw Error('Usage: node wait-summary.cjs <raw.json.gz> [more files...]');
  const sourceFiles = files.map(file => path.resolve(file));
  const output = { createdAt: new Date().toISOString(), sourceFiles, ...summarizeRuns(sourceFiles.map(readRaw)),
    note: '等待分段互斥。并行操作归入 parallel-overlap，未打点区间归入 unattributed。汇总排名只计入完整记录。配对的 baselineIndex 指向 rows 和 sourceFiles 中从 0 开始的位置。' };
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

module.exports = { SPEED_TARGET, FRAME_GAP_LIMIT_MS, FRAME_WORK_LIMIT_MS, unionDuration,
  partitionWait, partitionWaitSet, summarizeWaits, summarizeGame, summarizeResources, attributeRun, summarizeRaw, summarizeRuns };
if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error); process.exitCode = 1; }
}
