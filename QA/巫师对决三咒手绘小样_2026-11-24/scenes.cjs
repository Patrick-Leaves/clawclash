'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const { makeShowcaseScenario, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');

const liveSpells = ['stun', 'frost', 'shield', 'dispel', 'hellfire', 'blast'];
for (const level of [1, 2, 3]) {
  assert.equal(liveSpells.filter(id => Book.book(2)[id].level === level).length, 2);
}

function makeScenes() {
  const descriptions = [
    ['stunleft', '昏雷左向右', 'stun', 'stun', 'a', '蓄力、电弧伸出、接触对手、残弧。'],
    ['stunright', '昏雷右向左', 'stun', 'stun', 'b', '同一咒语反向，留意电弧从右边杖尖出发。'],
    ['reflectleft', '昏雷从左来', 'shield', 'stun', 'b', '左侧来袭 → 右侧护壁接触 → 从接触点返程 → 左侧命中。'],
    ['reflectright', '昏雷从右来', 'shield', 'stun', 'a', '右侧来袭 → 左侧护壁接触 → 从接触点返程 → 右侧命中。'],
    ['frost', '霜冻', 'frost', 'frost', 'a', '杖尖冰晶、飞行冰锥、接触碎冰、对手结霜与退霜。'],
    ['hellfire', '魔焰', 'hellfire', 'hellfire', 'a', '落地形成、层叠火舌、持续跳伤、火区移位与消散。'],
  ];
  return descriptions.map(([id, name, scenarioSpell, spell, leftSeat, watch]) => {
    const scenario = makeShowcaseScenario(scenarioSpell, { leftSeat, maxTicks: spell === 'hellfire' ? 99 : 75 });
    const replay = makeVisualReplay(scenario.replay, { presetA: 1, presetB: 2 });
    assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
    const events = scenario.events.filter(event => event.spell === spell);
    const event = type => {
      const selected = events.find(row => row.type === type);
      assert.ok(selected, `${id}: 正式规则缺少 ${type}`);
      return selected;
    };
    const release = event('release');
    if (id.startsWith('reflect')) {
      const blocked = event('blocked');
      const reflected = event('reflect');
      const hit = event('hit');
      assert.equal(blocked.reason, 'shield');
      assert.ok(release.eventId < blocked.eventId && blocked.eventId < reflected.eventId && reflected.eventId < hit.eventId);
      assert.deepEqual(reflected.from, blocked.contact);
      assert.equal(hit.targetSeat, release.actorSeat);
    } else if (id === 'frost') {
      const hit = event('hit');
      assert.ok(hit.stepTick > release.stepTick && hit.statusDelta.slowT.after > 0);
    } else if (id === 'hellfire') {
      const move = event('entityMove');
      const burn = event('burn');
      const end = event('entityEnd');
      assert.equal(burn.entityId, move.entityId);
      assert.equal(end.entityId, move.entityId);
      assert.notDeepEqual(move.beforePos, move.afterPos);
      assert.ok(!events.some(row => ['blocked', 'reflect', 'hit'].includes(row.type)));
    } else {
      assert.notEqual(event('hit').targetSeat, release.actorSeat);
    }
    const statusEnd = spell === 'frost' && scenario.events.find(row => row.type === 'statusChanged'
      && row.statusDelta?.slowT?.before > 0 && row.statusDelta.slowT.after === 0);
    return { id, name, spell, leftSeat, watch, replay, events, statusEnd };
  });
}

module.exports = { liveSpells, makeScenes };
