'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../games/wizard/public/presentation');
const E = require('../games/wizard/engine/engine');
const V = require('../games/wizard/public/visual');
const M = require('../games/wizard/public/motion').presets[1];
const D = require('../games/wizard/public/director');
const { makeShowcaseScenario, captureReplay } = require('./helpers/wizard-full-scenarios');

const clone = (value) => JSON.parse(JSON.stringify(value));
function actor(seat, x) {
  return { seat, side: x < 9000 ? 'left' : 'right', pos: [x, 3000], hp: 100, focus: 5,
    spells: ['fireball', 'stun'], cooldowns: {}, status: {}, casting: null, shield: 0, guardian: null };
}
function initial(leftSeat = 'a') {
  return { kind: 'initial', schemaVersion: 1, version: 2, leftSeat, completedSteps: 0,
    finalSnapshot: { actors: { a: actor('a', leftSeat === 'a' ? 3000 : 15000), b: actor('b', leftSeat === 'b' ? 3000 : 15000) }, projectiles: [], zones: [], clash: null, over: null } };
}
function append(track, before, events = [], moved = before) {
  const tick = track.endTick();
  const after = clone(before);
  track.append({ kind: 'step', stepTick: tick, completedSteps: tick + 1,
    phases: [{ phase: 'movement', ...clone(moved) }], events, finalSnapshot: after });
  return after;
}
const position = (sceneMs, mediaMs = sceneMs) => ({ planRevision: 1, sceneMs, mediaMs, tailMs: 0, phase: 'paused' });
const motionSelection = { actors: { a: { manifest: M }, b: { manifest: M } } };

function capturedTrack(decide, options = {}, count = 20) {
  const spells = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
  const state = E.initMatchState({ seed: 7, spells: { a: spells, b: spells }, capturePresentation: true, ...options });
  const track = P.createTrack(E.takePresentationStep(state), { spellbook: state.book });
  for (let i = 0; i < count && !state.over; i++) {
    E.step(state, (seat, view) => decide(seat, view, state.tick));
    track.append(E.takePresentationStep(state));
  }
  return track;
}

test('真实护壁样例依次显示来袭、接触、反射返程和命中并共享接触点', () => {
  const scenario = makeShowcaseScenario('shield');
  const capture = captureReplay(scenario.replay);
  const track = P.createTrack(capture.initial, { spellbook: E.publicBook(require('../games/wizard/engine/spellbook').book(2)) });
  capture.steps.forEach(step => track.append(step));
  const eventsBefore = JSON.stringify(track.events());
  const release = track.events().find(event => event.type === 'release' && event.spell === 'stun');
  const block = track.events().find(event => event.type === 'blocked');
  const reflect = track.events().find(event => event.type === 'reflect');
  const hit = track.events().find(event => event.type === 'hit');
  const timeline = D.createPlayback({ events: track.events(), endTick: track.endTick(), speed: 1 });
  const start = timeline.eventMediaMs(release.eventId);
  const sample = offset => track.sample(timeline.seekMedia(start + offset), motionSelection, timeline);
  const incoming = sample(60);
  assert.equal(incoming.fx.filter(effect => effect.type === 'beam').length, 1);
  assert.ok(incoming.fx.some(effect => effect.type === 'beam' && effect.eventId === release.eventId));
  assert.ok(!incoming.fx.some(effect => effect.eventId === block.eventId || effect.eventId === reflect.eventId || effect.eventId === hit.eventId));
  assert.notEqual(incoming.actors.b.action.state, 'stun');
  assert.equal(incoming.actors.b.status.stun, .4, '规则快照已经结算，表现延后不改规则值');
  const contact = sample(120);
  const shell = contact.fx.find(effect => effect.spell === 'shield' && effect.stage === 'blocked');
  assert.ok(shell);
  assert.ok(contact.captions.some(caption => caption.eventId === block.eventId));
  assert.ok(!contact.fx.some(effect => effect.type === 'beam'));
  const returning = sample(240);
  const beam = returning.fx.find(effect => effect.type === 'beam');
  assert.equal(beam.eventId, reflect.eventId);
  assert.deepEqual(beam.flightFromScreen, shell.contactScreen);
  assert.ok(!returning.fx.some(effect => effect.eventId === reflect.eventId && effect.stage === 'cast'));
  assert.ok(!returning.fx.some(effect => effect.eventId === hit.eventId));
  const impact = sample(300);
  assert.ok(!impact.fx.some(effect => effect.type === 'beam'));
  assert.ok(impact.fx.some(effect => effect.eventId === hit.eventId && effect.stage === 'impact'));
  assert.equal(impact.actors.b.action.state, 'stun');
  assert.ok(impact.captions.some(caption => caption.eventId === hit.eventId));
  assert.deepEqual(sample(240), returning, '直接跳转同一媒体位置重建同一画面');
  assert.equal(JSON.stringify(track.events()), eventsBefore);
});

