'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../games/wizard/engine/engine');
const S = require('../games/wizard/engine/spellbook');
const D = require('../games/wizard/public/director');

const SPELLS = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
const idle = () => ({});
function match(options = {}) {
  return E.initMatchState({ seed: 17, leftSeat: 'a', maxTicks: 180,
    spells: { a: SPELLS, b: SPELLS }, capturePresentation: true, ...options });
}
function run(st, until, decide = idle) {
  const records = [];
  while (st.tick <= until && !st.over) {
    E.step(st, (seat, view) => decide(seat, view, st.tick));
    records.push(E.takePresentationStep(st));
  }
  return records;
}
function events(records, type) {
  return records.flatMap((record) => record.events || []).filter((event) => event.type === type);
}

test('采集初始快照与逐步读取均为独立值副本，空队列返回null', () => {
  const st = match({ leftSeat: 'b' });
  const initial = E.takePresentationStep(st);
  assert.equal(initial.kind, 'initial');
  assert.deepEqual([initial.schemaVersion, initial.version, initial.leftSeat, initial.completedSteps], [1, 2, 'b', 0]);
  assert.deepEqual(initial.finalSnapshot.actors.a.pos, [15000, 3000]);
  assert.deepEqual(initial.finalSnapshot.actors.a.spells, SPELLS);
  initial.finalSnapshot.actors.a.pos[0] = 1;
  initial.finalSnapshot.actors.a.status.stun = 99;
  assert.equal(st.w.a.x, 15000);
  assert.equal(st.w.a.st.stun, 0);
  assert.equal(E.takePresentationStep(st), null);
  const [record] = run(st, 0, () => ({ move: [0, 1] }));
  assert.deepEqual([record.stepTick, record.completedSteps], [0, 1]);
  assert.deepEqual(record.phases.find((p) => p.phase === 'movement').actors.a.pos, [15000, 3300]);
  assert.equal(record.phases.at(-1).phase, 'final');
  record.finalSnapshot.actors.a.cooldowns.stun = 99;
  assert.equal(st.w.a.cd.stun, 0);
  const disabled = match({ capturePresentation: false });
  assert.equal(E.takePresentationStep(disabled), null);
});

test('采集开关在两版规则、双方座位及随机决定下逐步保持全部原状态相同', () => {
  for (const version of [1, 2]) for (const leftSeat of ['a', 'b', undefined]) {
    const spells = { a: ['tickle', 'frost', 'dance', 'dispel', 'hellfire', 'guardian'], b: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'] };
    const plain = match({ version, leftSeat, spells, log: true, capturePresentation: false, maxTicks: 240 });
    const captured = match({ version, leftSeat, spells, log: true, maxTicks: 240 });
    const decide = (seat, view) => {
      const chance = view.game.random();
      const ready = view.me.spells.find((spell) => spell.cooldown === 0);
      return { move: [chance - 0.5, view.game.random() - 0.5],
        cast: ready && chance < 0.7 ? { spell: ready.id, aim: view.opponent.pos } : undefined };
    };
    E.takePresentationStep(captured);
    while (!plain.over) {
      E.step(plain, decide);
      E.step(captured, decide);
      assert.deepEqual(JSON.parse(JSON.stringify(captured)), JSON.parse(JSON.stringify(plain)), `version=${version},leftSeat=${leftSeat},tick=${plain.tick}`);
      assert.equal(E.takePresentationStep(captured).completedSteps, plain.tick);
    }
  }
});

test('同一步保留自主移动、连续两次击退和命中前后的几何及顺序', () => {
  const st = match({ pos: { a: [8000, 3000], b: [12000, 3000] } });
  E.takePresentationStep(st);
  st.projectiles.push(...[1, 2].map((id) => ({ id, owner: 'a', spell: 'impede', spec: st.book.impede,
    sx: 8000, sy: 3000, ax: 17000, ay: 3000, x: 11000, y: 3000, dist: 3000,
    born: -1, speed: 6000, radius: 600, range: 18000 })));
  const [record] = run(st, 0, (seat) => seat === 'b' ? { move: [0, 1] } : {});
  const hits = events([record], 'hit');
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((e) => [e.beforePos, e.afterPos]), [
    [[12000, 3300], [14000, 3300]], [[14000, 3300], [16000, 3300]],
  ]);
  assert.deepEqual(hits[0].segment, [[11000, 3000], [17000, 3000]]);
  assert.deepEqual(hits[0].contact, [12000, 3300]);
  assert.deepEqual(events([record], 'move')[0].afterPos, [12000, 3300]);
  assert.deepEqual(record.phases.find((p) => p.phase === 'movement').actors.b.pos, [12000, 3300]);
  assert.deepEqual(record.finalSnapshot.actors.b.pos, [16000, 3300]);
  assert.equal(new Set(record.events.map((e) => e.eventId)).size, record.events.length);
  assert.deepEqual(record.events.map((e) => e.order), record.events.map((_, i) => i));
});

