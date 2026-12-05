'use strict';
// 巫师对决对局引擎（规则 v1.0）。一帧 = 0.1 秒；每 3 帧询问一次脚本；一帧严格按 7 步结算（§七）：
//   1 决策 → 2 移动 → 3 吟唱放出（含光束对撞）→ 4 飞弹 → 5 区域与持续伤害 → 6 计时 → 7 胜负。
// 内部全部是毫格 / 帧整数；交给脚本的视图换算成格 / 秒，且坐标翻转成「自己在左半场」。
// 对外暴露单帧原语（initMatchState / step / buildView / finalOutcome）与整场 playMatch，
// Node 子进程对局、离线平衡模拟、浏览器回放都用同一套推进逻辑。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./fixed'), require('./spellbook'), require('./replay_validate'));
  else root.WizardEngine = factory(root.WizardFixed, root.WizardSpellbook, root.WizardReplayValidate || null);
})(typeof self !== 'undefined' ? self : this, function (F, S, ReplayValidate) {
  const W = 18000, H = 6000, MID = 9000, R = 400, BEAM_HALF = 200;
  const X_BOUNDS = { left: [400, 8600], right: [9400, 17600] };
  const Y_BOUNDS = [400, 5600];
  const SPEED = 300, CHANT_FACTOR = 600, SHIELD_FACTOR = 500;
  const MAX_TICKS = 900, DECIDE_EVERY = 3;
  const FOCUS_START = 5, FOCUS_MAX = 10, FOCUS_EVERY = 30;
  const CLASH_ROUNDS = 5, CLASH_BID_MAX = 3, CLASH_BONUS = 5;
  const MOVE_LIMIT_MS = 3000, DEFAULT_SIDE_BUDGET_MS = 15000;
  const TIMED = ['stun', 'hang', 'dance', 'disarm', 'silence', 'petrify'];
  const INTERRUPTING = ['stun', 'hang', 'dance', 'disarm', 'silence', 'petrify'];
  const DIRS8 = [[1000, 0], [707, 707], [0, 1000], [-707, 707], [-1000, 0], [-707, -707], [0, -1000], [707, -707]];
  const FAIL = typeof Symbol === 'function' ? Symbol('wizardFail') : '__wizardFail';
  // 表现采集完全置于规则状态之外，避免改变原编号、随机流与脚本可见事件。
  const PRESENTATION = new WeakMap();

  function presentationCopy(value) {
    if (Array.isArray(value)) return value.map(presentationCopy);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, presentationCopy(item)]));
    return value;
  }

  function presentationEvent(st, detail) {
    const capture = PRESENTATION.get(st);
    if (!capture || !capture.current) return;
    capture.current.events.push(presentationCopy({
      ...detail, eventId: ++capture.nextEvent, stepTick: st.tick,
      phase: capture.phase, order: capture.current.events.length,
    }));
  }

  function presentationCast(st, w, create) {
    const capture = PRESENTATION.get(st);
    if (!capture) return null;
    if (create) capture.cast[w.seat] = ++capture.nextCast;
    return capture.cast[w.seat] || null;
  }

  function presentationZone(st, zone) {
    const capture = PRESENTATION.get(st);
    if (!capture) return null;
    if (!capture.entities.has(zone)) capture.entities.set(zone, { entityId: 'z' + ++capture.nextZone, castId: presentationCast(st, st.w[zone.owner]) });
    return capture.entities.get(zone);
  }

  function presentationSnapshot(st) {
    const capture = PRESENTATION.get(st);
    const actors = {};
    for (const seat of ['a', 'b']) {
      const w = st.w[seat];
      actors[seat] = {
        seat, side: w.side, pos: [w.x, w.y], hp: w.hp, focus: w.focus,
        spells: w.spells.slice(), cooldowns: { ...w.cd }, status: { ...w.st },
        casting: w.chant ? { spell: w.chant.spell, castId: presentationCast(st, w),
          startTick: w.chant.start, releaseTick: w.chant.release, aim: presentationCopy(w.chant.aim) } : null,
        shield: w.shield,
        shieldCastId: capture.shieldCast[w.seat] || null,
        guardian: w.guardian ? { ...presentationCopy(w.guardian), castId: capture.guardianCast[w.seat] || null } : null,
        bleed: w.bleed ? { ...presentationCopy(w.bleed), castId: capture.entities.get(w.bleed)?.castId || null } : null,
      };
    }
    return {
      actors,
      projectiles: st.projectiles.map((p) => ({
        id: p.id, owner: p.owner, spell: p.spell, pos: [p.x, p.y], from: [p.sx, p.sy], aim: [p.ax, p.ay],
        born: p.born, speed: p.speed, radius: p.radius, range: p.range, dist: p.dist,
        castId: capture.entities.get(p)?.castId || null,
      })),
      zones: st.zones.map((z) => ({ id: presentationZone(st, z).entityId, owner: z.owner, spell: z.spell,
        center: [z.x, z.y], start: z.start ?? null, end: z.end ?? null, land: z.land ?? null, radius: z.radius,
        castId: presentationZone(st, z).castId })),
      clash: st.clash ? { round: st.clash.round, total: { ...st.clash.total }, beam: presentationCopy(capture.clashBeam) } : null,
      over: presentationCopy(st.over),
    };
  }

  function presentationPhase(st, phase) {
    const capture = PRESENTATION.get(st);
    if (!capture) return;
    if (capture.displayOnly) {
      if (phase === 'movement') capture.current.phases.push({ phase,
        actors: Object.fromEntries(['a', 'b'].map(seat => [seat, { pos: [st.w[seat].x, st.w[seat].y] }])),
      });
      return;
    }
    capture.current.phases.push({ phase, ...presentationSnapshot(st) });
  }

  function presentationStatus(st, w) {
    if (!PRESENTATION.has(st)) return null;
    return { ...w.st, shield: w.shield, guardian: presentationCopy(w.guardian), bleed: presentationCopy(w.bleed) };
  }

  function presentationStatusDelta(before, after) {
    if (!before) return {};
    const delta = {};
    for (const key of Object.keys(before)) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) delta[key] = { before: before[key], after: after[key] };
    }
    return delta;
  }

  function presentationStatusChanged(st, w, before, detail = {}) {
    if (!before) return;
    const statusDelta = presentationStatusDelta(before, presentationStatus(st, w));
    if (Object.keys(statusDelta).length) presentationEvent(st, { type: 'statusChanged', targetSeat: w.seat, statusDelta, ...detail });
  }

  function presentationEntityEnd(st, entity, kind, endReason, detail = {}) {
    const capture = PRESENTATION.get(st);
    if (!capture) return;
    const metadata = kind === 'zone' ? presentationZone(st, entity) : capture.entities.get(entity);
    presentationEvent(st, { type: 'entityEnd', entityKind: kind, entityId: kind === 'zone' ? metadata.entityId : entity.id,
      castId: metadata?.castId || null, actorSeat: entity.owner, spell: entity.spell,
      contact: [entity.x, entity.y], radius: entity.radius, endReason, ...detail });
  }

  function takePresentationStep(st) {
    const capture = PRESENTATION.get(st);
    return capture && capture.queue.length ? capture.queue.shift() : null;
  }

  const otherSeat = (s) => (s === 'a' ? 'b' : 'a');
  const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededRandomSources(seed) {
    const engineRng = mulberry32((seed ^ 0x2F6B1C3D) >>> 0);
    return {
      engine: (n) => Math.floor(engineRng() * n),
      a: mulberry32((seed ^ 0x5E3DA2B5) >>> 0),
      b: mulberry32((seed ^ 0x9C7E11D3) >>> 0),
    };
  }

  // 引擎自己的随机（座位、乱舞方向、魔焰蔓延）：记录成整数日志，回放时按日志重现、无需种子
  function engineChoice(st, n) {
    if (st.rngReplay) {
      const v = st.rngReplay.shift();
      if (!Number.isInteger(v) || v < 0 || v >= n) throw new Error('引擎随机结果日志不匹配');
      return v;
    }
    const v = st.pickRandomInt(n);
    st.rngLog.push(v);
    return v;
  }

  function newWizard(seat, side, pos, spells) {
    return {
      seat, side, x: pos[0], y: pos[1], hp: 100, focus: FOCUS_START,
      spells, cd: Object.fromEntries(spells.map((id) => [id, 0])),
      chant: null, move: null,
      st: { stun: 0, hang: 0, dance: 0, disarm: 0, silence: 0, petrify: 0, slowT: 0, slowF: 1000 },
      bleed: null, shield: 0, guardian: null, locked: false,
      dmgDealt: 0, hits: 0, lastSeq: 0, usedMs: 0,
    };
  }

  // options: { seed, spells:{a,b}, leftSeat?, pos?:{a,b}（毫格，测试用）, maxTicks?, version?, rngLog?（回放）, log?,
  //            book?（试验参数表，仅离线平衡模拟用）,
  //            randomSources?（仅受信执行任务提供：engine(n) 返回整数，a/b 返回 [0,1)） }
  function initMatchState(o) {
    const version = o.version || S.LATEST;
    const book = o.book || S.book(version);
    const seed = Number.isInteger(o.seed) ? o.seed : 0;
    const randomSources = o.randomSources || seededRandomSources(seed);
    const st = {
      version, book, seed, tick: 0, maxTicks: o.maxTicks || MAX_TICKS, over: null, clash: null,
      projectiles: [], zones: [], events: [], seq: 0, nextId: 1,
      pickRandomInt: randomSources.engine,
      rngLog: [], rngReplay: Array.isArray(o.rngLog) ? o.rngLog.slice() : null,
      rngOf: { a: randomSources.a, b: randomSources.b },
      stats: { clashes: 0, chants: [0, 0, 0, 0], interrupts: [0, 0, 0, 0], invalidCasts: 0,
        spell: Object.fromEntries(Object.keys(book).map((id) => [id, { cast: 0, release: 0, hit: 0, blocked: 0, intr: 0 }])) },
      log: o.log ? [] : null, replay: o.replay || null, w: {},
    };
    const drawn = !(o.leftSeat === 'a' || o.leftSeat === 'b');
    st.seatDrawn = drawn;
    const leftSeat = drawn ? (engineChoice(st, 2) === 0 ? 'a' : 'b') : o.leftSeat;
    st.leftSeat = leftSeat;
    for (const seat of ['a', 'b']) {
      const spells = o.spells?.[seat];
      S.validateSpells(version, spells, book);
      const side = seat === leftSeat ? 'left' : 'right';
      const pos = (o.pos && o.pos[seat]) || (side === 'left' ? [3000, 3000] : [15000, 3000]);
      st.w[seat] = newWizard(seat, side, pos.slice(), spells.slice());
    }
    if (o.capturePresentation) {
      const capture = { queue: [], current: null, phase: null, displayOnly: o.capturePresentation === 'display', nextEvent: 0, nextCast: 0, nextZone: 0,
        cast: {}, entities: new WeakMap(), guardianCast: {}, shieldCast: {}, clashBeam: null };
      PRESENTATION.set(st, capture);
      capture.queue.push({ kind: 'initial', schemaVersion: 1, version, leftSeat, completedSteps: 0, finalSnapshot: presentationSnapshot(st) });
    }
    return st;
  }

  function event(st, e, detail = {}) {
    e.seq = ++st.seq;
    e.tick = st.tick;
    st.events.push(e);
    presentationEvent(st, { ...e, actorSeat: e.seat, ...detail });
  }

  function clampWizard(w) {
    const xb = X_BOUNDS[w.side];
    w.x = Math.min(xb[1], Math.max(xb[0], w.x));
    w.y = Math.min(Y_BOUNDS[1], Math.max(Y_BOUNDS[0], w.y));
  }
  const clampStage = (x, y) => [Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y))];
  // 眩晕、倒吊、乱舞、石缚（原著的全身束缚）期间不询问脚本
  const canBeAsked = (w) => w.st.stun === 0 && w.st.hang === 0 && w.st.dance === 0 && w.st.petrify === 0;

  // ---------- 脚本视图 ----------
  const PUBLIC_BOOK = new WeakMap();   // 参数表对象 → 冻结的脚本视角参数表
  function deepFreeze(o) {
    for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
    return Object.freeze(o);
  }
  function publicBook(book) {
    if (PUBLIC_BOOK.has(book)) return PUBLIC_BOOK.get(book);
    const out = {};
    for (const [id, s] of Object.entries(book)) {
      const p = { level: s.level, type: s.type, name: s.name, chant: s.chant / 10, cooldown: s.cd / 10, damage: s.dmg || 0 };
      if (s.speed) p.speed = s.speed / 100;
      if (s.radius) p.radius = s.radius / 1000;
      if (s.range) p.range = s.range / 1000;
      if (s.knock) p.knockback = s.knock / 1000;
      if (s.wallBonus) p.wallBonus = s.wallBonus;
      if (s.status) p.status = Object.fromEntries(Object.entries(s.status).map(([k, v]) => [k, v / 10]));
      if (s.slow) p.slow = { factor: s.slow.factor / 1000, time: s.slow.ticks / 10 };
      if (s.bleed) p.bleed = { damage: s.bleed.dmg, every: s.bleed.every / 10, times: s.bleed.times };
      if (s.duration) p.duration = s.duration / 10;
      if (s.charges) p.charges = s.charges;
      if (s.charge) p.charge = { damage: s.charge.dmg, speed: s.charge.speed / 100, radius: s.charge.radius / 1000, knockback: s.charge.knock / 1000 };
      if (s.flight) p.flight = s.flight / 10;
      if (s.tickDmg) Object.assign(p, { tickDamage: s.tickDmg, every: s.every / 10, spreadEvery: s.spreadEvery / 10, spreadDistance: s.spreadDist / 1000 });
      out[id] = p;
    }
    const frozen = deepFreeze(out);
    PUBLIC_BOOK.set(book, frozen);
    return frozen;
  }

  // 脚本可用的几何小工具（脚本视角的格坐标，浮点即可，不参与引擎判定）
  function segPointDist(ax, ay, bx, by, px, py) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }
  const RULES = deepFreeze({
    dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); },
    beamHits(from, aim, point, range) {
      const dx = aim[0] - from[0], dy = aim[1] - from[1];
      const len = Math.hypot(dx, dy);
      if (!len) return false;
      let tMax = Infinity;
      if (dx > 0) tMax = Math.min(tMax, (18 - from[0]) / dx); else if (dx < 0) tMax = Math.min(tMax, -from[0] / dx);
      if (dy > 0) tMax = Math.min(tMax, (6 - from[1]) / dy); else if (dy < 0) tMax = Math.min(tMax, -from[1] / dy);
      if (isFiniteNum(range)) tMax = Math.min(tMax, range / len);
      return segPointDist(from[0], from[1], from[0] + dx * tMax, from[1] + dy * tMax, point[0], point[1]) <= 0.6;
    },
    projectileEta(p, point) {
      const rx = point[0] - p.pos[0], ry = point[1] - p.pos[1];
      const vx = p.vel[0], vy = p.vel[1];
      const r = p.radius + 0.4;
      const a = vx * vx + vy * vy;
      if (!a) return rx * rx + ry * ry <= r * r ? 0 : null;
      // |r - v t| = R 的最小非负解
      const b = -2 * (rx * vx + ry * vy), c = rx * rx + ry * ry - r * r;
      if (c <= 0) return 0;
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t < 0) return null;
      if (isFiniteNum(p.rangeLeft) && Math.sqrt(a) * t > p.rangeLeft + r) return null;
      return t;
    },
  });

  function buildView(st, seat) {
    const w = st.w[seat], o = st.w[otherSeat(seat)];
    const flip = w.side === 'right';
    const fx = (x) => (flip ? W - x : x) / 1000;
    const fy = (y) => y / 1000;
    const book = st.book;
    const wizView = (x) => ({
      pos: [fx(x.x), fy(x.y)], hp: x.hp, focus: x.focus,
      spells: x.spells.map((id) => ({ id, level: book[id].level, name: book[id].name, cooldown: x.cd[id] / 10 })),
      status: {
        stun: x.st.stun / 10, hang: x.st.hang / 10, dance: x.st.dance / 10, disarm: x.st.disarm / 10,
        silence: x.st.silence / 10, petrify: x.st.petrify / 10,
        bleed: x.bleed ? (x.bleed.next - st.tick + (x.bleed.left - 1) * x.bleed.every) / 10 : 0,
        slow: { factor: x.st.slowT > 0 ? x.st.slowF / 1000 : 1, time: x.st.slowT / 10 },
      },
      casting: x.chant ? {
        spell: x.chant.spell,
        aim: x.chant.aim ? [fx(x.chant.aim[0]), fy(x.chant.aim[1])] : null,
        releaseIn: (x.chant.release - st.tick) / 10,
      } : null,
      shield: x.shield / 10,
      guardian: x.guardian ? { time: (x.guardian.expire - st.tick) / 10, charges: x.guardian.charges } : null,
      locked: x.locked,
    });
    const projectiles = st.projectiles.map((p) => {
      const dx = p.ax - p.sx, dy = p.ay - p.sy, len = F.isqrt(dx * dx + dy * dy) || 1;
      const vx = (dx * p.speed) / len / 100, vy = (dy * p.speed) / len / 100;
      return {
        owner: p.owner === seat ? 'me' : 'opponent', spell: p.spell, pos: [fx(p.x), fy(p.y)],
        vel: [flip ? -vx : vx, vy], radius: p.radius / 1000, rangeLeft: (p.range - p.dist) / 1000,
      };
    });
    const zones = st.zones.map((z) => ({
      owner: z.owner === seat ? 'me' : 'opponent', spell: z.spell, center: [fx(z.x), fy(z.y)], radius: z.radius / 1000,
      landsIn: z.spell === 'blast' ? (z.land - st.tick) / 10 : 0,
      timeLeft: z.spell === 'blast' ? (z.land - st.tick) / 10 : (z.end - st.tick) / 10,
    }));
    const events = st.events.filter((e) => e.seq > w.lastSeq).map((e) => {
      const v = { time: e.tick / 10, type: e.type, who: e.seat === seat ? 'me' : 'opponent' };
      if (e.spell) v.spell = e.spell;
      if (e.damage !== undefined) v.damage = e.damage;
      if (e.status) v.status = e.status;
      if (e.reason) v.reason = e.reason;
      return v;
    });
    const xb = X_BOUNDS.left;
    return {
      me: wizView(w), opponent: wizView(o),
      game: {
        tick: st.tick, time: st.tick / 10, timeLimit: st.maxTicks / 10,
        stage: { w: W / 1000, h: H / 1000, midline: MID / 1000, myX: [xb[0] / 1000, xb[1] / 1000], oppX: [X_BOUNDS.right[0] / 1000, X_BOUNDS.right[1] / 1000], y: [Y_BOUNDS[0] / 1000, Y_BOUNDS[1] / 1000] },
        projectiles, zones, events,
        clash: st.clash ? { round: st.clash.round + 1, myTotal: st.clash.total[seat], oppTotal: st.clash.total[otherSeat(seat)] } : null,
        spellbook: publicBook(st.book), random: st.rngOf[seat], rules: RULES,
      },
    };
  }

  // ---------- 返回值规范化（§十四.3 / §十四.4） ----------
  function normalizeDecision(raw, side) {
    if (raw === null || raw === undefined) return { move: null, cast: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) return { illegal: true };
    let move = null;
    if (raw.move !== undefined && raw.move !== null) {
      const m = raw.move;
      if (!Array.isArray(m) || m.length < 2 || !isFiniteNum(m[0]) || !isFiniteNum(m[1])) return { illegal: true };
      const k = Math.max(Math.abs(m[0]), Math.abs(m[1]));
      if (k > 0) {
        const dx = Math.round((m[0] / k) * 1000), dy = Math.round((m[1] / k) * 1000);
        if (dx !== 0 || dy !== 0) move = [side === 'right' ? -dx : dx, dy];
      }
    }
    let cast = null;
    if (raw.cast !== undefined && raw.cast !== null) {
      const c = raw.cast;
      if (typeof c !== 'object' || Array.isArray(c) || typeof c.spell !== 'string') return { illegal: true };
      let aim = null;
      if (c.aim !== undefined && c.aim !== null) {
        if (!Array.isArray(c.aim) || c.aim.length < 2 || !isFiniteNum(c.aim[0]) || !isFiniteNum(c.aim[1])) return { illegal: true };
        const ax = Math.round(c.aim[0] * 1000), ay = Math.round(c.aim[1] * 1000);
        aim = clampStage(side === 'right' ? W - ax : ax, ay);
      }
      cast = { spell: c.spell, aim };
    }
    return { move, cast };
  }

  function normalizeBid(raw, focus) {
    const v = raw && typeof raw === 'object' ? raw.focus : undefined;
    if (!isFiniteNum(v)) return 0;
    return Math.max(0, Math.min(CLASH_BID_MAX, focus, Math.floor(v)));
  }

  // ---------- 第 1 步：决策 ----------
  function finishFails(st, fails) {
    const fa = fails.a, fb = fails.b;
    if (!fa && !fb) return false;
    st.over = fa && fb
      ? { winner: 'draw', reason: 'bothFailed', failedSeat: 'both' }
      : { winner: fa ? 'b' : 'a', reason: fa || fb, failedSeat: fa ? 'a' : 'b' };
    return true;
  }
  function failureOf(raw) {
    return raw && typeof raw === 'object' && raw[FAIL] ? raw[FAIL] : null;
  }

  function castBlockReason(st, w, cast, sp) {
    if (!sp || !w.spells.includes(cast.spell)) return 'notOwned';
    if (w.cd[cast.spell] > 0) return 'cooldown';
    if (w.chant) return 'chanting';
    if (w.locked) return 'locked';
    if (w.shield > 0) return 'shielded';
    if ((w.st.disarm > 0 || w.st.silence > 0) && cast.spell !== 'dispel') return 'silenced';
    if (sp.type !== 'self' && sp.type !== 'summon') {
      if (!cast.aim || (cast.aim[0] === w.x && cast.aim[1] === w.y)) return 'badAim';
    }
    return null;
  }

  function tryCast(st, w, cast) {
    const sp = st.book[cast.spell];
    const reason = castBlockReason(st, w, cast, sp);
    if (reason) {
      st.stats.invalidCasts++;
      event(st, { type: 'invalidCast', seat: w.seat, spell: cast.spell, reason });
      return;
    }
    st.stats.chants[sp.level]++;
    st.stats.spell[sp.id].cast++;
    const castId = presentationCast(st, w, true);
    if (sp.chant === 0) {
      w.cd[sp.id] = sp.cd;
      st.stats.spell[sp.id].release++;
      event(st, { type: 'release', seat: w.seat, spell: sp.id }, {
        castId, from: [w.x, w.y], aim: null, startTick: st.tick, releaseTick: st.tick,
      });
      applySelf(st, w, sp);
      return;
    }
    const needsAim = sp.type !== 'self' && sp.type !== 'summon';
    w.chant = { spell: sp.id, aim: needsAim ? cast.aim.slice() : null, start: st.tick, release: st.tick + sp.chant };
    event(st, { type: 'chant', seat: w.seat, spell: sp.id }, {
      castId, from: [w.x, w.y], aim: w.chant.aim, startTick: w.chant.start, releaseTick: w.chant.release,
    });
  }

  // 回放：按记录好的决定推进，绝不询问脚本；其余结算路径与正式对局完全相同
  function replayDecisionPhase(st) {
    const seats = ['a', 'b'];
    const delivered = Math.min(st.w.a.lastSeq, st.w.b.lastSeq);
    if (delivered > 0) st.events = st.events.filter((e) => e.seq > delivered);
    const ask = {};
    for (const s of seats) ask[s] = canBeAsked(st.w[s]);
    if (st.clash) {
      for (const s of seats) {
        const rec = ask[s] ? st.replay.get(st.tick + ':' + s) : null;
        const bid = rec && Number.isInteger(rec.focus) ? Math.max(0, Math.min(CLASH_BID_MAX, st.w[s].focus, rec.focus)) : 0;
        st.w[s].focus -= bid;
        st.clash.total[s] += bid;
      }
      st.clash.round++;
      if (st.clash.round >= CLASH_ROUNDS) resolveClash(st);
      return;
    }
    for (const s of seats) {
      const w = st.w[s];
      if (!ask[s]) {
        w.move = w.st.dance > 0 ? DIRS8[engineChoice(st, 8)] : null;
        continue;
      }
      const rec = st.replay.get(st.tick + ':' + s);
      w.move = rec && rec.move ? rec.move : null;
      if (rec && rec.cast) tryCast(st, w, { spell: rec.cast[0], aim: rec.cast[1] ? rec.cast[1].slice() : null });
    }
  }

  function decisionPhase(st, decide) {
    if (st.replay) return replayDecisionPhase(st);
    const seats = ['a', 'b'];
    const delivered = Math.min(st.w.a.lastSeq, st.w.b.lastSeq);
    if (delivered > 0) st.events = st.events.filter((e) => e.seq > delivered);

    const ask = {}, views = {};
    for (const s of seats) {
      ask[s] = canBeAsked(st.w[s]);
      if (ask[s]) views[s] = buildView(st, s);
    }
    const fails = {}, raws = {};
    for (const s of seats) {
      if (!ask[s]) continue;
      st.w[s].lastSeq = st.seq;
      const raw = decide(s, views[s]);
      const fail = failureOf(raw);
      if (fail) { fails[s] = fail; continue; }
      if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) { fails[s] = 'illegal'; continue; }
      raws[s] = raw;
    }

    if (st.clash) {
      if (finishFails(st, fails)) return;
      for (const s of seats) {
        const bid = ask[s] ? normalizeBid(raws[s], st.w[s].focus) : 0;
        st.w[s].focus -= bid;
        st.clash.total[s] += bid;
        if (st.log) st.log.push([st.tick, s, 'bid', bid]);
      }
      st.clash.round++;
      if (st.clash.round >= CLASH_ROUNDS) resolveClash(st);
      return;
    }

    const norm = {};
    for (const s of seats) {
      if (!ask[s] || fails[s]) continue;
      const d = normalizeDecision(raws[s], st.w[s].side);
      if (d.illegal) fails[s] = 'illegal'; else norm[s] = d;
    }
    if (finishFails(st, fails)) return;
    for (const s of seats) {
      const w = st.w[s];
      if (!ask[s]) {
        w.move = w.st.dance > 0 ? DIRS8[engineChoice(st, 8)] : null;
        continue;
      }
      const { move, cast } = norm[s];
      // 旧脚本可能仍尝试使用缩减后未保留的咒，三咒版将它视为未施法。
      const skipCast = cast && st.version === S.THREE_SPELL_RULES_VERSION && !w.spells.includes(cast.spell);
      w.move = move;
      if (st.log) st.log.push([st.tick, s, move, cast && !skipCast ? [cast.spell, cast.aim] : null]);
      if (cast && !skipCast) tryCast(st, w, cast);
    }
  }

  // ---------- 第 2 步：移动 ----------
  function movePhase(st) {
    for (const s of ['a', 'b']) {
      const w = st.w[s];
      if (w.locked || w.st.stun || w.st.hang || w.st.petrify || !w.move) continue;
      let num = SPEED, den = 1;
      if (w.chant) { num *= CHANT_FACTOR; den *= 1000; }
      if (w.shield > 0) { num *= SHIELD_FACTOR; den *= 1000; }
      if (w.st.slowT > 0) { num *= w.st.slowF; den *= 1000; }
      const stepLen = Math.floor(num / den);
      const beforePos = [w.x, w.y];
      const [dx, dy] = w.move;
      const len = F.isqrt(dx * dx + dy * dy);
      w.x += Math.trunc((dx * stepLen) / len);
      w.y += Math.trunc((dy * stepLen) / len);
      clampWizard(w);
      if (w.x !== beforePos[0] || w.y !== beforePos[1]) presentationEvent(st, {
        type: 'move', actorSeat: s, beforePos, afterPos: [w.x, w.y],
      });
    }
  }

  // ---------- 命中与效果 ----------
  function interrupt(st, w) {
    const sp = st.book[w.chant.spell];
    w.cd[sp.id] = Math.ceil(sp.cd / 2);
    st.stats.interrupts[sp.level]++;
    st.stats.spell[sp.id].intr++;
    event(st, { type: 'interrupt', seat: w.seat, spell: sp.id }, {
      castId: presentationCast(st, w), from: [w.x, w.y], aim: w.chant.aim,
    });
    w.chant = null;
  }

  function damage(st, attacker, target, amount) {
    target.hp -= amount;
    if (attacker && attacker !== target) attacker.dmgDealt += amount;
  }

  // opt: { unblockable, bonus, reflected }
  function applyHit(st, att, tgt, sp, opt = {}) {
    const beforePos = [tgt.x, tgt.y];
    const beforeStatus = presentationStatus(st, tgt);
    let contact = beforePos;
    if (sp.type === 'beam' && opt.segment) {
      const [start, end] = opt.segment;
      const dx = end[0] - start[0], dy = end[1] - start[1];
      const lengthSquared = dx * dx + dy * dy;
      const t = lengthSquared ? Math.max(0, Math.min(1,
        ((tgt.x - start[0]) * dx + (tgt.y - start[1]) * dy) / lengthSquared)) : 0;
      contact = [start[0] + dx * t, start[1] + dy * t];
    }
    const detail = { actorSeat: att.seat, targetSeat: tgt.seat, castId: opt.castId ?? presentationCast(st, att),
      entityId: opt.entityId ?? null, from: opt.from || [att.x, att.y], aim: opt.aim || beforePos,
      segment: opt.segment || null, contact, beforePos };
    if (!opt.unblockable && tgt.shield > 0) {
      st.stats.spell[sp.id].blocked++;
      event(st, { type: 'blocked', seat: tgt.seat, spell: sp.id, reason: 'shield' }, {
        ...detail, afterPos: beforePos, endReason: 'shield',
      });
      if (sp.type === 'beam' && sp.level === 1 && !opt.reflected) {
        const end = F.beamEnd(tgt.x, tgt.y, att.x, att.y, Infinity);
        if (F.pointSegWithin(att.x, att.y, tgt.x, tgt.y, end[0], end[1], BEAM_HALF + R)) {
          const reflection = { castId: detail.castId, actorSeat: tgt.seat, targetSeat: att.seat,
            from: [tgt.x, tgt.y], aim: [att.x, att.y], segment: [[tgt.x, tgt.y], end], contact: [att.x, att.y] };
          event(st, { type: 'reflect', seat: tgt.seat, spell: sp.id }, reflection);
          applyHit(st, tgt, att, sp, { reflected: true, ...reflection });
        }
      }
      return false;
    }
    if (!opt.unblockable && tgt.guardian && tgt.guardian.charges > 0) {
      tgt.guardian.charges--;
      st.stats.spell[sp.id].blocked++;
      event(st, { type: 'blocked', seat: tgt.seat, spell: sp.id, reason: 'guardian' }, {
        ...detail, afterPos: beforePos, endReason: 'guardian',
      });
      if (tgt.guardian.charges === 0) tgt.guardian = null;
      presentationStatusChanged(st, tgt, beforeStatus, detail);
      return false;
    }
    let dmg = (sp.dmg || 0) + (opt.bonus || 0);
    if (sp.knock) {
      const before = tgt.x;
      tgt.x += tgt.side === 'left' ? -sp.knock : sp.knock;
      clampWizard(tgt);
      if (Math.abs(tgt.x - before) < sp.knock && sp.wallBonus) dmg += sp.wallBonus;
    }
    if (tgt.st.hang > 0 && dmg > 0) dmg = Math.floor((dmg * 5) / 4);
    damage(st, att, tgt, dmg);
    att.hits++;
    st.stats.spell[sp.id].hit++;
    let interrupts = dmg > 0;
    if (sp.status) {
      for (const [k, v] of Object.entries(sp.status)) {
        tgt.st[k] = Math.max(tgt.st[k], v);
        if (INTERRUPTING.includes(k)) interrupts = true;
        if (k === 'dance') tgt.move = DIRS8[engineChoice(st, 8)];
      }
    }
    if (sp.slow) {
      tgt.st.slowF = tgt.st.slowT > 0 ? Math.min(tgt.st.slowF, sp.slow.factor) : sp.slow.factor;
      tgt.st.slowT = Math.max(tgt.st.slowT, sp.slow.ticks);
    }
    if (sp.bleed) {
      tgt.bleed = { owner: att.seat, dmg: sp.bleed.dmg, every: sp.bleed.every, left: sp.bleed.times, next: st.tick + sp.bleed.every };
      const capture = PRESENTATION.get(st);
      if (capture) capture.entities.set(tgt.bleed, { castId: detail.castId });
    }
    const statusDelta = presentationStatusDelta(beforeStatus, presentationStatus(st, tgt));
    event(st, { type: 'hit', seat: att.seat, spell: sp.id, damage: dmg }, { ...detail, afterPos: [tgt.x, tgt.y], statusDelta });
    presentationStatusChanged(st, tgt, beforeStatus, detail);
    if (interrupts && tgt.chant) interrupt(st, tgt);
    return true;
  }

  function applySelf(st, w, sp) {
    const beforeStatus = presentationStatus(st, w);
    if (sp.id === 'shield') {
      w.shield = sp.duration;
      const capture = PRESENTATION.get(st);
      if (capture) capture.shieldCast[w.seat] = presentationCast(st, w);
    } else if (sp.id === 'dispel') {
      for (const k of TIMED) w.st[k] = 0;
      w.st.slowT = 0; w.st.slowF = 1000;
      w.bleed = null;
      st.projectiles = st.projectiles.filter((p) => {
        const keep = p.owner === w.seat || !F.within(p.x, p.y, w.x, w.y, sp.radius);
        if (!keep) presentationEntityEnd(st, p, 'projectile', 'cleared', { targetSeat: w.seat });
        return keep;
      });
    } else if (sp.id === 'guardian') {
      w.guardian = { expire: st.tick + sp.duration, charges: sp.charges };
      const capture = PRESENTATION.get(st);
      if (capture) capture.guardianCast[w.seat] = presentationCast(st, w);
    }
    presentationStatusChanged(st, w, beforeStatus, { actorSeat: w.seat, spell: sp.id, castId: presentationCast(st, w) });
  }

  function spawnProjectile(st, owner, spec, spellId, from, aim, castId = presentationCast(st, st.w[owner])) {
    if (from[0] === aim[0] && from[1] === aim[1]) return;
    const projectile = {
      id: st.nextId++, owner, spell: spellId, spec,
      sx: from[0], sy: from[1], ax: aim[0], ay: aim[1], x: from[0], y: from[1],
      dist: 0, born: st.tick, speed: spec.speed, radius: spec.radius, range: spec.range,
    };
    st.projectiles.push(projectile);
    const capture = PRESENTATION.get(st);
    if (capture) capture.entities.set(projectile, { castId });
    presentationEvent(st, { type: 'entitySpawn', entityKind: 'projectile', entityId: projectile.id,
      actorSeat: owner, spell: spellId, castId, from, aim, pos: from, speed: spec.speed, radius: spec.radius, range: spec.range });
  }

  // ---------- 光束对撞 ----------
  function startClash(st, r1, r2) {
    st.clash = { round: 0, total: { a: 0, b: 0 }, beam: { [r1.w.seat]: r1.sp.id, [r2.w.seat]: r2.sp.id } };
    const capture = PRESENTATION.get(st);
    if (capture) capture.clashBeam = Object.fromEntries([r1, r2].map((r) => [r.w.seat, {
      spell: r.sp.id, castId: r.castId, from: [r.w.x, r.w.y], aim: r.aim,
      segment: [r.seg.slice(0, 2), r.seg.slice(2)],
    }]));
    st.stats.clashes++;
    for (const w of [r1.w, r2.w]) {
      if (w.chant) interrupt(st, w);
      w.locked = true;
      w.move = null;
    }
    event(st, { type: 'clash', seat: r1.w.seat, spell: r1.sp.id }, { beam: capture?.clashBeam || null });
  }

  function resolveClash(st) {
    const c = st.clash;
    const capture = PRESENTATION.get(st);
    const beam = capture?.clashBeam;
    st.clash = null;
    st.w.a.locked = false; st.w.b.locked = false;
    if (c.total.a === c.total.b) {
      event(st, { type: 'clashEnd', seat: 'a', reason: 'tie' }, { beam, total: c.total });
      return;
    }
    const win = c.total.a > c.total.b ? 'a' : 'b';
    event(st, { type: 'clashEnd', seat: win, spell: c.beam[win], reason: 'win' }, { beam, total: c.total, castId: beam?.[win]?.castId });
    applyHit(st, st.w[win], st.w[otherSeat(win)], st.book[c.beam[win]], { unblockable: true, bonus: CLASH_BONUS, ...beam?.[win] });
  }

  // ---------- 第 3 步：吟唱推进与放出 ----------
  function releasePhase(st) {
    let rel = [];
    for (const s of ['a', 'b']) {
      const w = st.w[s];
      if (!w.chant || w.chant.release !== st.tick) continue;
      const sp = st.book[w.chant.spell];
      const castId = presentationCast(st, w);
      rel.push({ w, sp, aim: w.chant.aim, castId, from: [w.x, w.y] });
      const aim = w.chant.aim ? w.chant.aim.slice() : null;
      const detail = { castId, from: [w.x, w.y], aim, startTick: w.chant.start, releaseTick: w.chant.release };
      if (sp.type === 'beam') detail.segment = [[w.x, w.y], F.beamEnd(w.x, w.y, aim[0], aim[1], sp.range || Infinity)];
      w.chant = null;
      w.cd[sp.id] = sp.cd;
      st.stats.spell[sp.id].release++;
      // 放出事件带瞄准点，供回放绘制光束/飞弹方向（自身与召唤类没有瞄准点）
      event(st, aim && sp.type !== 'self' && sp.type !== 'summon'
        ? { type: 'release', seat: s, spell: sp.id, aim }
        : { type: 'release', seat: s, spell: sp.id }, detail);
    }
    if (!rel.length) return;
    for (const r of rel) {
      if (r.sp.type === 'beam') r.seg = [r.w.x, r.w.y].concat(F.beamEnd(r.w.x, r.w.y, r.aim[0], r.aim[1], r.sp.range || Infinity));
    }
    const beams = rel.filter((r) => r.seg);
    if (beams.length === 2 && F.segSegWithin(...beams[0].seg, ...beams[1].seg, BEAM_HALF * 2)) {
      startClash(st, beams[0], beams[1]);
      rel = rel.filter((r) => !r.seg);
    }
    // 同帧内：自身与召唤先生效，再生成飞弹 / 区域，最后结算光束与扇形
    for (const r of rel) if (r.sp.type === 'self' || r.sp.type === 'summon') applySelf(st, r.w, r.sp);
    for (const r of rel) {
      if (r.sp.type === 'proj') spawnProjectile(st, r.w.seat, r.sp, r.sp.id, [r.w.x, r.w.y], r.aim);
      else if (r.sp.id === 'blast' || r.sp.id === 'hellfire') {
        const zone = r.sp.id === 'blast'
          ? { spell: 'blast', owner: r.w.seat, x: r.aim[0], y: r.aim[1], land: st.tick + r.sp.flight, radius: r.sp.radius, sp: r.sp }
          : { spell: 'hellfire', owner: r.w.seat, x: r.aim[0], y: r.aim[1], start: st.tick, end: st.tick + r.sp.duration, radius: r.sp.radius, sp: r.sp };
        st.zones.push(zone);
        presentationEvent(st, { type: 'entitySpawn', entityKind: 'zone', ...presentationZone(st, zone),
          actorSeat: r.w.seat, spell: r.sp.id, from: [r.w.x, r.w.y], aim: r.aim, center: [zone.x, zone.y],
          radius: zone.radius, start: zone.start ?? null, end: zone.end ?? null, land: zone.land ?? null });
      }
    }
    const hits = [];
    for (const r of rel) {
      const tgt = st.w[otherSeat(r.w.seat)];
      if (r.seg && F.pointSegWithin(tgt.x, tgt.y, r.seg[0], r.seg[1], r.seg[2], r.seg[3], BEAM_HALF + R)) hits.push([r, tgt]);
      if (r.sp.type === 'cone' && F.coneHit(r.w.x, r.w.y, r.aim[0], r.aim[1], tgt.x, tgt.y, r.sp.radius + R)) hits.push([r, tgt]);
    }
    for (const [r, tgt] of hits) applyHit(st, r.w, tgt, r.sp, {
      castId: r.castId, from: r.from, aim: r.aim,
      segment: r.seg ? [r.seg.slice(0, 2), r.seg.slice(2)] : null,
    });
  }

  // ---------- 第 4 步：飞弹、守护兽冲撞、爆燃落地 ----------
  function projectilePhase(st) {
    const keep = [];
    for (const p of st.projectiles) {
      if (p.born === st.tick) { keep.push(p); continue; }
      const fromX = p.x, fromY = p.y;
      p.dist = Math.min(p.dist + p.speed, p.range);
      [p.x, p.y] = F.along(p.sx, p.sy, p.ax, p.ay, p.dist);
      const tgt = st.w[otherSeat(p.owner)];
      if (F.pointSegWithin(tgt.x, tgt.y, fromX, fromY, p.x, p.y, p.radius + R)) {
        const capture = PRESENTATION.get(st);
        const segment = [[fromX, fromY], [p.x, p.y]];
        const contact = [tgt.x, tgt.y];
        const hit = applyHit(st, st.w[p.owner], tgt, p.spec, {
          castId: capture?.entities.get(p)?.castId ?? null, entityId: p.id,
          from: [p.sx, p.sy], aim: [p.ax, p.ay], segment,
        });
        presentationEntityEnd(st, p, 'projectile', hit ? 'hit' : 'blocked', { segment, contact, targetSeat: tgt.seat });
        continue;
      }
      if (p.dist >= p.range || p.x < 0 || p.x > W || p.y < 0 || p.y > H) {
        presentationEntityEnd(st, p, 'projectile', p.dist >= p.range ? 'range' : 'outOfBounds', {
          segment: [[fromX, fromY], [p.x, p.y]],
        });
        continue;
      }
      keep.push(p);
    }
    st.projectiles = keep;
    for (const s of ['a', 'b']) {
      const w = st.w[s];
      if (!w.guardian || w.guardian.expire !== st.tick) continue;
      const beforeStatus = presentationStatus(st, w);
      const g = w.guardian;
      w.guardian = null;
      if (g.charges > 0) {
        const spec = Object.assign({ id: 'guardian', level: 3, type: 'proj' }, st.book.guardian.charge);
        const o = st.w[otherSeat(s)];
        const castId = PRESENTATION.get(st)?.guardianCast[s] ?? null;
        spawnProjectile(st, s, spec, 'guardian', [w.x, w.y], [o.x, o.y], castId);
        event(st, { type: 'charge', seat: s, spell: 'guardian' }, { castId, from: [w.x, w.y], aim: [o.x, o.y] });
      }
      presentationStatusChanged(st, w, beforeStatus, { actorSeat: s, spell: 'guardian', endReason: 'expired' });
    }
    const zones = [];
    for (const z of st.zones) {
      if (z.spell === 'blast' && z.land === st.tick) {
        const tgt = st.w[otherSeat(z.owner)];
        if (F.within(tgt.x, tgt.y, z.x, z.y, z.radius + R)) applyHit(st, st.w[z.owner], tgt, z.sp, {
          unblockable: true, ...presentationZone(st, z), from: [z.x, z.y], aim: [z.x, z.y],
        });
        presentationEntityEnd(st, z, 'zone', 'landed');
        continue;
      }
      zones.push(z);
    }
    st.zones = zones;
  }

  // ---------- 第 5 步：魔焰与流血 ----------
  function zonePhase(st) {
    const zones = [];
    for (const z of st.zones) {
      if (z.spell !== 'hellfire') { zones.push(z); continue; }
      const age = st.tick - z.start;
      if (age > 0 && age < z.sp.duration && age % z.sp.spreadEvery === 0) {
        const beforePos = [z.x, z.y];
        const d = DIRS8[engineChoice(st, 8)];
        [z.x, z.y] = clampStage(z.x + Math.trunc((d[0] * z.sp.spreadDist) / 1000), z.y + Math.trunc((d[1] * z.sp.spreadDist) / 1000));
        presentationEvent(st, { type: 'entityMove', entityKind: 'zone', ...presentationZone(st, z),
          actorSeat: z.owner, spell: z.spell, beforePos, afterPos: [z.x, z.y] });
      }
      if (age > 0 && age % z.sp.every === 0) {
        for (const s of ['a', 'b']) {
          const w = st.w[s];
          if (F.within(w.x, w.y, z.x, z.y, z.radius + R)) {
            damage(st, st.w[z.owner], w, z.sp.tickDmg);
            event(st, { type: 'burn', seat: s, spell: 'hellfire', damage: z.sp.tickDmg }, {
              actorSeat: z.owner, targetSeat: s, ...presentationZone(st, z), from: [z.x, z.y],
              contact: [w.x, w.y], beforePos: [w.x, w.y], afterPos: [w.x, w.y],
            });
          }
        }
      }
      if (age < z.sp.duration) zones.push(z);
      else presentationEntityEnd(st, z, 'zone', 'expired');
    }
    st.zones = zones;
    for (const s of ['a', 'b']) {
      const w = st.w[s];
      if (!w.bleed || w.bleed.next !== st.tick) continue;
      const beforeStatus = presentationStatus(st, w);
      damage(st, st.w[w.bleed.owner], w, w.bleed.dmg);
      event(st, { type: 'bleed', seat: s, spell: 'shadowblade', damage: w.bleed.dmg }, {
        actorSeat: w.bleed.owner, targetSeat: s, contact: [w.x, w.y], beforePos: [w.x, w.y], afterPos: [w.x, w.y],
        castId: PRESENTATION.get(st)?.entities.get(w.bleed)?.castId ?? null,
      });
      w.bleed.left--;
      w.bleed.next += w.bleed.every;
      if (w.bleed.left === 0) w.bleed = null;
      presentationStatusChanged(st, w, beforeStatus, { spell: 'shadowblade' });
    }
  }

  // ---------- 第 6 步：计时 ----------
  function timerPhase(st) {
    for (const s of ['a', 'b']) {
      const w = st.w[s];
      const beforeStatus = presentationStatus(st, w);
      for (const k of TIMED) if (w.st[k] > 0) w.st[k]--;
      if (w.st.slowT > 0 && --w.st.slowT === 0) w.st.slowF = 1000;
      for (const id of w.spells) if (w.cd[id] > 0) w.cd[id]--;
      if (w.shield > 0) w.shield--;
      if (st.tick % FOCUS_EVERY === FOCUS_EVERY - 1 && w.focus < FOCUS_MAX) w.focus++;
      presentationStatusChanged(st, w, beforeStatus);
    }
  }

  // ---------- 第 7 步：胜负 ----------
  function finalOutcome(st, doubleKo) {
    const a = st.w.a, b = st.w.b;
    if (!doubleKo && a.hp !== b.hp) return { winner: a.hp > b.hp ? 'a' : 'b', reason: 'time' };
    if (a.dmgDealt !== b.dmgDealt) return { winner: a.dmgDealt > b.dmgDealt ? 'a' : 'b', reason: 'tiebreakDamage' };
    if (a.hits !== b.hits) return { winner: a.hits > b.hits ? 'a' : 'b', reason: 'tiebreakHits' };
    return { winner: 'draw', reason: 'draw' };
  }

  function judgePhase(st) {
    const aDead = st.w.a.hp <= 0, bDead = st.w.b.hp <= 0;
    if (aDead || bDead) {
      st.over = aDead && bDead ? finalOutcome(st, true) : { winner: aDead ? 'b' : 'a', reason: 'ko' };
      return;
    }
    if (st.tick >= st.maxTicks - 1) st.over = finalOutcome(st, false);
  }

  function step(st, decide) {
    if (st.over) return st.over;
    const capture = PRESENTATION.get(st);
    if (capture) {
      capture.phase = 'decision';
      capture.current = { kind: 'step', stepTick: st.tick, completedSteps: st.tick + 1, phases: [], events: [] };
    }
    if (st.tick % DECIDE_EVERY === 0) decisionPhase(st, decide);
    presentationPhase(st, 'decision');
    if (!st.over) {
      if (capture) capture.phase = 'movement';
      movePhase(st);
      presentationPhase(st, 'movement');
      if (capture) capture.phase = 'release';
      releasePhase(st);
      presentationPhase(st, 'release');
      if (capture) capture.phase = 'projectile';
      projectilePhase(st);
      presentationPhase(st, 'projectile');
      if (capture) capture.phase = 'zone';
      zonePhase(st);
      presentationPhase(st, 'zone');
      if (capture) capture.phase = 'timer';
      timerPhase(st);
      presentationPhase(st, 'timer');
      if (capture) capture.phase = 'final';
      judgePhase(st);
    }
    if (capture) {
      capture.phase = 'final';
      if (st.over) presentationEvent(st, { type: 'outcome', over: st.over });
      presentationPhase(st, 'final');
      capture.current.finalSnapshot = presentationSnapshot(st);
      capture.queue.push(capture.current);
      capture.current = null;
    }
    st.tick++;
    return st.over;
  }

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  function resultOf(st) {
    const a = st.w.a, b = st.w.b;
    const endHash = fnv1a([st.tick, a.x, a.y, a.hp, b.x, b.y, b.hp, st.over.winner, st.over.reason].join('|'));
    return {
      winner: st.over.winner, reason: st.over.reason, failedSeat: st.over.failedSeat || null, ticks: st.tick,
      leftSeat: st.leftSeat, seatDrawn: !!st.seatDrawn, maxTicks: st.maxTicks, version: st.version,
      spells: { a: a.spells.slice(), b: b.spells.slice() },
      hp: { a: a.hp, b: b.hp }, damage: { a: a.dmgDealt, b: b.dmgDealt }, hits: { a: a.hits, b: b.hits },
      stats: st.stats, endHash, rngLog: st.rngLog.slice(), decisionLog: st.log,
    };
  }

  // bots: { a: { onTurn(me, opponent, game, timeoutMs) }, b: ... }
  // options: { spells:{a,b}, leftSeat?, maxTicks?, version?, perSideBudgetMs?, now?, timing?, log?, randomSources? }
  function playMatch(bots, seed, options = {}) {
    const st = initMatchState({ seed, spells: options.spells, leftSeat: options.leftSeat, maxTicks: options.maxTicks,
      version: options.version, log: options.log, book: options.book, randomSources: options.randomSources });
    const budget = options.perSideBudgetMs ?? DEFAULT_SIDE_BUDGET_MS;
    const timing = options.timing !== false;
    const now = options.now || (() => Date.now());
    const decide = (seat, view) => {
      const w = st.w[seat];
      const t0 = timing ? now() : 0;
      try {
        const limit = Math.min(MOVE_LIMIT_MS, budget - w.usedMs);
        const out = bots[seat].onTurn(view.me, view.opponent, view.game, limit);
        if (timing) {
          w.usedMs += now() - t0;
          if (w.usedMs > budget) return { [FAIL]: 'runtime' };
        }
        return out;
      } catch (e) {
        if (timing) w.usedMs += now() - t0;
        return { [FAIL]: e && e.timeout ? 'runtime' : 'error' };
      }
    };
    while (!st.over) step(st, decide);
    return resultOf(st);
  }

  // 用记录（playMatch 的返回值）+ 决定日志重放，返回与正式对局同构的结果
  function replayFrom(rec, onPresentation) {
    if (ReplayValidate && typeof ReplayValidate.validateReplayRecord === 'function') ReplayValidate.validateReplayRecord(rec);
    if (!rec || !S.isRulesVersion(rec.version)) throw new Error('回放使用了未知的规则版本');
    if (!Array.isArray(rec.decisionLog)) throw new Error('回放缺少 decisionLog');
    if (!Array.isArray(rec.rngLog)) throw new Error('回放缺少 rngLog');
    if (!rec.spells || !Array.isArray(rec.spells.a) || !Array.isArray(rec.spells.b)) throw new Error('回放缺少本命咒');
    const map = new Map();
    for (const e of rec.decisionLog) {
      if (!Array.isArray(e) || !Number.isInteger(e[0]) || (e[1] !== 'a' && e[1] !== 'b')) throw new Error('回放决定格式错误');
      if (e[2] === 'bid') {
        if (!Number.isInteger(e[3])) throw new Error('回放出价格式错误');
        map.set(e[0] + ':' + e[1], { focus: e[3] });
      } else {
        const move = Array.isArray(e[2]) && e[2].length === 2 && e[2].every(Number.isInteger) ? [e[2][0], e[2][1]] : null;
        // 自身/召唤类咒语没有瞄准点（aim 为 null），必须原样保留，否则回放会漏掉护壁、守护兽等施法
        const cast = Array.isArray(e[3]) && e[3].length === 2 && typeof e[3][0] === 'string'
          ? [e[3][0], Array.isArray(e[3][1]) ? [e[3][1][0], e[3][1][1]] : null] : null;
        map.set(e[0] + ':' + e[1], { move, cast });
      }
    }
    const rng = rec.seatDrawn === false ? rec.rngLog.slice() : rec.rngLog.slice(1);
    const st = initMatchState({
      version: rec.version, spells: rec.spells, leftSeat: rec.leftSeat,
      maxTicks: rec.maxTicks || MAX_TICKS, rngLog: rng, replay: map,
      capturePresentation: onPresentation ? 'display' : false,
    });
    if (onPresentation) onPresentation(takePresentationStep(st));
    while (!st.over) {
      step(st, null);
      if (onPresentation) onPresentation(takePresentationStep(st));
    }
    return resultOf(st);
  }

  return {
    MAX_TICKS, DECIDE_EVERY, MOVE_LIMIT_MS, DEFAULT_SIDE_BUDGET_MS,
    mulberry32,
    initMatchState, step, buildView, finalOutcome, normalizeDecision, playMatch, replayFrom, publicBook, takePresentationStep,
  };
});
