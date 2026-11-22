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
      // The scanner has delivered this view. Reuse the engine's existing event
      // cursor so later views only construct newly emitted events.
      st.w.a.lastSeq = st.seq;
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

  // 可定位的媒体安排。场景段推进规则时间，停顿段只推进媒体时间，尾段固定终局。
  // 切档只替换当前位置之后的段，已展示事件继续使用原来的媒体起点。
  function createPlayback(options) {
    const opts = options || {};
    const TAIL_MS = 1200;
    let speed = opts.speed === undefined ? DEFAULT_SPEED : opts.speed;
    validateSpeed(speed);
    let endTick = Math.max(0, Math.floor(Number(opts.endTick) || 0));
    let final = !opts.live;
    let events = [];
    let segments = [];
    let anchors = new Map();
    let mediaMs = 0;
    let planRevision = 0;
    let state = 'ready';
    let pauseReason = null;
    let destroyed = false;
    let eventOrder;
    let reflectionTiming = new Map();
    let reflectionTicks = new Set();

    function planReflections() {
      reflectionTiming = new Map();
      reflectionTicks = new Set();
      for (const reflected of events.filter(ev => ev.type === 'reflect')) {
        const sameCast = ev => ev.stepTick === reflected.stepTick && ev.castId === reflected.castId
          && ev.spell === reflected.spell && (ev.entityId ?? null) === (reflected.entityId ?? null);
        const blocked = events.find(ev => sameCast(ev) && ev.type === 'blocked' && ev.reason === 'shield'
          && ev.actorSeat === reflected.targetSeat && ev.targetSeat === reflected.actorSeat);
        const release = blocked && events.find(ev => sameCast(ev) && ev.type === 'release' && ev.actorSeat === blocked.actorSeat);
        const hit = events.find(ev => sameCast(ev) && ['hit', 'blocked'].includes(ev.type)
          && ev.actorSeat === reflected.actorSeat && ev.targetSeat === reflected.targetSeat);
        if (!release || !blocked || !hit) continue;
        reflectionTicks.add(reflected.stepTick);
        reflectionTiming.set(release.eventId, { offset: 0, flightMs: 120, toEventId: blocked.eventId });
        reflectionTiming.set(blocked.eventId, { offset: 120 });
        reflectionTiming.set(reflected.eventId, { offset: 180, flightMs: 120,
          fromEventId: blocked.eventId, toEventId: hit.eventId });
        reflectionTiming.set(hit.eventId, { offset: 300 });
        for (const ev of events.filter(ev => ev.stepTick === reflected.stepTick)) {
          if (ev.type === 'statusChanged' && ev.castId === reflected.castId
            && ev.actorSeat === reflected.actorSeat && ev.targetSeat === reflected.targetSeat) {
            reflectionTiming.set(ev.eventId, { offset: 300 });
          }
          if (ev.type === 'statusChanged' && ev.targetSeat === reflected.actorSeat && ev.statusDelta?.shield?.after === 0) {
            reflectionTiming.set(ev.eventId, { offset: 120 });
          }
          if (ev.type === 'outcome') reflectionTiming.set(ev.eventId, { offset: 300 });
        }
      }
    }

    function validateSpeed(value) {
      if (!SPEEDS.includes(value)) throw new Error('不支持的播放速度');
    }

    function addEvents(list) {
      const before = events.length;
      const known = new Set(events.map((ev) => ev.eventId));
      for (const ev of Array.isArray(list) ? list : []) {
        if (!ev || ev.eventId === undefined || known.has(ev.eventId)) continue;
        const stepTick = Number(ev.stepTick === undefined ? ev.tick : ev.stepTick);
        if (!Number.isInteger(stepTick) || stepTick < 0) continue;
        events.push({ ...ev, stepTick });
        known.add(ev.eventId);
      }
      events.sort((a, b) => a.stepTick - b.stepTick || (Number(a.order) || 0) - (Number(b.order) || 0));
      if (events.length !== before) planReflections();
      return events.length !== before;
    }

    function endMediaMs() {
      return segments.length ? segments[segments.length - 1].mediaEnd : 0;
    }

    function sample(at) {
      let low = 0, high = segments.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (segments[mid].mediaEnd <= at) low = mid + 1;
        else high = mid;
      }
      const segment = segments[low];
      if (!segment) return { sceneMs: endTick * TICK_MS, tailMs: final ? TAIL_MS : 0 };
      const elapsed = at - segment.mediaStart;
      const duration = segment.mediaEnd - segment.mediaStart;
      return {
        sceneMs: segment.sceneStart + (segment.sceneEnd - segment.sceneStart) * elapsed / duration,
        tailMs: segment.tailStart + (segment.kind === 'tail' ? elapsed : 0),
        ...(segment.kind === 'reflection' ? { reflection: true } : {}),
      };
    }

    function sceneToMedia(sceneMs) {
      const target = Math.max(0, Math.min(endTick * TICK_MS, Number(sceneMs) || 0));
      if (target === 0) return 0;
      let low = 0, high = segments.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (segments[mid].sceneEnd < target) low = mid + 1;
        else high = mid;
      }
      const segment = segments[low];
      if (!segment) return endMediaMs();
      if (segment.sceneEnd === segment.sceneStart) return segment.mediaStart;
      const fraction = (target - segment.sceneStart) / (segment.sceneEnd - segment.sceneStart);
      return segment.mediaStart + fraction * (segment.mediaEnd - segment.mediaStart);
    }

    function rebuild(from, keepHold = false) {
      const activeReflection = segments.find(segment => segment.kind === 'reflection'
        && segment.mediaStart <= mediaMs && segment.mediaEnd > mediaMs);
      const activeHold = keepHold && segments.find((segment) => segment.kind === 'hold'
        && segment.mediaStart <= mediaMs && segment.mediaEnd > mediaMs);
      const reflectionElapsed = activeReflection ? mediaMs - sceneToMedia(from.sceneMs) : 0;
      const holdElapsed = activeHold ? mediaMs - sceneToMedia(from.sceneMs)
        - (reflectionTicks.has(from.sceneMs / TICK_MS - 1) ? 300 : 0) : 0;
      const retained = [];
      for (const segment of segments) {
        if (segment.mediaStart >= mediaMs) break;
        if (segment.mediaEnd <= mediaMs) retained.push(segment);
        else retained.push({ ...segment, mediaEnd: mediaMs, sceneEnd: from.sceneMs });
      }
      segments = retained;
      const pastAnchors = new Map(Array.from(anchors).filter((entry) => entry[1] <= mediaMs));
      const level = (spell) => {
        if (typeof opts.spellbook === 'function') return opts.spellbook(spell);
        return opts.spellbook && opts.spellbook[spell] ? opts.spellbook[spell].level : 1;
      };
      const schedule = buildSchedule(events.map((ev) => ({
        ...ev, tick: ev.stepTick,
        type: ev.type === 'outcome' && ((ev.over && ev.over.reason) || ev.reason || ev.endReason) === 'ko' ? 'ko' : ev.type,
        status: ev.status === true || !!(ev.statusDelta && Object.keys(ev.statusDelta).length),
      })), endTick, level);
      let cursor = mediaMs;
      const append = (kind, sceneStart, sceneEnd, duration, tailStart = 0) => {
        if (!(duration > 0)) return;
        segments.push({ kind, sceneStart, sceneEnd, mediaStart: cursor, mediaEnd: cursor + duration, tailStart });
        cursor += duration;
      };
      let scene = from.sceneMs;
      if (activeReflection) {
        append('reflection', scene, scene, Math.max(0, 300 - reflectionElapsed));
        if (speed === 'smart') append('hold', scene, scene, schedule.hold[scene / TICK_MS - 1]);
      }
      if (activeHold) append('hold', scene, scene, Math.max(0, schedule.hold[scene / TICK_MS - 1] - holdElapsed));
      while (scene < endTick * TICK_MS) {
        const tick = Math.floor(scene / TICK_MS);
        const boundary = (tick + 1) * TICK_MS;
        const rate = speed === 'smart' && schedule.rate[tick] < 1 ? SLOW : 1;
        append('scene', scene, boundary, (boundary - scene) / rate);
        scene = boundary;
        if (reflectionTicks.has(tick)) append('reflection', scene, scene, 300);
        if (speed === 'smart') append('hold', scene, scene, schedule.hold[tick]);
      }
      if (final) append('tail', scene, scene, TAIL_MS - from.tailMs, from.tailMs);
      anchors = new Map();
      for (const ev of events) {
        if (ev.stepTick >= endTick) continue;
        anchors.set(ev.eventId, pastAnchors.has(ev.eventId)
          ? pastAnchors.get(ev.eventId) : sceneToMedia((ev.stepTick + 1) * TICK_MS)
            + (reflectionTiming.get(ev.eventId)?.offset || 0));
      }
      planRevision++;
    }

    function position() {
      const current = sample(mediaMs);
      let phase = state;
      if (state === 'playing' && final && current.sceneMs === endTick * TICK_MS) phase = 'ending';
      const out = { planRevision, mediaMs, ...current, phase, pauseReason };
      if (eventOrder !== undefined) out.eventOrder = eventOrder;
      return out;
    }

    function peekMedia(ms) {
      const at = Math.max(0, Math.min(endMediaMs(), Number(ms) || 0));
      const future = sample(at);
      const phase = final && at >= endMediaMs() ? 'ended'
        : final && future.sceneMs === endTick * TICK_MS ? 'ending' : 'playing';
      return {planRevision, mediaMs: at, ...future, phase, pauseReason: null};
    }

    function advance(dtMs) {
      if (destroyed || state !== 'playing') return position();
      const delta = Math.max(0, Number(dtMs) || 0);
      if (delta > 250) {
        state = 'paused';
        pauseReason = 'stall';
        return position();
      }
      mediaMs = Math.min(endMediaMs(), mediaMs + delta * (speed === 'smart' ? 1 : speed));
      eventOrder = undefined;
      if (final && mediaMs >= endMediaMs()) state = 'ended';
      return position();
    }

    function seekMedia(ms) {
      if (destroyed) return position();
      mediaMs = Math.max(0, Math.min(endMediaMs(), Number(ms) || 0));
      eventOrder = undefined;
      state = 'paused';
      pauseReason = null;
      return position();
    }

    function setSpeed(value) {
      if (destroyed) return position();
      validateSpeed(value);
      if (speed === value) return position();
      const current = sample(mediaMs);
      speed = value;
      rebuild(current);
      return position();
    }

    function extend(update) {
      if (destroyed) return position();
      const next = update || {};
      const current = sample(mediaMs);
      const added = addEvents(next.events);
      const nextEndTick = Math.max(endTick, Math.floor(Number(next.endTick) || 0));
      const nextFinal = final || !!next.over;
      if (!added && nextEndTick === endTick && nextFinal === final) return position();
      endTick = nextEndTick;
      final = nextFinal;
      rebuild(current, true);
      return position();
    }

    function snapshot() {
      if (destroyed) return null;
      return {
        segments: segments.map(segment => ({ ...segment })),
        anchors: Array.from(anchors, entry => entry.slice()),
        events: JSON.parse(JSON.stringify(events)),
        mediaMs, speed, endTick, final, state, pauseReason, planRevision,
        ...(eventOrder === undefined ? {} : { eventOrder }),
      };
    }

    function restore(saved) {
      if (destroyed || !saved) return position();
      validateSpeed(saved.speed);
      segments = saved.segments.map(segment => ({ ...segment }));
      anchors = new Map(saved.anchors);
      events = JSON.parse(JSON.stringify(saved.events));
      planReflections();
      mediaMs = saved.mediaMs;
      eventOrder = saved.eventOrder;
      speed = saved.speed;
      endTick = saved.endTick;
      final = saved.final;
      state = saved.state;
      pauseReason = saved.pauseReason;
      planRevision = saved.planRevision;
      return position();
    }

    addEvents(opts.events);
    rebuild({ sceneMs: 0, tailMs: 0 });
    return {
      advance, setSpeed, seekMedia, position, peekMedia, extend, endMediaMs, sceneToMedia, snapshot, restore,
      seekState(n) {
        const tick = Math.max(0, Math.min(endTick, Math.floor(Number(n) || 0)));
        return seekMedia(sceneToMedia(tick * TICK_MS));
      },
      stepFrame() {
        if (sample(mediaMs).reflection) return seekMedia(mediaMs + TICK_MS);
        return this.seekState(Math.floor(sample(mediaMs).sceneMs / TICK_MS) + 1);
      },
      seekEvent(id) {
        if (destroyed || !anchors.has(id)) return position();
        seekMedia(anchors.get(id));
        eventOrder = events.find((ev) => ev.eventId === id).order;
        return position();
      },
      eventMediaMs: (id) => anchors.get(id),
      beamFlight(id) {
        const timing = reflectionTiming.get(id);
        return timing?.flightMs ? { ...timing } : null;
      },
      marks: () => events.filter((ev) => anchors.has(ev.eventId)).map((ev) => ({
        ...ev, sceneMs: (ev.stepTick + 1) * TICK_MS, mediaMs: anchors.get(ev.eventId),
      })),
      play() {
        if (!destroyed) {
          state = final && mediaMs >= endMediaMs() ? 'ended' : 'playing';
          pauseReason = null;
        }
        return position();
      },
      pause(reason = null) {
        if (!destroyed && state !== 'ended') { state = 'paused'; pauseReason = reason; }
        return position();
      },
      playing: () => !destroyed && state === 'playing',
      status: () => destroyed ? 'destroyed' : position().phase,
      destroy() {
        destroyed = true;
        if (state !== 'ended') state = 'paused';
      },
    };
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
    normalize, freshEvents, mapDecisions, scanReplay, buildSchedule, marks, createClock, createPlayback, captionFor,
  };
  root.WizardDirector = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