test('护壁挡下字幕绑定防御者显示侧并保留攻击束线归属', () => {
  for (const leftSeat of ['a', 'b']) {
    const track = capturedTrack((seat, view, tick) => tick === 0
      ? { cast: seat === 'a' ? { spell: 'stun', aim: view.opponent.pos } : { spell: 'shield' } } : {}, { leftSeat }, 5);
    const frame = track.sample(position(400), motionSelection);
    const blocked = track.events().find(event => event.type === 'blocked');
    assert.equal(blocked.actorSeat, 'a');
    assert.equal(blocked.targetSeat, 'b');
    const caption = frame.captions.find(item => item.eventId === blocked.eventId);
    assert.ok(caption.text.startsWith('挡下'));
    assert.equal(caption.slot, leftSeat === 'b' ? 'left' : 'right');
    const release = track.events().find(event => event.type === 'release' && event.actorSeat === 'a');
    assert.equal(frame.fx.find(effect => effect.type === 'beam' && effect.eventId === release.eventId).side,
      leftSeat === 'a' ? 'left' : 'right');
  }
});

test('近身擦边束线沿真实屏幕方向前进并与爆发共享接触点', () => {
  for (const leftSeat of ['a', 'b']) {
    const track = capturedTrack((seat, view, tick) => seat === 'a' && tick === 0
      ? { cast: { spell: 'stun', aim: [18, 3] } } : {},
    { leftSeat, pos: leftSeat === 'a' ? { a: [8600, 3000], b: [9400, 3500] }
      : { a: [9400, 3000], b: [8600, 3500] } }, 5);
    const frame = track.sample(position(400), motionSelection);
    const beam = frame.fx.find(fx => fx.type === 'beam');
    const release = track.events().find(event => event.type === 'release');
    const direction = V.projectVector(release.segment[1].map((value, axis) => (value - release.segment[0][axis]) / 1000));
    const visible = beam.toScreen.map((value, axis) => value - beam.fromScreen[axis]);
    assert.ok(visible[0] * direction[0] + visible[1] * direction[1] > 0, '近身束线必须沿原方向前进');
    assert.ok(Math.abs(visible[0] * direction[1] - visible[1] * direction[0]) < 1e-8, '近身束线必须保持原方向');
    assert.deepEqual(beam.toScreen, frame.fx.find(fx => fx.type === 'burst').contactScreen);
  }
});

test('近身炎弹末段沿真实方向前进并收敛至同一爆发点', () => {
  const track = capturedTrack((seat, view, tick) => seat === 'a' && tick === 0
    ? { cast: { spell: 'fireball', aim: [18, 3] } } : {}, { leftSeat: 'a', pos: { a: [8600, 3000], b: [9400, 3000] } }, 7);
  const spawn = track.sample(position(400), motionSelection).view.game.projectiles[0];
  const hit = track.events().find(event => event.type === 'hit');
  const impact = track.sample(position(hit.sceneMs), motionSelection).fx.find(fx => fx.type === 'fireball-impact');
  assert.ok(impact.contactScreen[0] > spawn.screen[0], '近身炎弹不能从已伸出的杖尖倒退');
  const last = track.sample(position(hit.sceneMs - 0.001), motionSelection).view.game.projectiles[0];
  assert.ok(Math.hypot(...last.screen.map((value, axis) => value - impact.contactScreen[axis])) < 0.01);
});

