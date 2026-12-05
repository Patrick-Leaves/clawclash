'use strict';

const core = require('./rules_core');
const { fogPiece } = require('./engine');

// 浏览器逐帧应用公开格变化。被炮吃掉的暗子在本手棋谱中揭晓，仍留在盘上的暗子只发遮罩。
function presentationFrame(state, action) {
  const positions = !action ? [] : action.action === 'flip' ? [action.at] : [action.from, action.to];
  const changes = positions.map(([x, y]) => [x, y, fogPiece(state.board[x][y])]);
  return {
    changes, phase: state.phase, colorOf: { ...state.colorOf },
    counts: core.counts(state.board),
  };
}

module.exports = { presentationFrame };
