'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Director = require('../games/wizard/public/director');
const Spellbook = require('../games/wizard/engine/spellbook');
const Training = require('../games/wizard/engine/training_bots');

// Execute the whole page plugin. The player boundary is controlled here while
// wizard-animation-player.test.js exercises its real browser implementation.
function pageHarness({ streamed = false } = {}) {
  const nodes = new Map();
  const replays = [];
  const lives = [];
  const pageEvents = new Map();
  const pools = [];
  const transports = [];
  function node(id) {
    if (!nodes.has(id)) {
      const element = {
        id, value: 'apprentice', max: '900', dataset: {}, style: {}, hidden: true,
        disabled: false, textContent: '', children: [], buttons: [],
        classList: { add() {}, remove() {}, toggle() {}, contains() { return id === 'wzAppearanceModal'; } },
        focus() {}, addEventListener(type, fn) { this[type] = fn; },
        insertAdjacentHTML(_where, html) { this.children.unshift(html); },
        querySelectorAll() { return this.buttons; }, querySelector() { return null; },
        get innerHTML() { return this.html || ''; },
        set innerHTML(html) {
          this.html = html;
          this.children = [];
          this.buttons = [...html.matchAll(/<button\b([^>]*)>/g)].map(match => {
            const button = { dataset: {}, addEventListener(type, fn) { this[type] = fn; } };
            for (const attr of match[1].matchAll(/data-wz-(tick|event)="([^"]*)"/g)) {
              button.dataset[attr[1] === 'tick' ? 'wzTick' : 'wzEvent'] = attr[2];
            }
            return button;
          });
        },
      };
      nodes.set(id, element);
    }
    return nodes.get(id);
  }
  function makePlayer(hooks, collection) {
    let resolveReady;
    const player = {
      hooks, playingValue: false, end: 10, actions: [],
      ready: new Promise(resolve => { resolveReady = resolve; }),
      finishReady() { this.readyValue = true; resolveReady(this); },
      play() { this.playingValue = true; this.actions.push('play'); },
      pause() { this.playingValue = false; },
      playing() { return this.playingValue; },
      status() { return this.readyValue ? this.playingValue ? 'playing' : 'paused' : 'loading'; },
      destroy(options) { this.destroyed = true; this.destroyOptions = options; }, setNames() {}, setDir() {}, cast() {}, quality() { return this.qualityValue || 'high'; },
      setQuality(value) { this.qualityValue = value; }, speed() { return this.speedValue || 'smart'; },
      setSpeed(value) { this.speedValue = value; }, time() { return this.timeValue || 0; },
      seekTime(value) { this.timeValue = value; this.actions.push(['seekTime', value]); this.playingValue = false; },
      endTick() { return this.end; },
      marks() { return [{ eventId: 'hit-3', tick: 4, sceneMs: 400, kind: 'hit', side: 'left' }]; },
      seek(tick) { this.actions.push(['seek', tick]); },
      seekEvent(id) { this.actions.push(['event', id]); },
    };
    collection.push(player);
    return player;
  }
  const context = vm.createContext({
    console, setTimeout, clearTimeout, location: {}, $: node,
    addEventListener(type, callback) { pageEvents.set(type, callback); },
    esc: value => String(value), toast() {}, myPlayer: () => ({ id: 1, name: '甲巫师', currentVersion: 1 }),
    document: { addEventListener() {}, getElementById: node, querySelectorAll() { return []; }, querySelector() { return null; } },
    makeTabs() { return { show() {} }; },
    overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {}, avatarHtml: () => '',
    Platform: { registerGame() {} }, WizardSpellbook: Spellbook, WizardTrainingBots: Training, WizardDirector: Director,
    WizardRender: {
      SPELL_NAME: { stun: '昏雷咒' },
      createReplay(_canvas, _payload, hooks) { return makePlayer(hooks, replays); },
      createLive(_canvas, options, hooks) { const player = makePlayer(hooks, lives); player.options = options; return player; },
    },
    apiFetch: async (_method, url) => {
      if (url.endsWith('/opponents')) return { ok: true, training: [] };
      if (url.endsWith('/play')) return { ok: true, replay: {}, training: { name: '乙巫师' }, result: 'win', reason: 'ko' };
      if (url.endsWith('/spells')) return { ok: true, spells: [{ id: 'stun' }] };
      if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
      return { ok: false };
    },
  });
  if (streamed) Object.assign(context, {
    WizardResourceIndex: { schemaVersion: 2 },
    WizardBoundedTransport: { createTransport() {
      const transport = { loadImage() {}, destroy() { this.destroyed = true; } };
      transports.push(transport);
      return transport;
    } },
    WizardFrameResidency: { createPool() {
      const pool = { trims: 0, trim() { this.trims++; }, destroy() { this.destroyed = true; } };
      pools.push(pool);
      return pool;
    } },
  });
  const source = fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8');
  vm.runInContext(source.replace('bindReplayControls();', 'globalThis.openReplayForTest = openReplay;\nglobalThis.testShowTab = showWzTab;\nbindReplayControls();'), context);
  return {
    node, replays, lives, pools, transports,
    async openReplay() { await node('wzWatchBtn').click(); return replays.at(-1); },
    async openLive() { await node('wzStartBtn').click(); return lives.at(-1); },
    openPublicReplay(id) { return context.openReplayForTest(id); },
    setApi(fetch) { context.apiFetch = fetch; },
    showTab(name) { context.testShowTab(name); },
    pageHide(persisted = false) { pageEvents.get('pagehide')?.({ persisted }); },
  };
}