test('试玩一步缓冲内已经展示的挂点在追加未来记录后保持稳定', () => {
  const spells = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
  const state = E.initMatchState({ seed: 7, leftSeat: 'a', spells: { a: spells, b: spells }, capturePresentation: true });
  const track = P.createTrack(E.takePresentationStep(state), { spellbook: state.book });
  function step() {
    E.step(state, (seat, view) => seat === 'a'
      ? { move: state.tick < 6 ? [0, 1] : [0, -1], cast: state.tick === 0 ? { spell: 'fireball', aim: view.opponent.pos } : undefined } : {});
    track.append(E.takePresentationStep(state));
  }
  for (let i = 0; i < 5; i++) step();
  const displayed = [400, 450].map(time => track.sample(position(time), motionSelection));
  for (let i = 0; i < 5; i++) step();
  assert.deepEqual([400, 450].map(time => track.sample(position(time), motionSelection)), displayed);
});

test('炎弹在实际释放边界出生并从当前动作杖尖离手', () => {
  const track = capturedTrack((seat, view, tick) => seat === 'a' && tick === 0
    ? { cast: { spell: 'fireball', aim: view.opponent.pos } } : {});
  for (const time of [300, 350, 399]) {
    const frame = track.sample(position(time), motionSelection);
    assert.ok(frame.actors.a.casting);
    assert.equal(frame.view.game.projectiles.length, 0);
  }
  const released = track.sample(position(400), motionSelection);
  const wand = released.actors.a.motion.sockets.wandTip;
  const expected = released.actors.a.screen.map((value, axis) => value + wand[axis]);
  assert.deepEqual(released.view.game.projectiles[0].screen, expected);
  assert.deepEqual(released.fx.find(fx => fx.type === 'fireball-cast').contactScreen, expected);
  const flying = track.sample(position(500), motionSelection).view.game.projectiles[0];
  const hit = track.events().find(event => event.type === 'hit');
  const beforeHit = track.sample(position(hit.sceneMs - 0.001), motionSelection).view.game.projectiles[0];
  const impact = track.sample(position(hit.sceneMs), motionSelection).fx.find(fx => fx.type === 'fireball-impact');
  const ray = impact.contactScreen.map((value, axis) => value - expected[axis]);
  const flight = flying.screen.map((value, axis) => value - expected[axis]);
  assert.ok(Math.abs(ray[0] * flight[1] - ray[1] * flight[0]) < 0.000001);
  assert.ok(Math.hypot(...beforeHit.screen.map((value, axis) => value - impact.contactScreen[axis])) < 0.01);
});

test('移动吟唱及起停片段使用实际路程且跨方向保持步态相位', () => {
  const track = P.createTrack(initial());
  const state = clone(initial().finalSnapshot);
  state.actors.a.pos = [3300, 3000];
  append(track, state);
  state.actors.a.pos = [3600, 3000];
  append(track, state);
  state.actors.a.pos = [3600, 3300];
  state.actors.a.casting = { spell: 'fireball', castId: 1, startTick: 2, releaseTick: 8, aim: [15000, 3000] };
  append(track, state, [{ eventId: 'chant-moving', type: 'chant', actorSeat: 'a', castId: 1, spell: 'fireball' }]);
  state.actors.a.pos = [3600, 3600];
  state.actors.a.casting = null;
  append(track, state);
  assert.equal(track.sample(position(25), motionSelection).actors.a.action.state, 'start');
  const casting = track.sample(position(325), motionSelection).actors.a;
  assert.equal(casting.action.state, 'cast.move');
  assert.ok(casting.action.clip.startsWith('cast.move.prepare.far.right.'));
  assert.equal(casting.action.castStage, 'cast.prepare');
  assert.ok(Math.abs(casting.action.gaitPhase - 0.975 / 0.9) < 1e-9);
  state.actors.a.casting = null;
  append(track, state);
  assert.equal(track.sample(position(425), motionSelection).actors.a.action.state, 'stop');
  assert.ok(track.sample(position(425), motionSelection).actors.a.motion);
  assert.equal(track.sample(position(450), motionSelection).actors.a.action.ageMs, 50);
});

