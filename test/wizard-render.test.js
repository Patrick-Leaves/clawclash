'use strict';
// 任务 3：640×360 像素剧场画布、整数倍缩放、决斗厅背景/前景与程序地砖。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness({ broken = false, forbidTime = false } = {}) {
  const calls = [], filters = [], savedFilters = [], fills = [];
  class Image {
    set src(v) {
      this.url = v;
      const hall = String(v).includes('/sprites/hall-');
      this.width = hall ? 640 : v.includes('guardian-') ? 144 : v.startsWith('data:') || v.includes('/sprite?') ? 32 : 128;
      this.height = hall ? 360 : this.width === 144 ? 32 : 48;
      if (broken) { this.onerror && this.onerror(); } else { this.onload && this.onload(); }
    }
  }
  // 绘制路径不得读系统时间/随机数：只给一个会抛错的 Date.now / Math.random。
  const DrawMath = Object.create(Math);
  if (forbidTime) DrawMath.random = () => { throw new Error('绘制中使用了 Math.random'); };
  const DrawDate = forbidTime ? { now() { throw new Error('绘制中使用了 Date.now'); } } : Date;
  const context = vm.createContext({ Image, Math: DrawMath, Date: DrawDate, devicePixelRatio: 1 });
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
  return { calls, fills, filters, ctx, draw, images, context };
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
  assert.match(h.images()[0][0].url, /wizard-03\.png$/);
  assert.equal(h.images()[0][1], 0);
  assert.ok(h.calls.some((c) => c[0] === 'scale' && c[1] === -1));
  h.calls.length = 0; h.draw({ casting: { spell: 'stun', releaseIn: 1 } }, {}, undefined, {});
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 32);
  h.calls.length = 0; h.draw({}, {}, undefined, { left: 120 });
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 64);
  h.calls.length = 0; h.draw({ hp: 0 });
  assert.equal(h.images().find((c) => c[0] && c[0].url)[1], 96);
  assert.equal(h.ctx.imageSmoothingEnabled, false);
});
test('上传单帧立绘与六种守护兽走各自图片，失败仍能画完整场景', () => {
  const h = harness();
  h.draw({ casting: { spell: 'stun', releaseIn: 1 }, guardian: { charges: 1 } }, {}, { a: { kind: 'upload', spriteUrl: '/api/games/wizard/players/1/sprite?v=1', guardian: 'fox' }, b: { kind: 'preset', preset: 2 } });
  const imageCalls = h.images();
  assert.equal(imageCalls[0][1], 0, '上传只有一帧');
  assert.ok(imageCalls.some((c) => c[0].url.endsWith('guardian-fox.png')));
  const bad = harness({ broken: true }); assert.doesNotThrow(() => bad.draw());
  assert.equal(bad.calls.filter((c) => c[0] && c[0].url).length, 0, '图片失败回到纸片人');
});

test('石缚中的精灵变灰，解除后与另一方恢复原配色', () => {
  const h = harness();
  h.draw({ status: { petrify: 2 } });
  assert.match(h.filters[0], /grayscale\(1\)/);
  assert.equal(h.filters[1], 'none', '石化滤镜不能漏到另一方');
  h.filters.length = 0;
  h.draw({ status: { petrify: 0 } });
  assert.equal(h.filters[0], 'none');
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
  assert.deepEqual(hall.map((c) => String(c[0].url).split('/').pop()), ['hall-back.png', 'hall-front.png']);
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