test('零伤害束线仍记录命中、状态、真实释放方向和施法编号', () => {
  const st = match();
  E.takePresentationStep(st);
  const records = run(st, 6, (seat, view, tick) => seat === 'a' && tick === 0
    ? { cast: { spell: 'petrify', aim: view.opponent.pos } } : {});
  const chant = events(records, 'chant')[0];
  const release = events(records, 'release')[0];
  const hit = events(records, 'hit')[0];
  assert.ok(Number.isInteger(chant.castId));
  assert.equal(release.castId, chant.castId);
  assert.equal(hit.castId, chant.castId);
  assert.equal(hit.damage, 0);
  assert.deepEqual(release.from, [3000, 3000]);
  assert.deepEqual(release.aim, [15000, 3000]);
  assert.deepEqual(release.segment, [[3000, 3000], [18000, 3000]]);
  assert.deepEqual(hit.statusDelta.petrify, { before: 0, after: 15 });
  assert.equal(events(records, 'statusChanged').some((e) => e.statusDelta.petrify?.after === 15), true);
  assert.equal(records[0].finalSnapshot.actors.a.casting.castId, chant.castId);
});

test('擦边束线的显示接触点保留真实束线方向', () => {
  for (const version of [1, 2]) {
    const st = match({ version, pos: { a: [8600, 3000], b: [9400, 3500] } });
    E.takePresentationStep(st);
    const records = run(st, 3, (seat, view, tick) => seat === 'a' && tick === 0
      ? { cast: { spell: 'stun', aim: [18, 3] } } : {});
    const hit = events(records, 'hit')[0];
    assert.deepEqual(hit.beforePos, [9400, 3500]);
    assert.deepEqual(hit.segment, [[8600, 3000], [18000, 3000]]);
    assert.deepEqual(hit.contact, [9400, 3000]);
  }
});

test('护壁反射记录反向束线，命中归属和目标保持真实座位', () => {
  const st = match();
  E.takePresentationStep(st);
  const records = run(st, 3, (seat, view, tick) => tick === 0
    ? { cast: seat === 'a' ? { spell: 'stun', aim: view.opponent.pos } : { spell: 'shield' } } : {});
  const reflected = events(records, 'reflect')[0];
  assert.deepEqual(reflected.segment, [[15000, 3000], [0, 3000]]);
  assert.deepEqual([reflected.actorSeat, reflected.targetSeat], ['b', 'a']);
  const hit = events(records, 'hit')[0];
  assert.deepEqual([hit.actorSeat, hit.targetSeat], ['b', 'a']);
  assert.deepEqual(hit.segment, reflected.segment);
  assert.equal(events(records, 'blocked')[0].endReason, 'shield');
});

