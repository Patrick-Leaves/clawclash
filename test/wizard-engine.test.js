'use strict';
// 巫师对决引擎：把《规则 v1.0》§十七 的示例与关键机制逐帧钉死。
// 约定：E.step(state, decide) 推进一帧；decide(seat, view) 返回脚本原始返回值；
// view 为脚本视角（坐标已翻转成「自己在左半场」，单位格 / 秒）。
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../games/wizard/engine/engine');
const { makeBot } = require('../games/wizard/engine/sandbox');

const SET_A = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
const SET_B = ['disarm', 'frost', 'shield', 'petrify', 'shatter', 'blast'];

function mk(o = {}) {
  return E.initMatchState({ seed: 7, leftSeat: 'a', spells: { a: o.a || SET_A, b: o.b || SET_B }, pos: o.pos });
}
// 推进到 untilTick（含）为止
function run(st, plan, untilTick) {
  while (st.tick <= untilTick && !st.over) E.step(st, (seat, view) => plan(seat, view, st.tick) || {});
}
const idle = () => ({});

test('示例 1：一级光束靠反应躲不开', () => {
  const st = mk();
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'stun', aim: v.opponent.pos } };
    if (seat === 'b' && t >= 3) return { move: [0, 1] };
  }, 3);
  assert.equal(st.w.b.y, 3300);
  assert.equal(st.w.b.hp, 97);
  assert.equal(st.w.b.st.stun, 4);
});

test('逐咒统计：发起、放出、命中、被挡、被打断各自计数（平衡诊断用）', () => {
  const st = mk();
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'stun', aim: v.opponent.pos } };
    if (seat === 'b' && t === 90) return { cast: { spell: 'shield' } };
    if (seat === 'a' && t === 90) return { cast: { spell: 'stun', aim: v.opponent.pos } };
  }, 93);
  const s = st.stats.spell.stun;
  assert.deepEqual([s.cast, s.release, s.hit, s.blocked], [2, 2, 2, 1], '第二发被护壁挡下，反弹后命中施法者也计一次命中');
  assert.equal(st.stats.spell.shield.cast, 1);
});

test('示例 2：二级光束看到了就能躲', () => {
  const st = mk();
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'petrify', aim: v.opponent.pos } };
    if (seat === 'b' && t >= 3) return { move: [0, 1] };
  }, 6);
  assert.equal(st.w.b.y, 4200);
  assert.equal(st.w.b.hp, 100);
  assert.equal(st.w.b.st.petrify, 0);
  assert.equal(st.w.a.cd.petrify, 59);
});

test('示例 3：念绝招被飞弹打断，冷却减半', () => {
  const st = mk({ pos: { a: [8000, 3000], b: [12000, 3000] } });
  const plan = (seat, v, t) => {
    if (seat === 'b' && t === 30) return { cast: { spell: 'shatter', aim: v.opponent.pos } };
    if (seat === 'a' && t === 33) return { cast: { spell: 'fireball', aim: v.opponent.pos } };
  };
  run(st, plan, 39);
  assert.ok(st.w.b.chant, '第 39 帧仍在吟唱');
  run(st, plan, 40);
  assert.equal(st.w.b.hp, 90);
  assert.equal(st.w.b.chant, null);
  assert.equal(st.w.b.cd.shatter, 44);
});

test('示例 4：光束对撞与角力，出价累计多者胜', () => {
  const st = mk();
  run(st, idle, 59);
  st.w.a.focus = 5; st.w.b.focus = 5;
  const bids = { a: [1, 2, 0, 2, 0], b: [2, 2, 0, 0, 0] };
  const plan = (seat, v, t) => {
    if (v.game.clash) return { focus: bids[seat][v.game.clash.round - 1] };
    if (t === 60) return { cast: { spell: seat === 'a' ? 'stun' : 'disarm', aim: v.opponent.pos } };
  };
  run(st, plan, 63);
  assert.ok(st.clash, '第 63 帧进入角力');
  assert.equal(st.w.a.hp, 100);
  assert.equal(st.w.b.hp, 100);
  run(st, plan, 78);
  assert.equal(st.clash, null);
  assert.equal(st.w.b.hp, 92);
  assert.equal(st.w.b.st.stun, 4);
  assert.equal(st.w.a.focus, 0);
  assert.equal(st.w.b.focus, 1);
  assert.equal(st.w.a.x, 3000);
  assert.equal(st.stats.clashes, 1);
});

