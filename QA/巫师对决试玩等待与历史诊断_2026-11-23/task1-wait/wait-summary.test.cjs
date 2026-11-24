'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { partitionWait, summarizeWaits, unionDuration, summarizeGame, attributeRun,
  summarizeRaw, summarizeRuns } = require('./wait-summary.cjs');

test('mutually exclusive attribution covers each wait exactly once despite overlaps', () => {
  const wait = { id: 'w1', start: 0, readyAt: 80, commitAt: 100, tick: 4 };
  const operations = [
    { waitId: 'w1', category: 'metadata-request', start: 0, end: 20 },
    { waitId: 'w1', category: 'manifest-parse', start: 10, end: 30 },
    { waitId: 'w1', category: 'image-request', start: 30, end: 60 },
    { waitId: 'w1', category: 'image-decode', start: 55, end: 75 },
  ];
  const result = partitionWait(wait, operations);
  assert.equal(result.coveredMs, 75);
  assert.equal(result.totalMs, 100);
  assert.equal(result.byCategory['parallel-overlap:manifest-parse+metadata-request'], 10);
  assert.equal(result.byCategory['parallel-overlap:image-decode+image-request'], 5);
  assert.equal(result.byCategory['ready-to-frame'], 20);
  assert.equal(result.byCategory.unattributed, 5);
  assert.equal(Object.values(result.byCategory).reduce((a, b) => a + b, 0), 100);
});

test('wait union counts overlapping intervals once and keeps the longest pause', () => {
  const result = summarizeWaits([
    { id: 'a', start: 0, readyAt: 6, commitAt: 10, tick: 1 },
    { id: 'b', start: 8, readyAt: 12, commitAt: 15, tick: 2 },
  ], 0, 15);
  assert.equal(result.totalMs, 15);
  assert.equal(result.longestPauseMs, 10);
  assert.equal(result.overlapMs, 2);
});

test('speed and threshold use unrounded measured wall time', () => {
  const at = 90_000 / 0.95;
  const belowMs = at + 0.01;
  const aboveMs = at - 0.01;
  const below = summarizeGame({ startAt: 10, endAt: 10 + belowMs, firstFrameAt: 10,
    ruleEndAt: 10 + belowMs, frameGaps: [12, 30], frameWorkMs: [1, 2], waits: [] });
  const above = summarizeGame({ startAt: 10, endAt: 10 + aboveMs, firstFrameAt: 10,
    ruleEndAt: 10 + aboveMs, frameGaps: [12, 30], frameWorkMs: [1, 2], waits: [] });
  assert.equal(below.speedPass, false);
  assert.equal(above.speedPass, true);
  assert.ok(below.speed < 0.95);
  assert.ok(above.speed > 0.95);
  assert.equal(unionDuration([[0, 10], [5, 20]]), 20);
});

test('cross-wait overlap is not double-counted and appears in its own bucket', () => {
  const raw = { game: { firstFrameAt: 0, ruleEndAt: 15, waits: [], frameGaps: [], frameWorkMs: [] },
    trace: { waits: [
      { id: 'a', start: 0, readyAt: 6, commitAt: 10, tick: 1 },
      { id: 'b', start: 8, readyAt: 12, commitAt: 15, tick: 2 },
    ], operations: [] } };
  const result = attributeRun(raw);
  assert.equal(result.totalPlaybackWaitMs, 15);
  assert.equal(result.categoriesMs['overlapping-waits'], 2);
  assert.equal(Object.values(result.categoriesMs).reduce((a, b) => a + b, 0), 15);
});

function rawRun(condition = 'candidate', style = 'pixel', pair = 1) {
  return { case: `${condition}-${style}-${pair}`, condition, style, pair,
    workload: { actions: [[12, '1']] },
    game: { startAt: 0, firstFrameAt: 20, ruleEndAt: 90_020, endAt: 90_025, simulationTick: 900,
      frameGaps: [16, 17], frameWorkMs: [2, 3], rendererWaitSamplesMs: [9999],
      fixture: { inputs: [{ scheduled: 12, tick: 12, key: '1', type: 'keydown' }],
        events: [[12, 1, 'chant', 0, 'fireball', 1]], final: { over: { reason: 'time' }, hp: [80, 70] } } },
    trace: { waits: [], operations: [], queues: [], events: [] } };
}

