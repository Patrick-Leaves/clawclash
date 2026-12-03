'use strict';
// 任务 3：640×360 像素剧场画布、整数倍缩放、决斗厅背景/前景与程序地砖。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('反射回放逐帧推进媒体阶段并在切速和快照恢复后保持相同返程画面', async () => {
  const { playerHarness } = require('./helpers/wizard-animation-player');
  const { makeShowcaseScenario } = require('./helpers/wizard-full-scenarios');
  const scenario = makeShowcaseScenario('shield');
  const h = playerHarness();
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, scenario.replay, { onFrame(frame) { latest = frame; } });
  await player.ready;
  player.setSpeed(1);
  const snapshot = player.playbackSnapshot();
  const release = snapshot.events.find(mark => mark.type === 'release' && mark.spell === 'stun');
  release.mediaMs = new Map(snapshot.anchors).get(release.eventId);
  player.seekEvent(release.eventId);
  player.stepFrame();
  assert.equal(player.time(), 3400);
  assert.equal(player.mediaTime(), release.mediaMs + 100);
  player.stepFrame();
  assert.equal(player.time(), 3400);
  assert.equal(player.mediaTime(), release.mediaMs + 200);
  const beam = latest.fx.find(effect => effect.type === 'beam');
  assert.ok(beam);
  player.setSpeed(.5);
  const saved = player.playbackSnapshot();
  const expected = JSON.parse(JSON.stringify(latest.fx));
  player.seek(0);
  player.restorePlaybackSnapshot(saved);
  assert.deepEqual(JSON.parse(JSON.stringify(latest.fx)), expected);
  assert.equal(player.mediaTime(), release.mediaMs + 200);
  player.destroy();
});

test('试玩反射表现停顿按真实帧时长推进且持续追加规则记录', async () => {
  const { playerHarness, SPELLS } = require('./helpers/wizard-animation-player');
  const h = playerHarness();
  const frames = [];
  const live = h.sandbox.WizardRender.createLive(h.canvas, { mySpells: SPELLS,
    bot: { spells: SPELLS, make: () => ({ onTurn(me, opponent, game) {
      return game.tick === 0 ? { cast: { spell: 'stun', aim: opponent.pos } } : {};
    } }) } }, { onFrame(frame) { frames.push(frame); } });
  await live.ready;
  live.cast('shield');
  live.play();
  await h.run(1500);
  assert.ok(frames.some(frame => frame.position.reflection));
  for (let index = 1; index < frames.length; index++) {
    assert.ok(frames[index].position.mediaMs - frames[index - 1].position.mediaMs <= 1000 / 60 + 1e-6,
      '媒体停顿不能使用规则与画面之间的积压差值加速追赶');
  }
  assert.equal(live.playing(), true);
  assert.ok(live.state().simulationTick >= 14);
  assert.ok(live.state().tick >= 10);
  live.destroy();
});

function harness({ broken = false, brokenUrls = [], forbidTime = false, withoutVisual = false } = {}) {
  const calls = [], filters = [], savedFilters = [], fills = [], fillColors = [];
  class Image {
    set src(v) {
      this.url = v;
      const hall = String(v).includes('/sprites/hall-');
      this.width = hall ? 640 : v.includes('guardian-') ? 144 : v.startsWith('data:') || v.includes('/sprite?') ? 32 : 128;
      this.height = hall ? 360 : this.width === 144 ? 32 : 48;
      const pathname = String(v).split('?')[0];
      if (broken || brokenUrls.some((name) => pathname.endsWith(name))) { this.onerror && this.onerror(); } else { this.onload && this.onload(); }
    }
  }
  // 绘制路径不得读系统时间/随机数：只给一个会抛错的 Date.now / Math.random。
  const DrawMath = Object.create(Math);
  if (forbidTime) DrawMath.random = () => { throw new Error('绘制中使用了 Math.random'); };
  const DrawDate = forbidTime ? { now() { throw new Error('绘制中使用了 Date.now'); } } : Date;
  const context = vm.createContext({ Image, Math: DrawMath, Date: DrawDate, devicePixelRatio: 1 });
  if (!withoutVisual) vm.runInContext(fs.readFileSync(require.resolve('../games/wizard/public/visual.js'), 'utf8'), context);
  // 任务 5 起播放器运行时读 root.WizardDirector，页面脚本顺序也是先导播后渲染。
  vm.runInContext(fs.readFileSync(require.resolve('../games/wizard/public/director.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(require.resolve('../games/wizard/public/render.js'), 'utf8'), context);
  const ctx = new Proxy({
    filter: 'none',
    save() { savedFilters.push(this.filter); },
    restore() { this.filter = savedFilters.pop(); },
    measureText: () => ({ width: 10 }),
    setTransform(...v) { calls.push(['setTransform', ...v]); },
    fillRect(...v) { calls.push(['fillRect', ...v]); },
    drawImage: (...v) => {
      calls.push(v);
      if (!(v[0] && v[0].url && String(v[0].url).includes('/hall-'))) filters.push(ctx.filter);
    },
    scale: (...v) => calls.push(['scale', ...v]),
    fill() { calls.push(['fill']); fillColors.push(this.fillStyle); },
  }, {
    // 未显式实现的绘制方法也记录下来：任务 4 用「方法名序列」判断 18 咒形状是否互不相同。
    get(t, k) { return k in t ? t[k] : (...v) => { calls.push([k, ...v]); }; },
    set(t, k, v) { t[k] = v; if (k === 'fillStyle') fills.push(v); return true; },
  });
  const wizard = (extra = {}) => ({ pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0, guardian: null, ...extra });
  const draw = (extra = {}, right = {}, appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, flash = {}, scene = {}) => context.WizardRender.drawScene(ctx, {
    view: { me: wizard(extra), opponent: wizard({ pos: [15, 3], ...right }), game: { zones: [], projectiles: [], clash: null } },
    fx: [], time: 1000, flash, appearances, ...scene,
  });
  // 精灵图调用：排除大厅背景/前景图（它们不属于「角色选帧」）。
  const images = () => calls.filter((c) => c[0] && c[0].url && !String(c[0].url).includes('/hall-'));
  return { calls, fills, fillColors, filters, ctx, draw, images, context };
}

function fakeCanvas({ clientWidth = 640, parent = true } = {}) {
  const toggles = [];
  return {
    toggles,
    canvas: {
      clientWidth, width: 0, height: 0, style: {},
      ...(parent ? { parentElement: { classList: { toggle: (name, on) => toggles.push([name, on]) } } } : {}),
    },
  };
}

test('精灵渲染按站立/施法/受击/倒地选帧，并把右方镜像', () => {
  const h = harness(); h.draw();
  assert.equal(h.images().length, 2);
  assert.match(h.images()[0][0].url, /wizard-hd-03\.png$/);
  assert.equal(h.images()[0][1], 0);
  assert.ok(h.calls.some((c) => c[0] === 'scale' && c[1] === -1));
  h.calls.length = 0; h.draw({ casting: { spell: 'stun', releaseIn: 1 } }, {}, undefined, {});
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 64);
  h.calls.length = 0; h.draw({}, {}, undefined, { left: 120 });
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 128);
  h.calls.length = 0; h.draw({ hp: 0 });
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 192);
  assert.equal(h.ctx.imageSmoothingEnabled, false);
});
test('上传单帧立绘与六种守护兽走各自图片，失败仍能画完整场景', () => {
  const h = harness();
  h.draw({ casting: { spell: 'stun', releaseIn: 1 }, guardian: { charges: 1 } }, {}, { a: { kind: 'upload', spriteUrl: '/api/games/wizard/players/1/sprite?v=1', guardian: 'fox' }, b: { kind: 'preset', preset: 2 } });
  const imageCalls = h.images();
  const uploaded = imageCalls.find((c) => c[0].url.includes('/sprite?'));
  assert.equal(uploaded[1], 0, '上传只有一帧');
  assert.ok(imageCalls.some((c) => c[0].url.endsWith('guardian-fox.png')));
  const bad = harness({ broken: true }); assert.doesNotThrow(() => bad.draw());
  assert.equal(bad.calls.filter((c) => c[0] && c[0].url).length, 0, '图片失败回到纸片人');
});

test('预设角色优先高清图集，上传外观仍使用旧单帧，左右镜像保持脚底锚点', () => {
  const h = harness(); h.draw();
  const roles = h.images().filter((c) => c[0] && c[0].url && String(c[0].url).includes('/wizard'));
  assert.equal(roles.length, 2);
  assert.match(roles[0][0].url, /wizard-hd-03\.png$/);
  assert.equal(roles[0][1], 0);
  assert.equal(roles[0][3], 64);
  assert.equal(roles[0][4], 96);
  h.calls.length = 0;
  h.draw({ casting: { spell: 'stun', releaseIn: 1 } });
  const cast = h.images().find((c) => c[0] && c[0].url && String(c[0].url).includes('/wizard-hd-03'));
  assert.equal(cast[1], 64);
  h.calls.length = 0;
  h.draw({}, {}, { a: { kind: 'upload', spriteUrl: '/api/games/wizard/players/1/sprite?v=1' }, b: { kind: 'preset', preset: 2 } });
  const upload = h.images().find((c) => c[0] && c[0].url && String(c[0].url).includes('/sprite?'));
  assert.equal(upload[1], 0);
  assert.equal(upload[3], 32);
  assert.equal(upload[4], 48);
  const translate = h.calls.filter((c) => c[0] === 'translate');
  assert.ok(translate.length >= 2, '左右角色都应按脚底锚点平移');
});

test('高清炎弹按飞行进度与命中进度绘制，资源失败回退旧特效', () => {
  const h = harness();
  const R = h.context.WizardRender;
  const view = { me: { pos: [3, 3] }, opponent: { pos: [15, 3] } };
  const fx = R.makeReleaseEffects({ tick: 1, type: 'release', side: 'left', spell: 'fireball' }, view, { fireball: { type: 'projectile' } });
  assert.equal(fx[0].type, 'fireball-cast', 'release 事件只保留施法闪光，避免与 engine projectile 重复画火球');
  h.calls.length = 0;
  const impact = R.makeHitEffects({ tick: 2, type: 'hit', side: 'left', spell: 'fireball', damage: 4 }, view, { fireball: { type: 'projectile' } });
  assert.ok(impact.some((e) => e.type === 'fireball-impact'));
  h.draw({}, {}, undefined, {}, { fx: impact, time: 1000 });
  assert.ok(h.images().some((c) => c[0] && /impact-fireball-hd\.png$/.test(c[0].url)));
  const bad = harness({ brokenUrls: ['spell-fireball-hd.png', 'impact-fireball-hd.png'] });
  assert.doesNotThrow(() => bad.draw({}, {}, undefined, {}, { fx: fx.concat(impact), time: 1000, view: { me: { pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0 }, opponent: { pos: [15, 3], hp: 100, status: {}, casting: null, shield: 0 }, game: { zones: [], projectiles: [{ owner: 'me', spell: 'fireball', pos: [6, 3], vel: [1, 0], radius: 0.2, rangeLeft: 9 }], clash: null } } }));
  assert.ok(bad.calls.some((c) => c[0] === 'fillRect' || c[0] === 'fill'), '高清资源失败后仍应绘制程序特效');
});

