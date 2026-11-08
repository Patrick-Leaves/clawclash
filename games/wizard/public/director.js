'use strict';
// 巫师对决 · 回放导播层（阶段 5）。纯逻辑，不碰 canvas，可在 Node 里单测。
// 职责：把回放记录预扫描成一张事件表，算出「哪一段该放慢、哪里该顿帧」，并提供
//   事件去重（回放模式下 buildView 会把未投递事件反复下发）、时间轴标记与字幕文案。
// 红线：导播只改变「真实时间里推进多少 tick」与停顿，绝不改变任何裁定；
//       所有判断都来自记录，不用 Date.now() / Math.random()。
(function (root) {
  const SLOW = 0.4;              // 慢放倍率（放慢窗口内）
  const TICK_MS = 100;           // 逻辑步进固定 100ms / tick
  const SPEEDS = ['smart', 0.25, 0.5, 1, 2];
  const DEFAULT_SPEED = 'smart';

  // ------------------------------------------------------------
  // 事件规范化
  // ------------------------------------------------------------
  // 视图事件 { time, type, who:'me'|'opponent', spell?, damage?, reason? }；
  // buildView(st,'a') 的 me 恒为左方 → who 直接映射成画面上的 left/right。
  // 事件发生的 tick = Math.round(time*10)（引擎内部 e.tick / 10 得到 time）。
  function normalize(viewEvent) {
    const ev = viewEvent || {};
    const out = {
      tick: Math.round((typeof ev.time === 'number' ? ev.time : 0) * 10),
      type: typeof ev.type === 'string' ? ev.type : '',
      side: ev.who === 'opponent' ? 'right' : 'left',
    };
    if (ev.spell !== undefined) out.spell = ev.spell;
    if (ev.damage !== undefined) out.damage = ev.damage;
    if (ev.reason !== undefined) out.reason = ev.reason;
    if (ev.status !== undefined) out.status = ev.status;
    return out;
  }

  // 回放模式下 buildView 每个 tick 都把「还没投递」的事件再给一遍（实测一局 17 次真实命中，
  // 渲染器会累计收到 3124 条 hit）。按「事件自己发生的 tick」过滤，保证每条只被消费一次。
  // step(st) 之后 st.tick 已经 +1，所以刚跑过的 tick 是 st.tick - 1。
  function freshEvents(view, tickJustRun) {
    const list = view && view.game && Array.isArray(view.game.events) ? view.game.events : [];
    const want = Math.round(Number(tickJustRun));
    const out = [];
    for (const ev of list) {
      if (Math.round((typeof ev.time === 'number' ? ev.time : 0) * 10) !== want) continue;
      out.push(normalize(ev));
    }
    return out;
  }

  // ------------------------------------------------------------
  // 决定日志 → 回放表（自 render.js 迁入：回放状态重建的唯一实现）
  // ------------------------------------------------------------
  function mapDecisions(log) {
    const map = new Map();
    for (const e of Array.isArray(log) ? log : []) {
      if (!Array.isArray(e) || !Number.isInteger(e[0])) continue;
      map.set(e[0] + ':' + e[1], e[2] === 'bid'
        ? { focus: e[3] }
        : { move: Array.isArray(e[2]) ? e[2].slice() : null, cast: Array.isArray(e[3]) ? [e[3][0], Array.isArray(e[3][1]) ? e[3][1].slice() : null] : null });
    }
    return map;
  }

  // ------------------------------------------------------------
  // 整局预扫描：按 createReplay 的 build() 方式独立重建一份状态跑到终局
  // ------------------------------------------------------------
  function scanReplay(payload, Engine) {
    const E = Engine || root.WizardEngine;
    if (!E || typeof E.initMatchState !== 'function' || typeof E.step !== 'function' || typeof E.buildView !== 'function') {
      throw new Error('导播层缺少巫师引擎（initMatchState / step / buildView）');
    }
    if (!payload || !Array.isArray(payload.rngLog) || !payload.spells || !Array.isArray(payload.spells.a) || !Array.isArray(payload.spells.b)) {
      throw new Error('回放数据不完整，无法预扫描');
    }
    const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
    const st = E.initMatchState({
      version: payload.version,
      spells: { a: payload.spells.a.slice(), b: payload.spells.b.slice() },
      leftSeat: payload.leftSeat,
      rngLog: rng,
      replay: mapDecisions(payload.decisionLog),
      maxTicks: payload.maxTicks || 900,
    });
    const events = [];
    while (!st.over) {
      E.step(st, null);
      for (const ev of freshEvents(E.buildView(st, 'a'), st.tick - 1)) {
        // 引擎事件只给 damage；「该咒有状态」（如石缚咒 0 伤害但定身）从参数表补标，
        // 让导播知道这种命中同样值得放慢。
        if (ev.type === 'hit' && ev.status === undefined) {
          const sp = st.book[ev.spell];
          if (sp && sp.status) ev.status = true;
        }
        events.push(ev);
      }
    }
    const endTick = st.tick;
    const over = st.over ? { winner: st.over.winner, reason: st.over.reason } : { winner: 'draw', reason: 'draw' };
    // 引擎不产出「击倒」事件，由导播在终局那一帧补一条合成事件（定格慢放用）
    if (over.reason === 'ko' && (over.winner === 'a' || over.winner === 'b')) {
      events.push({ tick: Math.max(0, endTick - 1), type: 'ko', side: over.winner === 'a' ? 'left' : 'right' });
    }
    const book = st.book;
    return { events, endTick, over, level: (spell) => (book[spell] ? book[spell].level : null) };
  }

  // ------------------------------------------------------------
  // 变速表：rate（每 tick 放慢倍率，默认 1）与 hold（每 tick 停顿毫秒）
  // ------------------------------------------------------------
  const HOLD_CHANT = 100, HOLD_HIT_LOW = 150, HOLD_HIT_TOP = 250;
  const HOLD_INTERRUPT = 200, HOLD_CLASH_END = 250, HOLD_KO = 300;
  // 放慢窗口（tick）。原则（spec §5.4）：普通走位、吟唱前摇不拖沓，只在关键瞬间放慢。
  //   chant 只留顿帧；hit 取 t-1…t+2（4 tick）；interrupt 取 t…t+1；ko 取 t-5…t。
  const WIN_HIT_BEFORE = 1, WIN_HIT_AFTER = 2, WIN_INTERRUPT_AFTER = 1;
  const WIN_CLASH_AFTER = 4, WIN_KO_BEFORE = 5;

  function buildSchedule(events, endTick, level) {
    const n = Math.max(0, Math.floor(Number(endTick) || 0));
    const rate = new Float32Array(n).fill(1);
    const hold = new Uint16Array(n);
    if (!n) return { rate, hold };
    const lv = typeof level === 'function' ? level : () => 1;
    const list = Array.isArray(events) ? events : [];
    const clamp = (v) => Math.max(0, Math.min(n - 1, Math.round(Number(v) || 0)));
    const slow = (from, to) => {
      const a = clamp(from), b = clamp(to);
      for (let i = a; i <= b; i++) if (rate[i] > SLOW) rate[i] = SLOW;
    };
    const holdAt = (tick, ms) => {
      const i = Math.round(Number(tick));
      if (!Number.isFinite(i) || i < 0 || i >= n || !(ms > 0)) return;
      if (hold[i] < ms) hold[i] = ms;
    };
    for (let k = 0; k < list.length; k++) {
      const ev = list[k];
      if (!ev) continue;
      const t = Math.round(Number(ev.tick) || 0);
      switch (ev.type) {
        case 'chant':
          // 吟唱不给放慢窗口：只顿一下，让字幕可读，但整体不拖时间。
          holdAt(t, HOLD_CHANT);
          break;
        case 'hit': {
          const dmg = Number(ev.damage);
          const notable = (Number.isFinite(dmg) && dmg > 0) || ev.status === true;
          if (!notable) break;
          slow(t - WIN_HIT_BEFORE, t + WIN_HIT_AFTER);
          holdAt(t, Number(lv(ev.spell)) === 3 ? HOLD_HIT_TOP : HOLD_HIT_LOW);
          break;
        }
        case 'interrupt':
          slow(t, t + WIN_INTERRUPT_AFTER);
          holdAt(t, HOLD_INTERRUPT);
          break;
        case 'clash': {
          let end = null;
          for (let j = k + 1; j < list.length; j++) {
            if (list[j] && list[j].type === 'clashEnd') { end = Math.round(Number(list[j].tick) || 0); break; }
          }
          if (end === null) { slow(t, n - 1); break; }
          slow(t, end + WIN_CLASH_AFTER);
          holdAt(end, HOLD_CLASH_END);
          break;
        }
        case 'ko':
          slow(t - WIN_KO_BEFORE, t);
          holdAt(t, HOLD_KO);
          break;
        default:
          // burn / bleed / blocked / charge / release / invalidCast … 不放慢、不顿帧
          break;
      }
    }
    return { rate, hold };
  }

  // ------------------------------------------------------------
  // 播放时钟：唯一决定「这一帧推进几个 tick、插值到哪」
  // ------------------------------------------------------------
  function createClock(schedule) {
    const rates = schedule && schedule.rate ? schedule.rate : null;
    const holds = schedule && schedule.hold ? schedule.hold : null;
    let curTick = 0, acc = 0, holdLeft = 0;
    const rateOf = (i) => {
      if (!rates || i < 0 || i >= rates.length) return 1;
      const r = rates[i];
      return r > 0 ? r : 1;
    };
    const holdOf = (i) => (holds && i >= 0 && i < holds.length ? holds[i] : 0);

    // 数字 speed：acc += dt*speed，忽略 rate 与 hold（用户手动选择倍速时不再自动变速）
    // 'smart'：先吃掉剩余顿帧，再按 rate[curTick] 累计；走完的 tick 若带 hold 就进入停顿并结束本帧
    function advance(dtMs, speed) {
      let left = Math.max(0, Number(dtMs) || 0);
      let steps = 0;
      if (typeof speed === 'number' && Number.isFinite(speed)) {
        acc += left * speed;
        while (acc >= TICK_MS) { acc -= TICK_MS; steps++; curTick++; }
        return { steps, alpha: Math.min(1, acc / TICK_MS) };
      }
      if (holdLeft > 0) {
        const used = Math.min(holdLeft, left);
        holdLeft -= used;
        left -= used;
      }
      while (left > 0) {
        const r = rateOf(curTick);
        const need = (TICK_MS - acc) / r;
        if (left >= need) {
          left -= need;
          acc = 0;
          steps++;
          curTick++;
          const h = holdOf(curTick - 1);
          if (h > 0) { holdLeft = h; break; }
        } else {
          acc += left * r;
          left = 0;
        }
      }
      return { steps, alpha: holdLeft > 0 ? 1 : Math.min(1, acc / TICK_MS) };
    }
    function reset(tick) {
      curTick = Math.max(0, Math.round(Number(tick) || 0));
      acc = 0;
      holdLeft = 0;
    }
    return { advance, reset, holding: () => holdLeft > 0, tick: () => curTick };
  }

  // ------------------------------------------------------------
  // 时间轴标记与字幕
  // ------------------------------------------------------------
  function marks(events, endTick) {
    const limit = Number.isFinite(Number(endTick)) ? Number(endTick) : Infinity;
    const list = Array.isArray(events) ? events : [];
    const out = [];
    const seen = new Set();
    for (const ev of list) {
      if (!ev) continue;
      const tick = Math.round(Number(ev.tick) || 0);
      if (tick < 0 || tick >= limit) continue;
      const kind = ev.type === 'chant' ? 'chant'
        : (ev.type === 'hit' || ev.type === 'interrupt') ? 'hit'
          : ev.type === 'clash' ? 'clash'
            : ev.type === 'ko' ? 'ko' : null;
      if (!kind) continue;
      const side = ev.side === 'right' ? 'right' : 'left';
      const key = tick + ':' + kind + ':' + side;
      if (seen.has(key)) continue;  // 同一帧同类同侧只留一个标记（clashEnd 不重复标）
      seen.add(key);
      out.push({ tick, kind, side });
    }
    return out.sort((a, b) => a.tick - b.tick);
  }

  function captionFor(ev, names, spellName) {
    if (!ev) return null;
    const nm = names || {};
    const nameOf = (side) => (side === 'right' ? (nm.right || '右方') : (nm.left || '左方'));
    const spellOf = (id) => {
      if (typeof spellName === 'function') {
        const s = spellName(id);
        return s === undefined || s === null || s === '' ? String(id) : String(s);
      }
      return String(id);
    };
    const side = ev.side === 'right' ? 'right' : 'left';
    switch (ev.type) {
      case 'chant': return { slot: side, text: nameOf(side) + ' · ' + spellOf(ev.spell) };
      case 'interrupt': return { slot: side, text: nameOf(side) + '的' + spellOf(ev.spell) + '被打断' };
      case 'clash': return { slot: 'center', text: '光束对撞 · 角力开始' };
      case 'clashEnd':
        return ev.reason === 'tie'
          ? { slot: 'center', text: '光束对撞：两败俱伤' }
          : { slot: 'center', text: nameOf(side) + ' 角力取胜' };
      case 'ko': return { slot: 'center', text: nameOf(side) + ' 击倒对手' };
      default: return null;
    }
  }

  const api = {
    SLOW, TICK_MS, SPEEDS, DEFAULT_SPEED,
    normalize, freshEvents, mapDecisions, scanReplay, buildSchedule, marks, createClock, captionFor,
  };
  root.WizardDirector = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