test('左右身份与斜向移动释放保持出生、飞行高度和最终挂点连续', () => {
  for (const leftSeat of ['a', 'b']) {
    const track = capturedTrack((seat, view, tick) => seat === 'a' && tick === 0
      ? { move: [0, 1], cast: { spell: 'fireball', aim: view.opponent.pos } } : {},
    { leftSeat, pos: leftSeat === 'a' ? { a: [3000, 2000], b: [15000, 4500] } : { a: [15000, 2000], b: [3000, 4500] } }, 25);
    const spawned = track.sample(position(400), motionSelection);
    const actor = spawned.actors.a;
    assert.deepEqual(spawned.view.game.projectiles[0].screen, actor.screen.map((value, axis) => value + actor.motion.sockets.wandTip[axis]));
    const beforeFlight = track.sample(position(499.999), motionSelection).view.game.projectiles[0];
    const flight = track.sample(position(500), motionSelection).view.game.projectiles[0];
    assert.ok(Math.hypot(...beforeFlight.screen.map((value, axis) => value - flight.screen[axis])) < 0.01);
    const hit = track.events().find(event => event.type === 'hit');
    assert.ok(hit);
    const beforeHit = track.sample(position(hit.sceneMs - 0.001), motionSelection).view.game.projectiles[0];
    const impactFrame = track.sample(position(hit.sceneMs), motionSelection);
    const impact = impactFrame.fx.find(fx => fx.type === 'fireball-impact');
    assert.ok(Math.hypot(...beforeHit.screen.map((value, axis) => value - impact.contactScreen[axis])) < 0.01);
    assert.deepEqual(impactFrame, track.sample(position(hit.sceneMs), motionSelection));
  }
});

test('事件区间读取返回独立副本且使用开放左边界', () => {
  const track = P.createTrack(initial());
  append(track, initial().finalSnapshot, [{ eventId: 'one', type: 'chant', actorSeat: 'a' }]);
  append(track, initial().finalSnapshot, [{ eventId: 'two', type: 'release', actorSeat: 'a' }]);
  const events = track.eventsBetween(100, 200);
  assert.deepEqual(events.map(event => event.eventId), ['two']);
  events[0].eventId = 'changed';
  assert.equal(track.eventsBetween(100, 200)[0].eventId, 'two');
});

test('独立吟唱字幕不需要重建过去的人物位置', () => {
  const start = initial();
  const reads = [];
  const track = P.createTrack(start, {
    createSnapshotHistory(snapshot) {
      const rows = [snapshot];
      return {
        append(value) { rows.push(clone(value)); return rows.at(-1); },
        at(index) { reads.push(index); return rows[index]; },
      };
    },
  });
  append(track, start.finalSnapshot, [{ eventId: 'chant', type: 'chant', actorSeat: 'a', spell: 'fireball' }]);
  append(track, start.finalSnapshot);
  append(track, start.finalSnapshot);
  reads.length = 0;
  const frame = track.sample(position(300));
  assert.equal(frame.captions[0].eventId, 'chant');
  assert.deepEqual(frame.fx, []);
  assert.ok(!reads.includes(1), '字幕不需要读取事件发生时的快照');
});

test('world seats preserve identity when seat b occupies the physical left', () => {
  const start = initial('b');
  const track = P.createTrack(start);
  const frame = track.sample(position(0));
  assert.equal(frame.display.left, 'b');
  assert.equal(frame.display.right, 'a');
  assert.deepEqual(frame.actors.a.worldPos, [15000, 3000]);
  assert.deepEqual(start, initial('b'));
});

test('movement and projectile interpolation use the same scene position', () => {
  const start = initial();
  const track = P.createTrack(start);
  const after = clone(start.finalSnapshot);
  after.actors.a.pos = [3300, 4000];
  after.projectiles = [{ id: 1, owner: 'a', spell: 'fireball', pos: [5000, 3000], from: [4000, 3000], aim: [15000, 3000], born: 0, speed: 900, radius: 250, range: 12000, dist: 1000 }];
  append(track, after);
  const frame = track.sample(position(50));
  assert.deepEqual(frame.actors.a.worldPos, [3150, 3500]);
  assert.equal(frame.actors.a.screen[0], 143.2);
  assert.equal(frame.actors.a.screen[1], 185);
});