test('角力出价越界：夹到 min(3, 当前专注)，非数字记 0', () => {
  const st = mk();
  run(st, idle, 59);
  st.w.a.focus = 2; st.w.b.focus = 5;
  const plan = (seat, v, t) => {
    if (v.game.clash) return seat === 'a' ? { focus: 9 } : { focus: 'x' };
    if (t === 60) return { cast: { spell: seat === 'a' ? 'stun' : 'disarm', aim: v.opponent.pos } };
  };
  run(st, plan, 78);
  assert.equal(st.w.a.focus, 0, 'a 第 1 回合投 2（夹取），之后无专注可投');
  assert.equal(st.w.b.focus, 5, 'b 每回合记 0');
  assert.equal(st.w.b.hp, 92, 'a 累计 2 > 0，b 承受昏雷咒 3 + 5');
});

test('示例 5：护壁挡下一级光束并反弹', () => {
  const st = mk();
  run(st, idle, 89);
  run(st, (seat, v, t) => {
    if (t !== 90) return;
    if (seat === 'b') return { cast: { spell: 'shield' } };
    return { cast: { spell: 'stun', aim: v.opponent.pos } };
  }, 93);
  assert.equal(st.w.b.hp, 100);
  assert.equal(st.w.a.hp, 97);
  assert.equal(st.w.a.st.stun, 4);
});

test('示例 6：击退撞墙额外伤害并减速', () => {
  const st = mk({ a: ['stun', 'fireball', 'impede', 'petrify', 'shatter', 'blast'], pos: { a: [3000, 2000], b: [17000, 2000] } });
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { cast: { spell: 'impede', aim: v.opponent.pos } } : null), 30);
  assert.equal(st.w.b.hp, 88);
  assert.equal(st.w.b.x, 17600);
  assert.equal(st.w.b.st.slowF, 300);
  assert.ok(st.w.b.st.slowT > 0);
});

test('示例 7：时间到血量相同，依次比总伤害、命中次数', () => {
  const st = mk();
  Object.assign(st.w.a, { hp: 22, dmgDealt: 78, hits: 15 });
  Object.assign(st.w.b, { hp: 22, dmgDealt: 78, hits: 13 });
  assert.deepEqual(E.finalOutcome(st, false), { winner: 'a', reason: 'tiebreakHits' });
  st.w.b.hp = 30;
  assert.deepEqual(E.finalOutcome(st, false), { winner: 'b', reason: 'time' });
  Object.assign(st.w.a, { hp: -2, dmgDealt: 80 });
  Object.assign(st.w.b, { hp: 0, dmgDealt: 79 });
  assert.deepEqual(E.finalOutcome(st, true), { winner: 'a', reason: 'tiebreakDamage' }, '同帧双倒跳过血量比较');
  Object.assign(st.w.a, { dmgDealt: 79, hits: 13 });
  assert.deepEqual(E.finalOutcome(st, true), { winner: 'draw', reason: 'draw' });
});

test('脚本坐标翻转：右方巫师看到自己在左半场，瞄准点换算回真实坐标', () => {
  const st = mk();
  const vb = E.buildView(st, 'b');
  assert.deepEqual(vb.me.pos, [3, 3]);
  assert.deepEqual(vb.opponent.pos, [15, 3]);
  run(st, (seat, v, t) => (seat === 'b' && t === 0 ? { cast: { spell: 'disarm', aim: v.opponent.pos } } : null), 0);
  assert.deepEqual(st.w.b.chant.aim, [3000, 3000]);
});

test('石缚咒是原著的全身束缚：不能移动、不能念咒、不被询问，并打断吟唱', () => {
  const st = mk();
  const askedB = [];
  run(st, (seat, v, t) => {
    if (seat === 'b') askedB.push(t);
    if (seat === 'a' && t === 0) return { cast: { spell: 'petrify', aim: v.opponent.pos } };
    if (seat === 'b' && t === 3) return { cast: { spell: 'shatter', aim: v.opponent.pos } };
    if (seat === 'b' && t > 6) return { move: [0, 1] };
  }, 27);
  assert.equal(st.w.b.chant, null, '吟唱被打断');
  assert.equal(st.w.b.cd.shatter, 23, '第 6 帧打断，冷却减半为 45 帧，第 6–27 帧倒数 22 帧');
  for (const t of [9, 12, 15, 18]) assert.ok(!askedB.includes(t), `第 ${t} 帧不应询问被束缚的一方`);
  assert.ok(askedB.includes(21) && askedB.includes(24) && askedB.includes(27), '束缚结束后恢复询问');
  assert.equal(st.w.b.y, 5100, '第 20 帧末束缚解除，第 21–27 帧共走出 7 步');
});