test('standalone raw replay uses trace intervals for opening and rule playback', () => {
  const run = rawRun();
  run.trace.waits = [
    { id: 1, start: 4, commitAt: 24 },
    { id: 2, start: 22, commitAt: 30 },
    { id: 3, start: 90_010, commitAt: 90_030 },
    { id: 4, start: 100, commitAt: null },
  ];
  const row = summarizeRaw(run);
  assert.equal(row.game.openingWaitMs, 16);
  assert.equal(row.game.playbackWaitMs, 20);
  assert.equal(row.game.longestPlaybackWaitMs, 10);
  assert.equal(row.game.overlappingWaitMsRemoved, 2);
  assert.equal(row.attribution.totalPlaybackWaitMs, 20);
  run.game.trace = run.trace;
  delete run.trace;
  assert.equal(summarizeRaw(run).game.playbackWaitMs, 20);
});

test('commit gap gate uses P95 and retains the maximum for diagnosis', () => {
  const { game } = rawRun();
  game.frameGaps = [...Array(19).fill(33.4), 100];
  const row = summarizeGame(game);
  assert.equal(row.commitGapP95Ms, 33.4);
  assert.equal(row.maxCommitGapMs, 100);
  assert.equal(row.commitGapPass, true);
  game.frameGaps[0] = 33.41;
  assert.equal(summarizeGame(game).commitGapPass, false);
});

test('real queue and manifest events partition waits and retain same-category concurrency', () => {
  const run = rawRun();
  run.trace.waits = [{ id: 9, start: 30, readyAt: 65, commitAt: 70 }];
  run.trace.queues = [
    { id: 10, waitId: 9, url: '/one.png', start: 29, end: 40 },
    { id: 11, waitId: 9, url: '/two.png', start: 35, end: 45 },
    { id: 12, waitId: 9, url: '/unstarted.png', start: 30, end: null },
  ];
  run.trace.operations = [
    { id: 13, waitId: 9, kind: 'image', url: '/one.png', marks: { requestStart: 40, downloadDone: 50 } },
    { id: 14, waitId: 9, kind: 'image', url: '/two.png', marks: { requestStart: 45, downloadDone: 55 } },
  ];
  run.trace.events = [
    { kind: 'manifest-parse-start', url: '/stages/a.json', at: 53 },
    { kind: 'manifest-parse-start', url: '/stages/b.json', at: 54 },
    { kind: 'manifest-parse-end', url: '/stages/a.json', at: 60 },
    { kind: 'manifest-parse-start', url: '/stages/c.json', at: 61 },
    { kind: 'manifest-parse-end', url: '/stages/b.json', at: 63 },
    { kind: 'manifest-parse-end', url: '/other.json', at: 64 },
  ];
  const result = attributeRun(run);
  const expected = {
    queue: 5, 'parallel-overlap:queue+queue': 5,
    'parallel-overlap:image-request+queue': 5, 'parallel-overlap:image-request+image-request': 5,
    'image-request': 3, 'parallel-overlap:image-request+manifest-parse': 1,
    'parallel-overlap:image-request+manifest-parse+manifest-parse': 1,
    'parallel-overlap:manifest-parse+manifest-parse': 5, 'manifest-parse': 3,
    unattributed: 2, 'ready-to-frame': 5,
  };
  assert.deepEqual(result.categoriesMs, expected);
  assert.deepEqual({ ...result.waits[0].byCategory }, expected);
  assert.equal(result.totalPlaybackWaitMs, 40);
});

test('fixture digest is recomputed and checked against both stored copies', () => {
  const run = rawRun();
  const { inputs, events, final } = run.game.fixture;
  const expected = createHash('sha256').update(JSON.stringify([inputs, events, final])).digest('hex');
  run.fixtureHash = expected;
  run.game.fixtureHash = 'stale';
  const row = summarizeRaw(run);
  assert.equal(row.fixtureHash, expected);
  assert.equal(row.fixtureHashMatches, false);
  assert.equal(row.status, 'failed');
});

test('90-step smoke recomputes recorded evidence and measures waits through capture end', () => {
  const run = rawRun('smoke', 'pixel', null);
  run.game.smoke = true;
  run.game.simulationTick = 90;
  run.game.ruleEndAt = null;
  run.game.endAt = 80;
  const { inputs, events } = run.game.fixture;
  delete run.game.fixture.final;
  run.fixtureHash = createHash('sha256').update(JSON.stringify([inputs, events, null])).digest('hex');
  run.trace.waits = [{ id: 1, start: 70, commitAt: 90 }];
  const row = summarizeRaw(run);
  assert.equal(row.status, 'smoke');
  assert.equal(row.fixtureHashMatches, true);
  assert.equal(row.game.ruleWallMs, null);
  assert.equal(row.game.speed, null);
  assert.equal(row.game.playbackWaitMs, 10);
  assert.equal(row.attribution.totalPlaybackWaitMs, 10);
});

