'use strict';
// 任务 1：导播层（事件规范化/去重、整局预扫描、智能变速表、播放时钟、时间轴标记、字幕）纯逻辑测试。
// 用 vm 加载 director.js（与浏览器同一个 IIFE 写法），引擎与训练对手直接用 Node require。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const E = require('../games/wizard/engine/engine.js');
const Bots = require('../games/wizard/engine/training_bots.js');
const Spellbook = require('../games/wizard/engine/spellbook.js');

const SPELLS = Bots.TRAINING[0].spells;
const DIRECTOR = path.join(__dirname, '..', 'games', 'wizard', 'public', 'director.js');

test('peeking at future replay media keeps the cursor, anchors and pause state intact', () => {
  const playback = load().createPlayback({ events: [], endTick: 16, speed: 1 });
  playback.seekMedia(250);
  const saved = JSON.stringify(playback.snapshot());
  const marks = JSON.stringify(playback.marks());
  const future = playback.peekMedia(550);
  assert.equal(future.mediaMs, 550);
  assert.equal(future.sceneMs, 550);
  assert.equal(future.phase, 'playing');
  assert.equal(JSON.stringify(playback.snapshot()), saved);
  assert.equal(JSON.stringify(playback.marks()), marks);
  assert.equal(playback.position().phase, 'paused');
});

function load() {
  const context = vm.createContext({ Math, console });
  vm.runInContext(fs.readFileSync(DIRECTOR, 'utf8'), context, { filename: 'director.js' });
  assert.ok(context.WizardDirector, 'director.js 必须挂到 root.WizardDirector');
  return context.WizardDirector;
}

// 真实对局：两个老练决斗者（同一套本命六咒，每场新建实例），记录决定日志用于回放
function match(seed) {
  return E.playMatch({ a: Bots.makeDuelist(), b: Bots.makeDuelist() }, seed, {
    spells: { a: SPELLS, b: SPELLS }, timing: false, log: true,
  });
}

function replayState(D, payload) {
  const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
  return E.initMatchState({
    version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
    rngLog: rng, replay: D.mapDecisions(payload.decisionLog), maxTicks: payload.maxTicks || 900,
  });
}

test('导出常量与页面契约一致', () => {
  const D = load();
  assert.equal(D.SLOW, 0.4);
  assert.equal(D.TICK_MS, 100);
  assert.deepEqual(Array.from(D.SPEEDS), ['smart', 0.25, 0.5, 1, 2]);
  assert.equal(D.DEFAULT_SPEED, 'smart');
  const node = require(DIRECTOR);
  for (const k of ['normalize', 'freshEvents', 'mapDecisions', 'scanReplay', 'buildSchedule', 'marks', 'createClock', 'captionFor']) {
    assert.equal(typeof node[k], 'function', 'Node 侧 module.exports 缺少 ' + k);
    assert.equal(typeof D[k], 'function', '浏览器侧 WizardDirector 缺少 ' + k);
  }
});

test('normalize 把视图事件规范成 tick 与左右侧', () => {
  const D = load();
  assert.deepEqual(
    { ...D.normalize({ time: 1.5, type: 'hit', who: 'opponent', spell: 'fireball', damage: 10 }) },
    { tick: 15, type: 'hit', side: 'right', spell: 'fireball', damage: 10 },
  );
  assert.deepEqual(
    { ...D.normalize({ time: 0.30000000000000004, type: 'clashEnd', who: 'me', reason: 'tie' }) },
    { tick: 3, type: 'clashEnd', side: 'left', reason: 'tie' },
  );
});

test('freshEvents 每个事件只返回一次', () => {
  const D = load();
  for (const seed of [1, 5]) {
    const rec = match(seed);
    const st = replayState(D, rec);
    let total = 0, hits = 0, ticks = 0;
    while (!st.over) {
      E.step(st, null);
      const fresh = D.freshEvents(E.buildView(st, 'a'), st.tick - 1);
      for (const ev of fresh) {
        assert.ok(Number.isInteger(ev.tick), 'tick 必须是整数');
        assert.ok(ev.side === 'left' || ev.side === 'right', 'side 必须是 left/right');
      }
      total += fresh.length;
      hits += fresh.filter((e) => e.type === 'hit').length;
      ticks++;
    }
    assert.ok(ticks > 50, 'seed ' + seed + ' 对局应当有足够长度');
    assert.equal(total, st.seq, 'seed ' + seed + ' 每条事件只能被下发一次');
    assert.equal(hits, rec.hits.a + rec.hits.b, 'seed ' + seed + ' 命中事件条数等于引擎统计');
  }
});

