'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const { book } = require('../../games/wizard/engine/spellbook');

const rulesVersion = 2;
const maxTicks = 900;
const liveSeed = 417031;
const liveSpells = Object.freeze(['tickle', 'disarm', 'dance', 'dispel', 'guardian', 'shatter']);
const liveOpponentSpells = Object.freeze(['frost', 'cleave', 'impede', 'shield', 'guardian', 'hellfire']);
const liveAppearances = Object.freeze({
  a: Object.freeze({ kind: 'preset', preset: 8, guardian: 'wolf' }),
  b: Object.freeze({ kind: 'preset', preset: 11, guardian: 'owl' }),
});
const liveActions = Object.freeze([
  [2, 5], [18, 1], [24, 3], [32, 2], [66, 4], [84, 6], [123, 3], [154, 1],
  [188, 4], [216, 3], [244, 1], [274, 4], [320, 5], [352, 3], [379, 1],
  [415, 4], [447, 3], [498, 2], [541, 3], [581, 4], [627, 3], [663, 1],
  [708, 4], [741, 3], [805, 4], [831, 3], [890, 4],
].map(pair => Object.freeze(pair)));

// Browser training and the offline verification both call this exact factory.
// Keep every dependency inside the function so it can be installed through the QA browser harness.
function makeLiveOpponent(spells) {
  const opening = { 0: 'hellfire', 13: 'guardian', 27: 'frost', 34: 'impede', 45: 'shield', 53: 'cleave' };
  let next = 0;
  return { onTurn(me, opponent, game) {
    if (game.clash) return { focus: 0 };
    if (me.casting || me.shield > 0) return {};
    const ready = new Set(me.spells.filter(spell => spell.cooldown === 0).map(spell => spell.id));
    let spell;
    if (game.tick < 64) {
      spell = opening[game.tick];
      if (!ready.has(spell)) return {};
    } else {
      for (let offset = 0; offset < spells.length; offset++) {
        const i = (next + offset) % spells.length;
        if (!ready.has(spells[i])) continue;
        spell = spells[i];
        next = (i + 1) % spells.length;
        break;
      }
      if (!spell) return {};
    }
    const type = game.spellbook[spell].type;
    const aim = game.tick === 27 ? opponent.pos.slice()
      : type === 'area' ? [9, 0.4]
        : type === 'proj' || type === 'cone' ? [opponent.pos[0], 0.4] : null;
    return { cast: aim ? { spell, aim } : { spell } };
  } };
}

function assertLegalDecks(spells) {
  const spellbook = book(rulesVersion);
  for (const ids of Object.values(spells)) {
    assert.equal(new Set(ids).size, 6);
    for (const level of [1, 2, 3]) assert.equal(ids.filter(id => spellbook[id]?.level === level).length, 2);
  }
}

function simulateLive() {
  const spells = { a: liveSpells, b: liveOpponentSpells };
  assertLegalDecks(spells);
  const state = Engine.initMatchState({ seed: liveSeed, version: rulesVersion, leftSeat: 'a', maxTicks,
    spells, capturePresentation: true });
  const initial = Engine.takePresentationStep(state);
  const steps = [], events = [], actions = new Map(liveActions);
  const bot = makeLiveOpponent(liveOpponentSpells);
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
    const step = Engine.takePresentationStep(state);
    steps.push(step);
    events.push(...step.events);
  }
  return { state, initial, steps, events };
}

function verifyLiveWorkload() {
  const { state, steps, events } = simulateLive();
  const releases = events.filter(event => event.type === 'release');
  assert.equal(state.tick, maxTicks);
  assert.equal(state.over.reason, 'time');
  const human = releases.filter(event => event.actorSeat === 'a');
  assert.deepEqual(human.map(event => event.spell), liveActions.map(([, key]) => liveSpells[key - 1]));
  for (const seat of ['a', 'b']) {
    assert.ok(releases.some(event => event.actorSeat === seat && event.spell === 'guardian'), seat + ' 缺少召唤事件');
  }
  const overlaps = steps.flatMap(step => {
    const { actors, projectiles, zones } = step.finalSnapshot;
    const sameTime = [...new Set([...projectiles, ...zones].map(entity => entity.spell))].sort();
    const guarding = ['a', 'b'].filter(seat => actors[seat].guardian);
    return sameTime.length >= 3 && guarding.length
      ? [{ tick: step.completedSteps, effects: sameTime, guarding }] : [];
  });
  assert.ok(overlaps.length, '试玩须有至少三种同时生效的效果与护卫守护兽');
  const releasedBySeat = Object.fromEntries(['a', 'b'].map(seat =>
    [seat, [...new Set(releases.filter(event => event.actorSeat === seat).map(event => event.spell))].sort()]));
  assert.deepEqual(releasedBySeat, { a: [...liveSpells].sort(), b: [...liveOpponentSpells].sort() });
  return { ticks: state.tick, over: state.over, hp: { a: state.w.a.hp, b: state.w.b.hp }, overlaps,
    releasedBySeat,
    releases: human.map(event => ({ tick: event.stepTick, spell: event.spell })),
    guardians: events.filter(event => event.spell === 'guardian' && ['release', 'charge'].includes(event.type))
      .map(event => ({ tick: event.stepTick, seat: event.actorSeat, type: event.type })),
  };
}

if (require.main === module) console.log(JSON.stringify(verifyLiveWorkload(), null, 2));
module.exports = { rulesVersion, maxTicks, liveSpells, liveOpponentSpells, liveActions, liveSeed, liveAppearances,
  assertLegalDecks, makeLiveOpponent, simulateLive, verifyLiveWorkload };
