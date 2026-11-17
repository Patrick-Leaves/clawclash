'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const path = require('node:path');
const E = require('../games/wizard/engine/engine');
const P = require('../games/wizard/public/presentation');
const H = require('./helpers/wizard-presentation-storage');
const baseline = require('../QA/巫师对决资源返修_2026-11-17/task-3-1-original-values.json');
const position = sceneMs => ({ sceneMs, mediaMs: sceneMs, tailMs: 0 });
function changeLeaves(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (typeof value[key] === 'number') value[key] = -999;
    else if (typeof value[key] === 'string') value[key] = 'caller-mutated';
    else if (typeof value[key] === 'boolean') value[key] = !value[key];
    else changeLeaves(value[key], seen);
  }
}

test('真实密集900步轨迹和Director的隔离Node持有辅助堆不超过6MiB（非Chrome最终门槛）', () => {
  const script = path.resolve(__dirname, '../QA/巫师对决资源返修_2026-11-17/task-3-1-track-diagnostic.cjs');
  const child = cp.spawnSync(process.execPath, ['--expose-gc', script, 'worker', 'current', 'dense900'], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const measurement = JSON.parse(child.stdout);
  assert.equal(measurement.ticks, 900);
  assert.ok(measurement.replayTrackDirectorBytes > 0);
  assert.ok(measurement.replayTrackDirectorBytes <= 6 * 1024 * 1024,
    `真实密集900步持有${measurement.replayTrackDirectorBytes}B，超过6MiB；${JSON.stringify(measurement)}`);
});

for (const expected of baseline.scenarios) test(`${expected.name} leftSeat=${expected.leftSeat}逐追加/智能媒体/事件±1ms全部JSON值保持原版`, () => {
  const replay = H.replayFor(expected.name, expected.leftSeat);
  const actual = { name: expected.name, leftSeat: expected.leftSeat, ...H.summarize(P, replay) };
  assert.deepEqual(actual, expected);
  if (expected.name === 'knock900') assert.ok(actual.knockbackHits > 0, '必须由真实规则造成位移');
});

for (const leftSeat of ['a', 'b']) test(`leftSeat=${leftSeat}输入/输出隔离且未来append不修改已返回画面`, () => {
  const state = H.stateFor(H.replayFor('dense900', leftSeat));
  const initial = E.takePresentationStep(state);
  const track = P.createTrack(initial);
  const first = JSON.stringify(track.sample(position(0)));
  initial.finalSnapshot.actors.a.pos[0] = -1;
  initial.finalSnapshot.actors.b.status.stun = 999;
  assert.equal(JSON.stringify(track.sample(position(0))), first);
  let priorFrame, priorJson;
  while (!state.over) {
    E.step(state, null);
    const record = E.takePresentationStep(state);
    const inputBefore = JSON.stringify(record);
    track.append(record);
    assert.equal(JSON.stringify(record), inputBefore);
    if (priorFrame) assert.equal(JSON.stringify(priorFrame), priorJson, 'future append changed returned past frame');
    const at = position(state.tick * 100 - 50);
    const stable = JSON.stringify(track.sample(at));
    changeLeaves(record);
    assert.equal(JSON.stringify(track.sample(at)), stable, 'caller capture leaked');
    const exposed = track.sample(at);
    changeLeaves(exposed);
    assert.equal(JSON.stringify(track.sample(at)), stable, 'sample leaked private tree');
    const eventsBefore = JSON.stringify(track.events());
    const exposedEvents = track.events();
    changeLeaves(exposedEvents);
    const range = track.eventsBetween(0, state.tick * 100);
    changeLeaves(range);
    assert.equal(JSON.stringify(track.events()), eventsBefore, 'events leaked private tree');
    priorFrame = track.sample(at);
    priorJson = JSON.stringify(priorFrame);
  }
  const over = track.outcome(), overJson = JSON.stringify(over);
  over.winner = 'caller-mutated';
  assert.equal(JSON.stringify(track.outcome()), overJson);
  assert.equal(track.sample(position(90000)).display.left, leftSeat);
});
