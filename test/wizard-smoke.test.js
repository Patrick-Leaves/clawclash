'use strict';
// 巫师对决烟雾测试（规则 §16.1）：3 名训练对手 × 左右座位各 1 局，固定种子，30 秒短局、每方 5 秒；
// 只拦用户自己的 error / runtime / illegal，输赢不拦。
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../games/wizard/engine/smoke');
const B = require('../games/wizard/engine/training_bots');

const SET = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
const FAST = { maxTicks: 60, perSideBudgetMs: 500 };

test('合法脚本跑完 6 局并通过；失败明细为空', () => {
  const r = S.runSmokeTests('module.exports = function (me, opp, game) { return { move: [0, 1] }; };', SET, FAST);
  assert.equal(r.passed, true);
  assert.deepEqual(r.failures, []);
  assert.equal(r.games.length, 6);
  assert.deepEqual(r.games.map((g) => g.opponent).sort(), B.TRAINING.map((t) => t.id).flatMap((id) => [id, id]).sort());
  assert.deepEqual([...new Set(r.games.map((g) => g.seat))].sort(), ['a', 'b']);
});

test('抛异常的脚本在 6 局里都被拦下，明细带对手、座位、种子、原因与时间', () => {
  const r = S.runSmokeTests('module.exports = function () { throw new Error("boom"); };', SET, FAST);
  assert.equal(r.passed, false);
  assert.equal(r.failures.length, 6);
  for (const f of r.failures) {
    assert.equal(f.reason, 'error');
    assert.ok(B.TRAINING.some((t) => t.id === f.opponent));
    assert.ok(f.seat === 'a' || f.seat === 'b');
    assert.ok(Number.isInteger(f.seed));
    assert.ok(f.time >= 0);
  }
});

test('返回非对象判 illegal；正常输棋不算失败', () => {
  const bad = S.runSmokeTests('module.exports = function () { return 7; };', SET, FAST);
  assert.equal(bad.passed, false);
  assert.ok(bad.failures.every((f) => f.reason === 'illegal'));
  const idle = S.runSmokeTests('module.exports = function () { return null; };', SET, FAST);
  assert.equal(idle.passed, true);
});

test('同代码重复跑，结果与失败明细一致（固定种子）', () => {
  const code = 'module.exports = function (me, opp, game) { return me.hp < 90 ? null : { move: [1, 0] }; };';
  const a = S.runSmokeTests(code, SET, FAST);
  const b = S.runSmokeTests(code, SET, FAST);
  assert.deepEqual(a.failures, b.failures);
  assert.deepEqual(a.games.map((g) => g.seed), b.games.map((g) => g.seed));
});

test('烟雾测试用的就是传进来的本命六咒', () => {
  const code = `module.exports = function (me) {
    const ids = me.spells.map((s) => s.id).sort().join(',');
    if (ids !== ${JSON.stringify([...SET].sort().join(','))}) throw new Error('spells mismatch: ' + ids);
    return null;
  };`;
  assert.equal(S.runSmokeTests(code, SET, FAST).passed, true);
  const other = ['disarm', 'frost', 'dispel', 'dance', 'hang', 'hellfire'];
  assert.equal(S.runSmokeTests(code, other, FAST).passed, false, '换了本命咒就应失败，证明用的是传入的咒语');
});

test('第 3 版烟雾测试用双方各三个等级咒，固定种子可复验', () => {
  const spells = ['stun', 'shield', 'blast'];
  const code = `module.exports = function (me, opponent) {
    if (me.spells.map((s) => s.id).join(',') !== 'stun,shield,blast') throw new Error('self');
    if (opponent.spells.map((s) => s.level).join(',') !== '1,2,3') throw new Error('opponent');
    return { move: [0, 1] };
  };`;
  const options = { ...FAST, version: 3 };
  const first = S.runSmokeTests(code, spells, options);
  assert.equal(first.passed, true);
  assert.equal(first.games.length, 6);
  assert.deepEqual(first, S.runSmokeTests(code, spells, options));
});