test('scanReplay 不改 payload 且 endTick 等于引擎终局', () => {
  const D = load();
  const seeds = Array.from({ length: 20 }, (_, i) => i + 1);
  const payloads = seeds.map((s) => match(s));
  const before = payloads.map((p) => JSON.stringify(p));
  const t0 = process.hrtime.bigint();
  const scans = payloads.map((p) => D.scanReplay(p, E));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 200, '20 局预扫描应快于 200ms，实际 ' + ms.toFixed(1) + 'ms');
  assert.deepEqual(payloads.map((p) => JSON.stringify(p)), before, '预扫描不得修改 payload');
  payloads.forEach((p, i) => {
    const scan = scans[i];
    assert.equal(scan.endTick, E.replayFrom(p).ticks, 'seed ' + p.seed + ' endTick 必须与引擎终局一致');
    assert.equal(scan.over.winner, p.winner);
    assert.equal(scan.over.reason, p.reason);
    assert.ok(scan.events.length > 0);
    assert.ok(scan.events.every((e) => Number.isInteger(e.tick) && e.tick >= 0 && e.tick < scan.endTick), '事件 tick 必须落在 0..endTick-1');
    assert.equal(scan.events.filter((e) => e.type === 'hit').length, p.hits.a + p.hits.b, '命中事件条数等于引擎统计');
    const book = Spellbook.book(p.version);
    for (const id of SPELLS) assert.equal(scan.level(id), book[id].level, id + ' 等级取自参数表');
  });
});

test('ko 局末尾追加合成事件', () => {
  const D = load();
  const rec = match(1);
  assert.equal(rec.reason, 'ko', '种子 1 应为击倒局');
  const scan = D.scanReplay(rec, E);
  const last = scan.events[scan.events.length - 1];
  assert.equal(last.type, 'ko');
  assert.equal(last.tick, scan.endTick - 1);
  assert.equal(last.side, rec.winner === 'a' ? 'left' : 'right');
  assert.equal(scan.events.filter((e) => e.type === 'ko').length, 1, '击倒事件只追加一次');
});

test('scanReplay 每步确认已消费事件，密集长局保持原事件与终局', () => {
  const { makeDenseScenario } = require('./helpers/wizard-full-scenarios');
  const D = load();
  for (const version of [1, 2]) {
    const payload = makeDenseScenario({ version, leftSeat: 'b' }).replay;
    const reference = replayState(D, payload);
    const expected = [];
    while (!reference.over) {
      E.step(reference, null);
      for (const event of D.freshEvents(E.buildView(reference, 'a'), reference.tick - 1)) {
        if (event.type === 'hit' && event.status === undefined && reference.book[event.spell]?.status) event.status = true;
        expected.push(event);
      }
    }
    let delivered = 0;
    const scan = D.scanReplay(payload, { ...E, buildView(state, seat) {
      const view = E.buildView(state, seat);
      delivered += view.game.events.length;
      return view;
    } });
    assert.deepEqual(Array.from(scan.events, event => ({ ...event })), expected.map(event => ({ ...event })));
    assert.equal(scan.endTick, reference.tick);
    assert.deepEqual({ ...scan.over }, reference.over);
    assert.equal(delivered, reference.seq, '预扫描不应重复构造历史事件');
  }
});

test('扫描失败时抛出可识别的错误', () => {
  const D = load();
  assert.throws(() => D.scanReplay({}, E), /回放/);
  assert.throws(() => D.scanReplay({ rngLog: [], spells: { a: [], b: [] } }, null), /引擎/);
});

