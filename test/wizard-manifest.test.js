'use strict';
// 巫师对决 manifest 契约（register 之前先自检；登记后 test/registry-contract.test.js 还会再验一遍）。
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../games/wizard');

test('manifest 基本字段与头像前缀', () => {
  assert.equal(m.id, 'wizard');
  assert.equal(m.name, '巫师对决');
  assert.equal(m.noun, '巫师');
  assert.equal(m.keyParam, 'wizard_key');
  assert.equal(m.idField, 'wizardId');
  assert.equal(m.wrapKey, 'wizard');
  assert.equal(m.avatarPrefix, 'w');
  assert.equal(m.guidePath, '/games/wizard/agent-guide');
  assert.equal(m.scoredLimit, 10);
});

test('limits 与 tasks 一一对应（烟雾、正式挑战；试玩在阶段 3 再加）', () => {
  assert.deepEqual(Object.keys(m.tasks).sort(), Object.keys(m.limits).sort());
  assert.equal(m.limits.smoke, 90000);
  assert.equal(m.limits.challenge, 45000);
});

test('tasks.smoke 使用传入的本命咒与规则版本', () => {
  const code = `module.exports = function (me, opponent, game) {
    if (game.spellbook.stun.damage !== 3) throw new Error('wrong version: ' + game.spellbook.stun.damage);
    const ids = me.spells.map((s) => s.id).sort().join(',');
    if (ids !== 'blast,fireball,petrify,shatter,shield,stun') throw new Error('spells mismatch');
    return null;
  };`;
  const out = m.tasks.smoke({ code, spells: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'], version: 2 });
  assert.equal(out.passed, true, JSON.stringify(out.failures));
});

test('tasks.challenge 跑一局并按座位返回胜者与摘要', () => {
  const idle = 'module.exports = function () { return null; };';
  const out = m.tasks.challenge({
    chCode: idle, cdCode: idle, seed: 5, version: 2,
    chSpells: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'],
    cdSpells: ['disarm', 'frost', 'dispel', 'dance', 'shatter', 'shadowblade'],
  });
  assert.ok(['a', 'b', 'draw'].includes(out.winner));
  assert.ok(out.ticks > 0 && out.ticks <= 900);
  assert.deepEqual(Object.keys(out.hp).sort(), ['a', 'b']);
  assert.ok(out.endHash);
});
