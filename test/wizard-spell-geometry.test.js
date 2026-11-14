'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../games/wizard/engine/engine');
const Spellbook = require('../games/wizard/engine/spellbook');
const Presentation = require('../games/wizard/public/presentation');
const Motion = require('../games/wizard/public/motion');
const { makeInteractionScenarios, captureReplay } = require('./helpers/wizard-full-scenarios');

const at = sceneMs => ({ sceneMs, mediaMs: sceneMs, tailMs: 0, phase: 'paused' });
const spells = id => [1, 2, 3].flatMap(level => {
  const ids = Object.keys(Spellbook.book(2)).filter(key => Spellbook.book(2)[key].level === level);
  return ids.includes(id) ? [id, ids.find(key => key !== id)] : ids.slice(0, 2);
});
const selection = (preset = 1, guardian = 'deer') => ({
  actors: { a: { manifest: Motion.presets[preset] }, b: { manifest: Motion.presets[preset] } },
  guardians: { [guardian]: { manifest: Motion.guardians[guardian] } },
});

function battle(id, { leftSeat = 'a', aim, decide, guardian = 'deer', count = 100, pos } = {}) {
  const positions = pos || (leftSeat === 'a' ? { a: [4800, 1900], b: [13200, 4100] }
    : { a: [13200, 1900], b: [4800, 4100] });
  const state = Engine.initMatchState({ seed: 7, version: 2, leftSeat, maxTicks: count,
    spells: { a: spells(id), b: spells('shield') }, pos: positions, capturePresentation: true });
  const initial = Engine.takePresentationStep(state);
  const records = [];
  while (!state.over && state.tick < count) {
    Engine.step(state, (seat, view) => decide?.(seat, view, state.tick) || (seat === 'a' && state.tick === 0
      ? { cast: { spell: id, aim: aim || view.opponent.pos } } : {}));
    records.push(Engine.takePresentationStep(state));
  }
  const options = { spellbook: Engine.publicBook(state.book), appearances: { a: { guardian }, b: { guardian } } };
  const track = Presentation.createTrack(initial, options);
  records.forEach(record => track.append(record));
  return { track, initial, records, options };
}

function near(actual, expected, epsilon = 0.02) {
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < epsilon,
    `${actual} should meet ${expected}`);
}

function onLine(point, start, end) {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  const perpendicular = Math.abs(dx * (point[1] - start[1]) - dy * (point[0] - start[0])) / Math.hypot(dx, dy);
  assert.ok(perpendicular < 1e-6, `flight bends ${perpendicular}px at ${point}`);
}

test('痒笑共享眩晕保留实际技能身份与原施法时钟直到计时结束', () => {
  const { track } = battle('tickle');
  const hit = track.events().find(event => event.type === 'hit' && event.spell === 'tickle');
  assert.ok(hit);
  for (let age = 0; age < 300; age += 100) {
    const frame = track.sample(at(hit.sceneMs + age));
    const status = frame.fx.find(effect => effect.stage === 'status' && effect.stateKey === 'stun');
    assert.equal(status?.spell, 'tickle');
    assert.equal(status?.castId, hit.castId);
    assert.equal(status?.time, age);
    assert.equal(frame.actors.b.statusSpells.stun, 'tickle');
  }
  assert.ok(track.sample(at(hit.sceneMs + 300)).fx.some(effect => effect.stage === 'expire' && effect.spell === 'tickle'));
});

test('裂风只释放一次杖尖平面薄刃，命中反馈独立绑定目标', () => {
  for (const leftSeat of ['a', 'b']) {
    const { track } = battle('cleave', { leftSeat, pos: leftSeat === 'a'
      ? { a: [6600, 2600], b: [11400, 3400] } : { a: [11400, 2600], b: [6600, 3400] } });
    const release = track.events().find(event => event.type === 'release');
    const frame = track.sample(at(release.sceneMs), selection());
    const releaseFx = frame.fx.filter(effect => effect.eventId === release.eventId && effect.spell === 'cleave');
    assert.equal(releaseFx.length, 1);
    const cone = releaseFx[0];
    assert.equal(cone.type, 'cone');
    near(cone.polygon[0], cone.fromScreen);
    near(cone.originScreen, cone.fromScreen);
    assert.ok(cone.rangeGroundPolygon[0][1] > cone.originScreen[1] + 20);
    const impact = frame.fx.find(effect => effect.spell === 'cleave' && effect.stage === 'impact');
    assert.equal(impact.attachment, 'body');
    assert.equal(impact.targetSeat, 'b');
  }
});

