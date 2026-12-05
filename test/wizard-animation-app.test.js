'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { replayRecord } = require('./helpers/wizard-animation-player');
const { streamedPlayerHarness } = require('./helpers/wizard-streamed-player');
const Training = require('../games/wizard/engine/training_bots');
const { buildReplayPresentation, beginPractice, advancePractice } = require('../games/wizard/engine/server-presentation');
const { makeShowcaseScenario } = require('./helpers/wizard-full-scenarios');

const personalSpells = ['fireball', 'shield', 'blast'].map(id => ({ id }));

// Real page plugin, platform tab switching and players. Only the DOM and HTTP
// boundary are supplied here, so navigation must release actual image groups.
function appHarness(options = {}) {
  const h = streamedPlayerHarness({ staged: true });
  if (options.slow) h.slow = () => true;
  const nodes = new Map(), panels = [], players = [], handlers = new Map();
  const selections = [];
  function node(id) {
    if (nodes.has(id)) return nodes.get(id);
    const classes = new Set(id === 'wzAppearanceModal' ? ['hidden'] : []);
    const element = {
      id, value: Training.TRAINING[0].id, max: '900', dataset: {}, style: {}, hidden: true,
      disabled: false, text: '', children: [],
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      focus() {}, addEventListener(type, callback) { this[type] = callback; },
      removeAttribute(name) { delete this[name]; },
      insertAdjacentHTML(_where, html) { this.children.unshift(html); },
      querySelectorAll() { return []; }, querySelector() { return null; },
      get innerHTML() { return this.html || ''; },
      set innerHTML(html) { this.html = html; this.text = String(html).replace(/<[^>]*>/g, ''); this.children = []; },
      get textContent() { return this.text; },
      set textContent(value) {
        this.text = String(value);
        this.html = this.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        this.children = [];
      },
      get lastChild() { return { remove: () => this.children.pop() }; },
    };
    if (id.includes('Canvas')) Object.assign(element, h.canvas, { id });
    if (id.startsWith('wztab-')) panels.push(element);
    nodes.set(id, element);
    return element;
  }
  for (const tab of ['wzplay', 'wzreplay', 'wzleaderboard', 'wzmybot']) node('wztab-' + tab);
  const sandbox = h.sandbox;
  const document = sandbox.document;
  sandbox.document = { ...document, getElementById: node,
    addEventListener(type, callback) { handlers.set(type, callback); },
    removeEventListener(type, callback) { if (handlers.get(type) === callback) handlers.delete(type); },
    querySelectorAll(selector) { return selector === '.wz-panel' ? panels : []; }, querySelector() { return null; } };
  let plugin;
  Object.assign(sandbox, { $: node, esc: value => String(value), toast() {}, location: {},
    myPlayer: () => options.signedIn ? { id: 1, name: '甲巫师', currentVersion: 1 } : null,
    Platform: { registerGame(value) { plugin = value; } },
    overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {}, avatarHtml: () => '', syncTabHash() {} });
  const record = options.record || replayRecord({ maxTicks: 900 });
  record.appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 4 } };
  const remoteReplay = { ...record, presentation: buildReplayPresentation(record) };
  delete sandbox.WizardEngine;
  delete sandbox.WizardSpellbook;
  delete sandbox.WizardTrainingBots;
  let practice, revision;
  function startPayload() {
    const bout = beginPractice({ training: 'apprentice', spells: personalSpells.map(x => x.id), version: 3, seed: 15 });
    practice = bout.state;
    revision = 0;
    return { ok: true, sessionId: 'test-session', revision, ...bout.presentation,
      myName: '甲巫师', appearances: { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } } };
  }
  sandbox.apiFetch = async (_method, url, body) => {
    if (url.endsWith('/opponents')) return { ok: true, training: Training.TRAINING };
    if (url.endsWith('/spells')) return { ok: true, spells: personalSpells };
    if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
    if (url.endsWith('/practice/start')) return startPayload();
    if (url.endsWith('/practice/step')) return { ok: true, revision: ++revision, ...advancePractice(practice, body) };
    if (url.endsWith('/practice/close')) return { ok: true };
    if (url.endsWith('/play')) return { ok: true, replay: remoteReplay, training: { name: '乙巫师' } };
    if (url.endsWith('/presentation')) return { ok: true, replayAvailable: true, replay: remoteReplay };
    return { ok: false };
  };
  const platform = fs.readFileSync(path.join(__dirname, '../public/platform.js'), 'utf8');
  const begin = platform.indexOf('function makeTabs(');
  vm.runInContext(platform.slice(begin, platform.indexOf('// ============================================================', begin)), sandbox);
  const capture = hooks => h.observe({ ...hooks, onAssets(selection) { selections.push(selection); } });
  const render = sandbox.WizardRender;
  sandbox.WizardRender = { ...render,
    createLive(_canvas, opts, hooks) {
      const player = render.createLive(h.canvas, opts, capture(hooks));
      const setDir = player.setDir;
      player.directions = [];
      player.setDir = direction => { player.directions.push(direction); return setDir(direction); };
      players.push({ kind: 'live', player });
      return player;
    },
    createReplay(_canvas, payload, hooks) {
      const player = render.createReplay(h.canvas, payload, capture(hooks));
      players.push({ kind: 'replay', player });
      return player;
    } };
  const source = fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8');
  vm.runInContext(source.replace('bindReplayControls();', 'globalThis.openPublicReplay = openReplay;\nbindReplayControls();'), sandbox);
  plugin.showTab('wzplay');
  return { ...h, node, players, record: remoteReplay, selections, startPayload,
    navigate(tab) { plugin.showTab(tab); },
    hidden(value) { sandbox.document.hidden = value; handlers.get('visibilitychange')?.(); },
    async ready(player) { await h.until(() => player.status() !== 'loading'); await player.ready; },
    async run(ms) {
      for (let time = 0; time < ms; time += 16) { h.pump(16); await new Promise(resolve => setImmediate(resolve)); }
    },
    async start() { await node('wzStartBtn').click(); return players.at(-1)?.player; },
    async watch() { await node('wzWatchBtn').click(); return players.at(-1)?.player; },
    openPublicReplay(id) { return sandbox.openPublicReplay(id); },
    setApi(callback) { sandbox.apiFetch = callback; },
    key(type, key) { handlers.get(type)?.({ key, target: { tagName: 'CANVAS' }, preventDefault() {} }); },
    close() { players.forEach(({ player }) => player.destroy()); },
  };
}

