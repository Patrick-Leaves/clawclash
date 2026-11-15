'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { playerHarness, replayRecord } = require('./helpers/wizard-animation-player');
const Training = require('../games/wizard/engine/training_bots');
const { makeShowcaseScenario } = require('./helpers/wizard-full-scenarios');

// Real page plugin, platform tab switching and players. Only the DOM and HTTP
// boundary are supplied here, so navigation must release actual image groups.
function appHarness(options = {}) {
  const h = playerHarness(options);
  const nodes = new Map(), panels = [], players = [], handlers = new Map();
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
    addEventListener(type, callback) { handlers.set(type, callback); document.addEventListener(type, callback); },
    querySelectorAll(selector) { return selector === '.wz-panel' ? panels : []; }, querySelector() { return null; } };
  let plugin;
  Object.assign(sandbox, { $: node, esc: value => String(value), toast() {}, location: {},
    myPlayer: () => options.signedIn ? { id: 1, name: '甲巫师', currentVersion: 1 } : null,
    Platform: { registerGame(value) { plugin = value; } }, WizardTrainingBots: Training,
    overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {}, avatarHtml: () => '', syncTabHash() {} });
  const record = options.record || replayRecord({ maxTicks: 900 });
  record.appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 4 } };
  sandbox.apiFetch = async (_method, url) => {
    if (url.endsWith('/opponents')) return { ok: true, training: Training.TRAINING };
    if (url.endsWith('/spells')) return { ok: true, spells: record.spells.a.map(id => ({ id })) };
    if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
    if (url.endsWith('/play')) return { ok: true, replay: record, training: { name: '乙巫师' } };
    if (url.includes('/match/')) return { ok: true, replayAvailable: true, replay: record };
    return { ok: false };
  };
  const platform = fs.readFileSync(path.join(__dirname, '../public/platform.js'), 'utf8');
  const begin = platform.indexOf('function makeTabs(');
  vm.runInContext(platform.slice(begin, platform.indexOf('// ============================================================', begin)), sandbox);
  const render = sandbox.WizardRender;
  sandbox.WizardRender = { ...render,
    createLive(...args) {
      const player = render.createLive(...args);
      const setDir = player.setDir;
      player.directions = [];
      player.setDir = direction => { player.directions.push(direction); return setDir(direction); };
      players.push({ kind: 'live', player });
      return player;
    },
    createReplay(...args) { const player = render.createReplay(...args); players.push({ kind: 'replay', player }); return player; } };
  const source = fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8');
  vm.runInContext(source.replace('bindReplayControls();', 'globalThis.openPublicReplay = openReplay;\nbindReplayControls();'), sandbox);
  plugin.showTab('wzplay');
  return { ...h, node, players, record,
    navigate(tab) { plugin.showTab(tab); },
    hidden(value) { sandbox.document.hidden = value; h.hidden(value); },
    async start() { await node('wzStartBtn').click(); return players.at(-1)?.player; },
    async watch() { await node('wzWatchBtn').click(); return players.at(-1)?.player; },
    openPublicReplay(id) { return sandbox.openPublicReplay(id); },
    setApi(callback) { sandbox.apiFetch = callback; },
    key(type, key) { handlers.get(type)?.({ key, target: { tagName: 'CANVAS' }, preventDefault() {} }); },
    close() { players.forEach(({ player }) => player.destroy()); },
  };
}

test('真实页面离开试玩暂停规则并清空按键，返回后可继续且后台暂停仍有效', async () => {
  const h = appHarness();
  try {
    const player = await h.start(); await player.ready; await h.run(400);
    h.key('keydown', 'ArrowRight');
    h.navigate('wzleaderboard');
    const before = h.node('wzPlayStatus').textContent;
    assert.equal(player.playing(), false);
    assert.equal(player.directions.at(-1), null);
    const inputs = player.directions.length;
    h.key('keydown', 'ArrowLeft');
    assert.equal(player.directions.length, inputs);
    await h.run(1000);
    assert.equal(h.node('wzPlayStatus').textContent, before);
    h.navigate('wzplay');
    await h.node('wzPlayResume').click();
    assert.equal(player.playing(), true);
    h.hidden(true); assert.equal(player.playing(), false);
    h.hidden(false); assert.equal(player.playing(), false);
  } finally { h.close(); }
});

