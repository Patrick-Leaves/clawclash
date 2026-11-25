'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const { captureReplay, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');
const { liveSpells } = require('./scenes.cjs');

function makeSampleReplay() {
  const book = Book.book(2);
  const spells = { a: liveSpells.slice(), b: liveSpells.slice() };
  const appearances = { presetA: 1, presetB: 3, guardianA: 'wolf', guardianB: 'otter' };
  const opening = { a: { 30: 'stun', 66: 'frost', 102: 'hellfire' }, b: { 30: 'shield' } };

  function bot(seat) {
    let next = 0;
    return { onTurn(me, opponent, game) {
      if (game.clash) return { focus: 0 };
      if (game.tick < 6) return { move: [1, 0] };
      if (game.tick < 156) {
        const spell = opening[seat][game.tick];
        if (spell) return { cast: spell === 'shield' ? { spell } : { spell, aim: opponent.pos } };
        return {};
      }
      // 留足双方血量走完 900 步。首轮真实接触后，持续向场边释放。
      if (me.casting || me.shield) return {};
      for (let offset = 0; offset < spells[seat].length; offset += 1) {
        const i = (next + offset) % spells[seat].length;
        const spell = spells[seat][i];
        if (!me.spells.some(entry => entry.id === spell && !entry.cooldown)) continue;
        next = (i + 1) % spells[seat].length;
        const type = book[spell].type;
        const aim = type === 'area' ? [9, 0.4] : [me.pos[0], 0.4];
        return { cast: type === 'self' ? { spell } : { spell, aim } };
      }
      return {};
    } };
  }

  const replay = makeVisualReplay(Engine.playMatch({ a: bot('a'), b: bot('b') }, 5, {
    version: 2, leftSeat: 'b', maxTicks: 900, spells, log: true, timing: false,
  }), appearances);
  assert.equal(replay.ticks, 900);
  assert.equal(replay.reason, 'time');
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);

  const { events } = captureReplay(replay);
  const releases = [...new Set(events.filter(event => event.type === 'release').map(event => event.spell))].sort();
  assert.deepEqual(releases, [...liveSpells].sort());
  for (const [spell, contact] of [['stun', 'reflect'], ['stun', 'hit'], ['frost', 'hit'], ['hellfire', 'burn']]) {
    assert.ok(events.some(event => event.spell === spell && event.type === contact), `长回放须有真实事件 ${spell}/${contact}`);
    assert.ok(events.filter(event => event.spell === spell && event.type === 'release').length >= 2);
  }
  return { replay, selection: { metric: '三咒首轮真实接触，随后按冷却持续施放', spells, appearances }, releases };
}

module.exports = { makeSampleReplay };
