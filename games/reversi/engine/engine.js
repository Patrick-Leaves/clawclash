'use strict';
// 黑白棋对局引擎：座位(a/b) ↔ 颜色(black/white) 由 blackSeat 决定，黑先。
// 停一手由引擎自动处理（不调用该方脚本），并写入 history；双方都无落点即终局。
//
// 对外暴露一组可复用的「单步」原语（initMatchState / stepAction / buildView / legalActionsForSeat），
// Node 端的 playMatch（子进程内 bot-vs-bot 整场对局）与 play_session.js（无状态重放试玩）、
// 浏览器端本地对局（训练棋手/双人同屏）都基于这组原语实现，避免同一套推进/判定逻辑写两份。
//
// UMD：Node 下 require rules_core；浏览器下复用 window.ReversiRules（/reversi-bots.js）。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./rules_core'));
  else root.ReversiEngine = factory(root.ReversiRules);
})(typeof self !== 'undefined' ? self : this, function (core) {
  const MOVE_LIMIT_MS = 3000;      // 单手挂钟上限（与其它游戏一致）
  const DEFAULT_SIDE_BUDGET_MS = 10000; // 每方每局思考预算

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function otherSeat(seat) { return seat === 'a' ? 'b' : 'a'; }
  function seatSide(state, seat) { return state.blackSeat === seat ? 'black' : 'white'; }
  function seatOfSide(state, side) { return side === 'black' ? state.blackSeat : otherSeat(state.blackSeat); }

  function cloneAction(action) {
    return action && action.action === 'place' && Array.isArray(action.at)
      ? { action: 'place', at: action.at.slice(0, 2) }
      : null;
  }
  function cloneHistory(history) {
    return history.map((h) => ({
      turn: h.turn,
      seat: h.seat,
      side: h.side || null,
      action: cloneAction(h.action),
      flipped: Array.isArray(h.flipped) ? h.flipped.map((p) => p.slice()) : [],
      pass: !!h.pass,
    }));
  }
  function actionsEqual(a, b) {
    return !!a && !!b && a.action === 'place' && b.action === 'place' &&
      Array.isArray(a.at) && Array.isArray(b.at) &&
      a.at[0] === b.at[0] && a.at[1] === b.at[1];
  }

  // 当前座位可落子的动作列表；不是它的回合时返回空数组（调用方仍应只在 turnSeat 上询问）。
  function legalActionsForSeat(state, seat) {
    if (state.turnSeat !== seat) return [];
    return core.legalMoves(state.board, seatSide(state, seat))
      .map((m) => ({ action: 'place', at: m.at.slice() }));
  }
  function legalMovesForSeat(state, seat) {
    return core.legalMoves(state.board, seatSide(state, seat));
  }

  // 构造喂给脚本的视图（me/opponent/game）。棋盘是完整公开信息，clone 后交付，脚本改不到引擎状态。
  function buildView(state, seat) {
    const mySide = seatSide(state, seat);
    const counts = core.discCounts(state.board);
    const me = { side: mySide, discCount: counts[mySide] };
    const opponent = { side: core.other(mySide), discCount: counts[core.other(mySide)] };
    const game = {
      board: core.cloneBoard(state.board),
      turnNumber: state.turnNumber,
      legalActions: legalActionsForSeat(state, seat),
      history: cloneHistory(state.history),
      random: state.rngOf[seat], // 每座位独立随机流，仅供脚本做等价选择的随机化
      rules: {
        legalMoves: core.legalMoves,
        hasAnyMove: core.hasAnyMove,
        apply: (board, side, at) => core.applyMove(board, side, at),
        judge: (board) => core.gameOver(board),
        clone: core.cloneBoard,
        other: core.other,
        discCounts: core.discCounts,
      },
    };
    return { me, opponent, game };
  }

  // 新建一局初始状态。options：
  //   blackSeat: 'a'|'b'（默认 'a'）
  //   board:     可选的自定义初始棋盘（测试 / 特殊局面演练用；正式对局不传）
  // 随机流仅用于脚本自主随机化；棋盘与先后手固定，规则本身不含随机性。
  function initMatchState(seed, options = {}) {
    const s = Number.isInteger(seed) ? seed : 0;
    const blackSeat = options.blackSeat === 'b' ? 'b' : 'a';
    const board = options.board ? core.cloneBoard(options.board) : core.initBoard();
    return {
      board,
      blackSeat,
      turnSeat: blackSeat,
      turnNumber: 1,
      history: [],
      seed: s,
      rngOf: { a: mulberry32((s ^ 0x5E3DA2B5) >>> 0), b: mulberry32((s ^ 0x9C7E11D3) >>> 0) },
    };
  }

  function resultFrom(state, winnerSeat, winnerSide, reason) {
    return {
      winner: winnerSeat,
      winnerSide,
      reason,
      turns: state.history.length,
      history: cloneHistory(state.history),
      finalDiscs: core.discCounts(state.board),
      blackSeat: state.blackSeat,
    };
  }
  function resultFromOver(state, over) {
    const winnerSeat = over.winner === 'draw' ? 'draw' : seatOfSide(state, over.winner);
    return resultFrom(state, winnerSeat, over.winner, over.reason);
  }

  // 记录自动停一手并换边。调用前必须已确认「当前不是双方都无落点」。
  function advanceTurn(state) {
    const next = otherSeat(state.turnSeat);
    if (core.hasAnyMove(state.board, seatSide(state, next))) {
      state.turnSeat = next;
      return;
    }
    // 对方无合法落点：自动停一手，轮回到当前方（可能连续行动两次）。
    state.history.push({
      turn: state.turnNumber,
      seat: next,
      side: seatSide(state, next),
      action: null,
      flipped: [],
      pass: true,
    });
    state.turnNumber++;
    state.turnSeat = otherSeat(next);
  }

  // 推进一次真实落子：返回 null 表示对局继续；否则返回终局结果。
  function stepAction(state, seat, action) {
    if (seat !== state.turnSeat) throw new Error('行动方不符');
    if (!action || action.action !== 'place' || !Array.isArray(action.at)) throw new Error('动作格式非法');
    const side = seatSide(state, seat);
    const legal = core.legalMoves(state.board, side);
    const chosen = legal.find((m) => m.at[0] === action.at[0] && m.at[1] === action.at[1]);
    if (!chosen) throw new Error('非法落点');
    const r = core.applyMove(state.board, side, chosen.at);
    state.board = r.board;
    state.history.push({
      turn: state.turnNumber,
      seat,
      side,
      action: { action: 'place', at: chosen.at.slice() },
      flipped: r.flipped.map((p) => p.slice()),
      pass: false,
    });
    state.turnNumber++;
    const over = core.gameOver(state.board);
    if (over) return resultFromOver(state, over);
    advanceTurn(state);
    return null;
  }

  // bots = { a: {onTurn}, b: {onTurn} }
  // 双方计算时间独立计费；任务总耗时由父进程限制。显式 maxMatchMs 仅中止任务，不判任何一方负。
  // options: { blackSeat, board, now, perSideBudgetMs }
  function playMatch(bots, seed, maxMatchMs = Infinity, options = {}) {
    const now = options.now || Date.now;
    const perSideBudgetMs = options.perSideBudgetMs ?? DEFAULT_SIDE_BUDGET_MS;
    const state = initMatchState(seed, options);
    const remaining = { a: perSideBudgetMs, b: perSideBudgetMs };
    const deadline = now() + maxMatchMs;

    while (true) {
      if (now() > deadline) {
        const error = new Error('Match wall-clock limit exceeded');
        error.code = 'MATCH_TIMEOUT';
        throw error;
      }
      const seat = state.turnSeat;
      const actions = legalActionsForSeat(state, seat);
      if (actions.length === 0) {
        // 防御：正常推进不会让某一方在自己的回合无落点（advanceTurn 已自动停一手）。
        const over = core.gameOver(state.board);
        if (over) return resultFromOver(state, over);
        advanceTurn(state);
        continue;
      }

      const view = buildView(state, seat);
      let action;
      const startedAt = now();
      try {
        action = bots[seat].onTurn(view.me, view.opponent, view.game, Math.min(MOVE_LIMIT_MS, remaining[seat]));
      } catch (e) {
        remaining[seat] -= Math.max(0, now() - startedAt);
        return resultFrom(state, otherSeat(seat), core.other(seatSide(state, seat)), e && e.timeout ? 'runtime' : 'error');
      }
      remaining[seat] -= Math.max(0, now() - startedAt);
      if (remaining[seat] <= 0) {
        return resultFrom(state, otherSeat(seat), core.other(seatSide(state, seat)), 'runtime');
      }
      const selected = actions.find((a) => actionsEqual(a, action));
      if (!selected) {
        return resultFrom(state, otherSeat(seat), core.other(seatSide(state, seat)), 'illegal');
      }

      const r = stepAction(state, seat, selected);
      if (r) return r;
      if (state.turnNumber > 400) return resultFrom(state, 'draw', 'draw', 'draw'); // 理论不可达的安全阀
    }
  }

  return {
    MOVE_LIMIT_MS, DEFAULT_SIDE_BUDGET_MS,
    playMatch, mulberry32, otherSeat, seatSide, seatOfSide, actionsEqual,
    legalActionsForSeat, legalMovesForSeat, buildView,
    initMatchState, stepAction, cloneHistory,
  };
});