test('五种斜向飞弹十二外观双座位全程共线并与人物接触连续，兼容资源回退', () => {
  for (const id of ['tickle', 'fireball', 'frost', 'impede', 'shatter']) {
    for (const leftSeat of ['a', 'b']) {
      const { track } = battle(id, { leftSeat });
      const spawn = track.events().find(event => event.type === 'entitySpawn' && event.entityKind === 'projectile');
      const hit = track.events().find(event => event.type === 'hit' && event.entityId === spawn.entityId);
      assert.ok(hit, id);
      for (const assets of [undefined, ...Array.from({ length: 12 }, (_, index) => selection(index + 1))]) {
        const startFrame = track.sample(at(spawn.sceneMs), assets);
        const start = startFrame.view.game.projectiles[0].screen;
        const caster = startFrame.actors.a;
        const tip = caster.motion?.sockets.wandTip || [caster.action.facing === 'left' ? -14 : 14, -26];
        near(start, [caster.screen[0] + tip[0], caster.screen[1] + tip[1]]);
        const frame = track.sample(at(hit.sceneMs), assets);
        const impact = frame.fx.find(effect => effect.eventId === hit.eventId && effect.stage === 'impact');
        const end = impact.contactScreen;
        for (let time = spawn.sceneMs; time < hit.sceneMs; time += 25) {
          const projectile = track.sample(at(time), assets).view.game.projectiles[0];
          onLine(projectile.screen, start, end);
          assert.deepEqual(track.sample(at(time), assets).view.game.projectiles[0], projectile);
        }
        near(track.sample(at(hit.sceneMs - 0.001), assets).view.game.projectiles[0].screen, end);
        const bounds = frame.actors.b.bodyBounds;
        assert.ok(end[0] >= bounds.left - 1e-6 && end[0] <= bounds.right + 1e-6
          && end[1] >= bounds.top - 1e-6 && end[1] <= bounds.bottom + 1e-6, `${id} contact outside body`);
      }
    }
  }
});

test('出生轨迹只取已发生记录，追加未来移动或命中不会改写既有出生帧', () => {
  const { initial, records, options } = battle('fireball', { decide: (seat, view, tick) => {
    if (seat === 'a' && tick === 0) return { cast: { spell: 'fireball', aim: view.opponent.pos } };
    if (seat === 'a' && tick >= 6) return { move: [0, 1] };
    return {};
  } });
  const track = Presentation.createTrack(initial, options);
  const assets = selection(2);
  for (const record of records.slice(0, 6)) track.append(record);
  const boundary = track.sample(at(600), assets);
  records.slice(6).forEach(record => track.append(record));
  assert.deepEqual(track.sample(at(600), assets), boundary);
});

test('飞弹落空延伸保持直线，反射光束仍保留独立方向和接触几何', () => {
  const { track } = battle('fireball', { aim: [4.8, 5.8] });
  const spawn = track.events().find(event => event.type === 'entitySpawn');
  const end = track.events().find(event => event.type === 'entityEnd' && event.entityId === spawn.entityId);
  assert.notEqual(end.endReason, 'hit');
  const assets = selection(3);
  const start = track.sample(at(spawn.sceneMs), assets).view.game.projectiles[0].screen;
  const finish = track.sample(at(end.sceneMs - 0.001), assets).view.game.projectiles[0].screen;
  for (let time = spawn.sceneMs; time < end.sceneMs; time += 25) {
    onLine(track.sample(at(time), assets).view.game.projectiles[0].screen, start, finish);
  }
  const reflected = battle('stun', { decide: (seat, view, tick) => tick === 0
    ? { cast: seat === 'a' ? { spell: 'stun', aim: view.opponent.pos } : { spell: 'shield' } } : {} }).track;
  const reflect = reflected.events().find(event => event.type === 'reflect');
  assert.ok(reflect);
  const beams = reflected.sample(at(reflect.sceneMs), assets).fx.filter(effect => effect.type === 'beam');
  assert.ok(beams.some(beam => beam.fromScreen[0] < beam.toScreen[0]));
  assert.ok(beams.some(beam => beam.fromScreen[0] > beam.toScreen[0]));
});

