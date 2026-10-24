'use strict';
// 钳王回放帧重建：坏数据必须明确报错，不能画成 NaN/半截回放。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../games/clawclash/engine/rules_core');

const source = fs.readFileSync(path.join(__dirname, '../games/clawclash/public/app.js'), 'utf8');
const start = source.indexOf('function cloneBoard(');
const end = source.indexOf('function buildBoardCells(', start);
assert.ok(start >= 0 && end > start, 'production replay functions must exist');
const context = vm.createContext({});
vm.runInContext(source.slice(start, end), context, { filename: 'clawclash-replay.js' });
const buildFrames = context.buildFrames;
const buildSafe = context.buildReplayFramesSafe;

function legalHistory(initialBoard, count) {
  let board = core.clone(initialBoard);
  let side = 'black';
  const history = [];
  for (let i = 0; i < count; i++) {
    const mv = core.legalMoves(board, side)[0];
    if (!mv) break;
    const r = core.apply(board, side, mv);
    board = r.board;
    history.push({
      turn: i + 1, side,
      from: mv.from.slice(), to: mv.to.slice(),
      captured: r.captured.map((p) => p.slice()), pass: false,
    });
    side = core.other(side);
  }
  return history;
}

test('clawclash replay builds frames from a legal history', () => {
  const board = core.initBoard();
  const history = legalHistory(board, 3);
  const frames = buildFrames(board, history);
  assert.equal(frames.length, history.length + 1);
  assert.deepEqual(JSON.parse(JSON.stringify(frames[0].board)), board);
});

test('clawclash replay rejects malformed history with a clear error', () => {
  const board = core.initBoard();
  assert.throws(
    () => buildFrames(board, [{ turn: 1, side: 'black', from: null, to: [0, 0], captured: [], pass: false }]),
    /回放|棋谱/,
  );
  assert.throws(() => buildFrames(null, []), /回放|棋谱/);
  assert.throws(
    () => buildFrames(board, [{ turn: 1, side: '<img src=x onerror=alert(1)>', from: [0, 0], to: [0, 1], captured: [], pass: false }]),
    /回放|棋谱/,
  );
});

test('clawclash safe replay wrapper reports errors instead of throwing', () => {
  assert.equal(typeof buildSafe, 'function');
  const bad = buildSafe(null, []);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /回放|棋谱/);
  const good = buildSafe(core.initBoard(), []);
  assert.equal(good.ok, true);
  assert.equal(good.frames.length, 1);
});