test('实际页面按显示侧姓名绘制血条标签、事件姓名和胜者', async () => {
  for (const leftSeat of ['a', 'b']) {
    const h = pageHarness();
    const p = await h.openReplay();
    const display = { left: leftSeat, right: leftSeat === 'a' ? 'b' : 'a' };
    const names = leftSeat === 'a' ? { left: '甲巫师', right: '乙巫师' } : { left: '乙巫师', right: '甲巫师' };
    p.hooks.onTick({ tick: 4, hp: { left: 90, right: 80 }, display, names,
      events: [{ type: 'hit', actorSeat: 'a', targetSeat: 'b', spell: 'stun', damage: 10, tick: 3 }] });
    assert.equal(h.node('wzRpMeName').textContent, names.left);
    assert.equal(h.node('wzRpOppName').textContent, names.right);
    assert.match(h.node('wzRpLog').children[0], /甲巫师 的昏雷咒命中/);
    assert.match(h.node('wzRpLog').children[0], /0\.4s/);
    p.hooks.onEnd({ over: { winner: 'a' }, integrityOk: true, display, names });
    assert.match(h.node('wzRpResult').innerHTML, /甲巫师 获胜/);
    assert.doesNotMatch(h.node('wzRpResult').innerHTML, /undefined/);
  }
});

test('挡下日志使用防御者姓名', async () => {
  const h = pageHarness();
  const p = await h.openReplay();
  p.hooks.onTick({ tick: 4, display: { left: 'a', right: 'b' }, names: { left: '甲巫师', right: '乙巫师' },
    events: [{ type: 'blocked', actorSeat: 'a', targetSeat: 'b', spell: 'stun', tick: 3 }] });
  assert.match(h.node('wzRpLog').children[0], /乙巫师 挡下了昏雷咒/);
});

test('事件按钮通过稳定编号定位并停在完整事件画面', async () => {
  const h = pageHarness();
  const p = await h.openReplay();
  p.finishReady();
  await Promise.resolve();
  await h.node('wzRpMarks').buttons[0].click();
  assert.deepEqual(p.actions.at(-1), ['event', 'hit-3']);
  assert.equal(h.node('wzRpPlay').textContent, '▶ 播放');
});