test('左右炎弹都按自身 rangeLeft 得到单调飞行帧，不因方向倒放', () => {
  const positions = [3, 5, 7, 9, 11, 13, 15];
  const collect = (owner, velocity, reverse) => {
    const h = harness();
    const frames = [];
    for (let i = 0; i < positions.length; i++) {
      h.calls.length = 0;
      const x = reverse ? positions[positions.length - 1 - i] : positions[i];
      h.draw({}, {}, undefined, {}, {
        view: { me: { pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0 }, opponent: { pos: [15, 3], hp: 100, status: {}, casting: null, shield: 0 }, game: { zones: [], projectiles: [{ owner, spell: 'fireball', pos: [x, 3], vel: velocity, radius: 0.2, rangeLeft: 12 - i * 2 }], clash: null } },
        fx: [], time: 1000,
      });
      const fire = h.images().find((c) => c[0] && /spell-fireball-hd\.png$/.test(c[0].url));
      frames.push(fire && fire[1]);
    }
    return frames;
  };
  const left = collect('me', [1, 0], false);
  const right = collect('opponent', [-1, 0], true);
  assert.deepEqual(left, [0, 64, 128, 256, 320, 384, 448]);
  assert.deepEqual(right, left, '右侧只改变空间方向，帧序仍应从 0 到 7 单调前进');
  assert.ok(left.every((x, i) => i === 0 || x >= left[i - 1]));
});

test('试玩与回放真实播放器路径共享炎弹锚点、飞行帧与命中阶段', () => {
  const makeEngine = () => ({
    initMatchState() { return { tick: 0, maxTicks: 4, over: null }; },
    buildView(st) {
      const event = st.tick === 2
        ? { time: 0.1, type: 'release', who: 'me', spell: 'fireball' }
        : st.tick === 3
          ? { time: 0.2, type: 'hit', who: 'me', spell: 'fireball', damage: 10 }
          : null;
      return {
        me: { pos: [4, 3], hp: 100, focus: 5, status: {}, casting: { spell: 'fireball', aim: [12, 3], releaseIn: 1 }, shield: 0, guardian: null, spells: [{ id: 'fireball', level: 1, cooldown: 0 }] },
        opponent: { pos: [12, 3], hp: 100, focus: 5, status: {}, casting: null, shield: 0, guardian: null, spells: [{ id: 'fireball', level: 1, cooldown: 0 }] },
        game: {
          tick: st.tick, time: st.tick / 10, timeLimit: 90, spellbook: { fireball: { type: 'projectile' } },
          zones: [], projectiles: st.tick === 2 ? [{ owner: 'me', spell: 'fireball', pos: [7, 3], vel: [1, 0], radius: 0.2, rangeLeft: 8 }] : [],
          clash: null, events: event ? [event] : [],
        },
      };
    },
    step(st) { st.tick += 1; if (st.tick >= 4) st.over = { winner: 'a', reason: 'ko' }; },
    replayFrom() { return { endHash: 'ok' }; },
  });
  const makeBot = () => ({ onTurn() { return { move: null }; } });
  const livePh = playerHarness();
  const replayPh = playerHarness();
  const liveEngine = makeEngine();
  const replayEngine = makeEngine();
  livePh.context.WizardEngine = liveEngine;
  replayPh.context.WizardEngine = replayEngine;
  const scan = replayPh.context.WizardDirector.scanReplay;
  replayPh.context.WizardDirector.scanReplay = () => ({ events: [], endTick: 4, level: () => 1 });
  const liveTicks = [], replayTicksSeen = [];
  const appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } };
  const live = livePh.R.createLive(livePh.canvas, {
    bot: { spells: ['fireball'], make: makeBot }, mySpells: ['fireball'], myName: '我', botName: '对手', appearances,
  }, { onTick(e) { liveTicks.push(e); } });
  const payload = { rngLog: [], spells: { a: ['fireball'], b: ['fireball'] }, leftSeat: 'a', maxTicks: 4, endHash: 'ok', appearances };
  const replay = replayPh.R.createReplay(replayPh.canvas, payload, { onTick(e) { replayTicksSeen.push(e); } });
  const driveTo = (ph, player, target) => {
    player.play();
    let guard = 0, ops = [];
    while (player.state().tick < target && guard < 100) {
      ph.ops.length = 0;
      assert.ok(ph.tick(16), '播放器应持续产生 RAF 帧');
      ops = ph.ops.slice();
      guard++;
    }
    assert.equal(player.state().tick, target, '播放器应到达目标逻辑 tick');
    return ops;
  };
  const liveRelease = driveTo(livePh, live, 2);
  const replayRelease = driveTo(replayPh, replay, 2);
  const liveImpact = driveTo(livePh, live, 3);
  const replayImpact = driveTo(replayPh, replay, 3);
  const imageSig = (ops, suffix) => ops.filter((op) => op[0] && op[0].url && String(op[0].url).endsWith(suffix)).map((op) => [op[1], op[5], op[6]]);
  assert.deepEqual(imageSig(liveRelease, 'spell-fireball-hd.png'), imageSig(replayRelease, 'spell-fireball-hd.png'), 'live/replay 飞行帧和落点必须一致');
  assert.deepEqual(spriteDraws(liveRelease, 'wizard-03'), spriteDraws(replayRelease, 'wizard-03'), 'live/replay 左方脚底锚点必须一致');
  assert.deepEqual(imageSig(liveImpact, 'impact-fireball-hd.png'), imageSig(replayImpact, 'impact-fireball-hd.png'), 'live/replay 命中帧必须一致');
  assert.equal(JSON.stringify(liveTicks.find((e) => e.tick === 2).events), JSON.stringify(replayTicksSeen.find((e) => e.tick === 2).events), '放出事件序列必须一致');
  assert.equal(JSON.stringify(liveTicks.find((e) => e.tick === 3).events), JSON.stringify(replayTicksSeen.find((e) => e.tick === 3).events), '命中事件序列必须一致');
  live.destroy(); replay.destroy();
  replayPh.context.WizardDirector.scanReplay = scan;
});

test('release 事件与同一 engine projectile 只绘制一颗炎弹', () => {
  const h = harness();
  const R = h.context.WizardRender;
  const view = { me: { pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0 }, opponent: { pos: [15, 3], hp: 100, status: {}, casting: null, shield: 0 }, game: { zones: [], projectiles: [{ owner: 'me', spell: 'fireball', pos: [6, 3], vel: [1, 0], radius: 0.2, rangeLeft: 9 }], clash: null } };
  const fx = R.makeReleaseEffects({ tick: 1, type: 'release', side: 'left', spell: 'fireball' }, view, { fireball: { type: 'projectile' } });
  h.draw({}, {}, undefined, {}, { view, fx, time: 1000 });
  assert.equal(h.images().filter((c) => c[0] && /spell-fireball-hd\.png$/.test(c[0].url)).length, 1);
});

test('preset 01/02 优先加载 HD，HD 失败回退 legacy；impact 超寿命不再绘制', () => {
  const h = harness();
  h.draw({}, {}, { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } });
  assert.ok(h.images().some((c) => /wizard-hd-01\.png$/.test(c[0].url)));
  assert.ok(h.images().some((c) => /wizard-hd-02\.png$/.test(c[0].url)));
  const bad = harness({ brokenUrls: ['wizard-hd-01.png', 'wizard-hd-02.png'] });
  bad.draw({}, {}, { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } });
  assert.ok(bad.images().some((c) => /wizard-01\.png$/.test(c[0].url)));
  assert.ok(bad.images().some((c) => /wizard-02\.png$/.test(c[0].url)));
  const expired = harness();
  expired.draw({}, {}, undefined, {}, { fx: [{ type: 'fireball-impact', at: [15, 3], color: '#ff7a1a', life: 360, time: 360 }] });
  assert.equal(expired.images().filter((c) => /impact-fireball-hd\.png$/.test(c[0].url)).length, 0);
});

test('石缚中的精灵通过离屏灰度图变灰，不在主画布使用 GPU 滤镜', () => {
  const h = harness();
  h.draw({ status: { petrify: 2 } });
  assert.ok(h.filters.every((filter) => filter === 'none'), '主画布滤镜会在 GPU 全屏下产生深色精灵矩形');
  h.filters.length = 0;
  h.draw({ status: { petrify: 0 } });
  assert.ok(h.filters.every((filter) => filter === 'none'));
});

test('战斗特效有 96 个上限，过期特效会立即回收', () => {
  const context = harness();
  assert.equal(context.context.WizardRender.PARTICLE_LIMIT, 96);
  const old = { type: 'burst', at: [1, 1], color: '#fff', time: 100, life: 50 };
  const live = Array.from({ length: 110 }, (_, i) => ({ type: 'burst', at: [i, 1], color: '#fff', time: 0, life: 1000 }));
  assert.equal(context.context.WizardRender.pruneEffects([old, ...live]).length, 96);
});

// ------------------------------------------------------------
// 任务 3：640×360 剧场、整数倍缩放、程序大厅
// ------------------------------------------------------------
test('LAYOUT/ANCHORS 与生成器一致，投影按新原点与地砖尺寸', () => {
  const R = harness().context.WizardRender;
  const HALL = require('../tools/wizard-art/hall.js');
  // vm 里建的对象跨 realm，先取回本进程的普通对象再做深比较。
  assert.deepEqual(JSON.parse(JSON.stringify(R.LAYOUT)), HALL.LAYOUT);
  assert.deepEqual(JSON.parse(JSON.stringify(R.ANCHORS)), HALL.ANCHORS);
  assert.deepEqual(Array.from(R.proj(0, 0)), [224, 100]);
  assert.deepEqual(Array.from(R.proj(18, 6)), [416, 292]);
});

test('fitCanvas 按显示宽度与 dpr 取整数倍并切换画内 HUD', () => {
  const h = harness();
  const R = h.context.WizardRender;
  const a = fakeCanvas({ clientWidth: 960 });
  const ra = R.fitCanvas(a.canvas, { dpr: 1 });
  assert.equal(ra.k, 2);
  assert.equal(ra.cssWidth, 960);
  assert.equal(ra.hudInCanvas, true);
  assert.equal(a.canvas.width, 1280);
  assert.equal(a.canvas.height, 720);
  const b = fakeCanvas({ clientWidth: 375 });
  const rb = R.fitCanvas(b.canvas, { dpr: 2 });
  assert.equal(rb.k, 1);
  assert.equal(rb.hudInCanvas, false);
  assert.deepEqual(b.toggles.map((t) => t.join(':')), ['wz-hud-in-canvas:false']);
  const c = fakeCanvas({ clientWidth: 1920 });
  assert.equal(R.fitCanvas(c.canvas, { dpr: 2 }).k, 4);
  assert.equal(c.canvas.width, 2560);
  assert.equal(c.canvas.height, 1440);
  // dpr 缺省读 root.devicePixelRatio
  h.context.devicePixelRatio = 2;
  assert.equal(R.fitCanvas(fakeCanvas({ clientWidth: 640 }).canvas).k, 2);
  // 没有父节点时也不应抛错
  assert.doesNotThrow(() => R.fitCanvas(fakeCanvas({ clientWidth: 720, parent: false }).canvas, { dpr: 1 }));
});

