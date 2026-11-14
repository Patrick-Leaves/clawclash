'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../games/wizard/engine/engine');
const Spellbook = require('../games/wizard/engine/spellbook');
const { makeSpellScenario, makeInteractionScenarios, makeShowcaseScenario, makeShowcaseInteractionScenarios,
  makeVisualReplay, makeDenseScenario, captureReplay } = require('./helpers/wizard-full-scenarios');

const ids = ['stun', 'disarm', 'tickle', 'fireball', 'frost', 'cleave', 'shield', 'petrify', 'impede', 'silence', 'dispel', 'dance', 'shatter', 'blast', 'shadowblade', 'guardian', 'hang', 'hellfire'];

function event(scenario, type, spell = scenario.spell) {
  const found = scenario.events.find(item => item.type === type && item.spell === spell);
  assert.ok(found, spell + ' 必须真实产生 ' + type);
  return found;
}

for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) {
  test(`十八咒规则${version}座位${leftSeat}从默认出生点可确定性重播`, () => {
    for (const spell of ids) {
      const scenario = makeSpellScenario(spell, { version, leftSeat });
      const replay = Engine.replayFrom(scenario.replay);
      assert.equal(replay.endHash, scenario.replay.endHash, spell);
      assert.deepEqual(replay.hp, scenario.replay.hp, spell);
      assert.equal(scenario.replay.stats.invalidCasts, 0, spell);
      assert.equal(scenario.replay.failedSeat, null, spell);
      assert.equal(scenario.replay.ticks, 120, spell + ' 包含完整尾段');
      for (const seat of ['a', 'b']) for (const level of [1, 2, 3]) {
        assert.equal(scenario.replay.spells[seat].filter(id => Spellbook.book(version)[id].level === level).length, 2);
      }
      const release = event(scenario, 'release');
      assert.equal(release.actorSeat, 'a');
      assert.equal(release.stepTick, 30 + Spellbook.book(version)[spell].chant);
      assert.deepEqual(release.from, leftSeat === 'a' ? [8600, 3000] : [9400, 3000]);
      assert.equal(scenario.releaseTick, release.stepTick);
      assert.ok(scenario.contactTick >= scenario.releaseTick);
      assert.ok(scenario.endTick >= scenario.contactTick);
      assert.ok(scenario.checkpoints.some(point => point.stage === 'release' && point.tick === release.stepTick));
      if (!['shield', 'dispel', 'guardian', 'hellfire'].includes(spell)) {
        const hit = event(scenario, 'hit');
        assert.equal(hit.actorSeat, 'a');
        assert.equal(hit.targetSeat, 'b');
        assert.ok(hit.stepTick >= release.stepTick);
      }
    }
  });
}

test('光束反射按释放、格挡、反射、反伤顺序作用于真实双方', () => {
  const scenario = makeSpellScenario('shield');
  const selected = scenario.events.filter(e => ['blocked', 'reflect', 'hit'].includes(e.type));
  assert.deepEqual(selected.map(e => [e.type, e.actorSeat, e.targetSeat, e.spell]), [
    ['blocked', 'b', 'a', 'stun'], ['reflect', 'a', 'b', 'stun'], ['hit', 'a', 'b', 'stun'],
  ]);
  assert.deepEqual(scenario.replay.hp, { a: 100, b: 97 });
  const ended = scenario.events.find(e => e.type === 'statusChanged' && e.targetSeat === 'a' && e.statusDelta.shield?.after === 0);
  assert.equal(ended.stepTick, 39);
});

test('无影刃四跳流血在命中之后依次扣血并解除', () => {
  const scenario = makeSpellScenario('shadowblade');
  const hit = event(scenario, 'hit');
  const bleed = scenario.events.filter(e => e.type === 'bleed');
  assert.deepEqual(bleed.map(e => [e.stepTick, e.targetSeat, e.damage]), [[44, 'b', 4], [49, 'b', 4], [54, 'b', 4], [59, 'b', 4]]);
  assert.equal(hit.stepTick, 39);
  assert.deepEqual(scenario.replay.hp, { a: 100, b: 70 });
  assert.ok(scenario.events.some(e => e.stepTick === 59 && e.statusDelta?.bleed?.after === null));
});

