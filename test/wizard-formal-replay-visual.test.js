'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Engine = require('../games/wizard/engine/engine.js');
const TrainingBots = require('../games/wizard/engine/training_bots.js');

function harness({ brokenUrls = [] } = {}) {
  class Image {
    set src(value) {
      this.url = String(value);
      this.width = this.url.includes('/hall-') ? 640 : 128;
      this.height = this.url.includes('/hall-') ? 360 : 96;
      if (brokenUrls.some((name) => this.url.endsWith(name))) {
        if (this.onerror) this.onerror();
      } else if (this.onload) {
        this.onload();
      }
    }
  }
  const context = vm.createContext({
    Image,
    Math,
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    devicePixelRatio: 1,
  });
  for (const file of ['visual.js', 'director.js', 'render.js']) {
    vm.runInContext(fs.readFileSync(`games/wizard/public/${file}`, 'utf8'), context, { filename: file });
  }
  return context;
}

function playerHarness() {
  const raf = [];
  const images = [];
  class DelayedImage {
    constructor() { images.push(this); }
    set src(value) {
      this.url = String(value);
      this.width = this.url.includes('/hall-') ? 640 : 128;
      this.height = this.url.includes('/hall-') ? 360 : 96;
    }
    flush() { if (this.onload) this.onload(); }
  }
  class Context2D {
    constructor() { this.draws = []; }
    setTransform(...args) { this.draws.push(['setTransform', ...args]); }
    clearRect(...args) { this.draws.push(['clearRect', ...args]); }
    drawImage(...args) { this.draws.push(['drawImage', ...args]); }
    save() {}
    restore() {}
    translate() {}
    scale() {}
    rotate() {}
    beginPath() {}
    closePath() {}
    rect() {}
    clip() {}
    moveTo() {}
    lineTo() {}
    quadraticCurveTo() {}
    arc() {}
    ellipse() {}
    fill() {}
    stroke() {}
    fillRect() {}
    strokeRect() {}
    fillText() {}
    strokeText() {}
    measureText(text) { return { width: String(text).length * 8 }; }
  }
  function canvas() {
    const context = new Context2D();
    return {
      width: 0, height: 0, clientWidth: 640,
      parentElement: { classList: { toggle() {} } },
      getContext() { return context; },
      context,
    };
  }
  const context = vm.createContext({
    Image: DelayedImage,
    Math,
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    devicePixelRatio: 1,
    WizardEngine: Engine,
    requestAnimationFrame(fn) { raf.push(fn); return raf.length; },
    cancelAnimationFrame() {},
  });
  for (const file of ['visual.js', 'director.js', 'render.js']) {
    vm.runInContext(fs.readFileSync(`games/wizard/public/${file}`, 'utf8'), context, { filename: file });
  }
  return {
    context,
    R: context.WizardRender,
    C: canvas(),
    raf,
    images,
    flushImages() { for (const image of images) image.flush(); },
  };
}

function matchRecord(seed = 17) {
  const a = TrainingBots.TRAINING[0];
  const b = TrainingBots.TRAINING[1];
  return Engine.playMatch({ a: a.make(), b: b.make() }, seed, {
    spells: { a: a.spells, b: b.spells },
    timing: false,
    log: true,
  });
}

function ruling(result) {
  return {
    endHash: result.endHash,
    winner: result.winner,
    ticks: result.ticks,
    hp: result.hp,
  };
}

const EVENT_FEED = [
  {
    tick: 12,
    type: 'fireball-flight',
    side: 'left',
    spell: 'fireball',
    caster: [4, 3],
    from: [4, 3],
    to: [12, 3],
    progress: 0.5,
  },
  {
    tick: 18,
    type: 'fireball-impact',
    side: 'left',
    spell: 'fireball',
    caster: [4, 3],
    at: [12, 3],
    progress: 0.5,
  },
];

test('03..12 preset never attempts formal assets when side mode is formal', async () => {
  const context = harness();
  const R = context.WizardRender;
  const mode = await R.preloadVisualAssets({ ImageCtor: context.Image, timeoutMs: 20 });
  const signature = R.visualEventSignature({
    type: 'hit', side: 'left', spell: 'stun', preset: 3,
  }, 175, { ...mode, wizard: { left: 'formal', right: 'formal' } });
  assert.equal(signature.wizardAtlas, '/games/wizard/sprites/wizard-hd-03.png');
  assert.equal(signature.wizardFrame && signature.wizardFrame.index, 2,
    '03..12 应使用高清角色帧，而不是正式图集帧');
});