test('每帧只有一次固定 setTransform（k=2 连续 50 帧）', () => {
  const h = harness();
  for (let i = 0; i < 50; i++) h.draw({}, {}, undefined, {}, { k: 2, time: 1000 + i * 16 });
  const transforms = h.calls.filter((c) => c[0] === 'setTransform');
  assert.equal(transforms.length, 50);
  for (const t of transforms) assert.deepEqual(Array.from(t.slice(1)), [2, 0, 0, 2, 0, 0]);
});

test('大厅背景/前景图分别画在最底与角色之后', () => {
  const h = harness();
  h.draw();
  const hall = h.calls.filter((c) => c[0] && c[0].url && String(c[0].url).includes('/hall-'));
  assert.deepEqual(hall.map((c) => String(c[0].url).split('/').pop()), ['hall-horizontal-back.png', 'hall-horizontal-front.png']);
});

test('绘制层序严格为背景、战台、地面特效、阴影、角色/飞弹、命中特效、前景、HUD', () => {
  const h = harness();
  h.draw({}, {}, undefined, {}, {
    hud: { names: { left: '甲', right: '乙' }, captions: [] },
    view: { me: { pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0 }, opponent: { pos: [15, 3], hp: 100, status: {}, casting: null, shield: 0 }, game: { zones: [], projectiles: [{ owner: 'me', spell: 'fireball', pos: [5, 3], vel: [1, 0], radius: 0.2 }], clash: null } },
  });
  const names = h.calls.map((c) => c[0] && c[0].url ? String(c[0].url).split('/').pop() : String(c[0]));
  const back = names.indexOf('hall-horizontal-back.png');
  const front = names.indexOf('hall-horizontal-front.png');
  const hud = names.lastIndexOf('fillText');
  assert.ok(back >= 0 && front > back && hud > front, `层序不正确: ${names.slice(0, 30).join(',')}`);
  assert.ok(h.calls.findIndex((c) => c[0] === 'fill' || c[0] === 'fillRect') > back);
});

test('背景图加载失败仍画出完整大厅（地面回退到画面底部）', () => {
  const h = harness({ broken: true });
  assert.doesNotThrow(() => h.draw({ status: { stun: 2 } }));
  const ground = h.calls.filter((c) => c[0] === 'fillRect' && c[2] <= 300 && c[2] + c[4] >= 360);
  assert.ok(ground.length > 0, '程序回退没有把地面画到画面底部');
  for (const color of ['#4a4f63', '#62677d', '#343e63', '#232a45', '#151a2e', '#0b0e1a']) {
    assert.ok(h.fills.includes(color), `程序回退缺少调色板颜色 ${color}`);
  }
});

test('横向背景失败时 legacy 回退使用旧投影，不混用 WizardVisual.project', () => {
  const h = harness({ brokenUrls: ['hall-horizontal-back.png', 'hall-horizontal-front.png'] });
  assert.doesNotThrow(() => h.draw());
  const translate = h.calls.find((c) => c[0] === 'translate' && c[1] === 224);
  assert.ok(translate, '旧大厅回退时角色应使用 legacy proj 的 x=224，而不是横向投影的 x=138');
});

test('缺少 WizardVisual 时即使横向背景可用也整体回退 legacy 大厅', () => {
  const h = harness({ withoutVisual: true });
  h.draw();
  const halls = h.calls
    .filter((c) => c[0] && c[0].url && String(c[0].url).includes('/sprites/hall-'))
    .map((c) => String(c[0].url));
  assert.ok(halls.some((url) => url.endsWith('/hall-back.png')), '缺少 WizardVisual 时应加载旧 hall-back');
  assert.ok(!halls.some((url) => url.endsWith('/hall-horizontal-back.png')), '缺少 WizardVisual 时不得加载横向背景');
});

test('横向背景成功但新前景失败时回退到旧前景图', () => {
  const h = harness({ brokenUrls: ['hall-horizontal-front.png'] });
  assert.doesNotThrow(() => h.draw());
  const hall = h.calls.filter((c) => c[0] && c[0].url && String(c[0].url).includes('/hall-'));
  assert.deepEqual(hall.map((c) => String(c[0].url).split('/').pop()), ['hall-horizontal-back.png', 'hall-front.png']);
});

