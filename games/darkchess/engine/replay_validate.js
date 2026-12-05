'use strict';
// 存储回放校验：用暗棋引擎从存储的开局布局 + seed 重放整条棋谱。
// 只信任引擎重算出的动作/吃子/翻子，不信任存储记录里的派生字段。
const core = require('./rules_core');
const { presentationFrame } = require('./presentation');
const {
  otherSeat, actionsEqual, legalActionsForSeat,
  initMatchState, stepPass, stepAction,
} = require('./engine');

const MAX_HISTORY = 4000;

function isCoord(v) {
  return Array.isArray(v) && v.length === 2
    && Number.isInteger(v[0]) && Number.isInteger(v[1])
    && v[0] >= 0 && v[0] < core.WIDTH && v[1] >= 0 && v[1] < core.HEIGHT;
}

function isPiece(p) {
  return !!p && typeof p === 'object'
    && (p.side === 'black' || p.side === 'red')
    && Object.prototype.hasOwnProperty.call(core.KIND_POWER, p.kind)
    && p.power === core.KIND_POWER[p.kind]
    && typeof p.hidden === 'boolean';
}

function isLayout(board) {
  if (!Array.isArray(board) || board.length !== core.WIDTH) return false;
  for (let x = 0; x < core.WIDTH; x++) {
    if (!Array.isArray(board[x]) || board[x].length !== core.HEIGHT) return false;
    for (let y = 0; y < core.HEIGHT; y++) {
      const cell = board[x][y];
      if (cell !== null && !isPiece(cell)) return false;
    }
  }
  return true;
}

function samePiece(a, b) {
  if (a == null || b == null) return a == null && b == null;
  return a.side === b.side && a.kind === b.kind && a.power === b.power
    && (a.hidden === undefined || b.hidden === undefined || a.hidden === b.hidden);
}

function sameBoard(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let x = 0; x < a.length; x++) {
    if (!Array.isArray(a[x]) || !Array.isArray(b[x]) || a[x].length !== b[x].length) return false;
    for (let y = 0; y < a[x].length; y++) {
      if (!samePiece(a[x][y], b[x][y])) return false;
    }
  }
  return true;
}

function capturedKey(c) {
  return `${c.x},${c.y},${c.side},${c.kind},${c.power}`;
}

function sameCaptured(actual, recorded) {
  if (!Array.isArray(recorded) || actual.length !== recorded.length) return false;
  const actualKeys = actual.map(capturedKey).sort();
  const recordedKeys = [];
  for (const c of recorded) {
    if (!c || typeof c !== 'object' || !Number.isInteger(c.x) || !Number.isInteger(c.y)) return false;
    if (!isCoord([c.x, c.y]) || !isPiece({ ...c, hidden: c.hidden === undefined ? false : c.hidden })) return false;
    recordedKeys.push(capturedKey(c));
  }
  recordedKeys.sort();
  return actualKeys.every((k, i) => k === recordedKeys[i]);
}

function sameRevealed(actual, recorded) {
  if (actual == null || recorded == null) return actual == null && recorded == null;
  if (typeof recorded !== 'object') return false;
  return recorded.side === actual.side && recorded.kind === actual.kind && recorded.power === actual.power
    && (recorded.x === undefined || recorded.x === actual.x)
    && (recorded.y === undefined || recorded.y === actual.y);
}

function actionShapeOk(action) {
  if (!action || typeof action !== 'object') return false;
  if (action.action === 'flip') return isCoord(action.at);
  if (action.action === 'move') return isCoord(action.from) && isCoord(action.to);
  return false;
}

function validateDarkReplay(initialLayout, history, seed, withPresentation = false) {
  if (!Array.isArray(history)) return { ok: false, error: '棋谱格式错误' };
  if (history.length > MAX_HISTORY) return { ok: false, error: '棋谱过长' };
  if (initialLayout == null) {
    return history.length === 0
      ? { ok: true, empty: true }
      : { ok: false, error: '缺少开局棋盘' };
  }
  if (!isLayout(initialLayout)) return { ok: false, error: '开局棋盘格式错误' };
  const presentation = withPresentation ? {
    initial: presentationFrame({ board: initialLayout, colorOf: {}, phase: 'determining' }, null),
    frames: [],
  } : null;

  let state = null;
  if (Number.isInteger(seed)) {
    const candidate = initMatchState(seed);
    if (!sameBoard(candidate.initialBoard, initialLayout)) {
      return { ok: false, error: '开局棋盘与种子不一致' };
    }
    state = candidate;
  } else {
    if (history.length === 0) return { ok: true, empty: true, ...(presentation ? { presentation } : {}) };
    const first = history[0];
    if (!first || (first.seat !== 'a' && first.seat !== 'b')) {
      return { ok: false, error: '首手座位非法' };
    }
    state = {
      board: core.cloneBoard(initialLayout), phase: 'determining', colorOf: {}, pendingFlips: [],
      turnSeat: first.seat, turnNumber: 1, noCaptureCount: 0, rng: () => 0.5,
      history: [], lastWasPass: false, initialBoard: core.cloneBoard(initialLayout),
    };
  }

  let status = null;
  for (let i = 0; i < history.length; i++) {
    if (status) return { ok: false, error: `第 ${i + 1} 手在终局后` };
    const h = history[i];
    if (!h || typeof h !== 'object') return { ok: false, error: `第 ${i + 1} 手格式错误` };
    if (h.turn !== i + 1) return { ok: false, error: `第 ${i + 1} 手回合号不符` };
    if (h.seat !== state.turnSeat) return { ok: false, error: `第 ${i + 1} 手行动方不符` };
    if (typeof h.pass !== 'boolean') return { ok: false, error: `第 ${i + 1} 手 pass 字段非法` };
    if (!Array.isArray(h.captured)) return { ok: false, error: `第 ${i + 1} 手吃子记录格式错误` };

    if (h.pass) {
      if (h.action != null) return { ok: false, error: `第 ${i + 1} 手停一手不应带动作` };
      if (h.captured.length !== 0) return { ok: false, error: `第 ${i + 1} 手停一手不应带吃子` };
      if (h.revealed != null) return { ok: false, error: `第 ${i + 1} 手停一手不应带翻子` };
      const actions = legalActionsForSeat(state, state.turnSeat);
      if (actions.length > 0) return { ok: false, error: `第 ${i + 1} 手有合法动作却停一手` };
      status = stepPass(state);
    } else {
      if (!actionShapeOk(h.action)) return { ok: false, error: `第 ${i + 1} 手动作格式错误` };
      const actions = legalActionsForSeat(state, state.turnSeat);
      const selected = actions.find((a) => actionsEqual(a, h.action));
      if (!selected) return { ok: false, error: `第 ${i + 1} 手动作非法` };
      const len = state.history.length;
      status = stepAction(state, state.turnSeat, selected);
      const recorded = state.history[len];
      if (!sameCaptured(recorded.captured, h.captured)) {
        return { ok: false, error: `第 ${i + 1} 手吃子记录不符` };
      }
      if (!sameRevealed(recorded.revealed, h.revealed)) {
        return { ok: false, error: `第 ${i + 1} 手翻子记录不符` };
      }
    }
    if (presentation) presentation.frames.push(presentationFrame(state, h.action));
  }

  return { ok: true, empty: history.length === 0, ...(presentation ? { presentation } : {}) };
}

module.exports = { validateDarkReplay };
