'use strict';
// 三档训练棋手：随手（随机）/ 贪吃（翻子最多）/ 占角（位置权重 + 翻子数）。
// 仅通过 game 公开 API（legalActions / rules）操作，与真实 Agent 脚本同一套契约。
// UMD：本文件不依赖其它模块，Node 下挂 module.exports，浏览器下挂 window.ReversiTraining
// （/reversi-bots.js，供试玩「训练棋手对战」在浏览器本地直接构造并推演，零网络）。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReversiTraining = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const CORNERS = new Set(['0,0', '0,7', '7,0', '7,7']);
  const X_SQUARES = new Set(['1,1', '1,6', '6,1', '6,6']);
  const C_SQUARES = new Set(['0,1', '1,0', '0,6', '1,7', '6,0', '7,1', '6,7', '7,6']);

  function randomChoice(list, rng) { return list[Math.floor(rng() * list.length)]; }
  function key(x, y) { return x + ',' + y; }
  function flipsOf(rules, board, side, action) {
    return rules.apply(board, side, action.at).flipped.length;
  }
  // 位置价值：角最稳，X/C 位容易被反夹，边次之，内部为 0。
  function positional(x, y) {
    const k = key(x, y);
    if (CORNERS.has(k)) return 100;
    if (X_SQUARES.has(k)) return -40;
    if (C_SQUARES.has(k)) return -20;
    if (x === 0 || x === 7 || y === 0 || y === 7) return 8;
    return 0;
  }

  function makeRandomBot() {
    return {
      name: '随手',
      onTurn(_me, _opp, game) { return randomChoice(game.legalActions, game.random); },
    };
  }

  function makeGreedyBot() {
    return {
      name: '贪吃',
      onTurn(me, _opp, game) {
        let best = null, bestN = -1;
        for (const a of game.legalActions) {
          const n = flipsOf(game.rules, game.board, me.side, a);
          if (n > bestN) { bestN = n; best = a; }
        }
        return best || randomChoice(game.legalActions, game.random);
      },
    };
  }

  function makeCornerBot() {
    return {
      name: '占角',
      onTurn(me, _opp, game) {
        let best = null, bestScore = -Infinity;
        for (const a of game.legalActions) {
          const score = positional(a.at[0], a.at[1]) * 5 + flipsOf(game.rules, game.board, me.side, a);
          if (score > bestScore) { bestScore = score; best = a; }
        }
        return best || randomChoice(game.legalActions, game.random);
      },
    };
  }

  const TRAINING_BOTS = [
    { id: 'suishou', name: '随手', make: makeRandomBot },
    { id: 'tanchi', name: '贪吃', make: makeGreedyBot },
    { id: 'zhanjiao', name: '占角', make: makeCornerBot },
  ];
  function getTrainingBot(id) {
    const def = TRAINING_BOTS.find((b) => b.id === id);
    if (!def) throw new Error(`未知训练棋手: ${id}`);
    return def.make();
  }

  return { TRAINING_BOTS, getTrainingBot };
});
