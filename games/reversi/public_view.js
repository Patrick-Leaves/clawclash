'use strict';
// 黑白棋公开回放视图：白名单重建，绝不展开数据库整行。
// 目的：以后游戏私有表新增列时，公开接口默认不会跟着泄露。
function publicBoard(board) {
  return (Array.isArray(board) ? board : []).map((col) =>
    (Array.isArray(col) ? col : []).map((cell) => (cell === 'black' || cell === 'white' ? cell : null)));
}

function publicHistory(history) {
  return (Array.isArray(history) ? history : []).map((h) => ({
    turn: h && h.turn,
    seat: h && (h.seat === 'a' || h.seat === 'b') ? h.seat : null,
    side: h && (h.side === 'black' || h.side === 'white') ? h.side : null,
    action: h && h.action && h.action.action === 'place' && Array.isArray(h.action.at)
      ? { action: 'place', at: [h.action.at[0], h.action.at[1]] }
      : null,
    flipped: h && Array.isArray(h.flipped)
      ? h.flipped.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [p[0], p[1]])
      : [],
    pass: !!(h && h.pass),
  }));
}

module.exports = { publicBoard, publicHistory };
