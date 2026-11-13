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
function pageHarness() {
  const nodes = new Map();
  const replays = [];
  const lives = [];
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
      finishReady() { resolveReady(this); },
      play() { this.playingValue = true; this.actions.push('play'); },
      pause() { this.playingValue = false; },
      playing() { return this.playingValue; },
      status() { return this.playingValue ? 'playing' : 'paused'; },
      destroy() {}, setNames() {}, setDir() {}, cast() {}, quality() { return 'high'; },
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
    esc: value => String(value), toast() {}, myPlayer: () => ({ id: 1, name: '甲巫师', currentVersion: 1 }),
    document: { addEventListener() {}, getElementById: node, querySelectorAll() { return []; }, querySelector() { return null; } },
    makeTabs() { return { show() {} }; },
    overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {}, avatarHtml: () => '',
    Platform: { registerGame() {} }, WizardSpellbook: Spellbook, WizardTrainingBots: Training, WizardDirector: Director,
    WizardRender: {
      SPELL_NAME: { stun: '昏雷咒' },
      createReplay(_canvas, _payload, hooks) { return makePlayer(hooks, replays); },
      createLive(_canvas, _options, hooks) { return makePlayer(hooks, lives); },
    },
    apiFetch: async (_method, url) => {
      if (url.endsWith('/opponents')) return { ok: true, training: [] };
      if (url.endsWith('/play')) return { ok: true, replay: {}, training: { name: '乙巫师' }, result: 'win', reason: 'ko' };
      if (url.endsWith('/spells')) return { ok: true, spells: [{ id: 'stun' }] };
      if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
      return { ok: false };
    },
  });
  const source = fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8');
  vm.runInContext(source.replace('bindReplayControls();', 'globalThis.openReplayForTest = openReplay;\nbindReplayControls();'), context);
  return {
    node, replays, lives,
    async openReplay() { await node('wzWatchBtn').click(); return replays.at(-1); },
    async openLive() { await node('wzStartBtn').click(); return lives.at(-1); },
    openPublicReplay(id) { return context.openReplayForTest(id); },
    setApi(fetch) { context.apiFetch = fetch; },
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
