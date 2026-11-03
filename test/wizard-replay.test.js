'use strict';
// 回放重算：用记录下来的「每步决定 + 引擎随机结果」在任意环境重放，结果必须与记录逐位一致。
// 这是动画回放与「回放不被篡改」的基础（规则 §十五、技术评估 §5.1）。
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../games/wizard/engine/engine');
const B = require('../games/wizard/engine/training_bots');

const SET_A = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
const SET_B = ['disarm', 'frost', 'dispel', 'dance', 'shatter', 'shadowblade'];

function record(seed = 11) {
  return E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, seed, {
    spells: { a: SET_A, b: SET_B }, log: true, timing: false,
  });
}

test('记录一场对局后重放：胜者、回合、血量、终局校验码完全一致', () => {
  const rec = record();
  assert.ok(rec.decisionLog && rec.decisionLog.length > 0);
  assert.ok(rec.rngLog && rec.rngLog.length > 0);
  const rp = E.replayFrom(rec);
  assert.equal(rp.endHash, rec.endHash);
  assert.equal(rp.winner, rec.winner);
  assert.equal(rp.ticks, rec.ticks);
  assert.deepEqual(rp.hp, rec.hp);
  assert.equal(rp.leftSeat, rec.leftSeat);
});

test('换一个种子记录的对局也能重放一致（左右座位不同）', () => {
  for (const seed of [3, 4, 5, 6]) {
    const rec = record(seed);
    const rp = E.replayFrom(rec);
    assert.equal(rp.endHash, rec.endHash, 'seed ' + seed);
    assert.equal(rp.leftSeat, rec.leftSeat, 'seed ' + seed);
  }
});

test('篡改任意一条决定，重算结果就会不同（校验码能发现）', () => {
  const rec = record();
  const bad = JSON.parse(JSON.stringify(rec));
  const entry = bad.decisionLog.find((e) => e[2] && e[2] !== 'bid');
  if (entry) entry[2] = [-entry[2][0], 0];
  const rp = E.replayFrom(bad);
  assert.notEqual(rp.endHash, rec.endHash);
});

test('回放数据缺失或版本未知时明确抛错，而不是静默算错', () => {
  const rec = record();
  assert.throws(() => E.replayFrom({ ...rec, version: 999 }), /版本/);
  assert.throws(() => E.replayFrom({ ...rec, decisionLog: null }), /decisionLog/);
  assert.throws(() => E.replayFrom({ ...rec, rngLog: null }), /rngLog/);
  assert.throws(() => E.replayFrom({ ...rec, spells: { a: SET_A } }), /本命咒/);
});
