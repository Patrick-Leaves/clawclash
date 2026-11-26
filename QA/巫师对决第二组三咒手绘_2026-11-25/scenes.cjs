'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const {
  makeShowcaseScenario, makeShowcaseInteractionScenarios, makeVisualReplay, captureReplay,
} = require('../../test/helpers/wizard-full-scenarios');

const liveSpells = ['cleave', 'frost', 'petrify', 'dispel', 'hellfire', 'blast'];
for (const level of [1, 2, 3]) {
  assert.equal(liveSpells.filter(id => Book.book(2)[id].level === level).length, 2);
}

function cleaveMiss() {
  // 贴近后向自身后方施放。规则不命中，仍要显示完整扇面。
  const wizard = miss => ({
    onTurn(me, _opponent, game) {
      const move = game.tick < 12 ? [1, 0] : null;
      if (miss && game.tick === 30) return { move, cast: { spell: 'cleave', aim: [0.25, me.pos[1]] } };
      return { move };
    },
  });
  return Engine.playMatch({ a: wizard(true), b: wizard(false) }, 5, {
    version: 2, leftSeat: 'a', maxTicks: 65, spells: { a: liveSpells, b: liveSpells },
    log: true, timing: false,
  });
}

function scene(id, name, spell, watch, replay, kind) {
  replay = makeVisualReplay(replay, { presetA: 1, presetB: 2 });
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash, id);
  const { events } = captureReplay(replay);
  const release = events.find(e => e.type === 'release' && e.spell === spell && e.actorSeat === 'a');
  assert.ok(release, id + ' 应有真实施放');
  const chant = events.find(e => e.type === 'chant' && e.castId === release.castId);
  const hit = events.find(e => e.type === 'hit' && e.castId === release.castId);
  const anchors = { chant, release };
  if (kind === 'hit') {
    assert.ok(hit && hit.targetSeat === 'b' && hit.damage > 0, id);
    anchors.hit = hit;
  } else if (kind === 'miss') {
    assert.ok(!hit && replay.hp.b === 100, id);
  } else if (kind === 'stone') {
    assert.ok(hit?.statusDelta.petrify.after > 0 && hit.damage === 0, id);
    const end = events.find(e => e.targetSeat === hit.targetSeat && e.statusDelta?.petrify?.before > 0 &&
      e.statusDelta.petrify.after === 0);
    assert.ok(end?.stepTick > hit.stepTick, id);
    Object.assign(anchors, { hit, end });
  } else if (kind === 'cleanse') {
    const affliction = events.find(e => e.type === 'hit' && e.targetSeat === 'a' && e.statusDelta?.silence?.after > 0);
    const cleanse = events.find(e => e.type === 'statusChanged' && e.castId === release.castId &&
      e.actorSeat === 'a' && e.targetSeat === 'a' && e.statusDelta?.silence?.after === 0);
    assert.ok(affliction?.stepTick < release.stepTick && cleanse.stepTick === release.stepTick, id);
    Object.assign(anchors, { affliction, cleanse });
  } else if (kind === 'clear') {
    const clear = events.find(e => e.type === 'entityEnd' && e.entityKind === 'projectile' &&
      e.endReason === 'cleared' && e.targetSeat === 'a');
    const spawn = events.find(e => e.type === 'entitySpawn' && e.entityId === clear?.entityId);
    assert.ok(spawn?.stepTick < clear?.stepTick && clear.stepTick === release.stepTick, id);
    assert.ok(!events.some(e => e.type === 'hit' && e.entityId === clear.entityId), id);
    Object.assign(anchors, { spawn, clear });
  }
  assert.ok(!events.some(e => e.type === 'entitySpawn' && e.spell === spell), id + ' 无该咒飞弹或区域实体');
  return { id, name, spell, watch, kind, replay, anchors, events: events.filter(e =>
    ['chant', 'release', 'hit', 'blocked', 'entitySpawn', 'entityEnd', 'outcome'].includes(e.type) ||
    ['end', 'cleanse'].some(key => anchors[key]?.eventId === e.eventId)) };
}

function makeScenes() {
  return [
    scene('cleaveright', '裂风向右', 'cleave', '约 3.1 秒蓄起风缘，3.4 秒风刃张开并命中右侧巫师。',
      makeShowcaseScenario('cleave', { leftSeat: 'a', maxTicks: 70 }).replay, 'hit'),
    scene('cleaveleft', '裂风向左', 'cleave', '约 3.4 秒从右侧杖尖向左挥开，留意风刃起点和扇形边缘。',
      makeShowcaseScenario('cleave', { leftSeat: 'b', maxTicks: 70 }).replay, 'hit'),
    scene('cleavemiss', '裂风空放', 'cleave', '约 3.4 秒朝身后空放。风刃会展开，站在另一侧的对手没有伤害和碎风。',
      cleaveMiss(), 'miss'),
    scene('petrify', '石缚与碎落', 'petrify', '约 3.7 秒命中，灰石从受术者脚下向上收拢，约 5.1 秒自行碎落。',
      makeShowcaseScenario('petrify', { maxTicks: 72 }).replay, 'stone'),
    scene('dispelstatus', '止咒解噤声', 'dispel', '左侧先被噤声，约 3.4 秒自行展开金色光幕，噤声从这一刻解除。',
      makeShowcaseScenario('dispel', { maxTicks: 68 }).replay, 'cleanse'),
    scene('dispelclear', '止咒清飞弹', 'dispel', '来袭炎弹接近左侧，约 4.3 秒被施法者自己的光幕清除。',
      makeShowcaseInteractionScenarios({ maxTicks: 70 }).dispelProjectile.replay, 'clear'),
  ];
}

module.exports = { liveSpells, makeScenes };