test('十二人物六兽成形护卫拦截与冲撞起点分离且在舞台内，跟随主人移动', () => {
  for (const leftSeat of ['a', 'b']) {
    for (const guardian of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
      const { track } = battle('guardian', { leftSeat, guardian, count: 85, decide: (seat, view, tick) => {
        if (seat === 'a' && tick === 0) return { cast: { spell: 'guardian' } };
        if (seat === 'a' && tick >= 15 && tick < 21) return { move: [0, -1] };
        return {};
      } });
      const summon = track.events().find(event => event.type === 'release' && event.spell === 'guardian');
      const charge = track.events().find(event => event.type === 'charge');
      assert.ok(charge);
      for (let preset = 1; preset <= 12; preset++) {
        const assets = selection(preset, guardian);
        for (const time of [summon.sceneMs + 100, summon.sceneMs + 500, 1850, charge.sceneMs - 0.001]) {
          const frame = track.sample(at(time), assets);
          const beast = frame.view.game.guardians.find(item => item.ownerSeat === 'a');
          const body = frame.actors.a.bodyBounds;
          assert.ok(beast.bodyBounds && body, 'actor and guardian need visible pixel bounds');
          assert.ok(beast.bodyBounds.right + 3 <= body.left || beast.bodyBounds.left - 3 >= body.right,
            `${preset}/${guardian}/${leftSeat} overlaps owner`);
          assert.ok(beast.bodyBounds.left >= 48 && beast.bodyBounds.right <= 592);
          assert.ok(beast.bodyBounds.top >= 92 && beast.bodyBounds.bottom <= 300);
        }
        const before = track.sample(at(charge.sceneMs - 0.001), assets).view.game.guardians.find(item => item.ownerSeat === 'a');
        const born = track.sample(at(charge.sceneMs), assets).view.game.guardians.find(item => item.state === 'charge');
        near(before.screen, born.screen);
        const stationary = track.sample(at(1500), assets), moved = track.sample(at(1800), assets);
        const one = stationary.view.game.guardians[0], two = moved.view.game.guardians[0];
        near([two.screen[0] - one.screen[0], two.screen[1] - one.screen[1]],
          [moved.actors.a.screen[0] - stationary.actors.a.screen[0], moved.actors.a.screen[1] - stationary.actors.a.screen[1]]);
      }
    }
  }
});

test('护壁止咒输出实际变换后的完整人物边界与目标身份', () => {
  for (const id of ['shield', 'dispel']) {
    const { track } = battle(id);
    const release = track.events().find(event => event.type === 'release' && event.spell === id);
    for (let preset = 1; preset <= 12; preset++) {
      const frame = track.sample(at(release.sceneMs), selection(preset));
      const actor = frame.actors.a;
      assert.ok(actor.bodyBounds, 'self effects need visible actor pixel bounds');
      assert.ok(actor.bodyBounds.bottom > actor.bodyBounds.top + 45);
      assert.ok(actor.bodyBounds.left < actor.screen[0] && actor.bodyBounds.right > actor.screen[0]);
      const effect = frame.fx.find(item => item.type === 'self' && item.spell === id);
      assert.deepEqual(effect.bodyBounds, actor.bodyBounds);
      assert.equal(effect.targetSeat, 'a');
    }
  }
});

test('守护兽每次真实拦截都与主人像素包络分离，高清与上传回退保留完整边界', () => {
  for (const leftSeat of ['a', 'b']) {
    const scenario = makeInteractionScenarios({ version: 2, leftSeat }).guardianExhaustion;
    const records = captureReplay(scenario.replay);
    const blocks = scenario.events.filter(event => event.type === 'blocked' && event.reason === 'guardian');
    for (const guardian of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
      const track = Presentation.createTrack(records.initial, { spellbook: Engine.publicBook(Spellbook.book(2)),
        appearances: { a: { guardian } } });
      records.steps.forEach(record => track.append(record));
      const fallback = { actors: { a: { mode: 'formal', frameWidth: 96, frameHeight: 96, rootAnchor: [48, 92] },
        b: { kind: 'single', frameWidth: 96, frameHeight: 128, rootAnchor: [48, 126] } } };
      for (const assets of [...Array.from({ length: 12 }, (_, index) => selection(index + 1, guardian)), fallback]) {
        for (const block of blocks) {
          const frame = track.sample(at((block.stepTick + 1) * 100), assets);
          const beast = frame.view.game.guardians.find(item => item.ownerSeat === 'a');
          assert.equal(beast.state, 'intercept');
          const body = frame.actors.a.bodyBounds;
          assert.ok(beast.bodyBounds.right + 3 <= body.left || beast.bodyBounds.left - 3 >= body.right,
            `${guardian}/${leftSeat}/${assets.actors.a.mode || 'motion'} intercept overlaps owner`);
        }
      }
    }
  }
});