test('a paused position reconstructs hit text and contact flash without aging', () => {
  const start = initial();
  const track = P.createTrack(start);
  const state = clone(start.finalSnapshot);
  state.actors.b.hp = 90;
  append(track, state, [{ eventId: 'hit-1', type: 'hit', stepTick: 0, actorSeat: 'a', targetSeat: 'b', spell: 'fireball', damage: 10, contact: [15000, 3000], beforePos: [15000, 3000], afterPos: [15000, 3000], order: 1 }]);
  const at = position(100, 125);
  const timeline = { eventMediaMs: () => 100 };
  const one = track.sample(at, undefined, timeline);
  const two = track.sample(at, undefined, timeline);
  assert.deepEqual(one, two);
  assert.ok(one.fx.some((fx) => fx.type === 'text' && fx.text === '-10' && fx.time === 25));
  assert.equal(one.flash.right, 95);
  assert.ok(track.sample(position(100, 1400), undefined, timeline).fx.every((fx) => fx.type !== 'text'));
});

test('each accepted cast has its own preparation age', () => {
  const track = P.createTrack(initial());
  const state = clone(initial().finalSnapshot);
  state.actors.a.casting = { spell: 'fireball', castId: 1, startTick: 0, releaseTick: 3, aim: [15000, 3000] };
  append(track, state, [{ eventId: 'chant-1', type: 'chant', stepTick: 0, actorSeat: 'a', castId: 1, spell: 'fireball', startTick: 0, releaseTick: 3 }]);
  assert.equal(track.sample(position(100)).actors.a.action.ageMs, 0);
  state.actors.a.casting = null;
  append(track, state);
  state.actors.a.casting = { spell: 'fireball', castId: 2, startTick: 2, releaseTick: 5, aim: [15000, 3000] };
  append(track, state, [{ eventId: 'chant-2', type: 'chant', stepTick: 2, actorSeat: 'a', castId: 2, spell: 'fireball', startTick: 2, releaseTick: 5 }]);
  const second = track.sample(position(300));
  assert.equal(second.actors.a.action.ageMs, 0);
  assert.equal(second.actors.a.casting.progress, 0);
});

test('same-boundary knockbacks share one visible root and settle continuously', () => {
  const start = initial();
  const track = P.createTrack(start);
  const moved = clone(start.finalSnapshot);
  const after = clone(moved);
  after.actors.b.pos = [17000, 3000];
  append(track, after, [
    { eventId: 'h1', type: 'hit', stepTick: 0, actorSeat: 'a', targetSeat: 'b', spell: 'impede', damage: 4, contact: [15000, 3000], beforePos: [15000, 3000], afterPos: [16000, 3000], order: 1 },
    { eventId: 'h2', type: 'hit', stepTick: 0, actorSeat: 'a', targetSeat: 'b', spell: 'impede', damage: 4, contact: [16000, 3000], beforePos: [16000, 3000], afterPos: [17000, 3000], order: 2 },
  ], moved);
  const hit = track.sample(position(100));
  assert.deepEqual(hit.actors.b.worldPos, [15000, 3000]);
  const mid = track.sample(position(150));
  assert.deepEqual(mid.actors.b.worldPos, [16000, 3000]);
  const settled = track.sample(position(200));
  assert.deepEqual(settled.actors.b.worldPos, [17000, 3000]);
});

test('terminal tail advances defeat age while canonical scene time is fixed', () => {
  const track = P.createTrack(initial());
  const state = clone(initial().finalSnapshot);
  state.actors.b.hp = 0;
  state.over = { winner: 'a', reason: 'ko' };
  append(track, state, [{ eventId: 'over', type: 'outcome', stepTick: 0, over: state.over }]);
  const frame = track.sample({ ...position(100, 600), tailMs: 500, phase: 'ending' });
  assert.equal(frame.actors.b.action.state, 'defeated');
  assert.equal(frame.actors.b.action.ageMs, 500);
});

test('record appends reject skipped or duplicated state boundaries', () => {
  const track = P.createTrack(initial());
  assert.throws(() => track.append({ kind: 'step', stepTick: 2, completedSteps: 3 }), /连续|顺序/);
  append(track, initial().finalSnapshot);
  assert.throws(() => track.append({ kind: 'step', stepTick: 0, completedSteps: 1 }), /连续|顺序/);
});