test('魔焰逐跳、真实蔓延、到期清除与爆燃落空均有终止事件', () => {
  const fire = makeSpellScenario('hellfire');
  assert.deepEqual(fire.events.filter(e => e.type === 'burn' && e.targetSeat === 'b').map(e => e.stepTick), [47, 52, 57, 62, 67, 72, 77, 82]);
  assert.deepEqual(fire.events.filter(e => e.type === 'entityMove').map(e => e.stepTick), [52, 62, 72]);
  assert.equal(event(fire, 'entityEnd').endReason, 'expired');
  assert.equal(event(fire, 'entityEnd').stepTick, 82);
  const blast = makeSpellScenario('blast', { miss: true });
  assert.equal(blast.events.filter(e => e.type === 'hit').length, 0);
  assert.equal(event(blast, 'entityEnd').endReason, 'landed');
  assert.equal(event(blast, 'entityEnd').stepTick, 47);
  assert.deepEqual(blast.replay.hp, { a: 100, b: 100 });
});

for (const version of [1, 2]) test(`规则${version}守护兽拦截耗尽和到期冲撞分别真实结束`, () => {
  const scenarios = makeInteractionScenarios({ version });
  const exhaustion = scenarios.guardianExhaustion;
  const blocked = exhaustion.events.filter(e => e.type === 'blocked' && e.reason === 'guardian');
  assert.deepEqual(blocked.map(e => e.targetSeat), version === 1 ? ['a', 'a', 'a'] : ['a', 'a']);
  assert.equal(exhaustion.events.filter(e => e.type === 'charge').length, 0);
  assert.deepEqual(exhaustion.replay.hp, { a: 100, b: 100 });
  const charge = scenarios.guardianCharge;
  assert.equal(event(charge, 'charge').stepTick, version === 1 ? 99 : 72);
  assert.ok(event(charge, 'hit').stepTick > event(charge, 'charge').stepTick);
  assert.deepEqual(charge.replay.hp, { a: 100, b: 90 });
  for (const scenario of Object.values(scenarios)) assert.equal(Engine.replayFrom(scenario.replay).endHash, scenario.replay.endHash);
});

test('止咒分别解除既有噤声和清除靠近的真实飞弹', () => {
  const status = makeSpellScenario('dispel');
  assert.equal(event(status, 'hit', 'silence').stepTick, 24);
  assert.ok(status.events.some(e => e.stepTick === 33 && e.statusDelta?.silence?.before > 0 && e.statusDelta.silence.after === 0));
  const scenario = makeInteractionScenarios().dispelProjectile;
  const end = event(scenario, 'entityEnd', 'fireball');
  assert.equal(end.stepTick, 36);
  assert.equal(end.endReason, 'cleared');
  assert.equal(end.targetSeat, 'a');
  assert.equal(scenario.events.filter(e => e.type === 'hit').length, 0);
  assert.deepEqual(scenario.replay.hp, { a: 100, b: 100 });
});

test('墙边击退截断位移并追加伤害，角力胜负和平局保持各自结果', () => {
  const scenarios = makeInteractionScenarios();
  const wall = event(scenarios.wallKnockback, 'hit', 'impede');
  assert.deepEqual(wall.beforePos, [17600, 3000]);
  assert.deepEqual(wall.afterPos, [17600, 3000]);
  assert.equal(wall.damage, 12);
  const win = scenarios.clashWin;
  assert.equal(event(win, 'clash', 'stun').stepTick, 33);
  const end = event(win, 'clashEnd', 'stun');
  assert.equal(end.stepTick, 48);
  assert.equal(end.reason, 'win');
  assert.equal(end.actorSeat, 'a');
  assert.deepEqual(win.replay.hp, { a: 100, b: 92 });
  const tie = scenarios.clashTie.events.find(e => e.type === 'clashEnd');
  assert.equal(tie.reason, 'tie');
  assert.equal(tie.stepTick, 48);
  assert.deepEqual(scenarios.clashTie.replay.hp, { a: 100, b: 100 });
});

test('视觉快照切换十二身份和六兽时保留同一真实决定日志与回放结果', () => {
  const guardians = ['wolf', 'owl', 'fox', 'deer', 'hare', 'otter'];
  const base = makeSpellScenario('guardian').replay;
  const original = structuredClone(base);
  for (let preset = 1; preset <= 12; preset++) {
    const replay = makeVisualReplay(base, { presetA: preset, presetB: 13 - preset, guardianA: guardians[(preset - 1) % 6], guardianB: guardians[preset % 6] });
    assert.equal(replay.appearances.a.preset, preset);
    assert.equal(replay.appearances.b.preset, 13 - preset);
    assert.equal(replay.appearances.a.guardian, guardians[(preset - 1) % 6]);
    assert.equal(Engine.replayFrom(replay).endHash, base.endHash);
    assert.deepEqual(replay.decisionLog, base.decisionLog);
  }
  assert.deepEqual(base, original);
});

