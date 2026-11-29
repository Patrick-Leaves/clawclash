'use strict';
// 咒语参数必须与《巫师对决规则 v1.0》§六 表格逐项一致（帧 / 毫格）。
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../games/wizard/engine/spellbook');

// [代号, 级别, 类型, 吟唱帧, 冷却帧, 伤害]
const TABLE = [
  ['stun', 1, 'beam', 3, 20, 8], ['disarm', 1, 'beam', 3, 40, 5], ['tickle', 1, 'proj', 3, 15, 6],
  ['fireball', 1, 'proj', 3, 20, 10], ['frost', 1, 'proj', 3, 25, 6], ['cleave', 1, 'cone', 3, 20, 9],
  ['shield', 2, 'self', 0, 60, 0], ['petrify', 2, 'beam', 6, 60, 0], ['impede', 2, 'proj', 6, 50, 4],
  ['silence', 2, 'beam', 6, 70, 0], ['dispel', 2, 'self', 3, 60, 0], ['dance', 2, 'proj', 6, 60, 0],
  ['shatter', 3, 'proj', 12, 90, 26], ['blast', 3, 'area', 9, 90, 20], ['shadowblade', 3, 'beam', 9, 90, 12],
  ['guardian', 3, 'summon', 9, 140, 0], ['hang', 3, 'beam', 9, 100, 4], ['hellfire', 3, 'area', 12, 120, 0],
];

test('规则 v1.0 的 18 个咒语：级别、类型、吟唱、冷却、伤害逐项一致', () => {
  const book = S.book(1);
  assert.deepEqual(Object.keys(book).sort(), TABLE.map((r) => r[0]).sort());
  for (const [id, level, type, chant, cd, dmg] of TABLE) {
    const s = book[id];
    assert.equal(s.level, level, id + ' level');
    assert.equal(s.type, type, id + ' type');
    assert.equal(s.chant, chant, id + ' chant');
    assert.equal(s.cd, cd, id + ' cd');
    assert.equal(s.dmg || 0, dmg, id + ' dmg');
  }
});

test('每级恰好 6 个咒语；所有光束咒吟唱帧数是 3 的倍数', () => {
  const book = S.book(1);
  for (const lv of [1, 2, 3]) assert.equal(Object.values(book).filter((s) => s.level === lv).length, 6);
  for (const s of Object.values(book)) if (s.type === 'beam') assert.equal(s.chant % 3, 0, s.id);
});

test('飞弹与区域的关键参数（速度为每帧毫格）', () => {
  const b = S.book(1);
  // 速度：规则写「格/秒」，1 格/秒 = 100 毫格/帧（如 9 格/秒 = 900）
  assert.deepEqual([b.tickle.speed, b.tickle.radius, b.tickle.range, b.tickle.knock], [1000, 200, 18000, 1000]);
  assert.deepEqual([b.fireball.speed, b.fireball.radius, b.fireball.range], [900, 250, 12000]);
  assert.deepEqual([b.frost.speed, b.frost.slow.factor, b.frost.slow.ticks], [1100, 500, 20]);
  assert.deepEqual([b.impede.speed, b.impede.radius, b.impede.knock, b.impede.wallBonus, b.impede.slow.factor], [800, 600, 2000, 6, 300]);
  assert.deepEqual([b.dance.speed, b.dance.status.dance], [900, 20]);
  assert.deepEqual([b.shatter.speed, b.shatter.radius], [700, 350]);
  assert.deepEqual([b.blast.flight, b.blast.radius], [10, 1500]);
  assert.deepEqual([b.shadowblade.range, b.shadowblade.bleed.dmg, b.shadowblade.bleed.every, b.shadowblade.bleed.times], [7000, 3, 5, 4]);
  assert.deepEqual([b.guardian.duration, b.guardian.charges, b.guardian.charge.dmg, b.guardian.charge.speed, b.guardian.charge.radius, b.guardian.charge.knock], [60, 3, 10, 800, 500, 2000]);
  assert.deepEqual([b.hellfire.duration, b.hellfire.radius, b.hellfire.tickDmg, b.hellfire.every, b.hellfire.spreadEvery, b.hellfire.spreadDist], [40, 1500, 6, 5, 10, 500]);
  assert.deepEqual([b.cleave.radius, b.shield.duration, b.dispel.radius], [5000, 15, 1500]);
  assert.deepEqual([b.stun.status.stun, b.disarm.status.disarm, b.petrify.status.petrify, b.silence.status.silence, b.hang.status.hang], [5, 15, 20, 25, 20]);
});