test('正式场景四层成功时只绘制正式 PNG，且同一画布锁定 assetMode', () => {
  const h = harness();
  const formal = { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' };
  h.draw({}, {}, undefined, {}, { assetMode: formal });
  const first = h.calls.filter((c) => c[0] && c[0].url).map((c) => String(c[0].url));
  assert.ok(first.includes('/games/wizard/sprites/hall-formal-back.png'));
  assert.ok(first.includes('/games/wizard/sprites/hall-formal-arena.png'));
  assert.ok(first.includes('/games/wizard/sprites/hall-formal-environment.png'));
  assert.ok(first.includes('/games/wizard/sprites/hall-formal-front.png'));
  h.calls.length = 0;
  h.draw({}, {}, undefined, {}, { assetMode: { scene: 'horizontal', wizard: { left: 'legacy', right: 'legacy' }, fireball: 'legacy' } });
  const second = h.calls.filter((c) => c[0] && c[0].url).map((c) => String(c[0].url));
  assert.ok(second.some((url) => url.includes('hall-formal-')), '播放过程中不得切换到横向场景');
});

test('正式角色使用 formalWizardFrame 的施法/受击/倒地帧', () => {
  const h = harness();
  const mode = { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' };
  const appearance = { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } };
  h.draw({ casting: { spell: 'stun', releaseIn: 1 } }, {}, appearance, {}, { assetMode: mode });
  let roles = h.images().filter((c) => String(c[0].url).includes('wizard-formal-'));
  assert.equal(roles[0][1], 5 * 96, '正式施法在 250ms 后停留第 5 帧');
  h.calls.length = 0;
  h.draw({ hp: 0 }, {}, appearance, { right: 120 }, { assetMode: mode });
  roles = h.images().filter((c) => String(c[0].url).includes('wizard-formal-'));
  assert.ok(roles.some((c) => c[1] === 7 * 96), '正式倒地应锁定第 7 帧');
});

test('正式炎弹飞行与命中实际绘制正式 atlas、源帧和 pivot', () => {
  const h = harness();
  const mode = { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' };
  const view = {
    me: { pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0 },
    opponent: { pos: [15, 3], hp: 100, status: {}, casting: null, shield: 0 },
    game: { zones: [], projectiles: [{ owner: 'me', spell: 'fireball', pos: [9, 3], vel: [1, 0], radius: 0.2, rangeLeft: 6 }], clash: null },
  };
  h.draw({}, {}, undefined, {}, {
    assetMode: mode,
    view,
    fx: [{ type: 'fireball-impact', at: [15, 3], color: '#ff7a1a', life: 360, time: 180 }],
    time: 1000,
  });
  const flight = h.calls.find((c) => c[0] && /spell-fireball-formal\.png$/.test(c[0].url));
  assert.ok(flight, '正式模式应绘制正式飞行 atlas');
  assert.equal(flight[1], 4 * 64, '飞行 0.5 进度应取第 4 帧');
  assert.deepEqual([flight[2], flight[3], flight[4]], [0, 64, 64], '飞行源帧边界应为 64×64');
  const impact = h.calls.find((c) => c[0] && /impact-fireball-formal\.png$/.test(c[0].url));
  assert.ok(impact, '正式模式应绘制正式命中 atlas');
  assert.equal(impact[1], 3 * 96, '命中 0.5 进度应取第 3 帧');
  assert.deepEqual([impact[2], impact[3], impact[4]], [0, 96, 96], '命中源帧边界应为 96×96');
  const impactPoint = h.context.WizardVisual.project([15, 3]);
  assert.equal(impact[5], Math.round(impactPoint[0] - 48), '命中 pivot x 应以 48px 为中心');
  assert.equal(impact[6], Math.round(impactPoint[1] - 64), '命中 pivot y 应以 64px 为脚底基准');
});

test('正式左右角色镜像保持相同脚底锚点和屏幕基准坐标', () => {
  const h = harness();
  const mode = { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' };
  h.draw({}, {}, { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } }, {}, { assetMode: mode });
  const roles = h.calls.filter((c) => c[0] && /wizard-formal-/.test(c[0].url));
  assert.equal(roles.length, 2);
  assert.deepEqual(roles.map((c) => c.slice(5, 7)), [[-48, -92], [-48, -92]], '左右角色都以 [48,92] 脚底锚点绘制');
  const roleTranslations = roles.map((role) => {
    const index = h.calls.indexOf(role);
    for (let i = index - 1; i >= 0; i -= 1) {
      if (h.calls[i][0] === 'translate') return h.calls[i].slice(1);
    }
    return null;
  });
  const expectedLeft = h.context.WizardVisual.project([3, 3]);
  const expectedRight = h.context.WizardVisual.project([15, 3]);
  assert.deepEqual(roleTranslations.map((p) => p && p.map(Math.round)), [
    Array.from(expectedLeft, Math.round), Array.from(expectedRight, Math.round),
  ], '左右角色屏幕基准应分别对应各自投影坐标');
  assert.equal(roleTranslations[0][1], roleTranslations[1][1], '左右角色脚底 y 必须使用同一投影基准');
  assert.ok(h.calls.some((c) => c[0] === 'scale' && c[1] === -1), '右方角色必须水平镜像');
});

test('formalWizardFrame 覆盖正式施法 4/5、受击 6、倒地 7 帧', () => {
  const V = harness().context.WizardVisual;
  const stand = V.formalWizardFrame('idle', 0);
  assert.equal(stand.index, 0);
  assert.equal(stand.width, 96);
  assert.equal(stand.height, 96);
  assert.equal(stand.holdMs, 125);
  assert.deepEqual(Array.from(stand.anchor), [48, 92]);
  assert.equal(V.formalWizardFrame('idle', 125).index, 1);
  assert.equal(V.formalWizardFrame('idle', 250).index, 2);
  assert.equal(V.formalWizardFrame('idle', 500).index, 0, '站立四帧循环应在 500ms 回到首帧');
  const cast0 = V.formalWizardFrame('casting', 0);
  assert.equal(cast0.index, 4);
  assert.equal(cast0.holdMs, 125);
  assert.equal(V.formalWizardFrame('casting', 124).index, 4);
  const cast1 = V.formalWizardFrame('casting', 125);
  assert.equal(cast1.index, 5);
  assert.equal(cast1.holdMs, 250);
  assert.equal(V.formalWizardFrame('casting', 249).index, 5);
  assert.equal(V.formalWizardFrame('casting', 250).index, 5, '施法完成后应停留第 5 帧');
  const hit = V.formalWizardFrame('hit', 0);
  assert.equal(hit.index, 6);
  assert.equal(hit.holdMs, 120);
  assert.equal(hit.width, 96);
  assert.equal(hit.height, 96);
  assert.deepEqual(Array.from(hit.anchor), [48, 92]);
  assert.equal(V.formalWizardFrame('hit', 119).index, 6);
  assert.equal(V.formalWizardFrame('hit', 120).index, 6);
  assert.equal(V.formalWizardFrame('defeated', 0).index, 7);
  assert.equal(V.formalWizardFrame('defeated', 9999).index, 7, '倒地帧必须锁定');
});

test('正式资源预加载按场景组原子决定，并暴露回退状态', async () => {
  const h = harness();
  const mode = await h.context.WizardRender.preloadVisualAssets({ ImageCtor: h.context.Image, timeoutMs: 20 });
  assert.deepEqual(mode.scene, 'formal');
  assert.equal(mode.wizard.left, 'formal');
  assert.equal(mode.wizard.right, 'formal');
  assert.equal(mode.fireball, 'formal');
  const broken = harness({ brokenUrls: ['hall-formal-arena.png'] });
  const fallback = await broken.context.WizardRender.preloadVisualAssets({ ImageCtor: broken.context.Image, timeoutMs: 20 });
  assert.equal(fallback.scene, 'horizontal', '正式场景任一层失败必须整组回退');
  assert.equal(fallback.wizard.left, 'formal', '角色组不应受场景失败影响');

  const missingExtra = harness({ brokenUrls: ['wizard-formal-03.png'] });
  const firstPair = await missingExtra.context.WizardRender.preloadVisualAssets({ ImageCtor: missingExtra.context.Image, timeoutMs: 20 });
  assert.equal(firstPair.wizard.left, 'formal', '缺少 formal-03 不得阻塞首批左侧 formal-01');
  assert.equal(firstPair.wizard.right, 'formal', '缺少 formal-03 不得阻塞首批右侧 formal-02');

  const independent = harness({ brokenUrls: ['wizard-formal-01.png', 'spell-fireball-formal.png'] });
  const independentMode = await independent.context.WizardRender.preloadVisualAssets({ ImageCtor: independent.context.Image, timeoutMs: 20 });
  assert.equal(independentMode.scene, 'formal', '角色/炎弹失败不得拖垮正式场景');
  assert.equal(independentMode.wizard.left, 'hd', '左角色失败应独立回退 HD');
  assert.equal(independentMode.wizard.right, 'formal');
  assert.equal(independentMode.fireball, 'hd', '炎弹失败应独立回退 HD');

  const timed = harness();
  timed.context.setTimeout = setTimeout;
  class NeverImage {}
  const timeoutMode = await timed.context.WizardRender.preloadVisualAssets({ ImageCtor: NeverImage, timeoutMs: 5 });
  assert.equal(timeoutMode.scene, 'horizontal', '正式场景超时必须整组回退');
});

test('asset-check 输出单帧信息', () => {
  const checker = require('../tools/wizard-art/asset-check');
  const report = checker.report(path.join(__dirname, '..', 'games/wizard/public/sprites/hall-handpainted-0.png'));
  assert.match(report.text, /frames:1/);
});

test('手绘大厅四块图拼满场景，先于角色与字幕绘制且不读取像素大厅', () => {
  const h = harness();
  const visual = h.context.WizardVisual;
  const images = new Map(visual.HANDPAINTED_HALL.map(url => [url, { url }]));
  h.draw({}, {}, undefined, {}, {
    assetMode: { scene: 'handpainted' },
    assetSelection: { images, assetMode: { fireball: 'legacy' }, actors: {} },
    hud: { names: { left: '甲', right: '乙' }, captions: [] },
  });
  const draws = h.calls.filter(call => call[0]?.url?.includes('hall-'));
  assert.deepEqual(draws.map(([image, ...rect]) => [image.url, ...rect]), [
    [visual.HANDPAINTED_HALL[0], 0, 0, 320, 180],
    [visual.HANDPAINTED_HALL[1], 320, 0, 320, 180],
    [visual.HANDPAINTED_HALL[2], 0, 180, 320, 180],
    [visual.HANDPAINTED_HALL[3], 320, 180, 320, 180],
  ]);
  assert.ok(h.calls.indexOf(draws.at(-1)) < h.calls.findIndex(call => call[0] === 'fillText'));
});

test('绘制不读系统时间与随机数（含昏迷星标）', () => {
  const h = harness({ forbidTime: true });
  assert.doesNotThrow(() => h.draw({ status: { stun: 2 } }));
  assert.doesNotThrow(() => h.draw({ status: { stun: 1 }, casting: { spell: 'stun', releaseIn: 3 } }, {}, undefined, { left: 100 }));
});

// ------------------------------------------------------------
// 任务 4：18 咒按形状区分、命中边缘光与画内像素 HUD
// ------------------------------------------------------------
const SPELLBOOK = require('../games/wizard/engine/spellbook.js');
const BOOK = SPELLBOOK.book(2);
const SPELL_IDS = Object.keys(BOOK);
const EXPECTED_SHAPE = {
  stun: 'zigzag', disarm: 'pillar', tickle: 'bubbles', fireball: 'comet', frost: 'icicle', cleave: 'crescent',
  shield: 'dome', petrify: 'rubble', impede: 'rings', silence: 'thread', dispel: 'halo', dance: 'notes',
  shatter: 'shards', blast: 'mortar', shadowblade: 'slashes', guardian: 'beast', hang: 'hook', hellfire: 'flames',
};
const EXPECTED_STATUS = { stun: '昏迷', disarm: '缴械', silence: '封咒', petrify: '石化', dance: '乱舞', hang: '倒悬', slow: '减速' };

function simWizard(extra = {}) {
  return { pos: [3, 3], hp: 100, focus: 5, status: {}, casting: null, shield: 0, guardian: null, spells: [], ...extra };
}
function simView(extra = {}) {
  return {
    me: simWizard(extra.me),
    opponent: simWizard({ pos: [15, 3], ...extra.opponent }),
    game: { tick: 0, time: 0, timeLimit: 90, zones: [], projectiles: [], clash: null, ...extra.game },
  };
}
// 按咒语类型选一种「该咒会出现在画面上」的方式：飞弹 / 放出特效 / 区域。
function isolatedScene(R, spell) {
  const sp = BOOK[spell];
  const view = simView();
  let fx = [];
  if (sp.type === 'proj') {
    view.game.projectiles.push({ owner: 'me', spell, pos: [5, 3], vel: [1, 0], radius: (sp.radius || 250) / 1000, rangeLeft: 5 });
  } else if (sp.type === 'area') {
    view.game.zones.push({ owner: 'me', spell, center: [9, 3], radius: (sp.radius || 1500) / 1000, landsIn: 0.4, timeLeft: 0.4 });
  } else {
    fx = R.makeReleaseEffects({ tick: 0, type: 'release', side: 'left', spell }, view, BOOK);
  }
  return { view, fx };
}
function drawIsolated(h, R, spell) {
  const { view, fx } = isolatedScene(R, spell);
  R.drawScene(h.ctx, {
    view, fx, time: 1000, flash: {},
    appearances: { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, k: 1,
  });
}
// 操作签名只看「调用哪个方法」，忽略颜色与坐标；精灵图统一记成 drawImage。
function methodSignature(calls) {
  return calls.map((c) => (c[0] && c[0].url ? 'drawImage' : String(c[0]))).join('|');
}

test('18 咒形状表互不相同，且每咒都能在画面上画出来', () => {
  const h = harness();
  const R = h.context.WizardRender;
  assert.equal(SPELL_IDS.length, 18);
  assert.deepEqual(JSON.parse(JSON.stringify(R.SPELL_SHAPE)), EXPECTED_SHAPE);
  assert.equal(new Set(Object.values(R.SPELL_SHAPE)).size, 18, '18 个形状键必须两两不同');
  assert.deepEqual(JSON.parse(JSON.stringify(R.STATUS_TEXT)), EXPECTED_STATUS);
  assert.equal(R.TEXT_LIFE, 1200);
  assert.equal(R.EDGE_LIFE, 300);
  for (const spell of SPELL_IDS) {
    const { view, fx } = isolatedScene(R, spell);
    assert.doesNotThrow(() => R.drawScene(h.ctx, {
      view, fx, time: 1000, flash: {},
      appearances: { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, k: 1,
    }), `${spell} 绘制抛错`);
    // 放出特效只给光束 / 锥 / 自身 / 召唤类；飞弹与区域靠实体绘制。
    const type = BOOK[spell].type;
    if (['proj', 'area'].includes(type)) assert.equal(fx.length, 0, `${spell} 不应产出放出特效`);
    else assert.ok(fx.length > 0, `${spell} 缺少放出特效`);
    if (type === 'beam') assert.equal(fx[0].type, 'beam');
    if (type === 'cone') assert.equal(fx[0].type, 'cone');
    if (type === 'self' || type === 'summon') assert.equal(fx[0].type, 'self');
  }
});

test('18 咒形状不只靠颜色：单独绘制时的操作签名两两不同', () => {
  const sigs = new Map();
  for (const spell of SPELL_IDS) {
    const h = harness();
    const R = h.context.WizardRender;
    drawIsolated(h, R, spell);
    sigs.set(spell, methodSignature(h.calls));
  }
  const groups = new Map();
  for (const [spell, sig] of sigs) {
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(spell);
  }
  const dup = [...groups.values()].filter((g) => g.length > 1);
  assert.deepEqual(dup, [], `这些咒语的绘制操作序列完全相同：${JSON.stringify(dup)}`);
  assert.equal(new Set(sigs.values()).size, 18);
});

test('命中特效：伤害数字停留 1.2 秒、带状态名，并落在受击者身上', () => {
  const R = harness().context.WizardRender;
  const view = simView();
  const hit = R.makeHitEffects({ tick: 1, type: 'hit', spell: 'stun', damage: 8, side: 'right' }, view, BOOK);
  assert.ok(hit.some((e) => e.type === 'text' && e.text === '-8' && e.life === R.TEXT_LIFE));
  assert.ok(hit.some((e) => e.type === 'text' && e.text === '昏迷' && e.life === R.TEXT_LIFE));
  assert.ok(hit.some((e) => e.type === 'burst'));
  // hit 的 side 是攻击者：右方出手 → 受击者是左方 me。
  assert.deepEqual(Array.from(hit.find((e) => e.text === '-8').at), [3, 3]);
  // 左方出手 → 受击者是右方 opponent。
  const hitLeft = R.makeHitEffects({ tick: 2, type: 'hit', spell: 'fireball', damage: 10, side: 'left' }, view, BOOK);
  assert.deepEqual(Array.from(hitLeft.find((e) => e.text === '-10').at), [15, 3]);
  // burn / bleed 的 side 是受击者本人。
  const burn = R.makeHitEffects({ tick: 3, type: 'burn', spell: 'hellfire', damage: 5, side: 'left' }, view, BOOK);
  assert.deepEqual(Array.from(burn.find((e) => e.text === '-5').at), [3, 3]);
  const bleed = R.makeHitEffects({ tick: 4, type: 'bleed', spell: 'shadowblade', damage: 4, side: 'right' }, view, BOOK);
  assert.deepEqual(Array.from(bleed.find((e) => e.text === '-4').at), [15, 3]);
  // 0 伤害但有状态（石缚）仍要出状态名与命中爆发。
  const petrify = R.makeHitEffects({ tick: 5, type: 'hit', spell: 'petrify', damage: 0, side: 'left' }, view, BOOK);
  assert.ok(petrify.some((e) => e.type === 'text' && e.text === '石化'));
  assert.ok(petrify.some((e) => e.type === 'burst'));
  // 纯函数：不改动传入的视图。
  assert.deepEqual(view.me.pos, [3, 3]);
  assert.deepEqual(view.opponent.pos, [15, 3]);
});

test('HUD 只在提供 hud 时绘制，字幕到期后消失', () => {
  const h = harness();
  const R = h.context.WizardRender;
  const spells = ['stun', 'fireball', 'cleave', 'shield', 'blast', 'hellfire'].map((id, i) => ({ id, level: Math.min(3, Math.floor(i / 2) + 1), cooldown: i === 2 ? 3.5 : 0 }));
  const view = simView({ me: { spells }, game: { time: 30, timeLimit: 90 } });
  const opts = { view, fx: [], time: 1000, flash: {}, appearances: { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, k: 1 };
  R.drawScene(h.ctx, { ...opts, hud: null });
  assert.ok(!h.calls.some((c) => c[0] === 'fillText' && String(c[1]).includes('甲')), 'hud:null 不应画名字');
  h.calls.length = 0;
  R.drawScene(h.ctx, { ...opts, hud: { names: { left: '甲', right: '乙' }, captions: [{ slot: 'left', text: '甲 · 昏雷咒', until: 2000 }] } });
  assert.ok(h.calls.some((c) => c[0] === 'fillText' && c[1] === '甲'), '缺少左方名字');
  assert.ok(h.calls.some((c) => c[0] === 'fillText' && c[1] === '乙'), '缺少右方名字');
  assert.ok(h.calls.some((c) => c[0] === 'fillText' && c[1] === '甲 · 昏雷咒'), '缺少未到期字幕');
  // 倒计时与 6 个咒语图标（图标本体用 fillRect 绘制）。
  assert.ok(h.calls.some((c) => c[0] === 'fillText' && c[1] === '60'), '缺少倒计时');
  assert.ok(h.calls.filter((c) => c[0] === 'fillRect').length > 100, 'HUD 没有画血条与图标');
  // 冷却中的图标带暗色遮罩与剩余秒数。
  assert.ok(h.calls.some((c) => c[0] === 'fillText' && String(c[1]) === '4'), '冷却剩余秒数缺失');
  h.calls.length = 0;
  R.drawScene(h.ctx, { ...opts, hud: { names: { left: '甲', right: '乙' }, captions: [{ slot: 'center', text: '已过期字幕', until: 500 }] } });
  assert.ok(!h.calls.some((c) => c[0] === 'fillText' && c[1] === '已过期字幕'), '到期字幕不应再画');
});

test('画内 HUD 专注菱形分阵营色：左方蓝、右方红', () => {
  const view = simView({ me: { focus: 10 }, opponent: { focus: 10 } });
  const opts = { view, fx: [], time: 1000, flash: {}, appearances: { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, k: 1 };
  const count = (list, color) => list.filter((c) => c === color).length;
  // 差分：同一个场景加不加 HUD，只有 HUD 的菱形会带来新的填充色。
  const bare = harness();
  bare.context.WizardRender.drawScene(bare.ctx, { ...opts, hud: null });
  const plainBlue = count(bare.fillColors, '#5cc8ff');
  const plainRed = count(bare.fillColors, '#ff3b3b');
  const withHud = harness();
  withHud.context.WizardRender.drawScene(withHud.ctx, { ...opts, hud: { names: { left: '甲', right: '乙' }, captions: [] } });
  assert.equal(count(withHud.fillColors, '#5cc8ff') - plainBlue, 10, '左方 10 个专注菱形用蓝色');
  assert.equal(count(withHud.fillColors, '#ff3b3b') - plainRed, 10, '右方 10 个专注菱形要用红/橙阵营色，不得再借用蓝色');
});

test('画内 HUD 给双方分两行显示生命值和专注值，生命数字跟随可见的命中', () => {
  const h = harness();
  const hud = { names: { left: '甲', right: '乙' }, captions: [] };
  const stats = (start, end) => h.calls.filter(([method, label, x]) =>
    method === 'fillText' && x >= start && x < end && /^(生命值|专注值|\d+\/(100|10))$/.test(label));
  function checkSide(drawn, hp, focus) {
    assert.deepEqual(drawn.map(([, label]) => label), ['生命值', hp, '专注值', focus]);
    const [hpLabel, hpNumber, focusLabel, focusNumber] = drawn;
    assert.equal(hpLabel[3], hpNumber[3]);
    assert.equal(focusLabel[3], focusNumber[3]);
    assert.ok(hpLabel[3] < focusLabel[3], '生命值在专注值上方');
    assert.ok(hpLabel[2] < hpNumber[2] && focusLabel[2] < focusNumber[2], '两侧都把标签放在数字左边');
  }

  h.draw({ hp: 82, visualHp: 100, focus: 5 }, { hp: 96, focus: 10 }, undefined, {}, { hud });
  checkSide(stats(0, 320), '100/100', '5/10');
  checkSide(stats(320, 640), '96/100', '10/10');

  h.calls.length = 0;
  h.draw({ hp: 82, focus: 2 }, { hp: -4, focus: 0 }, undefined, {}, { hud });
  checkSide(stats(0, 320), '82/100', '2/10');
  checkSide(stats(320, 640), '0/100', '0/10');
});

function recordSpellIcons(ctx) {
  const icons = [];
  ctx.fillRect = function (x, y, width, height) {
    if (this.fillStyle === 'rgba(11,14,26,.78)' && width === height) icons.push({ x, y, width, height });
  };
  return icons;
}

function checkSpellColumns(icons, spellsPerSide) {
  const left = icons.filter(icon => icon.x < 320);
  const right = icons.filter(icon => icon.x >= 320);
  for (const column of [left, right]) {
    assert.equal(column.length, spellsPerSide);
    const first = column[0], last = column.at(-1);
    assert.ok(column.every(icon => icon.x === first.x), '同方咒语在一条竖线上');
    assert.ok(column.every((icon, index) => index === 0 || icon.y > column[index - 1].y + column[index - 1].height),
      '图标从上到下排列，且互不盖住');
    assert.ok(Math.abs(first.y + last.y + last.height - 360) <= 1, '两列咒语分别垂直居中');
  }
  assert.ok(left[0].x < 32, '左方咒语贴近左边缘');
  assert.equal(left[0].x, 640 - right[0].x - right[0].width, '右方咒语贴近右边缘，与左侧留白相同');
  return { left, right };
}

test('窄画布试玩同样在左右两侧居中显示本命三咒', async () => {
  const { playerHarness } = require('./helpers/wizard-animation-player');
  const h = playerHarness();
  h.canvas.clientWidth = 640;
  const icons = recordSpellIcons(h.ctx);
  const player = h.sandbox.WizardRender.createLive(h.canvas, {
    version: 3, seed: 11,
    mySpells: ['stun', 'shield', 'blast'],
    bot: { spells: ['frost', 'dance', 'shadowblade'], make: () => ({ onTurn: () => ({}) }) },
  });
  try {
    await player.ready;
    checkSpellColumns(icons, 3);
  } finally {
    player.destroy();
  }
});

test('旧版六咒回放保留两两一组的左右竖列', async () => {
  const { playerHarness, replayRecord } = require('./helpers/wizard-animation-player');
  const h = playerHarness();
  h.canvas.clientWidth = 960;
  const icons = recordSpellIcons(h.ctx);
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord());
  try {
    await player.ready;
    const { left, right } = checkSpellColumns(icons, 6);
    for (const column of [left, right]) {
      const gap = index => column[index + 1].y - column[index].y - column[index].height;
      assert.equal(gap(0), gap(2));
      assert.equal(gap(2), gap(4));
      assert.equal(gap(1), gap(3));
      assert.ok(gap(1) > gap(0), '同级咒语距离比相邻等级小');
    }
  } finally {
    player.destroy();
  }
});

test('左右咒语从上到下保留顺序，并在对应图标上显示冷却和施法提示', () => {
  const h = harness();
  const icons = recordSpellIcons(h.ctx);
  const fillRect = h.ctx.fillRect;
  const highlights = [];
  h.ctx.fillRect = function (x, y, width, height) {
    fillRect.call(this, x, y, width, height);
    if (this.globalAlpha > 0 && this.globalAlpha < 1 && height === 2) highlights.push([x, y, width]);
  };
  h.draw({ spells: [
    { id: 'stun', level: 1, cooldown: 1.1 },
    { id: 'shield', level: 2, cooldown: 2.1 },
    { id: 'blast', level: 3, cooldown: 3.1 },
  ], casting: { spell: 'shield', releaseIn: 1 } }, { spells: [
    { id: 'frost', level: 1, cooldown: 4.1 },
    { id: 'dance', level: 2, cooldown: 5.1 },
    { id: 'shadowblade', level: 3, cooldown: 6.1 },
  ], casting: { spell: 'shadowblade', releaseIn: 1 } }, undefined, {}, { hud: {} });
  const { left, right } = checkSpellColumns(icons, 3);
  for (const icon of [...left, ...right]) {
    assert.equal(icon.width, 24, '所有咒语使用相同的 24×24 方框');
    assert.equal(icon.height, 24);
    const clip = h.calls.findIndex(([method, x, y, width, height]) =>
      method === 'rect' && x === icon.x + 2 && y === icon.y + 2 && width === 20 && height === 20);
    assert.ok(clip >= 0 && h.calls[clip + 1][0] === 'clip', '咒语画面限制在方框的内边距以内');
  }
  const cooldown = ({ x, y, width, height }) => h.calls.find(([method, , textX, textY]) =>
    method === 'fillText' && textX === x + width / 2 && textY > y && textY < y + height)?.[1];
  assert.deepEqual(left.map(cooldown), ['2', '3', '4']);
  assert.deepEqual(right.map(cooldown), ['5', '6', '7']);
  for (const icon of [...left, ...right]) {
    const highlighted = highlights.some(([x, y, width]) => x === icon.x && y === icon.y && width === icon.width);
    assert.equal(highlighted, icon === left[1] || icon === right[2]);
  }
});

test('命中边缘光只画 2px 色框，不移动画面（setTransform 仍只有一次）', () => {
  const h = harness();
  h.draw({}, {}, undefined, {}, { edge: { color: '#ff3b3b', time: 0, life: 300 } });
  const transforms = h.calls.filter((c) => c[0] === 'setTransform');
  assert.equal(transforms.length, 1);
  assert.deepEqual(Array.from(transforms[0].slice(1)), [1, 0, 0, 1, 0, 0]);
  const borders = h.calls.filter((c) => c[0] === 'fillRect' && (c[3] === 2 || c[4] === 2));
  assert.ok(borders.some((c) => c[3] === 640 && c[4] === 2), '缺少上下 2px 边框');
  assert.ok(borders.some((c) => c[3] === 2 && c[4] === 360), '缺少左右 2px 边框');
});

// ------------------------------------------------------------
// 任务 5：播放器接入导播层（智能变速、顿帧、字幕、去重事件、画质档）
// ------------------------------------------------------------
const Engine = require('../games/wizard/engine/engine.js');
const DirectorNode = require('../games/wizard/public/director.js');
const TrainingBots = require('../games/wizard/engine/training_bots.js');

// 真实对局记录：决定日志供回放。TRAINING[0] 的六咒用于大部分播放器用例（种子 12）。
function replayPayload(seed, setIndex = 0) {
  const spells = TrainingBots.TRAINING[setIndex].spells;
  const rec = Engine.playMatch({ a: TrainingBots.makeDuelist(), b: TrainingBots.makeDuelist() }, seed, {
    spells: { a: spells, b: spells }, timing: false, log: true,
  });
  rec.appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } };
  rec.seed = seed;
  return rec;
}

// 混合对局：三个 TRAINING 条目（机器人 + 本命六咒成对）按左右循环配对。
function mixedPayload(seed, leftSet, rightSet) {
  const a = TrainingBots.TRAINING[leftSet], b = TrainingBots.TRAINING[rightSet];
  const rec = Engine.playMatch({ a: a.make(), b: b.make() }, seed, {
    spells: { a: a.spells, b: b.spells }, timing: false, log: true,
  });
  rec.appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } };
  rec.seed = seed;
  return rec;
}

// 播放器测试夹具：手动 requestAnimationFrame 队列 + 轻量画布上下文（不累积整局调用记录）。
function playerHarness(opts = {}) {
  const base = harness();
  const context = base.context;
  // 播放器运行时读 root.WizardEngine（页面里由 /wizard-engine.js 提供），Node 侧直接用引擎模块。
  context.WizardEngine = Engine;
  const queue = [];
  let now = opts.rafStart == null ? 1000 : opts.rafStart, nextId = 0, frames = 0;
  context.requestAnimationFrame = (cb) => { const id = ++nextId; queue.push({ id, cb }); return id; };
  context.cancelAnimationFrame = (id) => {
    const i = queue.findIndex((q) => q.id === id);
    if (i >= 0) queue.splice(i, 1);
  };
  if (opts.matchMedia != null) context.matchMedia = (query) => ({ matches: !!opts.matchMedia, media: query });
  const observers = [];
  if (opts.resizeObserver) {
    context.ResizeObserver = class {
      constructor(cb) { this.cb = cb; this.observed = 0; this.disconnected = false; observers.push(this); }
      observe() { this.observed++; }
      disconnect() { this.disconnected = true; }
    };
  }
  const transforms = [], segments = [], ops = [];
  let head = null;
  const ctx = new Proxy({
    imageSmoothingEnabled: false,
    filter: 'none',
    measureText: () => ({ width: 10 }),
    setTransform(...v) { transforms.push(v); },
    translate(...v) { ops.push(['translate', ...v]); },
    drawImage(...v) { ops.push(['drawImage', ...v]); },
    beginPath() { head = null; },
    moveTo(x, y) { head = [x, y]; },
    lineTo(x, y) {
      if (opts.recordLines && head) segments.push([head[0], head[1], x, y]);
      head = [x, y];
    },
  }, {
    get(t, k) { return k in t ? t[k] : () => {}; },
    set(t, k, v) { t[k] = v; return true; },
  });
  const canvas = {
    clientWidth: opts.clientWidth || 960, width: 0, height: 0, style: {},
    parentElement: { classList: { toggle() {} } },
    getContext: () => ctx,
  };
  return {
    context, R: context.WizardRender, D: context.WizardDirector, canvas, ctx, transforms, segments, observers, ops,
    tick(dt = 16) {
      const job = queue.shift();
      if (!job) return false;
      now += dt;
      job.cb(now);
      frames++;
      return true;
    },
    get frames() { return frames; },
    get queueLength() { return queue.length; },
  };
}

function startReplay(ph, payload, hooks = {}) {
  const seen = { ticks: [], ended: null };
  const player = ph.R.createReplay(ph.canvas, payload, {
    onTick(e) { seen.ticks.push(e); if (hooks.onTick) hooks.onTick(e); },
    onEnd(e) { seen.ended = e; if (hooks.onEnd) hooks.onEnd(e); },
  });
  return { player, seen };
}

function playToEnd(ph, player, opts = {}) {
  if (opts.speed !== undefined) player.setSpeed(opts.speed);
  player.play();
  const maxFrames = opts.maxFrames || 40000;
  let frames = 0;
  while (!player.state().over && frames < maxFrames) {
    if (!ph.tick(16)) break;
    frames++;
    if (opts.eachFrame) opts.eachFrame(frames);
  }
  return frames;
}

// 独立重放一局，抓取每次「放出」的瞄准点与 step 后的双方位置（引擎视图事件本身不带 aim）。
function replayReleaseAims(payload) {
  const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
  const st = Engine.initMatchState({
    version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
    rngLog: rng, replay: DirectorNode.mapDecisions(payload.decisionLog), maxTicks: payload.maxTicks || 900,
  });
  const out = [];
  while (!st.over) {
    const before = Engine.buildView(st, 'a');
    const aims = {
      left: before.me.casting && before.me.casting.aim ? before.me.casting.aim.slice() : null,
      right: before.opponent.casting && before.opponent.casting.aim ? before.opponent.casting.aim.slice() : null,
    };
    Engine.step(st, null);
    const v = Engine.buildView(st, 'a');
    for (const ev of DirectorNode.freshEvents(v, st.tick - 1)) {
      if (ev.type !== 'release') continue;
      const caster = ev.side === 'left' ? v.me : v.opponent;
      const target = ev.side === 'left' ? v.opponent : v.me;
      out.push({
        tick: ev.tick, side: ev.side, spell: ev.spell, type: (BOOK[ev.spell] || {}).type,
        aim: aims[ev.side], caster: caster.pos.slice(), target: target.pos.slice(),
      });
    }
  }
  return out;
}

test('回放特效只按真实事件生成：伤害数字条数等于真实伤害事件数', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const scan = ph.D.scanReplay(payload, Engine);
  const damaging = scan.events.filter((e) => (e.type === 'hit' || e.type === 'burn' || e.type === 'bleed') && e.damage > 0).length;
  assert.ok(damaging > 5, '种子 12 应有足够伤害事件');
  const { player } = startReplay(ph, payload);
  assert.equal(player._debug().speed, 'smart', '默认速度必须是导播层的智能档');
  assert.equal(player._debug().quality, 'high', '没有 matchMedia 时默认高画质');
  playToEnd(ph, player, { speed: 1 });
  assert.ok(player.state().over);
  assert.equal(player._debug().damageTexts, damaging, '伤害数字条数必须等于真实伤害事件数（重复事件会放大）');
  player.destroy();
  const mobile = playerHarness({ matchMedia: true });
  const small = mobile.R.createReplay(mobile.canvas, payload, {});
  assert.equal(small._debug().quality, 'low', 'matchMedia(true) 时初值为低画质');
  small.destroy();
});