test('implicit live/replay preload is shared and blocks the first frame', async () => {
  const h = playerHarness();
  const rec = matchRecord();
  const replay = h.R.createReplay(h.C, rec, {});
  const live = h.R.createLive(h.C, {
    bot: TrainingBots.TRAINING[0], mySpells: TrainingBots.TRAINING[0].spells,
    myName: '我', botName: '对手',
    appearances: { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } },
  }, {});
  assert.equal(h.R.preloadVisualAssets(), h.R.preloadVisualAssets(), '两个播放器必须共享同一预加载 Promise');
  const firstFrame = h.raf.shift();
  firstFrame(16);
  assert.equal(h.C.context.draws.filter((entry) => entry[0] === 'drawImage').length, 0,
    '正式资源未完成预加载前不得绘制首帧');
  h.flushImages();
  await new Promise((resolve) => setImmediate(resolve));
  const secondFrame = h.raf.shift();
  secondFrame(32);
  assert.ok(h.C.context.draws.some((entry) => entry[0] === 'drawImage'), '预加载完成后应绘制画面');
  const formalBefore = h.C.context.draws.filter((entry) => entry[0] === 'drawImage')
    .map((entry) => entry[1] && entry[1].url).filter((url) => /formal/.test(url));
  assert.ok(formalBefore.length > 0, '首次绘制应使用锁定的正式资源模式');
  h.flushImages();
  await Promise.resolve();
  const thirdFrame = h.raf.shift();
  thirdFrame(48);
  const formalAfter = h.C.context.draws.filter((entry) => entry[0] === 'drawImage')
    .map((entry) => entry[1] && entry[1].url).filter((url) => /formal/.test(url));
  assert.ok(formalAfter.length > formalBefore.length, '绘制过程中资源模式不得切换');
  replay.destroy();
  live.destroy();
});

test('director normalized events feed visual signatures without test-only coordinates', () => {
  const context = harness();
  const rec = matchRecord(17);
  const state = Engine.initMatchState({
    version: rec.version,
    leftSeat: rec.leftSeat,
    spells: rec.spells,
    rngLog: rec.seatDrawn === false ? rec.rngLog.slice() : rec.rngLog.slice(1),
    replay: context.WizardDirector.mapDecisions(rec.decisionLog),
    maxTicks: rec.maxTicks,
  });
  let normalized = [];
  for (let i = 0; i < 200 && !normalized.length; i++) {
    Engine.step(state, null);
    normalized = context.WizardDirector.freshEvents(Engine.buildView(state, 'a'), state.tick - 1);
  }
  assert.ok(normalized.length > 0, '真实引擎事件应可由 director.freshEvents 规范化');
  const mode = context.WizardRender.resolveAssetMode({ scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' });
  const a = context.WizardRender.visualEventSignature(normalized[0], 175, mode);
  const b = context.WizardRender.visualEventSignature(normalized[0], 175, mode);
  assert.deepEqual(a, b);
  assert.ok(a.foot && a.impactPoint, '规范化事件应得到稳定投影点');
});

test('live/replay consume the same assetMode and visual event signature', async () => {
  const context = harness();
  const R = context.WizardRender;
  const preloadResult = await R.preloadVisualAssets({ ImageCtor: context.Image, timeoutMs: 20 });
  const liveMode = R.resolveAssetMode(preloadResult);
  const replayMode = R.resolveAssetMode(preloadResult);

  assert.deepEqual(liveMode, replayMode, '试玩与回放必须消费同一份预加载结果');
  const liveSignatures = EVENT_FEED.map((event) => R.visualEventSignature(event, 175, liveMode));
  const replaySignatures = EVENT_FEED.map((event) => R.visualEventSignature(event, 175, replayMode));
  assert.deepEqual(liveSignatures, replaySignatures, '相同事件和逻辑时间必须得到相同视觉签名');

  const flight = liveSignatures[0];
  assert.deepEqual(flight.foot, R.project(4, 3), '角色脚底必须来自统一投影');
  assert.deepEqual(flight.fireballStart, R.project(4, 3), '炎弹起点必须来自统一投影');
  assert.deepEqual(flight.impactPoint, R.project(12, 3), '命中点必须来自统一投影');
  assert.equal(flight.frame, 4, '相同时间必须选择确定的正式图集帧');
  assert.match(flight.atlas, /spell-fireball-formal\.png$/);
  assert.deepEqual(flight.assetMode, liveMode);
});

test('missing formal PNG changes asset mode only; replay ruling stays identical', async () => {
  const healthy = harness();
  const missing = harness({ brokenUrls: ['hall-formal-arena.png', 'spell-fireball-formal.png'] });
  const healthyMode = await healthy.WizardRender.preloadVisualAssets({ ImageCtor: healthy.Image, timeoutMs: 20 });
  const fallbackMode = await missing.WizardRender.preloadVisualAssets({ ImageCtor: missing.Image, timeoutMs: 20 });
  assert.equal(healthyMode.scene, 'formal');
  assert.equal(fallbackMode.scene, 'horizontal');
  const healthyVisual = healthy.WizardRender.visualEventSignature(EVENT_FEED[0], 175, healthyMode);
  const fallbackVisual = missing.WizardRender.visualEventSignature(EVENT_FEED[0], 175, fallbackMode);
  assert.match(healthyVisual.atlas, /spell-fireball-formal\.png$/);
  assert.match(fallbackVisual.atlas, /spell-fireball-hd\.png$/);
  assert.notDeepEqual(healthyVisual.assetMode, fallbackVisual.assetMode, '资源缺失只应改变视觉资源模式');

  const rec = matchRecord();
  const baseline = Engine.replayFrom({ ...rec, assetMode: healthyMode });
  const fallback = Engine.replayFrom({ ...rec, assetMode: fallbackMode });
  assert.deepEqual(ruling(fallback), ruling(baseline), '正式资源回退不得改变 endHash、winner、ticks 或 hp');
});
