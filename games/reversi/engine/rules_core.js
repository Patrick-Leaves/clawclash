'use strict';
// 黑白棋（Reversi / Othello）规则核心——纯函数，无副作用。
// 棋盘表示：board[x][y]，x 0..7 从左到右（a–h），y 0..7 从下到上（1–8）；
// 格子取值 null（空）/ 'black' / 'white'。本游戏是完美信息，没有遮罩。
// UMD：Node 下挂 module.exports；浏览器下挂 window.ReversiRules（经 /reversi-bots.js 加载，
// 供试玩「训练棋手对战 / 双人同屏」在浏览器本地直接推演，零网络）。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReversiRules = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const WIDTH = 8;
  const HEIGHT = 8;
  const SIDES = ['black', 'white'];
  // 八个方向：东、东北、北、西北、西、西南、南、东南
  const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

  function other(side) { return side === 'black' ? 'white' : 'black'; }
  function inBounds(x, y) { return x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT; }
  function cloneBoard(board) { return board.map((col) => col.slice()); }
  function emptyBoard() { return Array.from({ length: WIDTH }, () => Array(HEIGHT).fill(null)); }

  // 标准开局：白 d4/e5，黑 e4/d5（[x,y] 见文件头），黑先。
  function initBoard() {
    const b = emptyBoard();
    b[3][3] = 'white'; // d4
    b[4][4] = 'white'; // e5
    b[4][3] = 'black'; // e4
    b[3][4] = 'black'; // d5
    return b;
  }

  // 在 (x,y) 落 side 子能翻掉的全部对方棋子（八个方向合并）。
  // 非法落点（越界、已占用、任何方向都夹不住）返回 null；合法返回坐标数组。
  function flipsAt(board, side, x, y) {
    if (!inBounds(x, y) || board[x][y] !== null) return null;
    const opp = other(side);
    const flips = [];
    for (const [dx, dy] of DIRS) {
      const line = [];
      let nx = x + dx, ny = y + dy;
      while (inBounds(nx, ny) && board[nx][ny] === opp) { line.push([nx, ny]); nx += dx; ny += dy; }
      if (line.length && inBounds(nx, ny) && board[nx][ny] === side) flips.push(...line);
    }
    return flips.length ? flips : null;
  }

  // 某一方的全部合法落点：按 x 从小到大、y 从小到大枚举（顺序不是契约，Agent 可自行排序）。
  // 每项 { at: [x,y], flips: [[x,y],...] }。
  function legalMoves(board, side) {
    const moves = [];
    for (let x = 0; x < WIDTH; x++) {
      for (let y = 0; y < HEIGHT; y++) {
        if (board[x][y] !== null) continue;
        const flips = flipsAt(board, side, x, y);
        if (flips) moves.push({ at: [x, y], flips });
      }
    }
    return moves;
  }
  function hasAnyMove(board, side) { return legalMoves(board, side).length > 0; }

  // 执行一次落子。返回 { board（新棋盘，不改原棋盘）, flipped }；非法落点抛错。
  function applyMove(board, side, at) {
    if (!Array.isArray(at) || at.length < 2) throw new Error('非法落点：坐标格式应为 [x, y]');
    const x = at[0], y = at[1];
    if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(x, y)) throw new Error('非法落点：坐标越界');
    const flips = flipsAt(board, side, x, y);
    if (!flips) throw new Error('非法落点：该格不能夹住任何对方棋子');
    const nb = cloneBoard(board);
    nb[x][y] = side;
    for (const [fx, fy] of flips) nb[fx][fy] = side;
    return { board: nb, flipped: flips.map((p) => p.slice()) };
  }

  function discCounts(board) {
    let black = 0, white = 0;
    for (let x = 0; x < WIDTH; x++) {
      for (let y = 0; y < HEIGHT; y++) {
        const c = board[x][y];
        if (c === 'black') black++;
        else if (c === 'white') white++;
      }
    }
    return { black, white };
  }
  function isFull(board) {
    for (let x = 0; x < WIDTH; x++) for (let y = 0; y < HEIGHT; y++) if (board[x][y] === null) return false;
    return true;
  }

  // 终局判定：未结束返回 null；已结束返回 { over:true, winner:'black'|'white'|'draw', reason, finalDiscs }。
  // 结束条件：棋盘下满（boardFull）或双方都没有合法落点（noMoves）。胜负只看棋子数量，相等判和。
  function gameOver(board) {
    const full = isFull(board);
    if (!full && (hasAnyMove(board, 'black') || hasAnyMove(board, 'white'))) return null;
    const counts = discCounts(board);
    const winner = counts.black === counts.white ? 'draw' : (counts.black > counts.white ? 'black' : 'white');
    return { over: true, winner, reason: full ? 'boardFull' : 'noMoves', finalDiscs: counts };
  }

  return {
    WIDTH, HEIGHT, SIDES, DIRS,
    other, inBounds, cloneBoard, emptyBoard, initBoard,
    flipsAt, legalMoves, hasAnyMove, applyMove,
    discCounts, isFull, gameOver,
  };
});