test('事件按钮保留引擎数字编号的类型', async () => {
  const h = pageHarness();
  const p = await h.openReplay();
  p.marks = () => [{ eventId: 16, tick: 10, kind: 'hit', side: 'left' }];
  p.finishReady();
  await Promise.resolve();
  await h.node('wzRpMarks').buttons[0].click();
  assert.deepEqual(p.actions.at(-1), ['event', 16]);
});

test('字幕由采样画面重建和到期清除，自动暂停同步按钮及提示', async () => {
  const h = pageHarness();
  const p = await h.openReplay();
  assert.equal(typeof p.hooks.onFrame, 'function');
  p.hooks.onFrame({ captions: [{ text: '炎弹造成伤害', slot: 'left' }], status: 'playing', playing: true });
  assert.match(h.node('wzRpCaption').textContent, /炎弹造成伤害/);
  p.hooks.onFrame({ captions: [], status: 'paused', playing: false, pauseReason: 'stall' });
  assert.equal(h.node('wzRpCaption').textContent, '');
  assert.equal(h.node('wzRpPlay').textContent, '▶ 播放');
  assert.match(h.node('wzRpResult').textContent, /暂停/);
  p.hooks.onFrame({ captions: [], status: 'playing', playing: true });
  assert.equal(h.node('wzRpResult').textContent, '');
});

test('旧回放异步就绪及回调不能覆盖新回放', async () => {
  const h = pageHarness();
  const first = await h.openReplay();
  const second = await h.openReplay();
  second.end = 20;
  const before = h.node('wzRpProgress').max;
  first.finishReady();
  await Promise.resolve();
  assert.equal(h.node('wzRpProgress').max, before);
  first.hooks.onEnd({ over: { winner: 'a' }, integrityOk: true, display: { left: 'a', right: 'b' }, names: { left: '旧甲', right: '旧乙' } });
  assert.doesNotMatch(h.node('wzRpResult').innerHTML, /旧甲/);
  second.finishReady();
  await Promise.resolve();
  assert.equal(h.node('wzRpProgress').max, '20');
});

test('新回放准备期间清除上一场事件定位按钮', async () => {
  const h = pageHarness();
  const first = await h.openReplay();
  first.finishReady();
  await Promise.resolve();
  assert.equal(h.node('wzRpMarks').buttons.length, 1);
  await h.openReplay();
  assert.equal(h.node('wzRpMarks').buttons.length, 0);
});

test('公开回放请求乱序返回时保留最后打开的一场', async () => {
  const h = pageHarness();
  const pending = new Map();
  h.setApi((_method, url) => new Promise(resolve => pending.set(url, resolve)));
  const first = h.openPublicReplay('first');
  const second = h.openPublicReplay('second');
  pending.get('/api/games/wizard/match/second')({ ok: true, replayAvailable: true, replay: {}, challengerName: '新甲', challengedName: '新乙' });
  await second;
  pending.get('/api/games/wizard/match/first')({ ok: true, replayAvailable: true, replay: {}, challengerName: '旧甲', challengedName: '旧乙' });
  await first;
  assert.equal(h.node('wzRpMeName').textContent, '新甲');
  assert.equal(h.replays.length, 1);
});

test('试玩自动暂停后显示可操作的继续入口', async () => {
  const h = pageHarness();
  const p = await h.openLive();
  assert.equal(typeof p.hooks.onFrame, 'function');
  p.hooks.onFrame({ captions: [], status: 'paused', playing: false, pauseReason: 'hidden' });
  assert.equal(h.node('wzPlayResume').hidden, false);
  assert.match(h.node('wzPlayStatus').textContent, /暂停/);
  await h.node('wzPlayResume').click();
  assert.equal(p.actions.at(-1), 'play');
  assert.equal(h.node('wzPlayResume').hidden, true);
});

