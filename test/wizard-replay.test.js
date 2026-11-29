'use strict';
// 回放重算：用记录下来的「每步决定 + 引擎随机结果」在任意环境重放，结果必须与记录逐位一致。
// 这是动画回放与「回放不被篡改」的基础（规则 §十五、技术评估 §5.1）。
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../games/wizard/engine/engine');
const { validateReplayRecord } = require('../games/wizard/engine/replay_validate');
const B = require('../games/wizard/engine/training_bots');

const SET_A = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
const SET_B = ['disarm', 'frost', 'dispel', 'dance', 'shatter', 'shadowblade'];

function record(seed = 11) {
  return E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, seed, {
    spells: { a: SET_A, b: SET_B }, log: true, timing: false,
  });
}

function recordWithCast(version, spell, aim) {
  const spellsA = SET_A.slice();
  if (spell === 'dispel') spellsA[2] = 'dispel';
  if (spell === 'guardian') spellsA[5] = 'guardian';
  let calls = 0;
  const caster = {
    onTurn() {
      calls++;
      if (calls !== 1) return null;
      return { cast: aim === undefined ? { spell } : { spell, aim } };
    },
  };
  return E.playMatch({ a: caster, b: { onTurn() { return null; } } }, 23, {
    version, spells: { a: spellsA, b: SET_B }, maxTicks: 18, log: true, timing: false,
  });
}