test('独立采集真实决定日志可保留逐步状态和顺序，缺失咒语及时报错', () => {
  const scenario = makeSpellScenario('cleave', { leftSeat: 'b' });
  const captured = captureReplay(scenario.replay);
  assert.deepEqual(captured.initial.finalSnapshot.actors.a.pos, [15000, 3000]);
  assert.deepEqual(captured.initial.finalSnapshot.actors.b.pos, [3000, 3000]);
  assert.deepEqual(captured.events, scenario.events);
  assert.deepEqual(captured.steps[32].finalSnapshot.actors.a.pos, [9400, 3000]);
  assert.throws(() => makeSpellScenario('unknown'), /未知咒语/);
});

for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) test(`密集长局规则${version}座位${leftSeat}持续施法直到九百步并完整重播`, () => {
  const scenario = makeDenseScenario({ version, leftSeat });
  const replay = scenario.replay;
  assert.equal(replay.ticks, 900);
  assert.equal(replay.failedSeat, null);
  assert.equal(replay.stats.invalidCasts, 0);
  assert.deepEqual(replay.hp, { a: 100, b: 100 });
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
  for (const seat of ['a', 'b']) {
    for (const spell of ['fireball', 'frost', 'shield', 'dispel', 'blast', 'hellfire']) {
      assert.ok(scenario.events.some(e => e.actorSeat === seat && e.type === 'release' && e.spell === spell), seat + spell);
    }
    assert.ok(scenario.events.some(e => e.actorSeat === seat && e.type === 'release' && e.stepTick > 850), seat + ' 尾段持续施法');
  }
  assert.ok(scenario.events.filter(e => e.type === 'release').length >= 100);
  assert.ok(scenario.events.filter(e => e.type === 'entityEnd').length >= 50);
  const captured = captureReplay(replay);
  assert.ok(captured.steps.some(step => step.finalSnapshot.projectiles.length >= 2 && step.finalSnapshot.zones.length >= 2));
  assert.ok(scenario.events.filter(e => e.type === 'entityMove').length >= 20);
});

