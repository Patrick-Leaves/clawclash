'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../games/wizard/public/presentation');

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