test('公开回放美术切换保持位置、暂停、速度和画质并屏蔽旧回调', async () => {
  const h = pageHarness();
  h.node('wzRpArtStyle').value = 'pixel';
  const first = await h.openReplay();
  assert.equal(first.hooks.artStyle, 'pixel');
  first.timeValue = 1234.5; first.speedValue = 0.25; first.qualityValue = 'low'; first.pause();
  h.node('wzRpArtStyle').value = 'handpainted';
  h.node('wzRpArtStyle').change();
  const second = h.replays.at(-1);
  assert.notEqual(second, first); assert.equal(first.destroyed, true);
  assert.equal(second.hooks.artStyle, 'handpainted');
  second.finishReady(); await Promise.resolve();
  assert.equal(second.timeValue, 1234.5); assert.equal(second.playing(), false);
  assert.equal(second.speed(), 0.25); assert.equal(second.quality(), 'low');
  second.hooks.onAssets({ artStyle: 'handpainted', handpainted: { loaded: ['wizard:1'], fallback: ['spell:blast'] } });
  assert.match(h.node('wzRpArtStatus').textContent, /手绘样例.*1组手绘.*1组回退/);
  const current = h.node('wzRpArtStatus').textContent;
  first.hooks.onAssets({ artStyle: 'pixel' }); first.finishReady(); await Promise.resolve();
  assert.equal(h.node('wzRpArtStatus').textContent, current);
  h.showTab('wzleaderboard'); assert.equal(second.destroyed, true);
});

test('试玩选择下局美术并持续显示当前画面实际状态', async () => {
  const h = pageHarness(); h.node('wzPlayArtStyle').value = 'pixel';
  const first = await h.openLive();
  assert.equal(first.options.artStyle, 'pixel');
  first.hooks.onAssets({ artStyle: 'pixel' });
  h.node('wzPlayArtStyle').value = 'handpainted'; h.node('wzPlayArtStyle').change();
  assert.equal(h.lives.length, 1);
  assert.match(h.node('wzPlayArtStatus').textContent, /当前像素版.*下局使用手绘样例/);
  const second = await h.openLive(); assert.equal(first.destroyed, true);
  assert.equal(second.options.artStyle, 'handpainted');
  second.hooks.onAssets({ artStyle: 'handpainted', handpainted: { loaded: [], fallback: ['wizard:1'] } });
  assert.match(h.node('wzPlayArtStatus').textContent, /手绘样例.*0组手绘.*1组回退/);
  const current = h.node('wzPlayArtStatus').textContent;
  first.hooks.onAssets({ artStyle: 'pixel' });
  assert.equal(h.node('wzPlayArtStatus').textContent, current);
});

test('连续切换中的旧回放就绪不能复活，试玩导航保持暂停与重开释放', async () => {
  const h = pageHarness();
  const first = await h.openReplay(); first.timeValue = 820; first.play();
  h.node('wzRpArtStyle').value = 'handpainted'; h.node('wzRpArtStyle').change();
  const second = h.replays.at(-1);
  h.node('wzRpArtStyle').value = 'pixel'; h.node('wzRpArtStyle').change();
  const third = h.replays.at(-1);
  assert.equal(first.destroyed, true); assert.equal(second.destroyed, true);
  second.finishReady(); first.finishReady(); await Promise.resolve();
  assert.equal(second.actions.includes('play'), false);
  assert.equal(third.hooks.artStyle, 'pixel');
  third.finishReady(); await Promise.resolve();
  assert.equal(third.timeValue, 820);
  assert.equal(third.playing(), true);
  const live = await h.openLive(); assert.equal(third.destroyed, true);
  h.showTab('wzguide'); assert.equal(live.playing(), false);
  await h.openLive(); assert.equal(live.destroyed, true);
  const before = h.node('wzPlayStatus').textContent;
  live.hooks.onError();
  assert.equal(h.node('wzPlayStatus').textContent, before);
});

