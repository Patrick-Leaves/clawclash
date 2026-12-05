'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { playMatch } = require('../games/wizard/engine/engine');
const { buildReplayPresentation, beginPractice, readPracticeInput, advancePractice } = require('../games/wizard/engine/server-presentation');

test('服务端为旧六咒和新三咒棋谱生成可核验的表现记录', () => {
  const noop = { onTurn: () => null };
  for (const [version, ids] of [[2, ['stun', 'fireball', 'shield', 'petrify', 'guardian', 'blast']], [3, ['fireball', 'shield', 'blast']]]) {
    const record = playMatch({ a: noop, b: noop }, 42, { version, spells: { a: ids, b: ids }, maxTicks: 12, log: true });
    const presentation = buildReplayPresentation(record);
    assert.equal(presentation.integrityOk, true);
    assert.equal(presentation.initial.finalSnapshot.actors.a.spells.length, ids.length);
    assert.equal(presentation.records.length, 12);
    assert.deepEqual(presentation.records.map(r => r.completedSteps), Array.from({ length: 12 }, (_, i) => i + 1));
    assert.equal(presentation.records.at(-1).events.at(-1).type, 'outcome');
    assert.deepEqual(Object.keys(presentation.spellbook.fireball), ['level', 'name', 'type']);
    assert.equal(Object.hasOwn(presentation, 'decisionLog'), false);
    assert.equal(buildReplayPresentation({ ...record, endHash: 'incorrect' }).integrityOk, false);
  }
});

test('服务端表现使用棋盘单位标记范围动画', () => {
  const { presentation } = beginPractice({
    training: 'apprentice', spells: ['cleave', 'dispel', 'blast'], seed: 42, version: 3,
  });
  assert.equal(presentation.spellbook.cleave.radius, 5);
  assert.equal(presentation.spellbook.dispel.radius, 1.5);
});

test('试玩只接受有界输入，移动和施法由服务器推进', () => {
  const ids = ['fireball', 'shield', 'blast'];
  const { state, presentation } = beginPractice({ training: 'apprentice', spells: ids, seed: 42, version: 3 });
  const before = presentation.initial.finalSnapshot.actors.a.pos[0];
  assert.equal(readPracticeInput({ count: 1000, dir: [1, 0] }), null);
  assert.equal(readPracticeInput({ count: 1, dir: [999, 0] }), null);
  const input = readPracticeInput({ count: 3, dir: [1, 0], cast: 'shield' });
  const result = advancePractice(state, input);
  assert.equal(result.records.length, 3);
  assert.ok(result.records[2].finalSnapshot.actors.a.pos[0] > before);
  assert.ok(result.records.flatMap(r => r.events).some(e => e.actorSeat === 'a' && e.spell === 'shield'));
  assert.equal(Object.hasOwn(presentation, 'seed'), false);
});