test('a projectile ending at the next boundary converges to the shared visible contact', () => {
  const start = initial();
  start.finalSnapshot.projectiles = [{ id: 7, owner: 'a', spell: 'fireball', pos: [13000, 3000], from: [3000, 3000], aim: [18000, 3000] }];
  const track = P.createTrack(start);
  const moved = clone(start.finalSnapshot);
  moved.projectiles = [];
  const after = clone(moved);
  after.actors.b.pos = [17000, 3000];
  append(track, after, [
    { eventId: 'impact', type: 'hit', stepTick: 0, actorSeat: 'a', targetSeat: 'b', entityId: 7, spell: 'fireball', damage: 10, contact: [15000, 3000], beforePos: [15000, 3000], afterPos: [17000, 3000] },
    { eventId: 'end', type: 'entityEnd', entityKind: 'projectile', entityId: 7, stepTick: 0, contact: [15000, 3000], endReason: 'hit' },
  ], moved);
  assert.deepEqual(track.sample(position(50)).view.game.projectiles[0].pos, [14, 3]);
  const contact = track.sample(position(100)).fx.find(fx => fx.type === 'fireball-impact');
  assert.deepEqual(contact.at, [15, 3]);
  assert.deepEqual(track.sample(position(150)).fx.find(fx => fx.type === 'fireball-impact').at, [15, 3]);
});

test('consecutive knockback groups preserve autonomous motion and settle in the tail', () => {
  const start = initial();
  const track = P.createTrack(start);
  let moved = clone(start.finalSnapshot);
  moved.actors.b.pos = [15000, 4000];
  let after = clone(moved);
  after.actors.b.pos = [16000, 4000];
  append(track, after, [{ eventId: 1, type: 'hit', stepTick: 0, targetSeat: 'b', contact: [15000, 4000], beforePos: [15000, 4000], afterPos: [16000, 4000] }], moved);
  moved = clone(after);
  moved.actors.b.pos = [16000, 5000];
  after = clone(moved);
  after.actors.b.pos = [17000, 5000];
  after.over = { winner: 'a', reason: 'ko' };
  append(track, after, [{ eventId: 2, type: 'hit', stepTick: 1, targetSeat: 'b', contact: [16000, 5000], beforePos: [16000, 5000], afterPos: [17000, 5000] }], moved);
  assert.deepEqual(track.sample(position(150)).actors.b.worldPos, [15500, 4500]);
  assert.deepEqual(track.sample(position(200)).actors.b.worldPos, [16000, 5000]);
  assert.deepEqual(track.sample({ ...position(200, 250), tailMs: 50, phase: 'ending' }).actors.b.worldPos, [16500, 5000]);
});

test('reverse aiming follows projected direction and status counters become seconds', () => {
  const start = initial();
  start.finalSnapshot.actors.a.casting = { spell: 'stun', castId: 9, startTick: -1, releaseTick: 3, aim: [1000, 6000] };
  start.finalSnapshot.actors.a.status = { stun: 4, slowF: 500, slowT: 8 };
  start.finalSnapshot.actors.a.cooldowns = { stun: 12 };
  const frame = P.createTrack(start).sample(position(0));
  assert.equal(frame.actors.a.action.facing, 'left');
  assert.equal(frame.actors.a.status.stun, 0.4);
  assert.deepEqual(frame.actors.a.status.slow, { factor: 0.5, time: 0.8 });
  assert.equal(frame.actors.a.spells.find(sp => sp.id === 'stun').cooldown, 1.2);
});

test('effect reconstruction bounds particles and does not expose mutable event storage', () => {
  const track = P.createTrack(initial());
  append(track, initial().finalSnapshot, Array.from({ length: 30 }, (_, i) => ({ eventId: i, type: 'hit', stepTick: 0, targetSeat: 'b', spell: 'stun', damage: 1, contact: [15000, 3000] })));
  const events = track.events();
  events[0].damage = 999;
  const frame = track.sample(position(100));
  assert.equal(track.events()[0].damage, 1);
  assert.ok(frame.fx.reduce((count, fx) => count + (fx.particles || []).length, 0) <= 96);
  assert.equal(frame.fx.filter(fx => fx.type === 'text' && fx.text === '-1').length, 30);
});
