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