test('爆燃命中同一落点只输出一个主爆炸，伤害接触保留小闪光身份', () => {
  const { track } = battle('blast');
  const hit = track.events().find(event => event.type === 'hit' && event.spell === 'blast');
  assert.ok(hit);
  const effects = track.sample(at(hit.sceneMs), selection()).fx.filter(effect => effect.spell === 'blast' && effect.stage === 'impact');
  assert.equal(effects.filter(effect => !effect.suppressMainEffect).length, 1);
  assert.equal(effects.find(effect => effect.contactKind === 'hit').suppressMainEffect, true);
});

test('飞弹对移动中的目标沿固定射线接触，实体朝向与屏幕切线一致', () => {
  for (const id of ['tickle', 'fireball', 'frost', 'impede', 'shatter']) {
    for (const leftSeat of ['a', 'b']) {
      const { track } = battle(id, { leftSeat, decide: (seat, view, tick) => {
        if (seat === 'a' && tick === 0) return { cast: { spell: id, aim: view.opponent.pos } };
        if (seat === 'b' && tick === 6) return { move: [1, 0] };
        return {};
      } });
      const assets = selection(2);
      const spawn = track.events().find(event => event.type === 'entitySpawn');
      const hit = track.events().find(event => event.type === 'hit' && event.entityId === spawn.entityId);
      assert.ok(hit, id + ' moving target should be hit');
      const start = track.sample(at(spawn.sceneMs), assets).view.game.projectiles[0].screen;
      const contact = track.sample(at(hit.sceneMs), assets).fx.find(effect => effect.eventId === hit.eventId && effect.stage === 'impact').contactScreen;
      const angle = Math.atan2(contact[1] - start[1], contact[0] - start[0]);
      for (let time = spawn.sceneMs; time < hit.sceneMs; time += 25) {
        const item = track.sample(at(time), assets).view.game.projectiles[0];
        onLine(item.screen, start, contact);
        assert.ok(Math.abs(item.flightAngle - angle) < 1e-9);
        assert.ok(Math.abs(Math.atan2(item.screenVelocity[1], item.screenVelocity[0]) - angle) < 1e-9);
      }
      near(track.sample(at(hit.sceneMs - .001), assets).view.game.projectiles[0].screen, contact);
    }
  }
});

test('倒悬人物的完整变换像素包络同时提供给护壁', () => {
  const initial = battle('shield').initial;
  initial.finalSnapshot.actors.a.status.hang = 20;
  initial.finalSnapshot.actors.a.shield = 10;
  const track = Presentation.createTrack(initial);
  for (let preset = 1; preset <= 12; preset++) {
    const frame = track.sample(at(0), selection(preset));
    const actor = frame.actors.a;
    const [dx, dy, width, height] = actor.motion.draw;
    const mirror = actor.motion.mirror ? -1 : 1;
    const xs = [dx * mirror, (dx + width) * mirror].map(value => value + actor.screen[0]);
    const ys = [-dy, -(dy + height)].map(value => value + actor.screen[1] + actor.visualTransform.offset[1]);
    near([actor.bodyBounds.left, actor.bodyBounds.top], [Math.min(...xs), Math.min(...ys)], 1e-9);
    near([actor.bodyBounds.right, actor.bodyBounds.bottom], [Math.max(...xs), Math.max(...ys)], 1e-9);
    assert.deepEqual(frame.fx.find(effect => effect.spell === 'shield').bodyBounds, actor.bodyBounds);
  }
});

test('七类飞弹实际越界消散共用最后射线末点且追加结束记录不改写既有帧', () => {
  for (const id of ['tickle', 'fireball', 'frost', 'impede', 'dance', 'shatter', 'guardian']) {
    for (const leftSeat of ['a', 'b']) {
      const { track, initial, records, options } = battle(id, { leftSeat, count: 110,
        aim: id === 'guardian' ? undefined : [4.8, 5.8], decide: id === 'guardian' ? (seat, view, tick) => {
          if (seat === 'a' && tick === 0) return { cast: { spell: 'guardian' } };
          if (seat === 'b' && tick >= 42) return { move: [-1, 0] };
          return {};
        } : undefined });
      const end = track.events().find(event => event.type === 'entityEnd' && event.entityKind === 'projectile'
        && !['hit', 'blocked'].includes(event.endReason));
      assert.ok(end, id + ' needs a real missed entity end');
      const assets = selection(1);
      const previous = track.sample(at(end.sceneMs - .001), assets).view.game.projectiles.find(item => item.id === end.entityId);
      assert.ok(previous);
      const ended = track.sample(at(end.sceneMs), assets);
      const effect = ended.fx.find(item => item.entityId === end.entityId && item.stage === 'end');
      assert.ok(effect, id + ' disappearance should be sampled');
      near(previous.screen, effect.contactScreen);
      if (id === 'guardian') {
        near(previous.screen, ended.view.game.guardians.find(item => item.entityId === end.entityId && item.state === 'end').screen);
      }
      const growing = Presentation.createTrack(initial, options);
      const prefix = records.slice(0, end.stepTick);
      prefix.forEach(record => growing.append(record));
      const past = growing.sample(at(end.sceneMs - 100), assets);
      records.slice(end.stepTick).forEach(record => growing.append(record));
      assert.deepEqual(growing.sample(at(end.sceneMs - 100), assets), past);
    }
  }
});

