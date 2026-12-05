'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Director = require('../games/wizard/public/director');

function practicePayload(guardian) {
  return { ok: true, sessionId: 'test-session', revision: 0, maxTicks: 900, myName: '甲巫师',
    training: { id: 'apprentice', name: '见习巫师' },
    appearances: { a: { kind: 'preset', preset: 1, guardian }, b: { kind: 'preset', preset: 2 } },
    spells: { a: ['stun', 'shield', 'blast'], b: ['fireball', 'shield', 'blast'] } };
}

// Execute the whole page plugin. The player boundary is controlled here while
// wizard-animation-player.test.js exercises its real browser implementation.
function pageHarness({ streamed = true, audio } = {}) {
  const nodes = new Map();
  const replays = [];
  const lives = [];
  const pageEvents = new Map();
  const documentEvents = new Map();
  const pools = [];
  const transports = [];
  function node(id) {
    if (!nodes.has(id)) {
      const element = {
        id, value: 'apprentice', max: '900', dataset: {}, style: {}, hidden: true,
        disabled: false, textContent: '', children: [], buttons: [],
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        classList: { add() {}, remove() {}, toggle() {}, contains() { return id === 'wztab-' + activeTab; } },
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
  let activeTab = 'wzplay';
  function makePlayer(hooks, collection) {
    let resolveReady;
    const player = {
      hooks, playingValue: false, end: 10, actions: [],
      ready: new Promise(resolve => { resolveReady = resolve; }),
      finishWithoutReady() { resolveReady(this); },
      finishReady() { this.readyValue = true; hooks.onReady?.(this); resolveReady(this); },
      play() { this.playingValue = true; this.actions.push('play'); },
      pause() { this.playingValue = false; },
      toggle() { this.playing() ? this.pause() : this.play(); },
      playing() { return this.playingValue; },
      status() { return this.readyValue ? this.playingValue ? 'playing' : 'paused' : 'loading'; },
      destroy(options) { this.destroyed = true; this.destroyOptions = options; }, setNames() {},
      setDir(value) { this.actions.push(['dir', value && Array.from(value)]); },
      cast(id) { this.actions.push(['cast', id]); },
      quality() { return this.qualityValue || 'high'; },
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
    document: { hidden: false, addEventListener(type, callback) { documentEvents.set(type, callback); }, getElementById: node,
      querySelectorAll(selector) {
        if (selector === '[data-wz-audio]') return [node('liveSound'), node('replaySound')];
        if (selector === '[data-wz-music]') return [node('liveMusic'), node('replayMusic')];
        if (selector === '[data-wz-speed]') return ['smart', '1', '2'].map(speed => {
          const button = node('wzSpeed-' + speed);
          button.dataset.wzSpeed = speed;
          return button;
        });
        return [];
      },
      querySelector() { return null; } },
    makeTabs() { return { show(name) { activeTab = name; } }; },
    overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {}, avatarHtml: () => '',
    Platform: { registerGame() {} }, WizardDirector: Director,
    WizardRender: {
      SPELL_NAME: { fireball: '炎弹咒', stun: '昏雷咒', shield: '护壁咒', blast: '爆燃咒' },
      createReplay(_canvas, _payload, hooks) { return makePlayer(hooks, replays); },
      createLive(_canvas, options, hooks) { const player = makePlayer(hooks, lives); player.options = options; return player; },
    },
    apiFetch: async (_method, url) => {
      if (url.endsWith('/opponents')) return { ok: true, training: [] };
      if (url.endsWith('/practice/start')) return practicePayload();
      if (url.endsWith('/play')) return { ok: true, replay: {}, training: { name: '乙巫师' }, result: 'win', reason: 'ko' };
      if (url.endsWith('/spells')) return { ok: true, spells: ['stun', 'shield', 'blast'].map(id => ({ id })) };
      if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
      return { ok: false };
    },
  });
  if (audio) context.WizardAudio = { create: () => audio };
  if (streamed) Object.assign(context, {
    WizardResourceIndex: { schemaVersion: 2, handpaintedOnly: true },
    WizardStageIndex: {}, WizardStreamedAssets: {},
    WizardAssets: { prepare() {} }, WizardPresentation: { createTrack() {} },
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
    key(type, key, options = {}) {
      documentEvents.get(type)?.({ key, target: { tagName: 'CANVAS' }, preventDefault() {}, ...options });
    },
    pageHide(persisted = false) { pageEvents.get('pagehide')?.({ persisted }); },
    setVisibility(hidden) { context.document.hidden = hidden; documentEvents.get('visibilitychange')?.(); },
  };
}

test('试玩点击立即显示进度，只有明确就绪才开始且加载时按键不会带入', async () => {
  const h = pageHarness();
  const starting = h.openLive();
  assert.equal(h.node('wzPlayPrepare').hidden, false);
  const player = await starting;
  assert.equal(player.hooks.battlePreparation, true);
  assert.equal(player.playing(), false);
  h.key('keydown', 'ArrowRight');
  h.key('keydown', 'q');
  player.hooks.onPrepareProgress({ phase: 'download', completed: 2, total: 2 });
  assert.match(h.node('wzPlayPrepareCount').textContent, /2.*2/);
  assert.ok(Number(h.node('wzPlayPrepareProgress').value) < 100);
  player.finishWithoutReady();
  await Promise.resolve();
  assert.equal(player.playing(), false);
  player.finishReady();
  assert.equal(h.node('wzPlayPrepareText').textContent, '这局已准备好');
  assert.equal(h.node('wzPlayPrepareProgress').value, 100);
  assert.equal(player.playing(), true);
  h.key('keydown', 'ArrowRight', { repeat: true });
  h.key('keydown', 'q', { repeat: true });
  assert.deepEqual(player.actions, ['play']);
  h.key('keyup', 'ArrowRight');
  h.key('keyup', 'q');
  h.key('keydown', 'ArrowRight');
  h.key('keydown', 'q');
  assert.deepEqual(player.actions.slice(-2), [['dir', [1, 0]], ['cast', 'stun']]);
});

test('试玩只用方向键移动和 Q、W、E 施法，舞台按钮保留键盘操作', async () => {
  const h = pageHarness();
  const player = await h.openLive();
  player.finishReady();
  for (const key of ['a', 's', 'd', '1', '2', '3']) h.key('keydown', key);
  h.key('keydown', 'q', { ctrlKey: true });
  h.key('keydown', 'w', { altKey: true });
  h.key('keydown', 'e', { metaKey: true });
  h.key('keydown', 'ArrowRight', { target: { tagName: 'SELECT' } });
  h.key('keydown', 'q', { target: { tagName: 'INPUT' } });
  h.key('keydown', 'w', { target: { tagName: 'BUTTON' } });
  h.key('keydown', 'q', { target: { tagName: 'DIV', isContentEditable: true } });
  assert.deepEqual(player.actions, ['play']);

  const stageAction = { tagName: 'BUTTON', closest: selector => selector === '.wz-practice-controls' ? h.node('wzPlayerControls') : null };
  h.key('keydown', 'ArrowUp', { target: stageAction });
  h.key('keyup', 'ArrowUp');
  h.key('keydown', 'Q', { target: stageAction, shiftKey: true });
  h.key('keydown', 'w');
  h.key('keydown', 'E');
  h.key('keydown', 'e', { repeat: true });
  assert.deepEqual(player.actions.slice(1), [
    ['dir', [0, 1]], ['dir', null], ['cast', 'stun'], ['cast', 'shield'], ['cast', 'blast'], ['cast', 'blast'],
  ]);
});

test('试玩同一排咒语卡显示准备前咒语、施法和冷却状态并可点击', async () => {
  const h = pageHarness();
  const bar = h.node('wzSpellBar');
  const cards = () => [...bar.innerHTML.matchAll(/<kbd>([^<]+)<\/kbd><span>([^<]+)<\/span>(?:<small>([^<]+)<\/small>)?/g)]
    .map(([, key, name, status]) => [key, name, status]);
  assert.deepEqual(cards(), [['Q', '炎弹咒', undefined], ['W', '护壁咒', undefined], ['E', '爆燃咒', undefined]]);
  const player = await h.openLive();
  assert.deepEqual(cards(), [['Q', '昏雷咒', undefined], ['W', '护壁咒', undefined], ['E', '爆燃咒', undefined]]);
  assert.equal(player.options.myName, '甲巫师');
  assert.equal(player.options.botName, '见习巫师');
  const clickSpell = id => bar.click({ target: { closest: () => ({ dataset: { wzSpell: id } }) } });
  clickSpell('stun');
  assert.deepEqual(player.actions, []);

  player.finishReady();
  const spells = [
    { id: 'stun', level: 1, name: '昏雷咒', cooldown: 2 },
    { id: 'shield', level: 2, name: '护壁咒', cooldown: 1.2 },
    { id: 'blast', level: 3, name: '爆燃咒', cooldown: 0 },
  ];
  player.hooks.onTick({ view: { game: { time: 0.4 }, me: { spells, casting: { spell: 'stun' } } } });
  assert.deepEqual(cards(), [['Q', '昏雷咒', '施法中'], ['W', '护壁咒', '冷却 1.2s'], ['E', '爆燃咒', '就绪']]);
  clickSpell('blast');
  assert.deepEqual(player.actions, ['play', ['cast', 'blast']]);

  player.pause();
  clickSpell('blast');
  h.key('keydown', 'q');
  assert.deepEqual(player.actions, ['play', ['cast', 'blast']]);
  h.showTab('wzleaderboard');
  h.showTab('wzplay');
  assert.deepEqual(cards(), [['Q', '昏雷咒', undefined], ['W', '护壁咒', undefined], ['E', '爆燃咒', undefined]]);
});

test('回放速度切换及新回放重置同步更新按钮的选中状态', async () => {
  const h = pageHarness();
  const player = await h.openReplay();
  const pressed = () => ['smart', '1', '2'].map(speed => h.node('wzSpeed-' + speed)['aria-pressed']);
  assert.deepEqual(pressed(), ['true', 'false', 'false']);
  h.node('wzSpeed-2').click();
  assert.equal(player.speed(), 'smart');
  player.finishReady();
  h.node('wzSpeed-2').click();
  assert.equal(player.speed(), 2);
  assert.deepEqual(pressed(), ['false', 'false', 'true']);
  await h.openReplay();
  assert.deepEqual(pressed(), ['true', 'false', 'false']);
});

test('回放在接口返回前有中央进度，素材失败重试不重复执行观战脚本', async () => {
  const h = pageHarness();
  let posts = 0, result;
  h.setApi((method, url) => {
    assert.equal(method, 'POST');
    assert.ok(url.endsWith('/play'));
    posts++;
    return new Promise(resolve => { result = resolve; });
  });
  const loading = h.openReplay();
  assert.equal(h.node('wzRpPrepare').hidden, false);
  assert.equal(h.node('wzRpPrepareText').textContent, '正在读取对局…');
  assert.equal(h.node('wzRpPlay').disabled, true);
  result({ ok: true, replay: {}, training: { name: '乙巫师' } });
  const first = await loading;
  assert.equal(first.playing(), false);
  first.hooks.onError();
  assert.equal(h.node('wzRpRetry').hidden, false);
  first.hooks.onPrepareProgress({ phase: 'download', completed: 1, total: 2 });
  assert.equal(h.node('wzRpRetry').hidden, false, '并行下载的迟到进度不能盖住可重试错误');
  h.node('wzRpRetry').onclick();
  const second = h.replays.at(-1);
  assert.notEqual(first, second);
  assert.equal(posts, 1);
  second.finishReady();
  assert.equal(h.node('wzRpPrepareText').textContent, '这局已准备好');
  assert.equal(h.node('wzRpPlay').disabled, false);
  assert.equal(second.playing(), true);
});

test('正式页面在开始三种对局的点击里开启声音，并共用一个音效开关', async () => {
  let enabled = true;
  let unlocks = 0;
  let musicEnabled = true;
  let musicStarts = 0;
  const audio = { supported: () => true, enabled: () => enabled,
    setEnabled: value => { enabled = value; }, unlock: () => { unlocks++; }, playEvents() {}, stop() {},
    musicEnabled: () => musicEnabled, setMusicEnabled: value => { musicEnabled = value; },
    startMusic: () => { musicStarts++; }, stopMusic() {} };
  const h = pageHarness({ audio });
  const liveSound = h.node('liveSound');
  const replaySound = h.node('replaySound');
  const liveMusic = h.node('liveMusic');
  const replayMusic = h.node('replayMusic');
  assert.equal(liveSound.hidden, false);
  assert.equal(liveSound['aria-pressed'], 'true');
  assert.equal(replaySound['aria-pressed'], 'true');
  assert.equal(liveMusic.hidden, false);
  assert.equal(liveMusic['aria-pressed'], 'true');
  assert.equal(replayMusic['aria-pressed'], 'true');

  h.setApi(async (_method, url) => {
    if (url.endsWith('/opponents')) return { ok: true, training: [] };
    if (url.endsWith('/practice/start')) return practicePayload();
    if (url.endsWith('/play')) return { ok: true, replay: {}, training: { name: '乙巫师' }, result: 'win', reason: 'ko' };
    if (url.endsWith('/spells')) return { ok: true, spells: ['stun', 'shield', 'blast'].map(id => ({ id })) };
    if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1 };
    if (url.endsWith('/presentation')) return { ok: true, replayAvailable: true, replay: { appearances: {} },
      challengerName: '甲巫师', challengedName: '乙巫师' };
    return { ok: false };
  });

  const openLive = h.openLive();
  assert.equal(unlocks, 1, '必须在加载本人咒语前获得浏览器播放权限');
  const live = await openLive;
  assert.equal(typeof live.hooks.onPlaybackEvents, 'function');
  assert.equal(musicStarts, 0);
  live.finishReady();
  assert.equal(musicStarts, 1);
  const watch = h.openReplay();
  assert.equal(unlocks, 2, '必须在请求训练观战结果前获得浏览器播放权限');
  const watched = await watch;
  assert.equal(typeof watched.hooks.onPlaybackStop, 'function');
  assert.equal(musicStarts, 1);
  watched.finishReady();
  assert.equal(musicStarts, 2);
  const openPublic = h.openPublicReplay('public-match');
  assert.equal(unlocks, 3, '必须在请求公开回放前获得浏览器播放权限');
  await openPublic;
  assert.equal(musicStarts, 2);
  h.replays.at(-1).finishReady();
  assert.equal(musicStarts, 3);

  replaySound.click();
  assert.equal(enabled, false);
  assert.equal(musicEnabled, true, '关闭战斗音效不能关闭 BGM');
  assert.equal(liveSound['aria-pressed'], 'false');
  assert.equal(replaySound['aria-pressed'], 'false');
  liveSound.click();
  assert.equal(unlocks, 4);
  assert.equal(replaySound['aria-pressed'], 'true');

  replayMusic.click();
  assert.equal(musicEnabled, false);
  assert.equal(enabled, true, '关闭 BGM 不能关闭战斗音效');
  assert.equal(liveMusic['aria-pressed'], 'false');
  assert.equal(replayMusic['aria-pressed'], 'false');
  liveMusic.click();
  assert.equal(musicStarts, 4);
  assert.equal(replayMusic['aria-pressed'], 'true');
});

test('切离试玩或回放以及页面隐藏会停止 BGM，返回后才由主动入口重新开始', async () => {
  let stops = 0;
  let starts = 0;
  const audio = {
    supported: () => true, enabled: () => true, setEnabled() {}, unlock() {}, stop() {},
    musicEnabled: () => true, setMusicEnabled() {},
    startMusic() { starts++; }, stopMusic() { stops++; },
  };
  const h = pageHarness({ audio });
  (await h.openLive()).finishReady();
  assert.equal(starts, 1);
  h.showTab('wzleaderboard');
  assert.ok(stops >= 1);
  h.setVisibility(false);
  assert.ok(stops >= 2);
});

test('正式试玩和回放把双方守护兽身份交给音效层', async () => {
  const calls = [];
  const audio = {
    supported: () => true, enabled: () => true, setEnabled() {}, unlock() {}, stop() {},
    musicEnabled: () => true, setMusicEnabled() {}, startMusic() {}, stopMusic() {},
    playEvents(events, context) { calls.push({ events, context }); },
  };
  const h = pageHarness({ audio });
  h.setApi(async (_method, url) => {
    if (url.endsWith('/opponents')) return { ok: true, training: [] };
    if (url.endsWith('/practice/start')) return practicePayload('fox');
    if (url.endsWith('/play')) return { ok: true, replay: {}, training: { name: '乙巫师' }, result: 'win', reason: 'ko' };
    if (url.endsWith('/spells')) return { ok: true, spells: ['stun', 'shield', 'blast'].map(id => ({ id })), guardian: 'fox' };
    if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 1, guardian: 'fox' };
    if (url.endsWith('/presentation')) return { ok: true, replayAvailable: true, replay: {
      appearances: { a: { kind: 'preset', preset: 1, guardian: 'owl' },
        b: { kind: 'preset', preset: 2, guardian: 'hare' } },
    }, challengerName: '甲巫师', challengedName: '乙巫师' };
    return { ok: false };
  });

  const live = await h.openLive();
  live.hooks.onPlaybackEvents([{ type: 'release', actorSeat: 'a', spell: 'guardian' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].context)), { guardians: { a: 'fox', b: 'deer' } });

  await h.openPublicReplay('guardian-match');
  const replay = h.replays.at(-1);
  replay.hooks.onPlaybackEvents([{ type: 'charge', actorSeat: 'b', spell: 'guardian' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].context)), { guardians: { a: 'owl', b: 'hare' } });
});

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