test('真实页面打开回放释放试玩，离开回放释放图集，反复打开不累积驻留资源', async () => {
  const h = appHarness({ signedIn: true });
  try {
    for (let index = 0; index < 3; index++) {
      h.navigate('wzplay');
      const live = await h.start(); await live.ready;
      const oldSelection = h.selections.at(-1);
      const replay = await h.watch(); await replay.ready;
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
    await h.flushImages(); await live.ready;
    assert.equal(live.playing(), false);
    h.navigate('wzplay');
    const replay = await h.watch(); h.navigate('wzleaderboard');
    await h.flushImages(); await replay.ready;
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
    h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/players/1/spells')({ ok: true, spells: h.record.spells.a.map(id => ({ id })) });
    await new Promise(resolve => setImmediate(resolve));
    pending.get('/api/games/wizard/players/1/appearance')({ ok: true, kind: 'preset', preset: 1 });
    await start;
    assert.equal(h.players.length, 0);
    h.navigate('wzplay');
    const watch = h.watch(); h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/play')({ ok: true, replay: h.record, training: { name: '乙巫师' } });
    await watch; assert.equal(h.players.length, 0);
    const replay = h.openPublicReplay('old'); h.navigate('wzleaderboard');
    pending.get('/api/games/wizard/match/old')({ ok: true, replayAvailable: true, replay: h.record });
    await replay; assert.equal(h.players.length, 0);
  } finally { h.close(); }
});

test('真实页面与播放器共用手绘选择并在回放切换时释放旧图集及保持精确位置', async () => {
  const h = appHarness({ signedIn: true });
  try {
    // Reuse readable fixture pages to test the production asset path before new artwork is generated.
    const painted = manifest => ({ ...manifest, assetRevision: 'test-handpainted-ui', pixelsPerUnit: 2, sampling: 'smooth', artStyle: 'handpainted' });
    h.sandbox.WizardHandPainted = { presets: { 1: painted(h.sandbox.WizardMotion.presets[1]) },
      spells: Object.fromEntries(['fireball', 'shield', 'blast'].map(id => [id, painted(h.sandbox.WizardSpellEffects.spells[id])])) };
    h.node('wzPlayArtStyle').value = 'handpainted';
    const live = await h.start(); await live.ready;
    assert.equal(h.selections.at(-1).artStyle, 'handpainted');
    assert.equal(h.selections.at(-1).actors.a.manifest, h.sandbox.WizardHandPainted.presets[1]);
    assert.match(h.node('wzPlayArtStatus').textContent, /当前手绘样例.*4组手绘/);
    h.record.appearances.a.preset = 1;
    h.node('wzRpArtStyle').value = 'pixel';
    const first = await h.watch(); await first.ready;
    first.setSpeed(0.25); first.setQuality('low'); first.seekTime(1234.5); first.pause();
    const oldSelection = h.selections.at(-1);
    h.node('wzRpArtStyle').value = 'handpainted'; h.node('wzRpArtStyle').change();
    const second = h.players.at(-1).player; await second.ready; await Promise.resolve();
    assert.equal(first.status(), 'destroyed'); assert.equal(oldSelection.images.size, 0);
    assert.equal(second.time(), 1234.5); assert.equal(second.playing(), false);
    assert.equal(second.speed(), 0.25); assert.equal(second.quality(), 'low');
    assert.equal(h.selections.at(-1).artStyle, 'handpainted');
    assert.match(h.node('wzRpArtStatus').textContent, /手绘样例.*4组手绘/);
    assert.equal(h.node('wzReplayCanvas').classList.contains('wz-handpainted'), true);
    h.navigate('wzleaderboard');
    assert.ok(h.selections.every(selection => selection.images.size === 0));
  } finally { h.close(); }
});

for (const phase of ['terminal tail', 'smart hold', 'speed history tail']) {
  test(`真实页面切换美术保留完整播放计划与${phase}`, async () => {
    const record = makeShowcaseScenario('fireball').replay;
    const h = appHarness({ signedIn: true, record });
    try {
      h.node('wzRpArtStyle').value = 'pixel';
      const first = await h.watch();
      await first.ready;
      if (phase === 'smart hold') {
        const chant = first.marks().find(mark => mark.kind === 'chant');
        assert.ok(chant);
        first.seekMedia(chant.mediaMs + 30);
        assert.equal(first.time(), chant.sceneMs);
      } else {
        if (phase === 'speed history tail') {
          first.seekTime(5000);
          first.setSpeed(0.25);
        } else first.setSpeed(1);
        first.seekMedia(first.endMediaMs() - 350);
        assert.equal(first.time(), first.endTick() * 100);
      }
      first.pause();
      const sceneMs = first.time();
      const mediaMs = first.mediaTime();
      const duration = first.endMediaMs();
      const speed = first.speed();
      h.node('wzRpArtStyle').value = 'handpainted';
      h.node('wzRpArtStyle').change();
      // A second change before ready must retain the original pending cursor.
      h.node('wzRpArtStyle').value = 'pixel';
      h.node('wzRpArtStyle').change();
      const restored = h.players.at(-1).player;
      await restored.ready;
      await Promise.resolve();
      assert.equal(restored.mediaTime(), mediaMs);
      assert.equal(restored.time(), sceneMs);
      assert.equal(restored.endMediaMs(), duration);
      assert.equal(restored.speed(), speed);
      assert.equal(restored.playing(), false);
      assert.equal(first.status(), 'destroyed');
    } finally { h.close(); }
  });
}

test('真实页面结束后切换美术保留结果与回放校验', async () => {
  const h = appHarness({ signedIn: true, record: makeShowcaseScenario('fireball').replay });
  try {
    const first = await h.watch();
    await first.ready;
    first.seekMedia(first.endMediaMs() - 10);
    first.play();
    await h.run(100);
    assert.equal(first.status(), 'ended');
    const result = h.node('wzRpResult').innerHTML;
    assert.match(result, /回放校验/);
    h.node('wzRpArtStyle').value = 'handpainted';
    h.node('wzRpArtStyle').change();
    const restored = h.players.at(-1).player;
    await restored.ready;
    await Promise.resolve();
    assert.equal(restored.status(), 'ended');
    assert.equal(h.node('wzRpResult').innerHTML, result);
  } finally { h.close(); }
});