for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) {
  test(`验收十八咒规则${version}座位${leftSeat}保持合法观赏间距与完整生效阶段`, () => {
    assert.equal(typeof makeShowcaseScenario, 'function', '提供独立的验收场景入口');
    for (const spell of ids) {
      const scenario = makeShowcaseScenario(spell, { version, leftSeat });
      const replay = Engine.replayFrom(scenario.replay);
      assert.equal(replay.endHash, scenario.replay.endHash, spell);
      assert.deepEqual(replay.hp, scenario.replay.hp, spell);
      assert.equal(scenario.replay.stats.invalidCasts, 0, spell);
      assert.equal(scenario.replay.failedSeat, null, spell);
      assert.equal(scenario.replay.ticks, 120, spell + ' 包含控制结束后的尾段');

      let approachUntil = 6;
      if (spell === 'cleave') approachUntil = 12;
      if (spell === 'shadowblade' && version === 1) approachUntil = 9;
      const leftX = 3000 + approachUntil * 300;
      const rightX = 18000 - leftX;
      const release = event(scenario, 'release');
      const captured = captureReplay(scenario.replay);
      const actors = captured.steps[release.stepTick].finalSnapshot.actors;
      assert.deepEqual(release.from, [leftSeat === 'a' ? leftX : rightX, 3000], spell);
      assert.equal(Math.abs(actors.a.pos[0] - actors.b.pos[0]), rightX - leftX, spell);
      assert.equal(actors.a.pos[1], actors.b.pos[1], spell);
      assert.equal(scenario.releaseTick, 30 + Spellbook.book(version)[spell].chant, spell);
      for (const stage of ['cast', 'release', 'contact', 'end']) {
        assert.ok(scenario.checkpoints.some(point => point.stage === stage), spell + stage);
      }
      assert.ok(scenario.endTick < scenario.replay.ticks, spell + ' 完成所有生效与结束反馈');

      if (!['shield', 'dispel', 'guardian', 'hellfire'].includes(spell)) {
        const hit = event(scenario, 'hit');
        assert.equal(hit.actorSeat, 'a', spell);
        assert.equal(hit.targetSeat, 'b', spell);
        assert.equal(scenario.contactTick, hit.stepTick, spell);
        if (Spellbook.book(version)[spell].type === 'proj') {
          assert.ok(hit.stepTick - release.stepTick >= 8, spell + ' 飞行至少展示0.8秒');
        }
      }
      if (spell === 'shield') {
        assert.equal(event(scenario, 'blocked', 'stun').reason, 'shield');
        assert.equal(event(scenario, 'reflect', 'stun').targetSeat, 'b');
      }
      if (spell === 'dispel') {
        assert.ok(scenario.events.some(item => item.stepTick === release.stepTick &&
          item.statusDelta?.silence?.before > 0 && item.statusDelta.silence.after === 0));
      }
      if (spell === 'guardian') {
        assert.equal(event(scenario, 'charge').stepTick, version === 1 ? 99 : 72);
        assert.equal(event(scenario, 'hit').stepTick - event(scenario, 'charge').stepTick, 10);
        assert.deepEqual(scenario.replay.hp, { a: 100, b: 90 });
      }
      if (spell === 'hellfire') {
        assert.ok(scenario.events.some(item => item.type === 'burn' && item.targetSeat === 'b'));
        assert.equal(event(scenario, 'entityEnd').endReason, 'expired');
      }
      for (const seat of ['a', 'b']) {
        assert.deepEqual(captured.steps.at(-1).finalSnapshot.actors[seat].status,
          { stun: 0, hang: 0, dance: 0, disarm: 0, silence: 0, petrify: 0, slowT: 0, slowF: 1000 },
          spell + ' 控制与减速已结束');
      }
    }
    assert.throws(() => makeShowcaseScenario('unknown'), /未知咒语/);
  });

  test(`验收交互规则${version}座位${leftSeat}真实清除拦截耗尽撞墙并完成角力`, () => {
    assert.equal(typeof makeShowcaseInteractionScenarios, 'function', '提供独立的验收交互入口');
    const scenarios = makeShowcaseInteractionScenarios({ version, leftSeat });
    assert.deepEqual(Object.keys(scenarios), ['shieldReflection', 'guardianExhaustion', 'guardianCharge',
      'dispelStatus', 'dispelProjectile', 'wallKnockback', 'clashWin', 'clashTie']);
    for (const scenario of Object.values(scenarios)) {
      assert.equal(Engine.replayFrom(scenario.replay).endHash, scenario.replay.endHash);
      assert.equal(scenario.replay.stats.invalidCasts, 0);
      assert.equal(scenario.replay.failedSeat, null);
      assert.ok(scenario.endTick < scenario.replay.ticks);
    }

    const projectile = scenarios.dispelProjectile;
    const cleared = event(projectile, 'entityEnd', 'fireball');
    assert.equal(cleared.endReason, 'cleared');
    assert.equal(cleared.stepTick, 42);
    assert.equal(cleared.targetSeat, 'a');
    assert.equal(Math.abs(cleared.contact[0] - event(projectile, 'release').from[0]), 1200);
    assert.equal(projectile.events.filter(item => item.type === 'hit').length, 0);
    assert.deepEqual(projectile.replay.hp, { a: 100, b: 100 });

    const exhaustion = scenarios.guardianExhaustion;
    const blocked = exhaustion.events.filter(item => item.type === 'blocked' && item.reason === 'guardian');
    assert.deepEqual(blocked.map(item => item.stepTick), version === 1 ? [45, 69, 93] : [45, 69]);
    assert.ok(blocked.every(item => item.targetSeat === 'a'));
    assert.equal(exhaustion.events.filter(item => item.type === 'charge').length, 0);
    assert.deepEqual(exhaustion.replay.hp, { a: 100, b: 100 });
    assert.ok(exhaustion.events.some(item => item.statusDelta?.guardian?.after === null));

    const charge = scenarios.guardianCharge;
    assert.equal(event(charge, 'hit').stepTick, version === 1 ? 109 : 82);
    assert.deepEqual(charge.replay.hp, { a: 100, b: 90 });
    assert.equal(event(scenarios.shieldReflection, 'reflect', 'stun').targetSeat, 'b');
    assert.ok(scenarios.dispelStatus.events.some(item => item.statusDelta?.silence?.before > 0 &&
      item.statusDelta.silence.after === 0 && item.spell === 'dispel'));

    const wall = event(scenarios.wallKnockback, 'hit');
    assert.equal(wall.stepTick, 51);
    assert.deepEqual(wall.beforePos, [leftSeat === 'a' ? 17600 : 400, 3000]);
    assert.deepEqual(wall.afterPos, wall.beforePos);
    assert.equal(wall.damage, version === 1 ? 10 : 12);
    const win = event(scenarios.clashWin, 'clashEnd');
    assert.equal(win.stepTick, 48);
    assert.equal(win.reason, 'win');
    assert.equal(win.actorSeat, 'a');
    const tie = scenarios.clashTie.events.find(item => item.type === 'clashEnd');
    assert.equal(tie.stepTick, 48);
    assert.equal(tie.reason, 'tie');
    assert.deepEqual(scenarios.clashTie.replay.hp, { a: 100, b: 100 });
  });
}