test('derive：在某一版基础上覆盖部分参数得到试验参数表，原版不变（仅供离线调平衡）', () => {
  const t = S.derive(1, { stun: { dmg: 6, status: { stun: 4 } }, guardian: { charges: 2, charge: { dmg: 6 } } });
  assert.equal(t.stun.dmg, 6);
  assert.equal(t.stun.status.stun, 4);
  assert.equal(t.stun.cd, 20, '未覆盖的字段保留');
  assert.equal(t.guardian.charges, 2);
  assert.equal(t.guardian.charge.dmg, 6);
  assert.equal(t.guardian.charge.speed, 800);
  assert.equal(t.stun.id, 'stun');
  assert.equal(S.book(1).stun.dmg, 8, '原版不被修改');
  assert.equal(S.book(1).guardian.charge.dmg, 10);
  assert.throws(() => S.derive(1, { nope: { dmg: 1 } }));
});

// 第 2 版（2026-11-03）：按「原著感优先、禁止必胜/必败」重调的数值，平衡报告第 2 轮
// [代号, 级别, 类型, 吟唱帧, 冷却帧, 伤害]
const TABLE_V2 = [
  ['stun', 1, 'beam', 3, 30, 3], ['disarm', 1, 'beam', 3, 50, 6], ['tickle', 1, 'proj', 3, 12, 7],
  ['fireball', 1, 'proj', 3, 20, 10], ['frost', 1, 'proj', 3, 25, 10], ['cleave', 1, 'cone', 3, 20, 11],
  ['shield', 2, 'self', 0, 80, 0], ['petrify', 2, 'beam', 6, 60, 0], ['impede', 2, 'proj', 6, 50, 6],
  ['silence', 2, 'beam', 6, 70, 0], ['dispel', 2, 'self', 3, 80, 0], ['dance', 2, 'proj', 6, 60, 0],
  ['shatter', 3, 'proj', 12, 90, 30], ['blast', 3, 'area', 9, 90, 22], ['shadowblade', 3, 'beam', 9, 90, 14],
  ['guardian', 3, 'summon', 12, 300, 0], ['hang', 3, 'beam', 9, 100, 4], ['hellfire', 3, 'area', 12, 120, 0],
];

test('第 2 版（现行）的 18 个咒语：级别、类型、吟唱、冷却、伤害逐项一致', () => {
  const book = S.book(2);
  assert.equal(S.LATEST, 2);
  assert.deepEqual(Object.keys(book).sort(), TABLE_V2.map((r) => r[0]).sort());
  for (const [id, level, type, chant, cd, dmg] of TABLE_V2) {
    const s = book[id];
    assert.equal(s.level, level, id + ' level');
    assert.equal(s.type, type, id + ' type');
    assert.equal(s.chant, chant, id + ' chant');
    assert.equal(s.cd, cd, id + ' cd');
    assert.equal(s.dmg || 0, dmg, id + ' dmg');
  }
});

test('第 2 版保持原著手感的关键数值：昏雷咒短吟唱带眩晕、痒笑咒是连续小控、守护兽挡两次', () => {
  const b = S.book(2);
  assert.deepEqual([b.stun.chant, b.stun.status.stun, b.stun.cd > b.stun.chant], [3, 5, true]);
  assert.deepEqual([b.tickle.knock, b.tickle.status.stun, b.tickle.cd], [0, 4, 12]);
  assert.deepEqual([b.guardian.charges, b.guardian.duration, b.guardian.charge.dmg], [2, 30, 10]);
  assert.deepEqual([b.petrify.chant, b.petrify.status.petrify], [6, 15]);
  assert.deepEqual([b.shield.duration, b.hellfire.tickDmg], [10, 5]);
  assert.deepEqual([b.blast.flight, b.hang.status.hang], [8, 28]);
});

test('第 1 版保留可查：旧对局按旧参数重放', () => {
  assert.equal(S.book(1).stun.dmg, 8);
  assert.equal(S.book(1).guardian.charges, 3);
});

test('三咒版沿用第 2 版参数，每级均可从完整六咒池抽出一个', () => {
  assert.equal(S.THREE_SPELL_RULES_VERSION, 3);
  assert.deepEqual(S.book(3), S.book(2));
  const pools = [1, 2, 3].map((level) => S.idsOfLevel(3, level));
  for (let i = 0; i < 6; i++) {
    const counts = [];
    const drawn = S.drawThreeSpells((count) => {
      counts.push(count);
      return i;
    });
    assert.deepEqual(counts, [6, 6, 6]);
    assert.deepEqual(drawn, pools.map((pool) => pool[i]));
  }
});

test('每个咒语都有自创名；参数表按规则版本号取用，未知版本抛错', () => {
  const b = S.book(1);
  assert.equal(b.stun.name, '昏雷咒');
  assert.equal(b.hellfire.name, '魔焰');
  for (const s of Object.values(b)) assert.ok(s.name && s.name.length >= 2, s.id);
  assert.equal(S.LATEST, 2);
  assert.throws(() => S.book(999));
});
