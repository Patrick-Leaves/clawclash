'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../games/darkchess/engine/rules_core');
const { publicDarkHistory } = require('../platform/public_replay');
const { fogBoard, initMatchState, legalActionsForSeat, stepAction } = require('../games/darkchess/engine/engine');
const { presentationFrame } = require('../games/darkchess/engine/presentation');
const { validateDarkReplay } = require('../games/darkchess/engine/replay_validate');

const source = fs.readFileSync(path.join(__dirname, '../games/darkchess/public/app.js'), 'utf8');
const start = source.indexOf('function dqApplyFrame(');
const end = source.indexOf('function dqRCellAt(', start);
assert.ok(start >= 0 && end > start, 'production replay function must exist');
const context = vm.createContext({ DQ_H: core.HEIGHT });
vm.runInContext(source.slice(start, end), context, { filename: 'darkchess-replay.js' });
const buildFrames = context.dqBuildReplayFrames;
const frame = (board, action) => presentationFrame({ board, phase: 'playing', colorOf: { a: 'black', b: 'red' } }, action);
const plain = (value) => JSON.parse(JSON.stringify(value));
function emptyBoard() { return Array.from({ length: core.WIDTH }, () => Array(core.HEIGHT).fill(null)); }
function piece(side, kind, hidden = false) { return { side, kind, power: core.KIND_POWER[kind], hidden }; }

for (const [name, kind, targetKind, hidden, targetSide, from, to, screen] of [
  ['ordinary higher-power capture', 'chariot', 'horse', false, 'red', [6, 0], [7, 0]],
  ['soldier captures general', 'soldier', 'general', false, 'red', [6, 0], [7, 0]],
  ['equal pieces mutually capture', 'horse', 'horse', false, 'red', [6, 0], [7, 0]],
  ['cannon captures revealed piece', 'cannon', 'soldier', false, 'red', [0, 0], [3, 0], [1, 0]],
  ['cannon captures cannon without mutual destruction', 'cannon', 'cannon', false, 'red', [0, 0], [3, 0], [1, 0]],
  ['cannon captures hidden enemy', 'cannon', 'general', true, 'red', [4, 0], [7, 0], [5, 0]],
  ['cannon captures hidden friendly', 'cannon', 'general', true, 'black', [4, 0], [7, 0], [5, 0]],
  ['vertical cannon capture', 'cannon', 'horse', false, 'red', [7, 0], [7, 3], [7, 1]],
]) {
  test(`darkchess replay agrees with rules after ${name}`, () => {
    const board = emptyBoard();
    board[from[0]][from[1]] = piece('black', kind);
    board[to[0]][to[1]] = piece(targetSide, targetKind, hidden);
    if (screen) board[screen[0]][screen[1]] = piece('black', 'soldier');
    const move = { from, to };
    const result = core.applyMove(board, 'black', move);
    const initialBoard = fogBoard(board);
    const initialSnapshot = plain(initialBoard);
    const history = publicDarkHistory([{ turn: 1, seat: 'a', action: { action: 'move', ...move },
      captured: result.captured, revealed: null, pass: false }]);
    const historySnapshot = plain(history);
    const presentation = { initial: frame(board, null), frames: [frame(result.board, history[0].action)] };
    const frames = buildFrames(initialBoard, presentation, history);
    assert.deepEqual(plain(frames[1].board), fogBoard(result.board));
    assert.deepEqual(plain(frames[0].board), initialSnapshot);
    assert.deepEqual(initialBoard, initialSnapshot);
    assert.deepEqual(history, historySnapshot);
    assert.notEqual(frames[0].board, frames[1].board);
    assert.notEqual(frames[0].board[0], frames[1].board[0]);
  });
}

test('darkchess replay preserves flip, empty-square move and pass frames', () => {
  const board = emptyBoard();
  board[7][3] = piece('black', 'soldier', true);
  const flipped = core.applyFlip(board, [7, 3]);
  const moved = core.applyMove(flipped.board, 'black', { from: [7, 3], to: [6, 3] });
  const history = publicDarkHistory([
    { turn: 1, seat: 'a', action: { action: 'flip', at: [7, 3] }, captured: [], revealed: flipped.revealed },
    { turn: 2, seat: 'b', action: null, captured: [], pass: true },
    { turn: 3, seat: 'a', action: { action: 'move', from: [7, 3], to: [6, 3] }, captured: [] },
  ]);
  const presentation = { initial: frame(board, null), frames: [
    frame(flipped.board, history[0].action), frame(flipped.board, null), frame(moved.board, history[2].action),
  ] };
  const frames = buildFrames(fogBoard(board), presentation, history);
  assert.equal(frames.length, 4);
  assert.deepEqual(plain(frames[0].board), fogBoard(board));
  assert.deepEqual(plain(frames[1].board), fogBoard(flipped.board));
  assert.deepEqual(plain(frames[2].board), fogBoard(flipped.board));
  assert.deepEqual(plain(frames[3].board), fogBoard(moved.board));
});

test('malformed presentation rejects inconsistent steps and outside-board coordinates', () => {
  const board = emptyBoard();
  const initial = frame(board, null);
  assert.throws(() => buildFrames(null, { initial, frames: [] }, []), /回放/);
  assert.throws(() => buildFrames(board, { initial, frames: [] }, [{}]), /回放/);
  assert.throws(() => buildFrames(board, { initial, frames: [{ changes: [[9, 9, null]] }] }, [{}]), /回放/);
});

test('formal replay adds masked frames only after validating existing history', () => {
  const seed = 12345;
  const state = initMatchState(seed);
  for (let i = 0; i < 3; i++) stepAction(state, state.turnSeat, legalActionsForSeat(state, state.turnSeat)[0]);
  const checked = validateDarkReplay(state.initialBoard, state.history, seed, true);
  assert.equal(checked.ok, true);
  assert.equal(checked.presentation.frames.length, 3);
  assert.deepEqual(checked.presentation.initial.counts, { black: 16, red: 16 });
  const frames = buildFrames(fogBoard(state.initialBoard), checked.presentation, state.history);
  assert.deepEqual(plain(frames.at(-1).board), fogBoard(state.board));
  for (const snapshot of frames) for (const cell of snapshot.board.flat()) {
    if (cell?.hidden) assert.deepEqual(cell, { hidden: true });
  }
  const wrong = structuredClone(state.history);
  wrong[0].revealed = null;
  const invalid = validateDarkReplay(state.initialBoard, wrong, seed, true);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.presentation, undefined);
});