test('试玩与回放的窄屏状态栏显示取样画面的双方生命值和专注值，并随开局重置', async () => {
  const h = pageHarness();
  for (const [open, canvas, left, right] of [
    [h.openLive, 'wzPlayCanvas', ['wzHpMe', 'wzFocusMe'], ['wzHpOpp', 'wzFocusOpp']],
    [h.openReplay, 'wzReplayCanvas', ['wzRpHpLeft', 'wzRpFocusLeft'], ['wzRpHpRight', 'wzRpFocusRight']],
  ]) {
    let wideCanvas = true;
    h.node(canvas).parentElement = { classList: { contains: name => wideCanvas && name === 'wz-hud-in-canvas' } };
    const player = await open();
    const readSide = ([hp, focus]) => [
      h.node(hp).style.width, h.node(hp + 'Text').textContent,
      h.node(focus).textContent, h.node(focus + 'Text').textContent,
    ];
    const opening = ['100%', '100/100', '◆◆◆◆◆◇◇◇◇◇', '5/10'];
    assert.deepEqual(readSide(left), opening);
    assert.deepEqual(readSide(right), opening);

    const view = {
      me: { hp: 53, visualHp: 70.6, focus: 7 }, opponent: { hp: -2, focus: 0 },
    };
    player.hooks.onFrame({ status: 'playing', view });
    assert.deepEqual(readSide(left), opening, '画内状态栏启用时不更新隐藏数值');
    wideCanvas = false;
    player.hooks.onFrame({ status: 'paused', view });
    assert.deepEqual(readSide(left), ['71%', '71/100', '◆◆◆◆◆◆◆◇◇◇', '7/10']);
    assert.deepEqual(readSide(right), ['0%', '0/100', '◇◇◇◇◇◇◇◇◇◇', '0/10']);

    await open();
    assert.deepEqual(readSide(left), opening);
    assert.deepEqual(readSide(right), opening);
  }
});

