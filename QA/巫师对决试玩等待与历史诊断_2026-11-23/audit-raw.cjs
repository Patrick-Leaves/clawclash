'use strict';

// Cross-check the archived evidence without calling either diagnostic's summarizer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const MiB = 1024 ** 2;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));

function ranges(dir, name) {
  return fs.readdirSync(dir).filter(file => name.test(file)).sort()
    .map(file => [file, read(path.join(dir, file))]);
}

function auditWait(dir) {
  const reports = [];
  for (const [file, raw] of ranges(dir, /^wait-(baseline|candidate).+\.json\.gz$/)) {
    if (raw.failure) continue;
    const { firstFrameAt, ruleEndAt, fixture, simulationTick } = raw.game;
    assert.equal(simulationTick, 900);
    assert.equal(fixture.inputs.length, 16);
    assert.equal(digest([fixture.inputs, fixture.events, fixture.final]), raw.fixtureHash);
    const { waits, ruleEvents, events } = raw.trace;
    assert.equal(digest(ruleEvents), raw.ruleEventsHash);
    assert.deepEqual(Object.keys(raw.measuredScriptHashes), Object.keys(raw.native.sha256));
    for (const [script, expected] of Object.entries(raw.native.sha256)) {
      assert.equal(raw.measuredScriptHashes[script],
        raw.instrumentation.patchedDigests[path.basename(script, '.js')] ?? expected);
    }
    const spans = waits.filter(wait => Number.isFinite(wait.commitAt))
      .map(wait => [Math.max(firstFrameAt, wait.start), Math.min(ruleEndAt, wait.commitAt), wait])
      .filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
    let waitMs = 0, summedMs = 0, right = firstFrameAt, longestMs = 0, readyMs = 0;
    for (const [start, end, wait] of spans) {
      waitMs += Math.max(0, end - Math.max(start, right));
      summedMs += end - start;
      right = Math.max(right, end);
      longestMs = Math.max(longestMs, end - start);
      if (Number.isFinite(wait.readyAt)) readyMs += Math.max(0, Math.min(end, wait.submitAt ?? end)
        - Math.max(start, wait.readyAt));
    }
    const speed = 90000 / (ruleEndAt - firstFrameAt);
    const { imagePeakBytes, stagePeakBytes, inputPeakBytes, maxConcurrentRequests } = raw.resources;
    assert.ok(imagePeakBytes <= 24 * MiB && stagePeakBytes <= 2 * MiB && inputPeakBytes <= 2 * MiB
      && maxConcurrentRequests <= 2);
    assert.equal(raw.released.status, 'destroyed');
    reports.push({ file, case: raw.case, speed, speedPass: speed >= 0.95, waitMs, longestMs,
      overlapMs: summedMs - waitMs, readyToSubmitMsBeforeAnyCrossWaitDedup: readyMs, rules: ruleEvents.length,
      ruleEventsHash: raw.ruleEventsHash, fixtureHash: raw.fixtureHash,
      earlySubmissions: events.filter(event => event.kind === 'ready-early-submit' && event.at >= firstFrameAt
        && event.at <= ruleEndAt).length });
  }
  assert.ok(reports.length > 0);
  assert.equal(new Set(reports.map(row => row.ruleEventsHash)).size, 1);
  assert.equal(new Set(reports.map(row => row.fixtureHash)).size, 1);
  return reports;
}