test('边走边念：吟唱中移速 ×0.6', () => {
  const st = mk();
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { move: [0, 1], cast: { spell: 'shatter', aim: v.opponent.pos } } : null), 0);
  assert.equal(st.w.a.y, 3180);
});

test('不保持上一次的移动方向：没写 move 就站住', () => {
  const st = mk();
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { move: [0, 1] } : null), 5);
  assert.equal(st.w.a.y, 3900);
});

test('施法条件不满足只忽略并记 invalidCast，不判负', () => {
  const st = mk();
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { cast: { spell: 'hang', aim: v.opponent.pos } } : null), 0);
  assert.equal(st.w.a.chant, null);
  assert.equal(st.over, null);
  assert.ok(st.events.some((e) => e.type === 'invalidCast' && e.seat === 'a'));
});

test('同帧互相命中：已放出的咒语不会被同帧后续命中收回', () => {
  const st = mk({
    a: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'],
    b: ['cleave', 'frost', 'shield', 'petrify', 'shatter', 'blast'],
    pos: { a: [8600, 3000], b: [9400, 3000] },
  });
  const plan = (seat, v, t) => t === 0
    ? { cast: { spell: seat === 'a' ? 'stun' : 'cleave', aim: v.opponent.pos } }
    : {};
  run(st, plan, 3);
  assert.deepEqual([st.w.a.hp, st.w.b.hp], [89, 97]);
  assert.deepEqual([st.stats.spell.stun.hit, st.stats.spell.cleave.hit], [1, 1]);
  assert.equal(st.w.a.chant, null);
  assert.equal(st.w.b.chant, null);
  assert.equal(st.events.filter((e) => e.type === 'hit').length, 2);
});

test('高速飞弹按整段路径判定，不会从巫师身上穿过去', () => {
  const st = mk();
  run(st, (seat, v, t) => (seat === 'b' && t === 0 ? { cast: { spell: 'frost', aim: v.opponent.pos } } : null), 20);
  assert.equal(st.w.a.hp, 90);
  assert.equal(st.w.a.st.slowF, 500);
});

test('区域咒挡不住：护壁中的巫师仍被爆燃咒炸到', () => {
  const st = mk();
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'blast', aim: v.opponent.pos } };
    if (seat === 'b' && t === 9) return { cast: { spell: 'shield' } };
  }, 19);
  assert.equal(st.w.b.hp, 78);
});

test('魔焰会烧到施法者自己，自伤不计入造成的伤害', () => {
  const st = mk({ a: ['stun', 'fireball', 'shield', 'petrify', 'hellfire', 'blast'] });
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { cast: { spell: 'hellfire', aim: [3.5, 3] } } : null), 17);
  assert.equal(st.w.a.hp, 95);
  assert.equal(st.w.a.dmgDealt, 0);
});

test('守护兽替主人挡下光束', () => {
  const st = mk({ b: ['disarm', 'frost', 'shield', 'petrify', 'guardian', 'blast'] });
  run(st, (seat, v, t) => {
    if (seat === 'b' && t === 0) return { cast: { spell: 'guardian' } };
    if (seat === 'a' && t === 12) return { cast: { spell: 'stun', aim: v.opponent.pos } };
  }, 15);
  assert.equal(st.w.b.hp, 100);
  assert.equal(st.w.b.guardian.charges, 1);
});

test('止咒令可以在封咒中念，并解除封咒', () => {
  const st = mk({ a: ['stun', 'fireball', 'silence', 'petrify', 'shatter', 'blast'], b: ['disarm', 'frost', 'dispel', 'petrify', 'shatter', 'blast'] });
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'silence', aim: v.opponent.pos } };
    if (seat === 'b' && t === 9) return { cast: { spell: 'dispel' } };
  }, 12);
  assert.equal(st.w.b.st.silence, 0);
  assert.equal(st.w.b.cd.dispel, 79);
});

test('本命咒必须每级恰好 2 个且来自咒语库', () => {
  assert.throws(() => E.initMatchState({ seed: 1, spells: { a: ['stun', 'disarm', 'tickle', 'shield', 'petrify', 'shatter'], b: SET_B } }));
  assert.throws(() => E.initMatchState({ seed: 1, spells: { a: ['stun', 'nope', 'shield', 'petrify', 'shatter', 'blast'], b: SET_B } }));
});