test('飞弹生成、命中、清除、射程到头、越界各有独立结束记录', () => {
  const st = match();
  E.takePresentationStep(st);
  const records = run(st, 17, (seat, view, tick) => seat === 'a' && tick === 0
    ? { cast: { spell: 'fireball', aim: view.opponent.pos } } : {});
  const spawn = events(records, 'entitySpawn')[0];
  const end = events(records, 'entityEnd')[0];
  assert.equal(spawn.entityId, 1);
  assert.equal(end.entityId, spawn.entityId);
  assert.equal(end.castId, spawn.castId);
  assert.equal(end.endReason, 'hit');
  assert.deepEqual(records[3].finalSnapshot.projectiles[0].from, [3000, 3000]);
  for (const [endReason, extra] of [['range', { range: 1 }], ['outOfBounds', { x: 17900, sx: 17900, ax: 19000 }]]) {
    const state = match();
    E.takePresentationStep(state);
    state.projectiles.push({ id: 41, owner: 'a', spell: 'fireball', spec: state.book.fireball,
      sx: 3000, sy: 400, ax: 15000, ay: 400, x: 3000, y: 400, dist: 0, born: -1,
      speed: 900, radius: 250, range: 12000, ...extra });
    assert.equal(events(run(state, 0), 'entityEnd')[0].endReason, endReason);
  }
  const cleared = match({ spells: { a: SPELLS, b: ['stun', 'fireball', 'dispel', 'petrify', 'shatter', 'blast'] } });
  E.takePresentationStep(cleared);
  cleared.projectiles.push({ id: 51, owner: 'a', spell: 'fireball', spec: cleared.book.fireball,
    sx: 14000, sy: 3000, ax: 15000, ay: 3000, x: 14000, y: 3000, dist: 0,
    born: 0, speed: 0, radius: 250, range: 12000 });
  assert.equal(events(run(cleared, 3, (seat, view, tick) => seat === 'b' && tick === 0 ? { cast: { spell: 'dispel' } } : {}), 'entityEnd')[0].endReason, 'cleared');
});

test('区域编号独立于规则实体编号，并保留落地、蔓延、灼烧和到期', () => {
  const st = match({ spells: { a: ['stun', 'fireball', 'shield', 'petrify', 'hellfire', 'blast'], b: SPELLS } });
  E.takePresentationStep(st);
  const records = run(st, 110, (seat, view, tick) => seat === 'a' && [0, 18].includes(tick)
    ? { cast: { spell: tick === 0 ? 'hellfire' : 'blast', aim: view.opponent.pos } } : {});
  const spawns = events(records, 'entitySpawn');
  assert.deepEqual(spawns.map((e) => e.entityId), ['z1', 'z2']);
  assert.equal(st.nextId, 1);
  assert.ok(events(records, 'entityEnd').some((e) => e.endReason === 'landed'));
  assert.ok(events(records, 'entityEnd').some((e) => e.endReason === 'expired'));
  assert.ok(events(records, 'entityMove').some((e) => e.entityId === 'z1'));
  assert.ok(events(records, 'burn').every((e) => e.entityId === 'z1' && e.beforePos && e.afterPos));
});

test('角力记录两束世界几何、独立施法编号、出价和结束命中', () => {
  const st = match();
  E.takePresentationStep(st);
  const records = run(st, 18, (seat, view, tick) => view.game.clash ? { focus: seat === 'a' ? 1 : 0 }
    : tick === 0 ? { cast: { spell: 'stun', aim: view.opponent.pos } } : {});
  const clash = records[3].finalSnapshot.clash;
  assert.deepEqual(clash.beam.a.segment, [[3000, 3000], [18000, 3000]]);
  assert.deepEqual(clash.beam.b.segment, [[15000, 3000], [0, 3000]]);
  assert.notEqual(clash.beam.a.castId, clash.beam.b.castId);
  assert.equal(records[6].finalSnapshot.clash.round, 1);
  assert.deepEqual(records[6].finalSnapshot.clash.total, { a: 1, b: 0 });
  const hit = events(records, 'hit')[0];
  assert.equal(hit.castId, clash.beam.a.castId);
  assert.equal(events(records, 'clashEnd')[0].reason, 'win');
});

test('计时状态到期、守护兽冲撞和失败终局均能被采集', () => {
  const st = match({ maxTicks: 1 });
  E.takePresentationStep(st);
  st.w.a.shield = 1;
  st.w.a.st.stun = 1;
  const records = run(st, 0);
  const delta = events(records, 'statusChanged').find((e) => e.phase === 'timer').statusDelta;
  assert.deepEqual(delta.stun, { before: 1, after: 0 });
  assert.deepEqual(delta.shield, { before: 1, after: 0 });
  assert.deepEqual(events(records, 'outcome')[0].over, { winner: 'draw', reason: 'draw' });
  assert.equal(E.takePresentationStep(st), null);
  E.step(st, idle);
  assert.equal(E.takePresentationStep(st), null);
  const failed = match();
  E.takePresentationStep(failed);
  assert.equal(events(run(failed, 0, () => 'illegal'), 'outcome')[0].over.reason, 'bothFailed');
  const guardian = match({ spells: { a: ['stun', 'fireball', 'shield', 'petrify', 'guardian', 'blast'], b: SPELLS } });
  E.takePresentationStep(guardian);
  const charge = events(run(guardian, 43, (seat, view, tick) => seat === 'a' && tick === 0 ? { cast: { spell: 'guardian' } } : {}), 'entitySpawn')[0];
  assert.equal(charge.spell, 'guardian');
  assert.ok(charge.castId);
});

