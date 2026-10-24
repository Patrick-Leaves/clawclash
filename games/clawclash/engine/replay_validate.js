'use strict';
// 存储回放校验：用钳王规则从存储的开局棋盘重放整条棋谱。
// 目标是拒绝“坏数据被画成半截回放”，不是替代公共 DTO 的字段脱敏。
const { clone, other, legalMoves, apply, judge } = require('./rules_core');

const MAX_HISTORY = 2000;

function isCoord(v) {
  return Array.isArray(v) && v.length === 2
    && Number.isInteger(v[0]) && Number.isInteger(v[1])
    && v[0] >= 0 && v[0] < 4 && v[1] >= 0 && v[1] < 4;
}

function isBoard(board) {
  if (!Array.isArray(board) || board.length !== 4) return false;
  for (let x = 0; x < 4; x++) {
    if (!Array.isArray(board[x]) || board[x].length !== 4) return false;
    for (let y = 0; y < 4; y++) {
      const cell = board[x][y];
      if (cell !== null && cell !== 'black' && cell !== 'red') return false;
    }
  }
  return true;
}

function sameCoords(actual, recorded) {
  if (!Array.isArray(recorded) || actual.length !== recorded.length) return false;
  const actualKeys = actual.map((c) => c[0] + ',' + c[1]).sort();
  const recordedKeys = [];
  for (const c of recorded) {
    if (!isCoord(c)) return false;
    recordedKeys.push(c[0] + ',' + c[1]);
  }
  recordedKeys.sort();
  return actualKeys.every((k, i) => k === recordedKeys[i]);
}

function validateClawReplay(initialBoard, history) {
  if (!Array.isArray(history)) return { ok: false, error: '棋谱格式错误' };
  if (history.length > MAX_HISTORY) return { ok: false, error: '棋谱过长' };
  if (initialBoard == null) {
    return history.length === 0
      ? { ok: true, empty: true }
      : { ok: false, error: '缺少开局棋盘' };
  }
  if (!isBoard(initialBoard)) return { ok: false, error: '开局棋盘格式错误' };

  let board = clone(initialBoard);
  let side = 'black';
  let ncm = 0;
  let ended = false;

  for (let i = 0; i < history.length; i++) {
    if (ended) return { ok: false, error: `第 ${i + 1} 手在终局后` };
    const h = history[i];
    if (!h || typeof h !== 'object') return { ok: false, error: `第 ${i + 1} 手格式错误` };
    if (h.turn !== i + 1) return { ok: false, error: `第 ${i + 1} 手回合号不符` };
    if (h.side !== side) return { ok: false, error: `第 ${i + 1} 手行棋方不符` };
    if (typeof h.pass !== 'boolean') return { ok: false, error: `第 ${i + 1} 手 pass 字段非法` };
    if (!Array.isArray(h.captured)) return { ok: false, error: `第 ${i + 1} 手吃子记录格式错误` };

    if (h.pass) {
      if (h.from != null || h.to != null) return { ok: false, error: `第 ${i + 1} 手停一手不应带坐标` };
      if (h.captured.length !== 0) return { ok: false, error: `第 ${i + 1} 手停一手不应带吃子` };
      if (legalMoves(board, side).length > 0) return { ok: false, error: `第 ${i + 1} 手有合法走法却停一手` };
      ncm += 1;
    } else {
      if (!isCoord(h.from) || !isCoord(h.to)) return { ok: false, error: `第 ${i + 1} 手坐标非法` };
      const moves = legalMoves(board, side);
      const selected = moves.find((m) =>
        m.from[0] === h.from[0] && m.from[1] === h.from[1]
        && m.to[0] === h.to[0] && m.to[1] === h.to[1]);
      if (!selected) return { ok: false, error: `第 ${i + 1} 手走法非法` };
      const result = apply(board, side, selected);
      if (!sameCoords(result.captured, h.captured)) {
        return { ok: false, error: `第 ${i + 1} 手吃子记录不符` };
      }
      board = result.board;
      ncm = result.captured.length > 0 ? 0 : ncm + 1;
    }

    if (judge(board, ncm)) ended = true;
    side = other(side);
  }

  return { ok: true, empty: history.length === 0 };
}

module.exports = { validateClawReplay };