test('播放器公开 quality() 读数：初值跟随窄屏默认，setQuality 后同步更新', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const replay = ph.R.createReplay(ph.canvas, payload, {});
  assert.equal(replay.quality(), 'high', '宽屏默认高画质');
  replay.setQuality('low');
  assert.equal(replay.quality(), 'low', 'setQuality(low) 后 quality() 必须更新');
  replay.setQuality('high');
  assert.equal(replay.quality(), 'high');
  replay.destroy();

  const mobile = playerHarness({ matchMedia: true });
  const smallReplay = mobile.R.createReplay(mobile.canvas, payload, {});
  assert.equal(smallReplay.quality(), 'low', '窄屏默认低画质要能通过 quality() 读到');
  smallReplay.destroy();

  const liveOpts = {
    bot: TrainingBots.TRAINING[0], mySpells: TrainingBots.TRAINING[0].spells,
    myName: '我', botName: '对手', appearances: { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } },
  };
  const live = ph.R.createLive(ph.canvas, liveOpts, {});
  assert.equal(live.quality(), 'high', '试玩宽屏默认高画质');
  live.setQuality('low');
  assert.equal(live.quality(), 'low', '试玩 setQuality(low) 后 quality() 必须更新');
  live.destroy();
  const smallLive = mobile.R.createLive(mobile.canvas, liveOpts, {});
  assert.equal(smallLive.quality(), 'low', '试玩窄屏默认低画质要能通过 quality() 读到');
  smallLive.destroy();
});