test('守护兽在双方正常边界及初始反侧坐标都选择舞台内独立位置', () => {
  for (const leftSeat of ['a', 'b']) {
    for (const x of [400, 8600, 9400, 17600, 17000, 1000]) {
      const initial = battle('guardian', { leftSeat }).initial;
      initial.finalSnapshot.actors.a.pos = [x, 3000];
      initial.finalSnapshot.actors.a.guardian = { expire: 30, charges: 2, castId: 1 };
      for (const guardian of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
        const track = Presentation.createTrack(initial, { appearances: { a: { guardian } } });
        for (let preset = 1; preset <= 12; preset++) for (const sceneMs of [0, 400, 1600]) {
          const frame = track.sample(at(sceneMs), selection(preset, guardian));
          const beast = frame.view.game.guardians[0];
          const body = frame.actors.a.bodyBounds;
          assert.ok(beast.bodyBounds.right + 3 <= body.left || beast.bodyBounds.left - 3 >= body.right,
            `${preset}/${guardian}/${leftSeat}/x=${x} guardian overlaps owner at boundary`);
          assert.ok(beast.bodyBounds.left >= 48 && beast.bodyBounds.right <= 592);
          assert.ok(beast.bodyBounds.top >= 92 && beast.bodyBounds.bottom <= 300);
        }
      }
    }
  }
});

test('爆燃按落点命中者的人物边界确定主火团尺寸', () => {
  const { track } = battle('blast');
  const landing = track.events().find(event => event.type === 'entityEnd' && event.spell === 'blast' && event.endReason === 'landed');
  assert.ok(landing);
  for (const [caster, target] of [[1, 12], [12, 1]]) {
    const assets = { actors: { a: { manifest: Motion.presets[caster] }, b: { manifest: Motion.presets[target] } } };
    const frame = track.sample(at(landing.sceneMs), assets);
    const main = frame.fx.find(effect => effect.eventId === landing.eventId && effect.stage === 'impact');
    assert.deepEqual(main.blastBodyBounds, frame.actors.b.bodyBounds);
    assert.notDeepEqual(main.blastBodyBounds, frame.actors.a.bodyBounds);
    near(main.at, landing.contact.map(value => value / 1000));
  }
});

test('贴近中线时飞弹从杖尖沿前向直线接触，不因长杖越过目标而倒飞', () => {
  for (const leftSeat of ['a', 'b']) for (const id of ['tickle', 'fireball', 'frost', 'impede', 'dance', 'shatter']) {
    const { track } = battle(id, { leftSeat, pos: leftSeat === 'a'
      ? { a: [8600, 3000], b: [9400, 3000] } : { a: [9400, 3000], b: [8600, 3000] } });
    const spawn = track.events().find(event => event.type === 'entitySpawn' && event.entityKind === 'projectile');
    const hit = track.events().find(event => event.type === 'hit' && event.entityId === spawn.entityId);
    assert.ok(hit);
    for (const preset of [1, 2, 12]) {
      const assets = selection(preset);
      const first = track.sample(at(spawn.sceneMs), assets).view.game.projectiles[0];
      const physicalDirection = first.vel[0];
      assert.ok(first.screenVelocity[0] * physicalDirection > 0, `${id}/${preset}/${leftSeat} screens forward`);
      const impact = track.sample(at(hit.sceneMs), assets).fx.find(effect => effect.eventId === hit.eventId && effect.stage === 'impact');
      assert.ok((impact.contactScreen[0] - first.screen[0]) * physicalDirection >= 0);
      for (let time = spawn.sceneMs; time < hit.sceneMs; time += 20) {
        const projectile = track.sample(at(time), assets).view.game.projectiles[0];
        onLine(projectile.screen, first.screen, impact.contactScreen);
      }
    }
  }
});