test('真实页面后台自动暂停，离开试玩释放画面并清空按键', async () => {
  const h = appHarness();
  try {
    const player = await h.start(); await h.ready(player);
    h.hidden(true); assert.equal(player.playing(), false);
    h.hidden(false); assert.equal(player.playing(), false);
    await h.node('wzPlayResume').click();
    assert.equal(player.playing(), true);
    h.key('keydown', 'ArrowRight');
    h.navigate('wzleaderboard');
    const before = h.node('wzPlayStatus').textContent;
    assert.equal(player.status(), 'destroyed');
    assert.equal(h.canvas.width, 0);
    assert.equal(h.canvas.height, 0);
    const inputs = player.directions.length;
    h.key('keydown', 'ArrowLeft');
    assert.equal(player.directions.length, inputs);
    await h.run(1000);
    assert.equal(h.node('wzPlayStatus').textContent, before);
  } finally { h.close(); }
});

test('真实页面打开回放释放试玩，离开回放释放图集，反复打开不累积驻留资源', async () => {
  const h = appHarness({ signedIn: true });
  try {
    for (let index = 0; index < 3; index++) {
      h.navigate('wzplay');
      const live = await h.start(); await h.ready(live);
      const oldSelection = h.selections.at(-1);
      const replay = await h.watch(); await h.ready(replay);
      assert.equal(live.playing(), false);
      assert.equal(oldSelection.images.size, 0);
      assert.equal(h.selections.filter(selection => selection.images.size > 0).length, 1);
      h.navigate('wzleaderboard');
      assert.equal(replay.playing(), false);
      assert.ok(h.selections.every(selection => selection.images.size === 0));
    }
  } finally { h.close(); }
});

