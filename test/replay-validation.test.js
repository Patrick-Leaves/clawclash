'use strict';
// 畸形回放校验：服务端用规则重放存储的历史，前端帧重建也不得把坏数据画成“半截回放”。
const test = require('node:test');
const assert = require('node:assert/strict');
const clawCore = require('../games/clawclash/engine/rules_core');
const darkEngine = require('../games/darkchess/engine/engine');
const { publicDarkHistory } = require('../platform/public_replay');
const { validateClawReplay } = require('../games/clawclash/engine/replay_validate');
const { validateDarkReplay } = require('../games/darkchess/engine/replay_validate');

function legalClawHistory(initialBoard, count) {
  let board = clawCore.clone(initialBoard);
  let side = 'black';
  let ncm = 0;
  const history = [];
  for (let i = 0; i < count; i++) {
    const moves = clawCore.legalMoves(board, side);
    if (!moves.length) {
      history.push({ turn: i + 1, side, from: null, to: null, captured: [], pass: true });
      ncm += 1;
      const v = clawCore.judge(board, ncm);
      if (v) break;
      side = clawCore.other(side);
      continue;
    }
    const mv = moves[0];
    const r = clawCore.apply(board, side, mv);
    board = r.board;
    ncm = r.captured.length ? 0 : ncm + 1;
    history.push({
      turn: i + 1, side,
      from: mv.from.slice(), to: mv.to.slice(),
      captured: r.captured.map((p) => p.slice()), pass: false,
    });
    const v = clawCore.judge(board, ncm);
    if (v) break;
    side = clawCore.other(side);
  }
  return history;
}

function fullDarkGame(seed) {
  const state = darkEngine.initMatchState(seed);
  let status = null;
  while (!status) {
    const actions = darkEngine.legalActionsForSeat(state, state.turnSeat);
    status = actions.length
      ? darkEngine.stepAction(state, state.turnSeat, actions[0])
      : darkEngine.stepPass(state);
    if (state.turnNumber > 4000) break;
  }
  return { state, status, history: state.history };
}

test('claw replay validator accepts a legal history', () => {
  const board = clawCore.initBoard();
  const history = legalClawHistory(board, 4);
  assert.deepEqual(validateClawReplay(board, history), { ok: true, empty: false });
});

test('claw replay validator treats null initial board + empty history as empty replay', () => {
  assert.deepEqual(validateClawReplay(null, []), { ok: true, empty: true });
});

test('claw replay validator rejects malformed records', () => {
  const board = clawCore.initBoard();
  const valid = legalClawHistory(board, 3);
  const clone = () => JSON.parse(JSON.stringify(valid));
  let h;
  h = clone(); h[0].side = 'red';
  assert.equal(validateClawReplay(board, h).ok, false, 'wrong side');
  h = clone(); h[0].to = h[0].from.slice();
  assert.equal(validateClawReplay(board, h).ok, false, 'illegal move');
  h = clone(); h[0] = { ...h[0], pass: true, from: null, to: null, captured: [] };
  assert.equal(validateClawReplay(board, h).ok, false, 'pass while legal moves exist');
  h = clone(); h[0].captured = h[0].captured.length ? [] : [[0, 0]];
  assert.equal(validateClawReplay(board, h).ok, false, 'captured mismatch');
  h = clone(); h[0].side = '<img src=x onerror=alert(1)>';
  assert.equal(validateClawReplay(board, h).ok, false, 'html in side');
  assert.equal(validateClawReplay(null, valid).ok, false, 'non-empty history without initial board');
  assert.equal(validateClawReplay(board, 'not-an-array').ok, false, 'history is not an array');
  assert.equal(validateClawReplay(board, Array.from({ length: 2001 }, () => ({}))).ok, false, 'history too long');
});

test('claw replay validator rejects actions after terminal', () => {
  const board = Array.from({ length: 4 }, () => Array(4).fill(null));
  board[1][0] = 'black'; board[2][0] = 'black'; board[3][1] = 'black'; board[0][0] = 'red';
  const history = [
    { turn: 1, side: 'black', from: [3, 1], to: [3, 0], captured: [], pass: false },
    { turn: 2, side: 'red', from: [0, 0], to: [0, 1], captured: [], pass: false },
  ];
  const r = validateClawReplay(board, history);
  assert.equal(r.ok, false);
  assert.match(r.error, /终局/);
});

test('dark replay validator accepts a legal history', () => {
  const { state, history } = fullDarkGame(12345);
  assert.deepEqual(validateDarkReplay(state.initialBoard, history, 12345), { ok: true, empty: false });
});

test('dark replay validator treats null layout + empty history as empty replay', () => {
  assert.deepEqual(validateDarkReplay(null, [], 1), { ok: true, empty: true });
});

test('dark replay validator rejects malformed records', () => {
  const { state, history } = fullDarkGame(12345);
  const layout = state.initialBoard;
  const seed = 12345;
  const clone = () => JSON.parse(JSON.stringify(history));
  let h;
  h = clone(); h[0].seat = h[0].seat === 'a' ? 'b' : 'a';
  assert.equal(validateDarkReplay(layout, h, seed).ok, false, 'wrong seat');
  h = clone(); h[0] = { ...h[0], pass: true, action: null, captured: [], revealed: null };
  assert.equal(validateDarkReplay(layout, h, seed).ok, false, 'pass while legal actions exist');
  h = clone();
  const flip = h.find((x) => x.action && x.action.action === 'flip');
  assert.ok(flip, 'a legal darkchess history must contain a flip');
  flip.revealed = null;
  assert.equal(validateDarkReplay(layout, h, seed).ok, false, 'missing revealed');
  h = clone(); h[0].captured = [{ x: 0, y: 0, side: 'black', kind: 'soldier', power: 2 }];
  assert.equal(validateDarkReplay(layout, h, seed).ok, false, 'captured mismatch');
  h = clone(); h[0].seat = '<img src=x onerror=alert(1)>';
  assert.equal(validateDarkReplay(layout, h, seed).ok, false, 'html in seat');
  assert.equal(validateDarkReplay(layout, history, seed + 1).ok, false, 'seed/layout mismatch');
  assert.equal(validateDarkReplay(layout, 'not-an-array', seed).ok, false, 'history is not an array');
  assert.equal(validateDarkReplay(layout, Array.from({ length: 4001 }, () => ({})), seed).ok, false, 'history too long');
});

test('dark replay validator rejects actions after terminal', () => {
  const { state, history } = fullDarkGame(12345);
  const extra = { ...JSON.parse(JSON.stringify(history[history.length - 1])), turn: history.length + 1 };
  const r = validateDarkReplay(state.initialBoard, [...history, extra], 12345);
  assert.equal(r.ok, false);
  assert.match(r.error, /终局/);
});

test('dark public history drops extra fields from captured/revealed', () => {
  const out = publicDarkHistory([{
    turn: 1, seat: 'a', action: { action: 'flip', at: [0, 0], extra: 'x' },
    captured: [{ x: 0, y: 0, side: 'black', kind: 'soldier', power: 2, extra: 'x' }],
    revealed: { x: 0, y: 0, side: 'black', kind: 'soldier', power: 2, extra: 'x' }, pass: false, extra: 'x',
  }]);
  assert.deepEqual(out[0], {
    turn: 1, seat: 'a', action: { action: 'flip', at: [0, 0] },
    captured: [{ x: 0, y: 0, side: 'black', kind: 'soldier', power: 2 }],
    revealed: { x: 0, y: 0, side: 'black', kind: 'soldier', power: 2 }, pass: false,
  });
});