test('buildSchedule 命中窗口与顿帧', () => {
  const D = load();
  const slow = Math.fround(D.SLOW);
  const s = D.buildSchedule([{ tick: 10, type: 'hit', side: 'left', spell: 'fireball', damage: 10 }], 30, () => 1);
  assert.equal(s.rate.length, 30);
  assert.equal(s.hold.length, 30);
  assert.equal(s.rate[8], 1);
  for (let i = 9; i <= 12; i++) assert.equal(s.rate[i], slow, 'tick ' + i + ' 应放慢（命中窗口 t-1…t+2）');
  assert.equal(s.rate[13], 1);
  assert.equal(s.hold[10], 150);
  assert.equal(s.hold[9], 0);

  const lv3 = D.buildSchedule([{ tick: 10, type: 'hit', side: 'left', spell: 'shatter', damage: 30 }], 30, (id) => (id === 'shatter' ? 3 : 1));
  assert.equal(lv3.hold[10], 250, '3 级咒命中顿帧 250ms');
  assert.equal(lv3.rate[10], slow);

  const statusOnly = D.buildSchedule([{ tick: 4, type: 'hit', side: 'right', spell: 'petrify', damage: 0, status: true }], 12, () => 2);
  for (let i = 3; i <= 6; i++) assert.equal(statusOnly.rate[i], slow, '零伤害但有状态的命中也放慢');
  assert.equal(statusOnly.rate[7], 1);
  assert.equal(statusOnly.hold[4], 150);

  const burn = D.buildSchedule([{ tick: 10, type: 'burn', side: 'left', spell: 'hellfire', damage: 2 }], 30, () => 1);
  assert.equal(Array.from(burn.rate).every((r) => r === 1), true, '持续伤害不放慢');
  assert.equal(Array.from(burn.hold).every((h) => h === 0), true);

  const edge = D.buildSchedule([{ tick: 0, type: 'hit', side: 'left', spell: 'fireball', damage: 10 }], 3, () => 1);
  assert.deepEqual(Array.from(edge.rate), [slow, slow, slow], '窗口越界截断');

  const chant = D.buildSchedule([{ tick: 6, type: 'chant', side: 'left', spell: 'fireball' }], 20, () => 1);
  assert.equal(Array.from(chant.rate).every((r) => r === 1), true, '吟唱不给放慢窗口（普通走位不拖沓）');
  assert.equal(chant.hold[6], 100);
  assert.equal(chant.hold[5], 0);

  const intr = D.buildSchedule([{ tick: 6, type: 'interrupt', side: 'left', spell: 'stun' }], 20, () => 1);
  for (let i = 6; i <= 7; i++) assert.equal(intr.rate[i], slow, '打断窗口 t…t+1');
  assert.equal(intr.rate[8], 1);
  assert.equal(intr.hold[6], 200);

  const ko = D.buildSchedule([{ tick: 30, type: 'ko', side: 'left' }], 31, () => 1);
  for (let i = 25; i <= 30; i++) assert.equal(ko.rate[i], slow, '击倒窗口 t-5…t');
  assert.equal(ko.rate[24], 1);
  assert.equal(ko.hold[30], 300);
});

test('角力整段放慢', () => {
  const D = load();
  const slow = Math.fround(D.SLOW);
  const s = D.buildSchedule([
    { tick: 20, type: 'clash', side: 'left', spell: 'stun' },
    { tick: 35, type: 'clashEnd', side: 'left', spell: 'stun', reason: 'win' },
  ], 45, () => 1);
  for (let i = 20; i <= 39; i++) assert.equal(s.rate[i], slow, 'tick ' + i + ' 应在角力慢放区间');
  assert.equal(s.rate[19], 1);
  assert.equal(s.rate[40], 1);
  assert.equal(s.hold[35], 250);
  assert.equal(s.hold[20], 0, '顿帧只加在角力结束处');
});

test('时钟数字档按倍数推进', () => {
  const D = load();
  const clock = D.createClock(null);
  const first = clock.advance(250, 1);
  assert.equal(first.steps, 2);
  assert.equal(first.alpha, 0.5);
  assert.equal(clock.holding(), false);

  const slow = D.createClock(null);
  const steps = [];
  for (let i = 0; i < 4; i++) steps.push(slow.advance(100, 0.25).steps);
  assert.deepEqual(steps, [0, 0, 0, 1], '0.25× 需要 4 帧才走一步');
  assert.equal(D.createClock(null).advance(250, 'smart').steps, 2, '没有预扫描表时智能档等同 1×');
});