test('播放器准备失败后美术状态结束等待并保留所选风格', async () => {
  const h = pageHarness(); h.node('wzPlayArtStyle').value = 'handpainted';
  const live = await h.openLive(); live.hooks.onError();
  assert.match(h.node('wzPlayArtStatus').textContent, /手绘样例.*准备失败/);
  h.node('wzRpArtStyle').value = 'handpainted';
  const replay = await h.openReplay(); replay.hooks.onError();
  assert.match(h.node('wzRpArtStatus').textContent, /手绘样例.*准备失败/);
});

test('按需回放切换共享资源池，首幅保留原进度和字幕，导航释放画面', async () => {
  const h = pageHarness({ streamed: true });
  const first = await h.openReplay();
  const snapshot = Director.createPlayback({ endTick: 30 }).snapshot();
  first.playbackSnapshot = () => snapshot;
  first.budgetTier = () => 'compact';
  first.speedValue = 0.25;
  first.qualityValue = 'low';
  first.hooks.onFrame({ captions: [{ text: '原画面字幕', slot: 'left' }] });
  first.hooks.onTick({ tick: 4, names: { left: '左甲', right: '右乙' },
    events: [{ type: 'hit', side: 'left', spell: 'stun', damage: 10, tick: 3 }] });
  h.node('wzRpArtStyle').value = 'handpainted';
  h.node('wzRpArtStyle').change();
  const second = h.replays.at(-1);
  assert.equal(first.destroyOptions.preserveCanvas, true);
  assert.equal(first.hooks.assetOptions.pool, second.hooks.assetOptions.pool);
  assert.equal(first.hooks.assetOptions.transport, second.hooks.assetOptions.transport);
  assert.equal(second.hooks.initialPlayback.snapshot, snapshot);
  assert.equal(second.hooks.initialPlayback.quality, 'low');
  assert.equal(second.hooks.initialPlayback.budgetTier, 'compact');
  assert.equal(h.node('wzRpTime').textContent, '0.4s');
  assert.equal(h.node('wzRpMeName').textContent, '左甲');
  assert.match(h.node('wzRpCaption').textContent, /原画面字幕/);
  assert.match(h.node('wzRpArtStatus').textContent, /正在准备/);
  second.hooks.onTick({ tick: 4, seeking: true, events: [] });
  assert.equal(h.node('wzRpLog').children.length, 1);
  second.hooks.onTick({ tick: 5, seeking: true, events: [] });
  assert.equal(h.node('wzRpLog').children.length, 0);
  second.hooks.onResourceState({ pending: false, ready: true });
  second.finishReady();
  await Promise.resolve();
  assert.equal(second.actions.some(action => Array.isArray(action) && action[0] === 'seekTime'), false);
  h.showTab('wzguide');
  assert.equal(second.destroyed, true);
  assert.ok(h.pools[0].trims > 0);
});

test('按需试玩离开即释放，过期回调失效，页面关闭释放共享所有权', async () => {
  const h = pageHarness({ streamed: true });
  h.node('wzPlayArtStyle').value = 'handpainted';
  const player = await h.openLive();
  player.hooks.onResourceState({ pending: true });
  assert.match(h.node('wzPlayStatus').textContent, /正在准备/);
  player.hooks.onResourceState({ pending: false, selection: { handpainted: { loaded: [], fallback: ['wizard:1'] } } });
  player.hooks.onTick({ view: { game: { time: 0.1 }, me: { spells: [] } }, events: [] });
  assert.match(h.node('wzPlayStatus').textContent, /对局中/);
  assert.match(h.node('wzPlayArtStatus').textContent, /0组手绘.*1组回退/);
  h.showTab('wzguide');
  assert.equal(player.destroyed, true);
  const status = h.node('wzPlayStatus').textContent;
  player.hooks.onError();
  assert.equal(h.node('wzPlayStatus').textContent, status);
  h.pageHide();
  assert.equal(h.pools[0].destroyed, true);
  assert.equal(h.transports[0].destroyed, true);
});