test('onTick 上报的事件每个真实事件只出现一次', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const scan = ph.D.scanReplay(payload, Engine);
  const expected = scan.events.filter((e) => e.type !== 'ko').length;
  const { player, seen } = startReplay(ph, payload);
  playToEnd(ph, player, { speed: 1 });
  let total = 0;
  for (const frame of seen.ticks) {
    for (const ev of frame.events || []) {
      assert.ok(ev.side === 'left' || ev.side === 'right', 'onTick 事件必须带 side');
      assert.ok(!('who' in ev), 'onTick 事件不应保留引擎的 who 字段');
      total++;
    }
  }
  assert.equal(total, expected, '事件被重复下发会让回放日志与特效翻倍');
  player.destroy();
});

// 按 tick 独立重放：返回完成第 tick+1 步之后的双方位置与血量（索引 = tick-1）。
function replayTicks(payload) {
  const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
  const st = Engine.initMatchState({
    version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
    rngLog: rng, replay: DirectorNode.mapDecisions(payload.decisionLog), maxTicks: payload.maxTicks || 900,
  });
  const out = [];
  while (!st.over) {
    Engine.step(st, null);
    const v = Engine.buildView(st, 'a');
    out.push({ left: v.me.pos.slice(), right: v.opponent.pos.slice(), leftHp: v.me.hp, rightHp: v.opponent.hp });
  }
  return out;
}

