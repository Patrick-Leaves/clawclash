'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const { liveSpells } = require('./scenes.cjs');

const liveSeed = 417031;
const liveOpponentSpells = ['fireball', 'frost', 'shield', 'dispel', 'blast', 'hellfire'];
const liveActions = [
  [12, 1], [30, 3], [54, 4], [78, 2], [108, 5], [144, 1], [178, 4], [222, 3],
  [263, 1], [319, 4], [388, 1], [452, 3], [522, 4], [601, 1], [724, 4], [805, 1],
];

// 与实机的长局训练巫师同规则。向场边攻击，持续产生有负载的特效并留足双方血量。
function makeLiveOpponent(spells) {
  let next = 0;
  return { onTurn(me, opponent, game) {
    if (me.casting || me.shield > 0) return {};
    const available = new Set(me.spells.filter(spell => spell.cooldown === 0).map(spell => spell.id));
    for (let offset = 0; offset < spells.length; offset++) {
      const i = (next + offset) % spells.length;
      const spell = spells[i];
      if (!available.has(spell)) continue;
      next = (i + 1) % spells.length;
      const type = game.spellbook[spell].type;
      const aim = type === 'area' ? [9, 0.4] : type === 'proj' ? [opponent.pos[0], 0.4] : undefined;
      return { cast: aim ? { spell, aim } : { spell } };
    }
    return {};
  } };
}

function verifyLiveWorkload() {
  const state = Engine.initMatchState({ seed: liveSeed, version: 2, leftSeat: 'a', maxTicks: 900,
    spells: { a: liveSpells, b: liveOpponentSpells }, capturePresentation: true });
  Engine.takePresentationStep(state);
  const actions = new Map(liveActions);
  const bot = makeLiveOpponent(liveOpponentSpells);
  const releases = [];
  const overlaps = [];
  let pending = null;
  while (!state.over) {
    if (actions.has(state.tick)) pending = liveSpells[actions.get(state.tick) - 1];
    Engine.step(state, (seat, { me, opponent, game }) => {
      if (seat === 'b') return bot.onTurn(me, opponent, game);
      if (!pending) return {};
      const spell = pending;
      pending = null;
      return { cast: { spell, aim: opponent.pos.slice() } };
    });
    const { events, finalSnapshot } = Engine.takePresentationStep(state);
    releases.push(...events.filter(event => event.actorSeat === 'a' && event.type === 'release'));
    const old = new Set([
      ...finalSnapshot.projectiles.filter(entity => entity.spell === 'frost').map(entity => entity.spell),
      ...finalSnapshot.zones.filter(entity => entity.spell === 'hellfire').map(entity => entity.spell),
    ]);
    for (const event of events) {
      if (event.actorSeat !== 'a') continue;
      const appears = event.spell === 'petrify' ? event.type === 'hit' && event.statusDelta?.petrify?.after > 0
        : ['cleave', 'dispel'].includes(event.spell) && event.type === 'release';
      if (appears && old.size) overlaps.push({ tick: state.tick, spell: event.spell, old: [...old] });
    }
  }
  assert.equal(state.tick, 900);
  assert.equal(state.over.reason, 'time');
  assert.deepEqual(releases.map(event => event.spell), liveActions.map(([, key]) => liveSpells[key - 1]));
  for (const spell of ['cleave', 'petrify', 'dispel']) assert.ok(overlaps.some(row => row.spell === spell), spell);
  return { ticks: state.tick, over: state.over, hp: { a: state.w.a.hp, b: state.w.b.hp },
    releases: releases.map(event => ({ tick: event.stepTick, spell: event.spell })), overlaps };
}

if (require.main === module) console.log(JSON.stringify(verifyLiveWorkload(), null, 2));
module.exports = { liveSpells, liveOpponentSpells, liveActions, liveSeed, makeLiveOpponent, verifyLiveWorkload };