test('开启采集的决定日志可由现有回放入口复现终局校验', () => {
  for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) {
    const bots = { a: { onTurn: (me, opponent) => ({ cast: { spell: 'stun', aim: opponent.pos } }) }, b: { onTurn: idle } };
    const options = { spells: { a: SPELLS, b: SPELLS }, leftSeat, version, log: true, timing: false, maxTicks: 90 };
    const result = E.playMatch(bots, 7, options);
    const replay = E.replayFrom(result);
    assert.equal(replay.endHash, result.endHash);
    const decisions = new Map(result.decisionLog.map((row) => [row[0] + ':' + row[1], { move: row[2], cast: row[3] }]));
    const st = match({ ...options, rngLog: result.rngLog, replay: decisions });
    E.takePresentationStep(st);
    run(st, 90);
    assert.deepEqual(st.over, { winner: result.winner, reason: result.reason });
    assert.deepEqual({ a: st.w.a.hp, b: st.w.b.hp }, result.hp);
  }
});

test('同一步先受到击退的施法者保留其释放时的攻击原点', () => {
  const st = match({
    pos: { a: [8600, 3000], b: [9400, 3000] },
    spells: { a: SPELLS, b: ['cleave', 'fireball', 'shield', 'petrify', 'shatter', 'blast'] },
    book: S.derive(2, { stun: { knock: 2000 } }),
  });
  E.takePresentationStep(st);
  const records = run(st, 3, (seat, view, tick) => tick === 0
    ? { cast: { spell: seat === 'a' ? 'stun' : 'cleave', aim: view.opponent.pos } } : {});
  const releases = events(records, 'release');
  const hits = events(records, 'hit');
  assert.deepEqual(releases.find((e) => e.actorSeat === 'b').from, [9400, 3000]);
  assert.deepEqual(hits.find((e) => e.actorSeat === 'b').from, [9400, 3000]);
});

test('无吟唱护壁也带完整施法时间，流血保留最初攻击的施法编号', () => {
  const st = match({ pos: { a: [8000, 3000], b: [12000, 3000] },
    spells: { a: ['stun', 'fireball', 'shield', 'petrify', 'shadowblade', 'blast'], b: SPELLS } });
  E.takePresentationStep(st);
  const records = run(st, 20, (seat, view, tick) => seat === 'a' && [0, 12].includes(tick)
    ? { cast: tick === 0 ? { spell: 'shadowblade', aim: view.opponent.pos } : { spell: 'shield' } } : {});
  const shield = events(records, 'release').find((e) => e.spell === 'shield');
  assert.deepEqual([shield.startTick, shield.releaseTick], [12, 12]);
  const blade = events(records, 'hit').find((e) => e.spell === 'shadowblade');
  const bleed = events(records, 'bleed')[0];
  assert.equal(bleed.castId, blade.castId);
  assert.notEqual(bleed.castId, shield.castId);
});

test('真实采集的击倒终局接入播放器后具有300毫秒击倒顿帧', () => {
  const st = match({ pos: { a: [8000, 3000], b: [12000, 3000] } });
  E.takePresentationStep(st);
  st.w.b.hp = 1;
  st.projectiles.push({ id: 1, owner: 'a', spell: 'fireball', spec: st.book.fireball,
    sx: 11000, sy: 3000, ax: 12000, ay: 3000, x: 11000, y: 3000, dist: 0,
    born: -1, speed: 900, radius: 250, range: 12000 });
  const [record] = run(st, 0);
  const outcome = events([record], 'outcome')[0];
  const playback = D.createPlayback({ events: record.events, endTick: record.completedSteps });
  assert.equal(playback.eventMediaMs(outcome.eventId), 250);
  assert.equal(playback.endMediaMs() - playback.eventMediaMs(outcome.eventId) - 1200, 300);
  assert.deepEqual(outcome.over, { winner: 'a', reason: 'ko' });
});