test('submission and resource verification have their own measured intervals', () => {
  const run = rawRun();
  run.trace.waits = [{ id: 9, start: 30, readyAt: 45, submitAt: 50, commitAt: 53 }];
  run.trace.queues = [{ id: 10, waitId: 9, url: '/stages/a.json', start: 30, end: 33 }];
  run.trace.operations = [{ queueId: 10, waitId: 9, kind: 'json', url: '/stages/a.json',
    marks: { requestStart: 33, downloadDone: 38, verified: 40, parseStart: 40, parseEnd: 45 } }];
  const expected = { queue: 3, 'stage-request': 5, 'resource-verify': 2, 'stage-parse': 5,
    'ready-to-frame': 5, 'canvas-submit': 3 };
  const result = attributeRun(run);
  assert.deepEqual(result.categoriesMs, expected);
  assert.deepEqual({ ...result.waits[0].byCategory }, expected);
  assert.equal(result.totalPlaybackWaitMs, 23);
});

test('full rule event evidence is recomputed and catches differences beyond fixture events', () => {
  const candidate = rawRun();
  const baseline = rawRun('baseline');
  candidate.trace.ruleEvents = [{ tick: 12, type: 'hit', damage: 5 }];
  baseline.trace.ruleEvents = [{ tick: 12, type: 'hit', damage: 6 }];
  const expected = createHash('sha256').update(JSON.stringify(candidate.trace.ruleEvents)).digest('hex');
  candidate.ruleEventsHash = expected;
  let row = summarizeRuns([candidate, baseline]).rows[0];
  assert.equal(row.ruleEventsHash, expected);
  assert.equal(row.ruleEventsHashMatches, true);
  assert.equal(row.baselineComparisons[0].eventsMatch, true);
  assert.equal(row.baselineComparisons[0].ruleEventsMatch, false);
  assert.equal(row.pairStatus, 'mismatch');
  delete baseline.trace.ruleEvents;
  assert.equal(summarizeRuns([candidate, baseline]).rows[0].pairStatus, 'unverified');
  candidate.ruleEventsHash = 'stale';
  row = summarizeRaw(candidate);
  assert.equal(row.ruleEventsHashMatches, false);
  assert.equal(row.status, 'failed');
});

test('candidate compares every baseline with the same style and pair', () => {
  const candidate = rawRun();
  const matching = rawRun('baseline');
  const mismatching = rawRun('baseline');
  mismatching.game.fixture.inputs[0].key = '2';
  mismatching.game.fixture.events[0][1] = 2;
  mismatching.game.fixture.final.hp[0] = 79;
  const wrongStyle = rawRun('baseline', 'handpainted');
  const wrongPair = rawRun('baseline', 'pixel', 2);
  const report = summarizeRuns([candidate, wrongStyle, matching, wrongPair, mismatching]);
  assert.equal(report.rows[0].pairStatus, 'mismatch');
  assert.deepEqual(report.rows[0].baselineComparisons, [
    { baselineIndex: 2, inputsMatch: true, eventsMatch: true, resultMatches: true, ruleEventsMatch: null, status: 'match' },
    { baselineIndex: 4, inputsMatch: false, eventsMatch: false, resultMatches: false, ruleEventsMatch: null, status: 'mismatch' },
  ]);
  assert.equal(summarizeRuns([matching, candidate]).rows[1].pairStatus, 'match');
  assert.equal(summarizeRuns([candidate]).rows[0].pairStatus, 'unpaired');
  assert.equal(summarizeRuns([candidate]).rows[0].game.speed, 1);
});

test('failed captures are reported without masking later rows or certifying a pair', () => {
  const failedBeforeGame = { case: 'baseline-pixel-1', condition: 'baseline', style: 'pixel', pair: 1,
    failure: 'capture timed out', errors: ['setup error'] };
  const failedAfterGame = rawRun('baseline');
  failedAfterGame.failure = 'cleanup timed out';
  failedAfterGame.game.ruleEndAt = null;
  const candidate = rawRun();
  const report = summarizeRuns([failedBeforeGame, failedAfterGame, candidate]);
  assert.equal(report.rows[0].status, 'failed');
  assert.equal(report.rows[0].failure, 'capture timed out');
  assert.deepEqual(report.rows[0].errors, ['setup error']);
  assert.equal(report.rows[0].game, null);
  assert.equal(report.rows[1].status, 'failed');
  assert.equal(report.rows[1].game.speed, null);
  assert.equal(report.rows[2].pairStatus, 'unverified');
  assert.deepEqual(report.rows[2].baselineComparisons.map(row => row.status), ['unverified', 'unverified']);
});
