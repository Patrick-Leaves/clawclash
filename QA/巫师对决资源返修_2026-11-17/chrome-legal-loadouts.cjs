'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const { makeVisualReplay, captureReplay } = require('../../test/helpers/wizard-full-scenarios');

function pairs(values) {
  return values.flatMap((first, index) => values.slice(index + 1).map(second => [first, second]));
}

// Rank by the published whole-group retained structure estimate. Both seats may equip
// the same summon, but each real identity and each shared group contributes only once.
function worstSelection(index, style) {
  const guardians = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
  const presets = Array.from({ length: 12 }, (_, i) => i + 1);
  function group(type, id) {
    const key = type + '-' + id;
    return style === 'handpainted' && index.groups['handpainted-' + key] ? 'handpainted-' + key : 'pixel-' + key;
  }
  const score = groups => [...new Set(groups)].reduce((total, id) => total + index.groups[id].metadataBounds.retainedBytes, 0);
  let actors;
  for (const ids of pairs(presets)) {
    if (style === 'handpainted' && !ids.includes(1)) continue;
    const retained = score(ids.map(id => group('wizard', id)));
    if (!actors || retained > actors.retained) actors = { ids, retained };
  }
  const selected = [];
  for (const level of [1, 2, 3]) {
    const choices = pairs(Book.idsOfLevel(2, level));
    let best;
    for (const a of choices) for (const b of choices) {
      const spellGroups = [...a, ...b].map(id => group('spell', id));
      for (const guardianA of a.includes('guardian') ? guardians : ['deer']) {
        for (const guardianB of b.includes('guardian') ? guardians : ['wolf']) {
          const groups = spellGroups.slice();
          if (a.includes('guardian')) groups.push(group('guardian', guardianA));
          if (b.includes('guardian')) groups.push(group('guardian', guardianB));
          const retained = score(groups);
          if (!best || retained > best.retained) best = { a, b, guardianA, guardianB, retained };
        }
      }
    }
    selected.push(best);
  }
  return { metric: 'maximum sum of unique selected whole-group metadataBounds.retainedBytes (v1 index); mixed requires a handpainted actor',
    retained: actors.retained + selected.reduce((sum, row) => sum + row.retained, 0),
    spells: { a: selected.flatMap(x => x.a), b: selected.flatMap(x => x.b) },
    appearances: { presetA: actors.ids[0], presetB: actors.ids[1], guardianA: selected[2].guardianA, guardianB: selected[2].guardianB } };
}

function workload(index, style, legacy = false, opening = false) {
  const selection = legacy ? {
    metric: 'historical 2026-11-17 maximum full-atlas decoded RGBA, mixed 64px source',
    spells: { a: ['disarm', 'tickle', 'shield', 'petrify', 'blast', 'shadowblade'],
      b: ['fireball', 'cleave', 'dispel', 'dance', 'guardian', 'hellfire'] },
    appearances: { presetA: 2, presetB: 1, guardianA: 'wolf', guardianB: 'deer' },
  } : worstSelection(index, style);
  if (opening) {
    // Actors are expanded in seat order. The most expensive new construction
    // can differ from the pair with the largest sum of retained bytes.
    let largest = -1;
    const actor = id => index.groups[(style === 'handpainted' && id === 1 ? 'handpainted' : 'pixel') + '-wizard-' + id].metadataBounds;
    for (let a = 1; a <= 12; a++) for (let b = 1; b <= 12; b++) {
      if (style === 'handpainted' && a !== 1 && b !== 1) continue;
      const peak = a === b ? actor(a).constructionBytes :
        Math.max(actor(a).constructionBytes, actor(a).retainedBytes + actor(b).constructionBytes);
      if (peak <= largest) continue;
      largest = peak;
      Object.assign(selection.appearances, {presetA: a, presetB: b});
    }
    selection.metric = 'maximum build-time actor structure estimate across all 144 ordered pairs; same legal spell/guardian loadout as retained maximum';
    selection.actorOpeningEstimateBytes = largest;
    delete selection.retained;
  }
  function bot(ids) {
    let next = 0;
    return { onTurn(me, opponent, game) {
      if (game.clash) return { focus: 0 };
      if (me.casting || me.shield) return {};
      for (let offset = 0; offset < ids.length; offset++) {
        const at = (next + offset) % ids.length;
        const id = ids[at];
        if (!me.spells.some(s => s.id === id && !s.cooldown)) continue;
        next = (at + 1) % ids.length;
        const type = Book.book(2)[id].type;
        const cast = { spell: id };
        if (type !== 'summon' && type !== 'self') cast.aim = [me.pos[0], 0.4];
        return { cast };
      }
      return {};
    } };
  }
  const replay = makeVisualReplay(Engine.playMatch({ a: bot(selection.spells.a), b: bot(selection.spells.b) }, 5, {
    version: 2, leftSeat: 'b', maxTicks: 900, spells: selection.spells, log: true, timing: false,
  }), selection.appearances);
  assert.equal(replay.ticks, 900);
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
  const releases = [...new Set(captureReplay(replay).events.filter(e => e.type === 'release').map(e => e.spell))].sort();
  assert.deepEqual(releases, [...new Set([...selection.spells.a, ...selection.spells.b])].sort());
  return { replay, selection, releases };
}

module.exports = { workload };