// 用导播层时钟按 16ms/帧模拟整局（与播放器帧循环等价：走完 endTick 即终局），不渲染。
function simulatedFrames(payload, speed) {
  const scan = DirectorNode.scanReplay(payload, Engine);
  const clock = DirectorNode.createClock(DirectorNode.buildSchedule(scan.events, scan.endTick, scan.level));
  clock.reset(0);
  let frames = 0, ticks = 0;
  while (ticks < scan.endTick && frames < 100000) {
    ticks += clock.advance(16, speed).steps;
    frames++;
  }
  return frames;
}

// 本帧画出的某个精灵图：源帧 x 与落点（最近一次 translate 的 x）。
function spriteDraws(ops, name) {
  const out = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op[0] !== 'drawImage') continue;
    const img = op[1];
    if (!img || !img.url || !(String(img.url).indexOf(name) >= 0 || String(img.url).replace('wizard-hd-', 'wizard-').indexOf(name) >= 0)) continue;
    let x = null;
    for (let j = i - 1; j >= 0; j--) if (ops[j][0] === 'translate') { x = ops[j][1]; break; }
    out.push({ srcX: op[2], x });
  }
  return out;
}

test('智能档整体快于 0.5×、慢于 1×（30 局混合对局）', () => {
  const rows = [];
  for (let seed = 1; seed <= 10; seed++) {
    for (let k = 0; k < 3; k++) {
      const payload = mixedPayload(seed, k, (k + 1) % 3);
      const one = simulatedFrames(payload, 1);
      const smart = simulatedFrames(payload, 'smart');
      const half = simulatedFrames(payload, 0.5);
      rows.push({ seed, pair: k, one, smart, half, ordered: one < smart && smart < half });
    }
  }
  const mean = (key) => rows.reduce((sum, r) => sum + r[key], 0) / rows.length;
  const m1 = mean('one'), ms = mean('smart'), mh = mean('half');
  const ordered = rows.filter((r) => r.ordered).length;
  assert.ok(m1 < ms, `平均帧数：1× ${m1.toFixed(0)} 应小于智能档 ${ms.toFixed(0)}`);
  assert.ok(ms < mh, `平均帧数：智能档 ${ms.toFixed(0)} 应小于 0.5× ${mh.toFixed(0)}`);
  assert.ok(ordered >= rows.length * 0.8, `至少 80% 的对局满足 1× < smart < 0.5×，实际 ${ordered}/${rows.length}`);
});

test('智能变速只改变演出时间，不改变逻辑 tick 与事件序列', () => {
  const payload = replayPayload(12);
  const run = (speed) => {
    const ph = playerHarness();
    const seen = [];
    const player = ph.R.createReplay(ph.canvas, payload, { onTick(e) { seen.push(e); } });
    playToEnd(ph, player, { speed });
    const ticks = seen.map((e) => e.tick);
    const events = seen.flatMap((e) => e.events || []).map((e) => [e.tick, e.type, e.side, e.spell, e.damage, e.reason]);
    player.destroy();
    return { ticks, events };
  };
  const one = run(1);
  const smart = run('smart');
  assert.deepEqual(smart.ticks, one.ticks, '智能档不得改变逻辑 tick 推进序列');
  assert.deepEqual(smart.events, one.events, '智能档不得改变事件顺序或事件字段');
});

test('回放视觉时间相对 RAF 起点稳定，seek/build 会重置视觉时间', () => {
  const payload = replayPayload(12);
  const first = playerHarness({ rafStart: 1000 });
  const second = playerHarness({ rafStart: 900000 });
  const a = first.R.createReplay(first.canvas, payload, {});
  const b = second.R.createReplay(second.canvas, payload, {});
  const snapshot = (ph) => ph.ops.map((op) => {
    if (op[0] !== 'drawImage') return op.slice();
    const image = op[1];
    return ['drawImage', image && image.url, ...op.slice(2)];
  });
  a.play(); b.play();
  for (const dt of [16, 16, 32]) {
    first.ops.length = 0;
    second.ops.length = 0;
    assert.equal(first.tick(dt), true);
    assert.equal(second.tick(dt), true);
    assert.deepEqual(snapshot(first), snapshot(second), `相同 dt 下不应受 RAF 绝对起点影响（dt=${dt}）`);
  }
  assert.equal(a._debug().visualTimeMs, b._debug().visualTimeMs);
  a.seek(0);
  assert.equal(a._debug().visualTimeMs, 0, 'seek 必须把相对视觉时间重置为 0');
  a.destroy(); b.destroy();
});

test('命中闪白落在受击者：左方出手只闪右方', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const scan = ph.D.scanReplay(payload, Engine);
  const snaps = replayTicks(payload);
  // 选一次孤立的左方命中：前后 3 tick 内没有 burn/bleed/右方命中（避免别的闪白串场），
  // 且受击的右方没有被打倒（倒地帧优先于受击帧，会让断言失去意义）。
  const hit = scan.events.find((e) => e.type === 'hit' && e.side === 'left'
    && e.tick < snaps.length - 2 && snaps[e.tick].rightHp > 0
    && !scan.events.some((o) => Math.abs(o.tick - e.tick) <= 3
      && (o.type === 'burn' || o.type === 'bleed' || (o.type === 'hit' && o.side === 'right'))));
  assert.ok(hit, '种子 12 应存在一次孤立的左方命中');
  const { player } = startReplay(ph, payload);
  player.setSpeed(1);
  player.play();
  let frames = 0, frame = null;
  while (!frame && !player.state().over && frames < 4000) {
    ph.ops.length = 0;
    if (!ph.tick(16)) break;
    frames++;
    if (player.state().tick === hit.tick + 1) frame = ph.ops.slice();
  }
  assert.ok(frame, '应在限定帧数内跑到该命中');
  const right = spriteDraws(frame, 'wizard-12');
  const left = spriteDraws(frame, 'wizard-03');
  assert.ok(right.length > 0 && left.length > 0, '该帧应画出双方精灵');
  assert.equal(right[0].srcX, 128, '受击的右方应选受击帧（源 x=128）');
  assert.ok(left.every((s) => s.srcX !== 128), '出手的左方不得闪受击帧');
  player.destroy();
});

test('智能档顿帧不把巫师往回拉（画面不倒退一格）', () => {
  const payload = replayPayload(12);
  const scan = DirectorNode.scanReplay(payload, Engine);
  const schedule = DirectorNode.buildSchedule(scan.events, scan.endTick, scan.level);
  const snaps = replayTicks(payload);
  const ph = playerHarness();
  const drawnX = (pos) => Math.round(ph.R.project(pos[0], pos[1])[0]);
  const sides = ['left', 'right'];
  // 找一次「带顿帧且确实有人移动」的 tick：完成 h+1 步后触发 hold[h]，画面此时应停在 pos(h+1)。
  let chosen = null;
  for (let h = 10; h < scan.endTick - 2 && !chosen; h++) {
    if (!schedule.hold[h]) continue;
    const moved = sides.filter((side) => drawnX(snaps[h - 1][side]) !== drawnX(snaps[h][side]));
    if (moved.length) chosen = { holdTick: h, moved, expected: { left: drawnX(snaps[h].left), right: drawnX(snaps[h].right) } };
  }
  assert.ok(chosen, '种子 12 应存在一次有人移动时的顿帧');
  const { player } = startReplay(ph, payload);
  player.play(); // 默认智能档
  const drawn = { left: [], right: [] };
  let frames = 0;
  while (!player.state().over && frames < 40000) {
    ph.ops.length = 0;
    if (!ph.tick(16)) break;
    frames++;
    if (player.state().tick !== chosen.holdTick + 1) continue;
    for (const side of chosen.moved) {
      const list = spriteDraws(ph.ops, side === 'left' ? 'wizard-03' : 'wizard-12');
      if (list.length) drawn[side].push(list[0].x);
    }
  }
  for (const side of chosen.moved) {
    assert.ok(drawn[side].length > 0, side + ' 顿帧期间应有画面');
    assert.ok(drawn[side].every((x) => x === chosen.expected[side]),
      side + ' 在顿帧期间/结束后必须停在 pos(T)，不得退回 pos(T-1)：' + JSON.stringify(drawn[side]));
  }
  player.destroy();
});

test('跳转清空停顿与特效，并从该 tick 继续', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const scan = ph.D.scanReplay(payload, Engine);
  const marks = ph.D.marks(scan.events, scan.endTick);
  assert.ok(marks.length > 0);
  const { player, seen } = startReplay(ph, payload);
  player.play();
  let sawHit = false, frames = 0;
  while (!sawHit && frames < 4000) {
    if (!ph.tick(16)) break;
    frames++;
    for (const ev of (seen.ticks[seen.ticks.length - 1].events || [])) if (ev.type === 'hit') sawHit = true;
  }
  assert.ok(sawHit, '种子 12 应在限定帧数内出现命中');
  assert.ok(player._debug().fx > 0, '命中后应有特效可供检查');
  const target = marks[0].tick;
  player.seek(target);
  assert.equal(player.state().tick, target);
  assert.equal(player._debug().fx, 0, '跳转必须清空特效');
  assert.equal(player._debug().captions, 0, '跳转必须清空字幕');
  assert.equal(player._debug().holding, false, '跳转后不得残留顿帧');
  assert.equal(player.playing(), false, '跳转后停在暂停状态');
  player.play();
  let advanced = false;
  for (let i = 0; i < 60 && !advanced; i++) {
    ph.tick(16);
    if (player.state().tick > target) advanced = true;
  }
  assert.ok(advanced, '跳转后继续播放应推进 tick（或进入该 tick 自己的顿帧后继续）');
  player.destroy();
});

test('跳到炎弹命中前后不会重复生成同一命中事件', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const scan = ph.D.scanReplay(payload, Engine);
  const hit = scan.events.find((e) => e.type === 'hit' && e.spell === 'fireball' && e.tick < scan.endTick - 8);
  assert.ok(hit, '种子 12 应存在炎弹命中');
  const { player, seen } = startReplay(ph, payload);
  const same = (e) => e.type === hit.type && e.tick === hit.tick && e.side === hit.side && e.spell === hit.spell && e.damage === hit.damage;
  const run = (start, end) => {
    player.seek(start);
    const begin = seen.ticks.length;
    player.play();
    let frames = 0;
    while (player.state().tick < end && frames < 4000) {
      assert.ok(ph.tick(16));
      frames++;
    }
    return seen.ticks.slice(begin).flatMap((t) => t.events || []).filter(same).length;
  };
  assert.equal(run(Math.max(0, hit.tick - 1), hit.tick + 5), 1, '命中后连续多帧只能投递一次');
  assert.equal(run(Math.max(0, hit.tick - 1), hit.tick + 5), 1, '重复从命中前 seek 只能新增一次');
  const skippedBegin = seen.ticks.length;
  player.seek(hit.tick + 1);
  const skippedEvents = seen.ticks.slice(skippedBegin).flatMap((t) => t.events || []).filter(same);
  assert.equal(skippedEvents.length, 1, 'seek 到命中后应在重建阶段消费该命中一次');
  const afterSkipBegin = seen.ticks.length;
  player.play();
  let skipFrames = 0;
  while (player.state().tick < hit.tick + 5 && skipFrames < 4000) {
    assert.ok(ph.tick(16));
    skipFrames++;
  }
  assert.equal(seen.ticks.slice(afterSkipBegin).flatMap((t) => t.events || []).filter(same).length, 0,
    '已跳过命中的播放阶段不得再次投递该命中');
  const backBegin = seen.ticks.length;
  player.seek(Math.max(0, hit.tick - 1));
  player.play();
  let backFrames = 0;
  while (player.state().tick < hit.tick + 5 && backFrames < 4000) {
    assert.ok(ph.tick(16));
    backFrames++;
  }
  assert.equal(seen.ticks.slice(backBegin).flatMap((t) => t.events || []).filter(same).length, 1,
    '从命中前重新播放只允许新增一次该命中');
  player.destroy();
});

