'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Engine = require('../games/wizard/engine/engine');
const Presentation = require('../games/wizard/public/presentation');
const Painted = require('../games/wizard/public/handpainted');
const { makeAimScenario } = require('./helpers/wizard-handpainted-scenarios');

const BANDS = ['up', 'up-mid', 'flat', 'down-mid', 'down'];
const selection = { actors: { a: { manifest: Painted.presets[1] }, b: { manifest: Painted.presets[1] } } };

function sample(scenario, sceneMs) {
  const track = Presentation.createTrack(scenario.initial);
  for (const step of scenario.steps) track.append(step);
  return track.sample({ planRevision: 1, sceneMs, mediaMs: sceneMs, tailMs: 0, phase: 'paused' }, selection);
}

for (const leftSeat of ['a', 'b']) for (const seat of ['a', 'b']) {
  test(`五档瞄准保持分开的真实站位，施法者${seat}，左席${leftSeat}`, () => {
    for (const band of BANDS) {
      const scenario = makeAimScenario(band, seat, { leftSeat });
      assert.equal(Engine.replayFrom(scenario.replay).endHash, scenario.replay.endHash);
      assert.deepEqual(scenario.initial.finalSnapshot.actors[leftSeat].pos, [3000, 3000]);
      const other = leftSeat === 'a' ? 'b' : 'a';
      assert.deepEqual(scenario.initial.finalSnapshot.actors[other].pos, [15000, 3000]);
      const chant = scenario.events.find(event => event.type === 'chant');
      assert.equal(chant.actorSeat, seat);
      const frame = sample(scenario, (chant.stepTick + 1) * 100 + 80);
      assert.deepEqual(frame.actors[leftSeat].worldPos, [3900, 3000]);
      assert.deepEqual(frame.actors[other].worldPos, [14100, 3000]);
      assert.ok(frame.actors[other].bodyBounds.left - frame.actors[leftSeat].bodyBounds.right > 180,
        '两名手绘人物之间必须留出能看清施法姿态的空隙');
      assert.ok(scenario.events.filter(event => event.type === 'move').every(event => event.stepTick < 3),
        '只保留最短三帧真实移动，站定后不再接近中线');
    }
  });

  test(`真实表现采样区分五档瞄准和左右朝向，施法者${seat}，左席${leftSeat}`, () => {
    const sampledBands = [];
    for (const band of BANDS) {
      const scenario = makeAimScenario(band, seat, { leftSeat });
      const chant = scenario.events.find(event => event.type === 'chant');
      const release = scenario.events.find(event => event.type === 'release');
      assert.equal(release.actorSeat, seat);
      const facing = seat === leftSeat ? 'right' : 'left';
      for (const sceneMs of [(chant.stepTick + 1) * 100 + 80, (release.stepTick + 1) * 100 + 25]) {
        const actor = sample(scenario, sceneMs).actors[seat];
        assert.equal(actor.action.aimBand, band);
        assert.equal(actor.action.facing, facing);
        assert.ok(actor.action.state.startsWith('cast.'));
        assert.ok(actor.action.clip.endsWith(`.${facing}.${band}`));
      }
      sampledBands.push(sample(scenario, (chant.stepTick + 1) * 100 + 80).actors[seat].action.aimBand);
    }
    assert.deepEqual(sampledBands, ['up', 'up-mid', 'flat', 'down-mid', 'down']);
  });
}

test('验收页内嵌与可复查数据均使用分开站位的十个五档瞄准回放', () => {
  const directory = path.join(__dirname, '../QA/巫师对决手绘动态样例_2026-11-14');
  const stored = JSON.parse(fs.readFileSync(path.join(directory, 'scenarios.json'), 'utf8')).scenarios;
  const html = fs.readFileSync(path.join(directory, '动态验收.html'), 'utf8');
  const embedded = JSON.parse(/const scenarios = (.+);\r?\nconst byId/.exec(html)[1]);
  for (const seat of ['a', 'b']) for (const band of BANDS) {
    const id = (seat === 'a' ? 'aim-' : 'aim-left-') + band;
    const expected = makeAimScenario(band, seat).replay;
    for (const scenarios of [stored, embedded]) {
      const record = scenarios.find(item => item.id === id).replay;
      assert.deepEqual(record.decisionLog, expected.decisionLog, id + '必须引用正式分开站位的样例');
      assert.equal(record.endHash, expected.endHash);
      assert.equal(Engine.replayFrom(record).endHash, record.endHash);
    }
  }
});