function replayOutcome(result) {
  return {
    winner: result.winner, reason: result.reason, ticks: result.ticks,
    hp: result.hp, damage: result.damage, hits: result.hits, stats: result.stats, endHash: result.endHash,
  };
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

test('第 3 版对局与回放都要求三个类别各一咒，旧版本仍要求六咒', () => {
  const spells = { a: ['fireball', 'shield', 'blast'], b: ['frost', 'dance', 'shadowblade'] };
  const rec = E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, 11, {
    version: 3, spells, log: true, timing: false,
  });
  assert.deepEqual(rec.spells, spells);
  assert.ok(rec.decisionLog.some((item) => item[3]?.[0] === 'fireball'));
  assert.deepEqual(replayOutcome(E.replayFrom(rec)), replayOutcome(rec));
  assert.throws(() => validateReplayRecord({ ...rec, version: 2 }), /本命咒/);
  for (const invalid of [SET_A, ['stun', 'fireball', 'blast'], ['fireball', 'fireball', 'blast'], ['unknown', 'shield', 'blast']]) {
    const badSpells = { ...spells, a: invalid };
    assert.throws(() => E.initMatchState({ version: 3, spells: badSpells }), /本命咒|未知咒语/);
    assert.throws(() => validateReplayRecord({ ...rec, spells: badSpells }), /本命咒|未知咒语/);
  }
  const legacy = record();
  assert.equal(legacy.version, 2);
  assert.deepEqual(replayOutcome(E.replayFrom(legacy)), replayOutcome(legacy));
  assert.throws(() => validateReplayRecord({ ...legacy, version: 3 }), /本命咒/);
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

test('回放校验拒绝重复或乱序的决定帧', () => {
  const rec = record();
  const duplicate = JSON.parse(JSON.stringify(rec));
  duplicate.decisionLog.splice(1, 0, duplicate.decisionLog[0].slice());
  assert.throws(() => validateReplayRecord(duplicate), /重复|有序|决定帧/);
  assert.throws(() => E.replayFrom(duplicate), /重复|有序|决定帧/);

  const outOfOrder = JSON.parse(JSON.stringify(rec));
  [outOfOrder.decisionLog[0], outOfOrder.decisionLog[1]] = [outOfOrder.decisionLog[1], outOfOrder.decisionLog[0]];
  assert.throws(() => E.replayFrom(outOfOrder), /有序|决定帧/);
});

test('回放校验拒绝超范围帧、非法 move 与过长日志', () => {
  const rec = record();
  const badFrame = JSON.parse(JSON.stringify(rec));
  badFrame.decisionLog[0][0] = badFrame.maxTicks;
  assert.throws(() => E.replayFrom(badFrame), /帧|范围|tick/);

  const badMove = JSON.parse(JSON.stringify(rec));
  badMove.decisionLog[0][2] = [1001, 0];
  assert.throws(() => E.replayFrom(badMove), /move|移动|范围/);

  const tooLong = JSON.parse(JSON.stringify(rec));
  tooLong.decisionLog = Array.from({ length: 2 * Math.ceil(tooLong.maxTicks / 3) + 1 }, (_, i) => [i * 3, 'a', null, null]);
  assert.throws(() => E.replayFrom(tooLong), /长度|过长|决定帧/);
});

test('回放校验拒绝未拥有的咒语与非法瞄准点', () => {
  const rec = record();
  const badSpell = JSON.parse(JSON.stringify(rec));
  const cast = badSpell.decisionLog.find((e) => Array.isArray(e[3]));
  assert.ok(cast, '测试记录应包含施法决定');
  cast[3][0] = 'hellfire';
  assert.throws(() => E.replayFrom(badSpell), /本命|拥有|咒语/);

  const badAim = JSON.parse(JSON.stringify(rec));
  const cast2 = badAim.decisionLog.find((e) => Array.isArray(e[3]) && Array.isArray(e[3][1]));
  assert.ok(cast2, '测试记录应包含带瞄准点的施法决定');
  cast2[3][1] = [18001, 0];
  assert.throws(() => E.replayFrom(badAim), /瞄准|范围|坐标/);
});

test('v1/v2 自我与召唤施法保留合法 aim 并可回放，旧无 aim 记录结果不变', () => {
  for (const version of [1, 2]) {
    for (const spell of ['shield', 'dispel', 'guardian']) {
      const aimed = recordWithCast(version, spell, [9, 3]);
      const entry = aimed.decisionLog.find((item) => Array.isArray(item[3]) && item[3][0] === spell);
      assert.ok(entry, `v${version} ${spell} 应写入真实决定日志`);
      assert.deepEqual(entry[3], [spell, [9000, 3000]], '引擎应将 aim 规范化后保留在决定日志');
      const decisionLogBeforeReplay = structuredClone(aimed.decisionLog);
      const rngLogBeforeReplay = aimed.rngLog.slice();
      const replayed = E.replayFrom(aimed);
      assert.deepEqual(replayOutcome(replayed), replayOutcome(aimed), `v${version} ${spell} 终局应一致`);
      assert.deepEqual(aimed.decisionLog, decisionLogBeforeReplay, '回放不得改写原决定日志');
      assert.deepEqual(aimed.rngLog, rngLogBeforeReplay, '回放不得改写原随机日志');

      const legacy = recordWithCast(version, spell);
      const legacyEntry = legacy.decisionLog.find((item) => Array.isArray(item[3]) && item[3][0] === spell);
      assert.ok(legacyEntry);
      assert.deepEqual(legacyEntry[3], [spell, null], '旧格式无 aim 记录仍应保持 null');
      assert.deepEqual(replayOutcome(E.replayFrom(legacy)), replayOutcome(legacy));
      assert.deepEqual(legacy.rngLog, aimed.rngLog, '忽略的 aim 不应改变引擎随机流');
      assert.deepEqual(replayOutcome(legacy), replayOutcome(aimed), '忽略的 aim 不应改变规则结算');
    }
  }
});

test('v1/v2 自我与召唤施法仅接受格式正确且舞台内的 aim', () => {
  const invalidAims = [
    ['short pair', [9000]],
    ['long pair', [9000, 3000, 1]],
    ['string coordinate', ['9000', 3000]],
    ['NaN coordinate', [Number.NaN, 3000]],
    ['infinite coordinate', [9000, Number.POSITIVE_INFINITY]],
    ['negative x', [-1, 3000]],
    ['x past stage', [18001, 3000]],
    ['y past stage', [9000, 6001]],
  ];
  for (const version of [1, 2]) {
    for (const spell of ['shield', 'dispel', 'guardian']) {
      const validRecord = recordWithCast(version, spell, [9, 3]);
      const validAimAtStageEdge = structuredClone(validRecord);
      const validEntry = validAimAtStageEdge.decisionLog.find((item) => Array.isArray(item[3]) && item[3][0] === spell);
      validEntry[3][1] = [18000, 6000];
      assert.equal(validateReplayRecord(validAimAtStageEdge), true, `v${version} ${spell} 应接受舞台边界 aim`);

      for (const [label, aim] of invalidAims) {
        const invalidRecord = structuredClone(validRecord);
        const invalidEntry = invalidRecord.decisionLog.find((item) => Array.isArray(item[3]) && item[3][0] === spell);
        invalidEntry[3][1] = aim;
        assert.throws(() => validateReplayRecord(invalidRecord), /瞄准/, `v${version} ${spell}: ${label}`);
        assert.throws(() => E.replayFrom(invalidRecord), /瞄准/, `v${version} ${spell}: replay ${label}`);
      }
    }
  }
});

test('回放校验拒绝超出 0..3 的角力出价', () => {
  const rec = record(1);
  const bid = rec.decisionLog.find((e) => e[2] === 'bid');
  assert.ok(bid, '测试记录应包含角力出价');
  const bad = JSON.parse(JSON.stringify(rec));
  const target = bad.decisionLog.find((e) => e[2] === 'bid');
  target[3] = 4;
  assert.throws(() => E.replayFrom(bad), /出价|bid|范围/);
});

test('视觉资源模式旁路不参与回放裁定', () => {
  const rec = record(12);
  const expected = E.replayFrom(rec);
  for (const assetMode of [
    { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' },
    { scene: 'horizontal', wizard: { left: 'hd', right: 'legacy' }, fireball: 'hd' },
    { scene: 'horizontal', wizard: { left: 'legacy', right: 'legacy' }, fireball: 'legacy' },
  ]) {
    const replayed = E.replayFrom({ ...rec, assetMode });
    assert.deepEqual(
      { endHash: replayed.endHash, winner: replayed.winner, ticks: replayed.ticks, hp: replayed.hp },
      { endHash: expected.endHash, winner: expected.winner, ticks: expected.ticks, hp: expected.hp },
      'assetMode 不得改变裁定结果',
    );
  }
});
