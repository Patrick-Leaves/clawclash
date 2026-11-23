'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { MiB, heapWindows } = require('../heap-windows.cjs');

const windowMs = 10_000;
const minimumSamples = 50;
const between = (samples, start, end) => samples.filter(([time]) => time >= start && time < end);

function stats(samples) {
  assert.ok(samples.length >= minimumSamples, '完整 10 秒窗至少需要 50 个样本');
  const used = samples.map(row => row[1]);
  return { samples: samples.length, low: Math.min(...used), high: Math.max(...used) };
}

function windowAt(timeline, start) {
  return stats(between(timeline, start, start + windowMs));
}

function summarize(row) {
  assert.ifError(row.failure);
  assert.equal(row.games.length, 3);
  assert.equal(row.firstFrameSamples.length, 3);
  const { timeline } = row;
  const gaps = timeline.slice(1).map((sample, i) => sample[0] - timeline[i][0]).sort((a, b) => a - b);
  const firstResult = row.games[0].result;
  const games = row.games.map((game, i) => {
    const { start, first, end, releaseMarks: { leave, discarded } } = game;
    assert.equal(game.result.simulationTick, 900);
    assert.deepEqual(game.result.fixture, firstResult.fixture, '重复局的输入、规则事件和结果应一致');
    assert.ok(leave >= end && discarded >= leave && discarded < leave + windowMs);
    assert.ok(timeline[0][0] <= start - windowMs && timeline.at(-1)[0] >= discarded + 2 * windowMs,
      '须覆盖开局前至少 10 秒、离场后至少 20 秒');
    const pre = windowAt(timeline, start - windowMs);
    const idle = timeline.findLast(([time]) => time <= start);
    const endpoint = timeline.find(([time]) => time >= end);
    assert.ok(endpoint, '终局后缺少端点样本');
    const segment = [idle, ...between(timeline, start, end).filter(([time]) => time > idle[0]), endpoint];
    const duration = endpoint[0] - idle[0];
    const gaps = segment.slice(1).map((sample, j) => sample[0] - segment[j][0]);
    const liveWallMs = end - start;
    assert.ok(duration >= liveWallMs - 250 && duration <= liveWallMs + 2000, '堆采样覆盖时长偏离正式要求');
    assert.ok(gaps.every(gap => gap > 0 && gap <= 500), '相邻堆采样间隔偏离正式要求');
    const windows = heapWindows(segment, idle[1]);
    assert.equal(windows.full.length, Math.floor((segment.at(-1)[0] - idle[0]) / windowMs));
    const [firstAt, firstUsed, firstRoundTrip] = row.firstFrameSamples[i];
    assert.ok(firstAt >= first && firstAt - first < 1000);
    const opening = between(timeline, start, first);
    const peak = Math.max(idle[1], firstUsed, ...opening.map(sample => sample[1]));
    const numAligned = Math.floor((end - first) / windowMs);
    assert.ok(numAligned >= 2);
    const aligned = Array.from({ length: numAligned }, (_, j) => windowAt(timeline, first + j * windowMs));
    const afterLeave = windowAt(timeline, leave + windowMs);
    const drainedFirst = windowAt(timeline, discarded);
    const drained = windowAt(timeline, discarded + windowMs);
    const reopen = i === 0 ? null : pre.low;
    return {
      pre, preClickSample: idle[1], reopen, openMs: first - start, openingSamples: opening.length,
      openingPeak: peak, openingPeakFromPreLow: peak - pre.low, firstFrameSample: firstUsed,
      firstFrameLatencyMs: firstAt - first, firstFrameRoundTripMs: firstRoundTrip,
      fullSegment: {
        originFromClickMs: idle[0] - start, endpointFromEndMs: endpoint[0] - end,
        duration, gapMaxMs: Math.max(...gaps), windows: windows.full.length,
        firstLow: windows.firstLow + idle[1], lastLow: windows.lastLow + idle[1],
        growth: windows.growth, passed: windows.growth <= 2 * MiB,
        peak: Math.max(...segment.map(sample => sample[1])),
        lows: windows.full.map(window => window.min + idle[1]),
      },
      firstFrameAligned: {
        windows: numAligned, firstLow: aligned[0].low, lastLow: aligned.at(-1).low,
        growth: aligned.at(-1).low - aligned[0].low, lows: aligned.map(window => window.low),
      },
      close: { fromLeave: afterLeave, firstFromDiscard: drainedFirst, fromDiscard: drained, discardDelayMs: discarded - leave },
      playMs: end - first,
    };
  });
  const closed = games.map(game => game.close.fromDiscard.low);
  return {
    art: row.style, samples: timeline.length, gapP95Ms: gaps[Math.ceil(gaps.length * .95) - 1], gapMaxMs: gaps.at(-1),
    games, crossGame: { closedLowSpan: Math.max(...closed) - Math.min(...closed),
      lastMinusFirstClosedLow: closed.at(-1) - closed[0], preLows: games.map(game => game.pre.low), closedLows: closed },
  };
}

const files = process.argv.slice(2);
assert.ok(files.length > 0, 'node heap-summary.cjs raw/heap/both-<timestamp>.json.gz');
let baseline;
for (const file of files) {
  const run = JSON.parse(gunzipSync(fs.readFileSync(path.resolve(file))));
  assert.ifError(run.failure);
  assert.deepEqual(run.cleanup, { serverExited: true, databaseRemoved: true, chromeExited: true });
  for (const row of run.rows) {
    const fixture = row.games[0]?.result?.fixture;
    assert.ok(fixture, row.failure);
    baseline ??= fixture;
    assert.deepEqual(fixture, baseline, '两种美术必须复用同一输入、规则事件和结果');
  }
  console.log(JSON.stringify({ file, chrome: run.chrome, commit: run.commit, rows: run.rows.map(summarize) }, null, 2));
}