function auditHistory(dir) {
  const games = [], visual = [];
  let referenceResult;
  for (const [file, raw] of ranges(dir, /^(memory|visual)-.+\.json\.gz$/)) {
    if (!raw.completed || raw.failure) continue;
    assert.deepEqual(raw.cleanup, { serverExited: true, temporaryDatabaseRemoved: true, chromeExited: true });
    assert.equal(raw.screenshot || raw.manualGc || raw.heapSnapshot, false);
    const anchor = raw.rows[0].games[0];
    for (const row of raw.rows) for (const [index, recorded] of row.games.entries()) {
      const marks = Object.fromEntries(recorded.openingSamples.map(sample => [sample[3], sample[0] - sample[2]]));
      const offset = raw.mode === 'memory'
        ? Math.min(marks.click - recorded.start, marks['first-frame'] - recorded.first) : 0;
      const game = { ...recorded, start: recorded.start + offset, first: recorded.first + offset,
        ruleEnd: recorded.ruleEnd + offset, end: recorded.end + offset,
        releaseMarks: { ...recorded.releaseMarks, leave: recorded.releaseMarks.leave + offset,
          discarded: recorded.releaseMarks.discarded + offset } };
      assert.equal(game.result.simulationTick, 900);
      assert.deepEqual(game.result.events, anchor.result.events);
      assert.deepEqual(game.result.inputs, anchor.result.inputs);
      assert.deepEqual(game.result.final, anchor.result.final);
      referenceResult ??= game.result;
      assert.deepEqual(game.result.events, referenceResult.events);
      assert.deepEqual(game.result.inputs, referenceResult.inputs);
      assert.deepEqual(game.result.final, referenceResult.final);
      assert.equal(game.released.status, 'destroyed');
      const active = game.beforeLeave.debug.residency;
      assert.ok(game.beforeLeave.sharedPool.peakImageBytes <= 24 * MiB &&
        active.metadata.stageCache.peakBytes <= 2 * MiB && active.transport.peakInputBytes <= 2 * MiB &&
        active.transport.peakActive <= 2);
      const { leave, discarded, playerReferenceCleared, poolReferenceCleared, fixtureReferenceCleared } = game.releaseMarks;
      assert.ok(leave >= game.end && discarded >= leave && playerReferenceCleared &&
        poolReferenceCleared && fixtureReferenceCleared);
      if (raw.mode === 'visual') {
        assert.deepEqual(game.result.allEvents, anchor.result.allEvents);
        assert.deepEqual(game.result.decisionLog, anchor.result.decisionLog);
        const frames = game.rawCanvasCaptures.toSorted((a, b) => a.targetTick - b.targetTick);
        const reference = anchor.rawCanvasCaptures.toSorted((a, b) => a.targetTick - b.targetTick);
        assert.deepEqual(frames.map(frame => frame.targetTick), raw.workload.visualTicks);
        const matched = frames.filter((frame, i) => ['sceneMs', 'mediaMs', 'tailMs', 'phase', 'width', 'height', 'sha256']
          .every(key => frame[key] === reference[i][key])).length;
        visual.push({ file, art: row.style, arm: row.arm, matched, total: frames.length,
          ruleEventsHash: digest(game.result.allEvents), decisionLogHash: digest(game.result.decisionLog) });
        continue;
      }
      const pre = row.timeline.findLast(([at]) => at <= game.start);
      assert.ok(pre);
      const window = (start, end) => {
        const data = row.timeline.filter(([at]) => at >= start && at < end);
        assert.ok(data.length >= 50 && data[0][0] - start <= 500 && end - data.at(-1)[0] <= 500);
        for (let i = 1; i < data.length; i++) assert.ok(data[i][0] - data[i - 1][0] <= 500);
        return [Math.min(...data.map(sample => sample[1])), Math.max(...data.map(sample => sample[1]))];
      };
      const complete = (start, end = game.end) => {
        const count = Math.floor((end - start) / 10000);
        const windows = Array.from({ length: count }, (_, i) => window(start + 10000 * i, start + 10000 * (i + 1)));
        const first = windows[0][0], last = windows.at(-1)[0];
        return { count, first, last, growth: last - first, passed: last - first <= 2 * MiB };
      };
      const opening = [
        ...row.timeline.filter(([at]) => at >= game.start && at <= game.first),
        ...game.openingSamples,
      ];
      assert.ok(opening.length >= 2);
      const lowerOffset = recorded.driverStart - recorded.start;
      assert.ok(lowerOffset <= offset && offset - lowerOffset <= 150);
      const admissibleBases = [
        ...row.timeline.filter(([at]) => at > recorded.start + lowerOffset && at <= game.start),
        row.timeline.findLast(([at]) => at <= recorded.start + lowerOffset),
      ];
      const sensitivity = admissibleBases.flatMap(([at]) => [recorded.end + lowerOffset, game.end]
        .filter(end => Math.floor((end - at) / 10000) >= 2).map(end => complete(at, end).growth));
      const periodic = row.timeline.filter(([at]) => at >= pre[0] && at <= game.end);
      games.push({ file, art: row.style, arm: row.arm, round: index + 1, base: pre[1],
        preClick: window(game.start - 10000, game.start),
        openingPeak: Math.max(...opening.map(sample => sample[1])),
        peak: Math.max(...opening.map(sample => sample[1]), ...periodic.map(sample => sample[1])),
        backingAtLastWindowHeapLow: (() => {
          const start = pre[0] + (Math.floor((game.end - pre[0]) / 10000) - 1) * 10000;
          return periodic.filter(([at]) => at >= start && at < start + 10000)
            .reduce((a, b) => b[1] < a[1] ? b : a)[2];
        })(),
        whole: complete(pre[0]), formalGrowthBounds: [Math.min(...sensitivity), Math.max(...sensitivity)],
        clockOffsetBounds: [lowerOffset, offset],
        aligned: complete(game.first), post0: window(discarded, discarded + 10000),
        post1: window(discarded + 10000, discarded + 20000), archiveBytes: game.historyBeforeLeave.archiveBytes ?? null,
        rules: game.result.events.count, digest: game.result.events.rollingHash, speed: 90000 / (game.ruleEnd - game.first) });
    }
  }
  return { games, visual };
}

const selected = process.argv[2];
assert.ok(!selected || selected === 'wait' || selected === 'history', '参数仅接受 wait 或 history');
const result = {};
if (selected !== 'history') result.wait = auditWait(path.join(__dirname, 'task1-wait/raw'));
if (selected !== 'wait') result.history = auditHistory(path.join(__dirname, 'task2-history/raw'));
if (result.wait && result.history?.visual.length) {
  for (const visual of result.history.visual) assert.equal(visual.ruleEventsHash, result.wait[0].ruleEventsHash);
}
console.log(JSON.stringify(result, null, 2));
