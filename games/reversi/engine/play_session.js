'use strict';
// 试玩对局核心（无状态重放 + 推进到人类可走）。由子进程 runner 调用，与 Web/DB 进程隔离。
// 重放校验完全由本端重算（不信任客户端附带的翻子字段）。不入库、不计分。
//
// 与暗棋的关键差异：本游戏是完美信息、无随机开局，历史里只需要真实落子；
// 自动停一手由引擎在重算时自动补出，客户端不要把响应里的 pass 记录回传（会被拒绝）。
//
// 注意：本接口服务「挑战已发布的玩家棋手」这一不可信代码路径（必须服务器沙箱结算）。
// 「训练棋手对战」与「双人同屏」两种可信代码路径由浏览器本地直接跑 engine.js 的同一套
// step 原语（见 games/reversi/public/app.js + /reversi-bots.js），不再经过这里；
// 本接口仍保留对 local/training 的支持，作为通用 API 兜底。
const core = require('./rules_core');
const {
  otherSeat, actionsEqual, legalActionsForSeat, buildView,
  initMatchState, stepAction, cloneHistory,
} = require('./engine');

// spec: { mode:'vs'|'local', humanSeat, blackSeat, seed, history, opponent }
//   opponent: { kind:'bot', code, name } | { kind:'builtin', id }
// deps:  { makeBot, findBuiltin }
function runPlay(spec, { makeBot, findBuiltin }) {
  const local = spec.mode === 'local';
  let humanSeat = null, botSeat = null, bot = null, oppName = null;
  if (!local) {
    humanSeat = spec.humanSeat;
    if (humanSeat !== 'a' && humanSeat !== 'b') return { ok: false, status: 400, error: 'humanSeat 须为 a/b' };
    botSeat = otherSeat(humanSeat);
    const opp = spec.opponent || {};
    if (opp.kind === 'bot') {
      const made = makeBot(opp.code);
      if (!made.bot) return { ok: false, status: 500, error: '棋手脚本加载失败' };
      bot = made.bot; oppName = opp.name || '玩家棋手';
    } else if (opp.kind === 'builtin') {
      bot = findBuiltin(opp.id);
      if (!bot) return { ok: false, status: 400, error: '对手非法' };
      oppName = bot.name;
    } else {
      return { ok: false, status: 400, error: '缺少对手' };
    }
  }

  const seed = Number.isInteger(spec.seed) ? spec.seed : ((Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0);
  const blackSeat = spec.blackSeat === 'b' ? 'b' : 'a';
  const rawHistory = Array.isArray(spec.history) ? spec.history : [];
  if (rawHistory.length > 400) return { ok: false, status: 400, error: '历史过长' };

  const state = initMatchState(seed, { blackSeat });
  let status = null;

  for (const h of rawHistory) {
    if (status) return { ok: false, status: 400, error: '历史在终局后仍有动作' };
    if (!h || h.pass) return { ok: false, status: 400, error: '本游戏的停一手由引擎自动处理，历史中不应包含 pass' };
    if (h.seat !== state.turnSeat) return { ok: false, status: 400, error: `第 ${state.turnNumber} 手行动方不符` };
    const actions = legalActionsForSeat(state, state.turnSeat);
    const ok = h.action && actions.some((a) => actionsEqual(a, h.action));
    if (!ok) return { ok: false, status: 400, error: `第 ${state.turnNumber} 手落点非法` };
    status = stepAction(state, state.turnSeat, actions.find((a) => actionsEqual(a, h.action)));
  }

  // 推进到人类可走或终局：机器人连续应手；无合法落点由引擎自动停一手。
  while (!status) {
    const actions = legalActionsForSeat(state, state.turnSeat);
    if (actions.length === 0) {
      const over = core.gameOver(state.board);
      if (over) { status = { over: true, winner: over.winner, reason: over.reason, finalDiscs: over.finalDiscs }; break; }
      return { ok: false, status: 500, error: '对局状态异常：当前方无落点但未终局' };
    }
    if (local || state.turnSeat === humanSeat) break;
    const view = buildView(state, state.turnSeat);
    let action;
    try { action = bot.onTurn(view.me, view.opponent, view.game); }
    catch { status = { over: true, winner: humanSeat, reason: 'error', finalDiscs: core.discCounts(state.board) }; break; }
    const ok = action && actions.some((a) => actionsEqual(a, action));
    if (!ok) { status = { over: true, winner: humanSeat, reason: 'illegal', finalDiscs: core.discCounts(state.board) }; break; }
    status = stepAction(state, state.turnSeat, actions.find((a) => actionsEqual(a, action)));
  }

  // 终局对象的 winner 统一换成座位（引擎内部已是座位；防御性再换算一次）
  if (status && status.winner === 'black') status.winner = blackSeat;
  else if (status && status.winner === 'white') status.winner = otherSeat(blackSeat);

  const toMoveSeat = status ? null : (local ? state.turnSeat : humanSeat);
  const legalActions = status ? [] : legalActionsForSeat(state, state.turnSeat);
  return {
    ok: true,
    payload: {
      ok: true, mode: local ? 'local' : 'vs', opponent: oppName, seed,
      humanSeat, botSeat, blackSeat, toMoveSeat,
      board: core.cloneBoard(state.board),
      history: cloneHistory(state.history),
      counts: core.discCounts(state.board),
      legalActions,
      status: status
        ? { over: true, winner: status.winner, reason: status.reason, finalDiscs: status.finalDiscs, turns: state.history.length }
        : { over: false, turns: state.history.length },
    },
  };
}

module.exports = { runPlay };
