'use strict';

// 回放载荷的结构校验。回放来自数据库/网络，不能把它当成引擎已经产生的可信日志：
// 先限制大小、帧号与决定值，再交给 engine.replayFrom 做确定性重算。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./spellbook'));
  else root.WizardReplayValidate = factory(root.WizardSpellbook);
})(typeof self !== 'undefined' ? self : this, function (S) {

const MAX_TICKS = 900;
const DECIDE_EVERY = 3;
const STAGE_W = 18000;
const STAGE_H = 6000;
const MOVE_LIMIT = 1000;
const BID_MAX = 3;
const MAX_DECISIONS = 2 * Math.ceil(MAX_TICKS / DECIDE_EVERY);

function fail(message) { throw new Error('回放校验失败：' + message); }
function finiteInteger(v) { return Number.isInteger(v) && Number.isFinite(v); }
function finiteNumber(v) { return typeof v === 'number' && Number.isFinite(v); }

function validateSpells(version, spells) {
  if (!Array.isArray(spells) || spells.length !== 6 || new Set(spells).size !== 6) fail('本命咒格式不正确');
  const book = S.book(version);
  const perLevel = { 1: 0, 2: 0, 3: 0 };
  for (const id of spells) {
    if (typeof id !== 'string' || !book[id]) fail('本命咒包含未知咒语');
    perLevel[book[id].level]++;
  }
  if (perLevel[1] !== 2 || perLevel[2] !== 2 || perLevel[3] !== 2) fail('本命咒必须每级恰好 2 个');
}

function validateMove(move) {
  if (move == null) return;
  if (!Array.isArray(move) || move.length !== 2 || !move.every(finiteInteger)) fail('move 格式不正确');
  if (move.some((v) => v < -MOVE_LIMIT || v > MOVE_LIMIT) || (move[0] === 0 && move[1] === 0)) fail('move 超出范围');
}

function validateAim(aim) {
  if (!Array.isArray(aim) || aim.length !== 2 || !aim.every(finiteInteger)) fail('瞄准点格式不正确');
  if (aim[0] < 0 || aim[0] > STAGE_W || aim[1] < 0 || aim[1] > STAGE_H) fail('瞄准点超出舞台范围');
}

function validateCast(cast, spells, version) {
  if (cast == null) return;
  if (!Array.isArray(cast) || cast.length !== 2 || typeof cast[0] !== 'string') fail('施法记录格式不正确');
  const spell = S.book(version)[cast[0]];
  if (!spell || !spells.includes(cast[0])) fail('施放了不属于本命咒的咒语');
  const aim = cast[1];
  const needsAim = spell.type !== 'self' && spell.type !== 'summon';
  if (needsAim) {
    // 缺少瞄准点是合法的「无效施法」记录：正式引擎会记 invalidCast，
    // 对局继续，回放必须保留这条决定而不能把历史记录误判为损坏。
    if (aim != null) validateAim(aim);
  } else if (aim != null) {
    fail('自身/召唤类咒语不应带瞄准点');
  }
}

function validateReplayRecord(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) fail('回放记录格式不正确');
  if (!Number.isInteger(rec.version) || ![1, 2].includes(rec.version)) fail('使用了未知的规则版本');
  const book = S.book(rec.version); // 确认规则版本在咒语库中存在
  void book;
  if (!Array.isArray(rec.decisionLog)) fail('缺少 decisionLog');
  if (!Array.isArray(rec.rngLog)) fail('缺少 rngLog');
  if (!rec.spells || !Array.isArray(rec.spells.a) || !Array.isArray(rec.spells.b)) fail('缺少本命咒');
  validateSpells(rec.version, rec.spells.a);
  validateSpells(rec.version, rec.spells.b);
  if (rec.leftSeat !== 'a' && rec.leftSeat !== 'b') fail('leftSeat 不正确');
  const maxTicks = rec.maxTicks === undefined ? MAX_TICKS : rec.maxTicks;
  if (!Number.isInteger(maxTicks) || maxTicks < 1 || maxTicks > MAX_TICKS) fail('maxTicks 超出范围');
  if (rec.decisionLog.length > 2 * Math.ceil(maxTicks / DECIDE_EVERY) || rec.decisionLog.length > MAX_DECISIONS) fail('decisionLog 过长');
  // 每帧可能同时推进多个区域/命中随机流；给真实对局留余量，但仍保持线性上界。
  if (rec.rngLog.length > maxTicks * 32) fail('rngLog 过长');
  for (const v of rec.rngLog) if (!finiteInteger(v) || v < 0 || v > 7) fail('引擎随机日志格式不正确');

  const owned = { a: rec.spells.a, b: rec.spells.b };
  let lastTick = -1;
  let lastSeat = null;
  const seen = new Set();
  for (const entry of rec.decisionLog) {
    if (!Array.isArray(entry) || (entry.length !== 4) || !finiteInteger(entry[0]) || (entry[1] !== 'a' && entry[1] !== 'b')) fail('决定帧格式错误');
    const [tick, seat, action, value] = entry;
    if (tick < 0 || tick >= maxTicks || tick % DECIDE_EVERY !== 0) fail('决定帧 tick 超出范围');
    const key = tick + ':' + seat;
    if (seen.has(key)) fail('决定帧重复');
    seen.add(key);
    if (tick < lastTick || (tick === lastTick && lastSeat === 'b')) fail('决定帧必须按 tick 与座位有序');
    if (tick !== lastTick) { lastTick = tick; lastSeat = null; }
    if (lastSeat === 'a' && seat === 'a') fail('决定帧必须按座位有序');
    lastSeat = seat;

    if (action === 'bid') {
      if (!finiteInteger(value) || value < 0 || value > BID_MAX) fail('角力出价超出范围');
      continue;
    }
    validateMove(action);
    validateCast(value, owned[seat], rec.version);
  }
  return true;
}

  return {
  MAX_TICKS,
  DECIDE_EVERY,
  STAGE_W,
  STAGE_H,
  MOVE_LIMIT,
  BID_MAX,
  validateReplayRecord,
  validateWizardReplay: validateReplayRecord,
  };
});