test('逐帧按到最后一帧也触发 onEnd，且不与播放循环重复触发', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const ends = [];
  const player = ph.R.createReplay(ph.canvas, payload, { onEnd(e) { ends.push(e); } });
  const limit = player.endTick() + 50;
  let guard = 0;
  while (!player.state().over && guard < limit) {
    player.stepFrame();
    guard++;
  }
  assert.ok(player.state().over, '逐帧应能在限定步数内到达终局');
  assert.equal(ends.length, 1, '逐帧到最后一帧必须触发一次 onEnd（否则完整性校验结果永远不显示）');
  assert.ok(ends[0].over, '逐帧到终局时 over 必须为真');
  assert.equal(ends[0].integrityOk, true, '逐帧到终局的完整性校验结果必须有效');
  // 终局后再逐帧/点播放不得重复回调。
  player.stepFrame();
  player.play();
  for (let i = 0; i < 8; i += 1) ph.tick(16);
  assert.equal(ends.length, 1, '终局后的逐帧与播放不得重复触发 onEnd');
  player.destroy();
});

test('预扫描失败仍能按 1× 播放：无标记、可到终局、完整性判定不变', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const original = ph.context.WizardDirector.scanReplay;
  ph.context.WizardDirector.scanReplay = () => { throw new Error('scan boom'); };
  const ended = [];
  let player;
  assert.doesNotThrow(() => {
    player = ph.R.createReplay(ph.canvas, payload, { onEnd(e) { ended.push(e); } });
  }, '畸形的旧回放不得让播放器创建失败');
  assert.deepEqual(Array.from(player.marks()), [], '扫描失败时没有时间轴标记');
  assert.equal(player.endTick(), payload.maxTicks || 900, '扫描失败时用 maxTicks 兜底');
  playToEnd(ph, player, {});
  assert.ok(player.state().over, '扫描失败也必须能播放到终局');
  assert.equal(ended.length, 1);
  assert.equal(ended[0].integrityOk, true, '预扫描失败不得影响 endHash 校验');
  player.destroy();
  ph.context.WizardDirector.scanReplay = original;
});

test('长局特效不累积：每帧不超过 96，低画质不超过 48', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const { player } = startReplay(ph, payload);
  player.play();
  let frames = 0, max = 0;
  while (!player.state().over && frames < 3750) {
    if (!ph.tick(16)) break;
    frames++;
    max = Math.max(max, player._debug().fx);
  }
  assert.ok(frames > 100, '长局检查应真的播放了一段时间');
  assert.ok(max <= 96, '高画质每帧特效上限 96，实测 ' + max);
  player.destroy();

  const low = playerHarness();
  const p2 = low.R.createReplay(low.canvas, payload, {});
  p2.setQuality('low');
  assert.equal(p2._debug().quality, 'low');
  p2.play();
  frames = 0; max = 0;
  while (!p2.state().over && frames < 3750) {
    if (!low.tick(16)) break;
    frames++;
    max = Math.max(max, p2._debug().fx);
  }
  assert.ok(max <= 48, '低画质每帧特效上限 48，实测 ' + max);
  p2.destroy();
});

test('endHash 校验不受播放节奏影响；篡改记录判为不一致', () => {
  const payload = replayPayload(12);
  for (const speed of ['smart', 2]) {
    const ph = playerHarness();
    const { player, seen } = startReplay(ph, payload);
    playToEnd(ph, player, { speed });
    assert.ok(seen.ended, speed + ' 档应触发 onEnd');
    assert.equal(seen.ended.integrityOk, true, speed + ' 档完整性校验必须通过');
    player.destroy();
  }
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.endHash = 'deadbeef';
  const ph = playerHarness();
  const { player, seen } = startReplay(ph, tampered);
  playToEnd(ph, player, { speed: 2 });
  assert.equal(seen.ended.integrityOk, false, '篡改 endHash 后必须判为不一致');
  player.destroy();
});

test('高清资源全部失败时仍能播放到终局并保持 endHash 校验一致', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  ph.context.Image = class {
    set src(v) { this.url = v; if (this.onerror) this.onerror(); }
  };
  const ended = [];
  const player = ph.R.createReplay(ph.canvas, payload, { onEnd(e) { ended.push(e); } });
  playToEnd(ph, player, { speed: 2 });
  assert.ok(player.state().over, '资源失败不得阻止回放推进到终局');
  assert.equal(ended.length, 1);
  assert.equal(ended[0].integrityOk, true, '资源失败不得改变 endHash 校验');
  player.destroy();
});

test('整局固定镜头：所有 setTransform 参数一致', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const { player } = startReplay(ph, payload);
  playToEnd(ph, player, { speed: 2 });
  assert.ok(ph.transforms.length > 10, '整局应产生足够多的帧');
  for (const t of ph.transforms) assert.deepEqual(Array.from(t), [2, 0, 0, 2, 0, 0], '整帧唯一整体变换必须是 ctx.setTransform(k,0,0,k,0,0)');
  player.destroy();
});

test('切换速度不留残留顿帧', () => {
  const payload = replayPayload(12);
  const ph = playerHarness();
  const { player } = startReplay(ph, payload);
  player.play();
  let frames = 0, sawHold = false;
  while (!sawHold && !player.state().over && frames < 4000) {
    if (!ph.tick(16)) break;
    frames++;
    sawHold = player._debug().holding;
  }
  assert.ok(sawHold, '智能档应出现顿帧');
  player.setSpeed('smart');
  assert.equal(player._debug().holding, false, '重新设置智能档也必须清掉残留停顿');
  player.setSpeed(1);
  assert.equal(player._debug().holding, false, '智能档 → 1× 不得残留停顿');
  player.setSpeed('smart');
  assert.equal(player._debug().holding, false, '1× → 智能档不得残留累计时间');
  player.setSpeed(1);
  const before = player.state().tick;
  player.play();
  let advanced = false;
  for (let i = 0; i < 12 && !advanced; i++) {
    ph.tick(16);
    advanced = player.state().tick > before;
  }
  assert.ok(advanced, '切换速度后应立即按 1× 继续推进');
  player.destroy();
});

test('destroy 断开 ResizeObserver；没有 ResizeObserver 时也能创建播放器', () => {
  const payload = replayPayload(12);
  const ph = playerHarness({ resizeObserver: true });
  const player = ph.R.createReplay(ph.canvas, payload, {});
  assert.equal(ph.observers.length, 1);
  assert.equal(ph.observers[0].observed, 1);
  assert.ok(ph.queueLength > 0);
  player.destroy();
  assert.equal(ph.observers[0].disconnected, true, 'destroy 必须断开 ResizeObserver');
  assert.equal(ph.queueLength, 0, 'destroy 必须取消已排队的动画帧');

  const bare = playerHarness();
  assert.equal(bare.context.ResizeObserver, undefined);
  let replay;
  assert.doesNotThrow(() => { replay = bare.R.createReplay(bare.canvas, payload, {}); }, '没有 ResizeObserver 时创建回放不得抛错');
  replay.destroy();
  let live;
  assert.doesNotThrow(() => {
    live = bare.R.createLive(bare.canvas, {
      bot: TrainingBots.TRAINING[0], mySpells: TrainingBots.TRAINING[0].spells,
      myName: '我', botName: '对手', appearances: { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } },
    }, {});
  }, '没有 ResizeObserver 时创建试玩不得抛错');
  assert.ok(live && typeof live.setQuality === 'function', '试玩要新增 setQuality');
  live.destroy();
});

test('放出光束按真实瞄准点绘制（未命中的光束不打向对手）', () => {
  const payload = replayPayload(12);
  const scan = DirectorNode.scanReplay(payload, Engine);
  const releases = replayReleaseAims(payload);
  const miss = releases.find((r) => {
    if (r.type !== 'beam' || !r.aim) return false;
    if (Math.hypot(r.aim[0] - r.target[0], r.aim[1] - r.target[1]) <= 1.2) return false;
    // 真的是落空的一束：同一 tick 同侧没有命中事件
    return !scan.events.some((e) => e.type === 'hit' && e.tick === r.tick && e.side === r.side);
  });
  assert.ok(miss, '种子 12 应存在一条明显偏离对手且落空的光束');
  const ph = playerHarness({ recordLines: true });
  const { player } = startReplay(ph, payload);
  player.setSpeed(2);
  player.play();
  let frames = 0;
  while (player.state().tick <= miss.tick && frames < 5000) {
    if (!ph.tick(16)) break;
    frames++;
  }
  const pc = Array.from(ph.R.project(miss.caster[0], miss.caster[1]));
  const pa = Array.from(ph.R.project(miss.aim[0], miss.aim[1]));
  const pv = Array.from(ph.R.project(miss.target[0], miss.target[1]));
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const segment = (to) => ph.segments.some((s) => near(s[0], pc[0]) && near(s[1], pc[1]) && near(s[2], to[0]) && near(s[3], to[1]));
  assert.ok(segment(pa), '光束终点必须是吟唱时记录的瞄准点');
  assert.equal(segment(pv), false, '落空的光束不得画向对手（看起来像命中）');
  player.destroy();
});

test('锥形放出按真实瞄准点定向，没有 aim 时才对着对手', () => {
  const R = harness().context.WizardRender;
  const view = simView();
  const caster = view.me.pos;
  const target = view.opponent.pos;
  const aimed = R.makeReleaseEffects({ tick: 1, type: 'release', side: 'left', spell: 'cleave', aim: [9, 0] }, view, BOOK);
  assert.equal(aimed[0].type, 'cone');
  assert.ok(Math.abs(aimed[0].ang - Math.atan2(0 - caster[1], 9 - caster[0])) < 1e-9, '锥形应朝瞄准点');
  const fallback = R.makeReleaseEffects({ tick: 2, type: 'release', side: 'left', spell: 'cleave' }, view, BOOK);
  assert.ok(Math.abs(fallback[0].ang - Math.atan2(target[1] - caster[1], target[0] - caster[0])) < 1e-9, '没有 aim 时用对手方向兜底');
});