test('普通试玩、训练观战和公开回放直接以高清手绘打开', async () => {
  const h = pageHarness();
  const live = await h.openLive();
  const training = await h.openReplay();
  h.setApi(async () => ({ ok: true, replayAvailable: true, replay: {}, challengerName: '甲', challengedName: '乙' }));
  await h.openPublicReplay('public-match');
  const publicReplay = h.replays.at(-1);
  assert.notEqual(publicReplay, training);
  for (const player of [live, training, publicReplay]) {
    assert.equal(player.hooks.artStyle, 'handpainted');
    assert.equal(player.hooks.initialQuality, 'high');
  }
  const markup = fs.readFileSync(path.join(__dirname, '../games/wizard/public/panel.html'), 'utf8');
  assert.doesNotMatch(markup, /wzPlayArtStyle|wzRpArtStyle|wzPlayLow|wzRpLow|wzAppearanceFile/);
});

test('手绘资源脚本缺失时普通入口不创建旧版播放器', async () => {
  const h = pageHarness({ streamed: false });
  await h.openLive();
  assert.match(h.node('wzPlayStatus').textContent, /刷新页面后重试/);
  await h.openReplay();
  assert.equal(h.lives.length, 0);
  assert.equal(h.replays.length, 0);
  assert.match(h.node('wzRpResult').textContent, /刷新页面后重试/);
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
  p.finishReady();
  assert.equal(typeof p.hooks.onFrame, 'function');
  p.hooks.onFrame({ captions: [{ text: '炎弹造成伤害', slot: 'left' }], status: 'playing', playing: true });
  assert.match(h.node('wzRpCaption').textContent, /炎弹造成伤害/);
  p.hooks.onFrame({ captions: [], status: 'paused', playing: false, pauseReason: 'stall' });
  assert.equal(h.node('wzRpCaption').textContent, '');
  assert.equal(h.node('wzRpPlay').textContent, '▶ 播放');
  assert.match(h.node('wzRpResult').textContent, /暂停/);
  p.hooks.onFrame({ captions: [], status: 'playing', playing: true });
  assert.doesNotMatch(h.node('wzRpResult').textContent, /暂停/);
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
  pending.get('/api/games/wizard/matches/second/presentation')({ ok: true, replayAvailable: true, replay: {}, challengerName: '新甲', challengedName: '新乙' });
  await second;
  pending.get('/api/games/wizard/matches/first/presentation')({ ok: true, replayAvailable: true, replay: {}, challengerName: '旧甲', challengedName: '旧乙' });
  await first;
  assert.equal(h.node('wzRpMeName').textContent, '新甲');
  assert.equal(h.replays.length, 1);
});

