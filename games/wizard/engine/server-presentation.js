'use strict';

const Engine = require('./engine');
const Spellbook = require('./spellbook');
const { TRAINING, spellsForTraining } = require('./training_bots');

const MAX_BATCH = 3;
const DEMO_SPELLS = ['fireball', 'shield', 'blast'];

function displaySpellbook(version, equipped) {
  const book = Engine.publicBook(Spellbook.book(version));
  return Object.fromEntries([...new Set([...equipped.a, ...equipped.b])].map(id => {
    const { level, name, type, radius } = book[id];
    return [id, { level, name, type, ...((type === 'cone' || type === 'self') && radius ? { radius } : {}) }];
  }));
}

function buildReplayPresentation(record) {
  let initial;
  const records = [];
  const result = Engine.replayFrom(record, frame => {
    if (frame.kind === 'initial') initial = frame;
    else records.push(frame);
  });
  if (result.endHash !== record.endHash) return { integrityOk: false };
  return { initial, records, integrityOk: true, spellbook: displaySpellbook(record.version, record.spells) };
}

function beginPractice({ training, spells = DEMO_SPELLS, seed, version }) {
  const definition = TRAINING.find(item => item.id === training);
  if (!definition) return null;
  const equipped = { a: spells, b: spellsForTraining(definition, version, seed) };
  const match = Engine.initMatchState({ version, seed, leftSeat: 'a', spells: equipped, capturePresentation: 'display' });
  return {
    state: { match, trainer: definition.make(), pendingCast: null },
    presentation: {
      initial: Engine.takePresentationStep(match), spellbook: displaySpellbook(version, equipped),
      spells: equipped, maxTicks: match.maxTicks, training: { id: definition.id, name: definition.name },
    },
  };
}

function readPracticeInput(body) {
  if (!body || !Number.isInteger(body.count) || body.count < 1 || body.count > MAX_BATCH) return null;
  const { dir = null, cast = null } = body;
  if (dir !== null && (!Array.isArray(dir) || dir.length !== 2 || dir.some(number => ![-1, 0, 1].includes(number)))) return null;
  if (cast !== null && (typeof cast !== 'string' || !/^[a-z]{1,20}$/.test(cast))) return null;
  return { count: body.count, dir, cast };
}

function advancePractice(state, input) {
  const { match, trainer } = state;
  if (input.cast && match.w.a.spells.includes(input.cast)) state.pendingCast = input.cast;
  const decide = (seat, view) => {
    if (seat === 'b') return trainer.onTurn(view.me, view.opponent, view.game);
    const move = { move: input.dir };
    if (state.pendingCast) {
      move.cast = { spell: state.pendingCast, aim: view.opponent.pos };
      state.pendingCast = null;
    }
    return move;
  };
  const records = [];
  for (let index = 0; index < input.count && !match.over; index++) {
    Engine.step(match, decide);
    records.push(Engine.takePresentationStep(match));
  }
  return { records, tick: match.tick, over: match.over };
}

module.exports = { buildReplayPresentation, beginPractice, readPracticeInput, advancePractice };