test('引擎可使用试验参数表（离线调平衡）：命中伤害与脚本看到的参数都随之改变', () => {
  const S = require('../games/wizard/engine/spellbook');
  const book = S.derive(1, { stun: { dmg: 3 } });
  const st = E.initMatchState({ seed: 7, leftSeat: 'a', spells: { a: SET_A, b: SET_B }, book });
  assert.equal(E.buildView(st, 'a').game.spellbook.stun.damage, 3);
  run(st, (seat, v, t) => (seat === 'a' && t === 0 ? { cast: { spell: 'stun', aim: v.opponent.pos } } : null), 3);
  assert.equal(st.w.b.hp, 97);
  assert.equal(E.buildView(mk(), 'a').game.spellbook.stun.damage, 3, '正式版视图不受影响');
});

// ---- 整场对局 ----
const bot = (fn) => ({ onTurn: fn });
const idleBot = bot(() => ({}));

test('整场：返回非对象判 illegal，抛异常判 error', () => {
  const r1 = E.playMatch({ a: bot(() => 'oops'), b: idleBot }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.deepEqual([r1.winner, r1.reason], ['b', 'illegal']);
  const r2 = E.playMatch({ a: idleBot, b: bot(() => { throw new Error('boom'); }) }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.deepEqual([r2.winner, r2.reason], ['a', 'error']);
  const r3 = E.playMatch({ a: bot(() => 'x'), b: bot(() => 7) }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.deepEqual([r3.winner, r3.reason], ['draw', 'bothFailed']);
});

test('整场：单次挂钟超时与累计思考超时都判 runtime', () => {
  const timeoutBot = makeBot('module.exports = function () { for (;;) {} };').bot;
  const immediate = E.playMatch({ a: timeoutBot, b: idleBot }, 3, {
    spells: { a: SET_A, b: SET_B }, maxTicks: 3,
  });
  assert.deepEqual([immediate.winner, immediate.reason], ['b', 'runtime']);

  let clock = 0;
  const cumulative = E.playMatch({
    a: bot(() => { clock += 4000; return {}; }),
    b: idleBot,
  }, 3, {
    spells: { a: SET_A, b: SET_B }, maxTicks: 30,
    now: () => clock,
  });
  assert.deepEqual([cumulative.winner, cumulative.reason], ['b', 'runtime']);
});

test('脚本入参是独立快照：修改 me/opponent/game 不会污染引擎状态', () => {
  const st = mk();
  const v = E.buildView(st, 'a');
  v.me.pos[0] = 999;
  v.me.status.stun = 999;
  v.opponent.pos[0] = 999;
  v.opponent.spells[0].id = 'tampered';
  v.game.stage.myX[0] = 999;
  v.game.projectiles.push({ owner: 'me' });
  v.game.zones.push({ spell: 'tampered' });
  v.game.events.push({ type: 'tampered' });
  try { v.game.spellbook.stun.damage = 999; } catch { /* 冻结对象应拒绝修改 */ }
  const again = E.buildView(st, 'a');
  assert.deepEqual(again.me.pos, [3, 3]);
  assert.equal(again.me.status.stun, 0);
  assert.deepEqual(again.opponent.pos, [15, 3]);
  assert.notEqual(again.opponent.spells[0].id, 'tampered');
  assert.equal(again.game.stage.myX[0], 0.4);
  assert.deepEqual(again.game.projectiles, []);
  assert.deepEqual(again.game.zones, []);
  assert.deepEqual(again.game.events, []);
  assert.equal(again.game.spellbook.stun.damage, 3);
});

test('八种状态能力矩阵：询问、移动、念咒和持续效果符合规则表', () => {
  const cases = [
    ['stun', { stun: 5 }, 0, 3000, false],
    ['hang', { hang: 5 }, 0, 3000, false],
    ['dance', { dance: 5 }, 0, null, false],
    ['disarm', { disarm: 5 }, 1, 3300, false],
    ['silence', { silence: 5 }, 1, 3300, false],
    ['petrify', { petrify: 5 }, 0, 3000, false],
    ['slow', { slowT: 5, slowF: 500 }, 1, 3090, true],
    ['bleed', { bleed: { owner: 'b', dmg: 1, every: 5, left: 1, next: 5 } }, 1, 3180, true],
  ];
  for (const [name, state, expectedAsked, expectedY, mayCast] of cases) {
    const st = mk();
    if (name === 'bleed') st.w.a.bleed = state.bleed;
    else Object.assign(st.w.a.st, state);
    let asked = 0;
    E.step(st, (seat, v) => {
      if (seat !== 'a') return {};
      asked++;
      return { move: [0, 1], cast: { spell: 'fireball', aim: v.opponent.pos } };
    });
    assert.equal(asked, expectedAsked, name + ' 是否询问');
    if (name === 'dance') assert.ok(st.w.a.x !== 3000 || st.w.a.y !== 3000, '乱舞应随机移动');
    else assert.equal(st.w.a.y, expectedY, name + ' 移动结果');
    if (mayCast) assert.ok(st.w.a.chant, name + ' 应允许念咒');
    else assert.equal(st.w.a.chant, null, name + ' 不应开始念咒');
    if (name === 'disarm' || name === 'silence') assert.ok(st.events.some((e) => e.type === 'invalidCast'), name + ' 应记录非法施法');
  }
});

test('整场：move 不是两个有限数字判 illegal', () => {
  const r = E.playMatch({ a: bot(() => ({ move: [1, NaN] })), b: idleBot }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.deepEqual([r.winner, r.reason], ['b', 'illegal']);
});

test('整场：同种子同脚本结果完全一致（终局校验码相同）', () => {
  const rnd = () => bot((me, opp, game) => {
    const r = game.random();
    const ready = me.spells.find((s) => s.cooldown === 0 && s.id !== 'shield');
    return { move: [r - 0.5, game.random() - 0.5], cast: ready && r < 0.3 ? { spell: ready.id, aim: opp.pos } : undefined };
  });
  const r1 = E.playMatch({ a: rnd(), b: rnd() }, 42, { spells: { a: SET_A, b: SET_B } });
  const r2 = E.playMatch({ a: rnd(), b: rnd() }, 42, { spells: { a: SET_A, b: SET_B } });
  assert.equal(r1.endHash, r2.endHash);
  assert.equal(r1.winner, r2.winner);
  assert.ok(r1.ticks > 0 && r1.ticks <= 900);
});

test('整场：每座位独立随机流，一方多消耗随机数不改变另一方的序列', () => {
  const firstOfB = (consumeA) => {
    let got = null;
    const a = bot((me, opp, game) => { if (consumeA) for (let i = 0; i < 1000; i++) game.random(); return {}; });
    const b = bot((me, opp, game) => { if (got === null) got = game.random(); return {}; });
    E.playMatch({ a, b }, 99, { spells: { a: SET_A, b: SET_B }, maxTicks: 3 });
    return got;
  };
  assert.equal(firstOfB(false), firstOfB(true));
});

test('整场结果带上失败座位，方便烟雾测试只拦用户自己的失败', () => {
  const r = E.playMatch({ a: idleBot, b: bot(() => { throw new Error('boom'); }) }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.equal(r.failedSeat, 'b');
  const r2 = E.playMatch({ a: idleBot, b: idleBot }, 3, { spells: { a: SET_A, b: SET_B }, maxTicks: 30 });
  assert.equal(r2.failedSeat, null);
  const r3 = E.playMatch({ a: bot(() => 'x'), b: bot(() => 'y') }, 3, { spells: { a: SET_A, b: SET_B } });
  assert.equal(r3.failedSeat, 'both');
});

test('放出事件带上瞄准点（供回放绘制光束方向）；自身类咒语没有瞄准点', () => {
  const st = mk();
  run(st, (seat, v, t) => {
    if (seat === 'a' && t === 0) return { cast: { spell: 'fireball', aim: [15, 3] } };
    if (seat === 'b' && t === 0) return { cast: { spell: 'shield' } };
  }, 3);
  const rel = st.events.filter((e) => e.type === 'release');
  const fb = rel.find((e) => e.seat === 'a' && e.spell === 'fireball');
  assert.deepEqual(fb.aim, [15000, 3000]);
  const sh = rel.find((e) => e.seat === 'b' && e.spell === 'shield');
  assert.equal(sh.aim, undefined);
});

test('旧规则版本回放使用当时参数表，而不是当前版本', () => {
  const first = (version) => E.playMatch({
    a: bot((me, v) => me.spells[0].cooldown === 0 ? { cast: { spell: 'stun', aim: v.pos } } : {}),
    b: idleBot,
  }, 7, { spells: { a: SET_A, b: SET_B }, leftSeat: 'a', maxTicks: 6, version, log: true, timing: false });
  const v1 = first(1);
  const v2 = first(2);
  assert.equal(v1.hp.b, 92);
  assert.equal(v2.hp.b, 97);
  const replayed = E.replayFrom(v1);
  assert.equal(replayed.version, 1);
  assert.equal(replayed.hp.b, 92);
  assert.equal(replayed.endHash, v1.endHash);
});
