'use strict';
// 存储回放校验：用黑白棋引擎从 seed + 先手色重放整条棋谱。
// 只信任引擎重算出的落点/翻子；自动停一手也由引擎重算后与存储记录比对。
const {
  initMatchState, legalActionsForSeat, actionsEqual, stepAction,
} = require('./engine');

const MAX_HISTORY = 400;

function isCoord(v) {
  return Array.isArray(v) && v.length === 2
    && Number.isInteger(v[0]) && Number.isInteger(v[1])
    && v[0] >= 0 && v[0] < 8 && v[1] >= 0 && v[1] < 8;
}

function flippedKey(p) { return `${p[0]},${p[1]}`; }

function sameFlipped(actual, recorded) {
  if (!Array.isArray(recorded) || actual.length !== recorded.length) return false;
  const a = actual.map(flippedKey).sort();
  const b = [];
  for (const p of recorded) {
    if (!isCoord(p)) return false;
    b.push(flippedKey(p));
  }
  b.sort();
  return a.every((k, i) => k === b[i]);
}

function validateReversiReplay(seed, challengerSide, history) {
  if (!Number.isInteger(seed)) return { ok: false, error: '缺少对局种子' };
  if (challengerSide !== 'black' && challengerSide !== 'white') {
    return { ok: false, error: '先手色非法' };
  }
  if (!Array.isArray(history)) return { ok: false, error: '棋谱格式错误' };
  if (history.length > MAX_HISTORY) return { ok: false, error: '棋谱过长' };
  if (history.length === 0) return { ok: true, empty: true };

  const blackSeat = challengerSide === 'white' ? 'b' : 'a';
  const state = initMatchState(seed, { blackSeat });
  let ended = false;

  for (let i = 0; i < history.length; i++) {
    if (ended) return { ok: false, error: `第 ${i + 1} 手在终局后` };
    const h = history[i];
    if (!h || typeof h !== 'object') return { ok: false, error: `第 ${i + 1} 手格式错误` };
    if (h.turn !== i + 1) return { ok: false, error: `第 ${i + 1} 手回合号不符` };
    if (h.seat !== 'a' && h.seat !== 'b') return { ok: false, error: `第 ${i + 1} 手行动方非法` };
    if (typeof h.pass !== 'boolean') return { ok: false, error: `第 ${i + 1} 手 pass 字段非法` };
    if (h.pass) {
      if (h.action != null || !Array.isArray(h.flipped) || h.flipped.length !== 0) {
        return { ok: false, error: `第 ${i + 1} 手停一手格式错误` };
      }
      // 自动停一手由引擎在重放时补出，最终与存储历史逐项比对。
      continue;
    }
    if (h.seat !== state.turnSeat) return { ok: false, error: `第 ${i + 1} 手行动方不符` };
    if (!h.action || h.action.action !== 'place' || !isCoord(h.action.at)) {
      return { ok: false, error: `第 ${i + 1} 手落点格式错误` };
    }
    const actions = legalActionsForSeat(state, state.turnSeat);
    const selected = actions.find((a) => actionsEqual(a, h.action));
    if (!selected) return { ok: false, error: `第 ${i + 1} 手落点非法` };
    const result = stepAction(state, state.turnSeat, selected);
    if (result) ended = true;
  }

  if (state.history.length !== history.length) {
    return { ok: false, error: '停一手/回合记录与引擎重算不一致' };
  }
  for (let i = 0; i < history.length; i++) {
    const actual = state.history[i];
    const recorded = history[i];
    if (recorded.turn !== actual.turn || recorded.seat !== actual.seat
        || recorded.side !== actual.side || recorded.pass !== actual.pass) {
      return { ok: false, error: `第 ${i + 1} 手记录与引擎重算不一致` };
    }
    if (actual.pass) {
      if (recorded.action != null || !Array.isArray(recorded.flipped) || recorded.flipped.length !== 0) {
        return { ok: false, error: `第 ${i + 1} 手停一手记录不符` };
      }
    } else {
      if (!recorded.action || recorded.action.action !== 'place'
          || !isCoord(recorded.action.at)
          || recorded.action.at[0] !== actual.action.at[0]
          || recorded.action.at[1] !== actual.action.at[1]) {
        return { ok: false, error: `第 ${i + 1} 手落点记录不符` };
      }
      if (!sameFlipped(actual.flipped, recorded.flipped)) {
        return { ok: false, error: `第 ${i + 1} 手翻子记录不符` };
      }
    }
  }

  return { ok: true, empty: false };
}

module.exports = { validateReversiReplay };