test('真实页面资源准备期间离开不会在就绪后隐藏播放，回放加载被释放', async () => {
  const h = appHarness({ slow: true, signedIn: true });
  try {
    const live = await h.start(); h.navigate('wzleaderboard');
    await h.ready(live);
    assert.equal(live.playing(), false);
    h.navigate('wzplay');
    const replay = await h.watch(); h.navigate('wzleaderboard');
    await h.ready(replay);
    assert.equal(replay.playing(), false);
    assert.ok(h.selections.every(selection => selection.images.size === 0));
  } finally { h.close(); }
});

test('真实页面离开后旧试玩和回放接口结果不能重开隐藏播放器', async () => {
  const h = appHarness({ signedIn: true });
  try {
    const pending = new Map();
    h.setApi((_method, url) => new Promise(resolve => pending.set(url, resolve)));
    const start = h.start();
    assert.equal(h.node('wzPlayPrepareText').textContent, '正在连接服务器准备对局…');
    assert.ok(pending.has('/api/games/wizard/practice/start'));
    h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/practice/start')(h.startPayload());
    await start;
    assert.equal(h.players.length, 0);
    assert.ok(pending.has('/api/games/wizard/practice/close'), '迟到的开局在浏览器离场后归还服务端会话');
    h.navigate('wzplay');
    const watch = h.watch(); h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/play')({ ok: true, replay: h.record, training: { name: '乙巫师' } });
    await watch; assert.equal(h.players.length, 0);
    const replay = h.openPublicReplay('old'); h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/matches/old/presentation')({ ok: true, replayAvailable: true, replay: h.record });
    await replay; assert.equal(h.players.length, 0);
  } finally { h.close(); }
});

test('真实播放器三入口首帧采用高清手绘，公开回放控件和终局校验可用', async () => {
  const h = appHarness({ signedIn: true, record: makeShowcaseScenario('fireball').replay });
  try {
    const live = await h.start(); await h.ready(live);
    const liveAssets = h.selections.at(-1);
    assert.equal(h.node('wzPlayPrepareText').textContent, '这局已准备好');
    assert.equal(h.battleCaches.size, 1);
    assert.equal(live.quality(), 'high');
    assert.equal(liveAssets.actors.a.manifest.artStyle, 'handpainted');
    assert.equal(liveAssets.actors.b.manifest.artStyle, 'handpainted');
    assert.deepEqual([...h.node('wzSpellBar').innerHTML.matchAll(/data-wz-spell="([^"]+)"/g)].map(([, id]) => id),
      personalSpells.map(spell => spell.id));
    const training = await h.watch(); await h.ready(training);
    assert.equal(live.status(), 'destroyed');
    assert.equal(training.quality(), 'high');
    assert.equal(h.selections.at(-1).actors.a.manifest.artStyle, 'handpainted');

    await h.openPublicReplay('local');
    const replay = h.players.at(-1).player;
    await h.ready(replay);
    assert.equal(h.node('wzRpPrepareText').textContent, '这局已准备好');
    const loaded = h.requests.length;
    h.fail = () => true;
    assert.equal(training.status(), 'destroyed');
    assert.equal(replay.quality(), 'high');
    assert.equal(h.selections.at(-1).actors.b.manifest.artStyle, 'handpainted');
    assert.ok(h.draws.some(draw => draw.url && draw.url.includes('/resources/')));
    replay.setSpeed(0.25);
    const chant = replay.marks().find(mark => mark.kind === 'chant');
    assert.ok(chant);
    replay.seekEvent(chant.eventId);
    await h.until(() => replay.time() === chant.sceneMs);
    assert.equal(replay.playing(), false);
    assert.equal(replay.speed(), 0.25);
    replay.seekMedia(replay.endMediaMs() - 10);
    await h.until(() => replay.time() === replay.endTick() * 100);
    replay.play();
    await h.run(100);
    await h.until(() => replay.status() === 'ended');
    assert.equal(h.requests.length, loaded, '就绪后跳转及继续播放只读取本地素材');
    assert.match(h.node('wzRpResult').innerHTML, /与记录一致/);
    h.navigate('wzleaderboard');
    assert.ok(h.selections.every(selection => selection.images.size === 0));
    await h.until(() => h.battleCaches.size === 0);
  } finally { h.close(); }
});