test('试玩自动暂停后显示可操作的继续入口', async () => {
  const h = pageHarness();
  const p = await h.openLive();
  p.finishReady();
  assert.equal(typeof p.hooks.onFrame, 'function');
  p.hooks.onFrame({ captions: [], status: 'paused', playing: false, pauseReason: 'hidden' });
  assert.equal(h.node('wzPlayResume').hidden, false);
  assert.match(h.node('wzPlayStatus').textContent, /暂停/);
  await h.node('wzPlayResume').click();
  assert.equal(p.actions.at(-1), 'play');
  assert.equal(h.node('wzPlayResume').hidden, true);
});

test('回放出错可以重试同场，过期回调失效并释放共享画面', async () => {
  const h = pageHarness();
  const first = await h.openReplay();
  first.hooks.onError();
  assert.match(h.node('wzRpResult').textContent, /画面准备失败/);
  assert.equal(h.node('wzRpRetry').hidden, false);
  const oldRetry = h.node('wzRpRetry').onclick;
  oldRetry();
  const second = h.replays.at(-1);
  assert.notEqual(first, second);
  assert.equal(first.destroyed, true);
  assert.equal(h.node('wzRpRetry').hidden, true);
  assert.equal(second.hooks.assetOptions.pool, first.hooks.assetOptions.pool);
  first.hooks.onError();
  oldRetry();
  assert.equal(h.replays.length, 2);
  assert.equal(h.node('wzRpRetry').hidden, true);
  second.hooks.onTick({ tick: 4, events: [{ type: 'hit', side: 'left', spell: 'stun', damage: 10, tick: 3 }] });
  assert.equal(h.node('wzRpLog').children.length, 1);
  second.hooks.onTick({ tick: 5, seeking: true, events: [] });
  assert.equal(h.node('wzRpLog').children.length, 0);
  h.showTab('wzguide');
  assert.equal(second.destroyed, true);
  assert.ok(h.pools[0].trims > 0);
});

