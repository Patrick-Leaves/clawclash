'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { MiB } = require('../巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs');
const { growthGate, summarizeAcceptance } = require('./summary.cjs');

function window(timeline, start) {
  const end = start + 10000;
  const first = timeline.findLastIndex(([time]) => time <= start);
  const last = timeline.findIndex(([time]) => time >= end);
  assert.ok(first >= 0 && last > first, '缺少窗口首尾样本');
  const points = timeline.slice(first, last + 1);
  assert.ok(points.slice(1).every(([t], i) => t - points[i][0] > 0 && t - points[i][0] <= 500));
  const values = points.filter(([t]) => t >= start && t < end).map(([, used]) => used);
  assert.ok(values.length >= 50 && values.every(bytes => Number.isFinite(bytes) && bytes >= 0));
  return Math.min(...values);
}

function summarizeRepeated(run, expectedRender) {
  assert.ifError(run.failure);
  assert.deepEqual(run.observation, { sharedClock: 'Date.now', screenshots: false, manualGc: false, heapSnapshots: false });
  assert.deepEqual(run.cleanup, { serverExited: true, databaseRemoved: true, chromeExited: true });
  assert.equal(run.rows.length, 1);
  const [row] = run.rows;
  assert.ifError(row.failure);
  assert.equal(row.style, 'handpainted');
  assert.equal(row.native.sha256['/games/wizard/render.js'], expectedRender, '重复试玩必须是已验收的交帧版本');
  // Tabs update the URL fragment in the same document, without reloading.
  assert.deepEqual(row.navigations, ['local/g/wizard',
    ...row.games.flatMap(() => ['local/g/wizard#play', 'local/g/wizard#guide'])]);
  assert.deepEqual(row.errors, []);
  assert.deepEqual(row.consoleErrors, []);
  assert.ok(row.requestFailures.every(f => f.error === 'net::ERR_ABORTED'));
  assert.equal(row.games.length, 3);
  const fixture = row.games[0].result.fixture;
  const observations = row.games.map((game, index) => {
    assert.equal(game.result.simulationTick, 900);
    assert.deepEqual(game.result.fixture, fixture);
    assert.equal(game.result.over.reason, 'time');
    const { status, sharedPool: pool, debug, canvas } = game.released;
    const { metadata, transport } = debug.residency;
    assert.equal(status, 'destroyed');
    assert.ok([canvas.width, canvas.height, pool.imageBytes, pool.responseBytes, pool.activeLoads, pool.leaseCount,
      pool.requestCount, transport.inputBytes, transport.activeLoads, transport.queued,
      metadata.stageCache.retainedBytes, metadata.stageCache.constructingBytes, debug.variants.bytes]
      .every(value => value === 0));
    const mark = game.releaseMarks;
    assert.ok(game.end <= mark.leave && mark.leave <= mark.discarded && mark.discarded < mark.leave + 10000);
    assert.equal(mark.playerReferenceCleared && mark.poolReferenceCleared, true);
    const start = row.timeline.findLast(([time]) => time <= game.start)?.[0];
    const full = Math.floor((game.end - start) / 10000);
    assert.ok(full >= 2 && game.start - start <= 500);
    const lows = Array.from({ length: full }, (_, i) => window(row.timeline, start + i * 10000));
    const growth = lows.at(-1) - lows[0];
    return { game: index + 1, growthMiB: growth / MiB, ...growthGate('live', growth),
      beforeClickLowMiB: window(row.timeline, game.start - 10000) / MiB,
      releasedFirstLowMiB: window(row.timeline, mark.discarded) / MiB,
      releasedSecondLowMiB: window(row.timeline, mark.discarded + 10000) / MiB, cleared: true };
  });
  const lows = observations.map(game => game.releasedSecondLowMiB);
  return { commit: run.commit, chrome: run.chrome, observations,
    closedSpreadMiB: Math.max(...lows) - Math.min(...lows), closedLastMinusFirstMiB: lows[2] - lows[0],
    // A diagnostic signal, not a new budget and not proof for longer sessions.
    closedRisesEveryRound: lows[0] < lows[1] && lows[1] < lows[2] };
}

if (require.main === module) {
  assert.ok(process.argv[2], '须传入三局重复试玩的原始记录路径');
  const run = JSON.parse(gunzipSync(fs.readFileSync(process.argv[2])));
  console.log(JSON.stringify(summarizeRepeated(run, summarizeAcceptance().renderSha256), null, 2));
}