test('时钟智能档顿帧', () => {
  const D = load();
  const rate = new Float32Array(10).fill(1);
  const hold = new Uint16Array(10);
  hold[0] = 150;
  const clock = D.createClock({ rate, hold });
  assert.equal(clock.advance(100, 'smart').steps, 1);
  assert.equal(clock.holding(), true);
  assert.equal(clock.advance(100, 'smart').steps, 0);
  assert.equal(clock.holding(), true, '150ms 顿帧吃掉第二帧后还剩 50ms');
  const third = clock.advance(100, 'smart');
  assert.equal(third.steps, 0);
  assert.equal(third.alpha, 0.5, '剩余 50ms 换成半步插值');
  assert.equal(clock.holding(), false);
  clock.reset();
  assert.equal(clock.holding(), false);
  assert.equal(clock.advance(50, 'smart').steps, 0, 'reset 后累计时间清零');
});

test('时钟智能档放慢', () => {
  const D = load();
  const rate = new Float32Array(20).fill(Math.fround(D.SLOW));
  const hold = new Uint16Array(20);
  const clock = D.createClock({ rate, hold });
  assert.equal(clock.advance(250, 'smart').steps, 1, '0.4 倍下 250ms 走一步');
  assert.equal(clock.advance(249, 'smart').steps, 0);
  assert.equal(clock.advance(1, 'smart').steps, 1);
});

test('时间轴标记', () => {
  const D = load();
  const events = [
    { tick: 3, type: 'chant', side: 'left', spell: 'fireball' },
    { tick: 6, type: 'hit', side: 'right', spell: 'fireball', damage: 10 },
    { tick: 7, type: 'interrupt', side: 'left', spell: 'stun' },
    { tick: 9, type: 'clash', side: 'left', spell: 'stun' },
    { tick: 12, type: 'clashEnd', side: 'right', spell: 'stun', reason: 'win' },
    { tick: 20, type: 'ko', side: 'left' },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(D.marks(events, 21))), [
    { tick: 3, kind: 'chant', side: 'left' },
    { tick: 6, kind: 'hit', side: 'right' },
    { tick: 7, kind: 'hit', side: 'left' },
    { tick: 9, kind: 'clash', side: 'left' },
    { tick: 20, kind: 'ko', side: 'left' },
  ]);
});

test('字幕文案', () => {
  const D = load();
  const spellName = (id) => ({ fireball: '炎弹咒', stun: '昏雷咒' }[id] || id);
  const names = { left: '左方', right: '右方' };
  const cap = (ev) => {
    const c = D.captionFor(ev, names, spellName);
    return c && { slot: c.slot, text: c.text };
  };
  assert.deepEqual(cap({ tick: 1, type: 'chant', side: 'left', spell: 'fireball' }), { slot: 'left', text: '左方 · 炎弹咒' });
  assert.deepEqual(cap({ tick: 2, type: 'interrupt', side: 'left', spell: 'stun' }), { slot: 'left', text: '左方的昏雷咒被打断' });
  assert.deepEqual(cap({ tick: 3, type: 'clash', side: 'left', spell: 'stun' }), { slot: 'center', text: '光束对撞 · 角力开始' });
  assert.deepEqual(cap({ tick: 4, type: 'clashEnd', side: 'left', reason: 'tie' }), { slot: 'center', text: '光束对撞：两败俱伤' });
  assert.deepEqual(cap({ tick: 5, type: 'clashEnd', side: 'right', reason: 'win' }), { slot: 'center', text: '右方 角力取胜' });
  assert.deepEqual(cap({ tick: 6, type: 'ko', side: 'left' }), { slot: 'center', text: '左方 击倒对手' });
  assert.equal(cap({ tick: 7, type: 'burn', side: 'left', spell: 'hellfire', damage: 2 }), null);
  assert.equal(cap({ tick: 8, type: 'release', side: 'left', spell: 'shield' }), null);
  assert.deepEqual({ ...D.captionFor({ type: 'ko', side: 'right' }, null, spellName) }, { slot: 'center', text: '右方 击倒对手' }, '缺省名字');
});