test('试玩资源错误显示可重试提示，重新开始后旧报错不干扰', async () => {
  const h = pageHarness();
  const old = await h.openLive();
  old.hooks.onError();
  assert.match(h.node('wzPlayStatus').textContent, /画面准备失败/);
  assert.equal(h.node('wzPlayRetry').hidden, false);
  await h.node('wzPlayRetry').onclick();
  assert.equal(old.destroyed, true);
  const { remote: oldSession, ...oldOptions } = old.options;
  const { remote: newSession, ...newOptions } = h.lives[1].options;
  assert.notEqual(newSession, oldSession);
  assert.deepEqual(newOptions, oldOptions);
  old.hooks.onError();
  assert.match(h.node('wzPlayStatus').textContent, /正在准备/);
});

test('按需试玩离开即释放，过期回调失效，页面关闭释放共享所有权', async () => {
  const h = pageHarness({ streamed: true });
  const player = await h.openLive();
  player.hooks.onResourceState({ pending: true });
  assert.match(h.node('wzPlayStatus').textContent, /正在准备/);
  player.hooks.onResourceState({ pending: false, selection: { handpainted: { loaded: [], fallback: ['wizard:1'] } } });
  player.finishReady();
  player.hooks.onTick({ view: { game: { time: 0.1 }, me: { spells: [] } }, events: [] });
  assert.match(h.node('wzPlayStatus').textContent, /对局中/);
  h.showTab('wzguide');
  assert.equal(player.destroyed, true);
  const status = h.node('wzPlayStatus').textContent;
  player.hooks.onError();
  assert.equal(h.node('wzPlayStatus').textContent, status);
  h.pageHide();
  assert.equal(h.pools[0].destroyed, true);
  assert.equal(h.transports[0].destroyed, true);
});
