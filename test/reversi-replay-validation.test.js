'use strict';
// 黑白棋存储回放校验：坏历史必须被拒绝，正常历史必须能重放。
const test = require('node:test');
const assert = require('node:assert/strict');
const { initMatchState, legalActionsForSeat, stepAction } = require('../games/reversi/engine/engine');
const { validateReversiReplay } = require('../games/reversi/engine/replay_validate');

function fullHistory(seed = 123, blackSeat = 'a') {
  const state = initMatchState(seed, { blackSeat });
  let result = null;
  let guard = 0;
  while (!result && guard++ < 400) {
    const actions = legalActionsForSeat(state, state.turnSeat);
    if (!actions.length) break;
    result = stepAction(state, state.turnSeat, actions[0]);
  }
  return state.history;
}

test('reversi replay validator accepts a legal history', () => {
  const history = fullHistory();
  assert.ok(history.length > 0);
  assert.deepEqual(validateReversiReplay(123, 'black', history), { ok: true, empty: false });
});

test('reversi replay validator treats empty history as empty replay', () => {
  assert.deepEqual(validateReversiReplay(123, 'black', []), { ok: true, empty: true });
});

test('reversi replay validator rejects malformed records', () => {
  const history = fullHistory();
  const clone = () => JSON.parse(JSON.stringify(history));
  let h;

  h = clone();
  h[0].seat = h[0].seat === 'a' ? 'b' : 'a';
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'wrong seat');

  h = clone();
  h[0].action = { action: 'place', at: [0, 0] };
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'illegal move');

  h = clone();
  h.splice(0, 0, { turn: 1, seat: 'a', side: 'black', action: null, flipped: [], pass: true });
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'unexpected pass');

  h = clone();
  const move = h.find((e) => !e.pass);
  assert.ok(move, 'history must contain a real move');
  move.flipped = [];
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'missing flipped discs');

  h = clone();
  h.push({ ...clone()[h.length - 1], turn: h.length + 1 });
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'actions after terminal');

  h = clone();
  h[0].seat = '<img src=x onerror=alert(1)>';
  assert.equal(validateReversiReplay(123, 'black', h).ok, false, 'html in seat');

  assert.equal(validateReversiReplay(123, 'black', 'not-an-array').ok, false, 'history is not an array');
  assert.equal(validateReversiReplay(123, 'black', Array.from({ length: 401 }, () => ({}))).ok, false, 'history too long');
});
