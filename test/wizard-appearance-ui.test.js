'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const Presets = require('../games/wizard/public/appearance-presets');

test('创建巫师打开昵称和外观弹窗，试玩使用各自的三咒和本人外观', async () => {
  const nodes = new Map(), calls = [], documentEvents = new Map(), directions = [], casts = [];
  const personalSpells = [
    { id: 'stun', level: 1, name: '昏雷咒' }, { id: 'petrify', level: 2, name: '石缚咒' }, { id: 'shatter', level: 3, name: '碎裂咒' },
  ];
  let player = null, liveConfig = null, tabs = null, leaderboard = null, focused = null;
  let openLeaderboardDetail;
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, { id, value: 'steady', dataset: {}, style: {}, disabled: false, innerHTML: '', textContent: '',
      showModal() { this.open = true; }, close() { this.open = false; },
      buttons: [],
      tagName: id === 'wzPlayCanvas' ? 'CANVAS' : 'BUTTON', tabIndex: -1, focus() { if (this.tabIndex >= 0 || this.tagName === 'BUTTON') focused = this; },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return id === 'wzAppearanceModal' || id === 'wztab-wzplay'; } },
      addEventListener(event, fn) { this[event] = fn; }, querySelectorAll() { return this.buttons; }, querySelector() { return null; },
      get innerHTML() { return this.html || ''; },
      set innerHTML(value) {
        this.html = value;
        this.buttons = [...value.matchAll(/data-wz-preset="([0-9]+)"/g)].map(([, preset]) => ({ dataset: { wzPreset: preset },
          addEventListener(type, fn) { this[type] = fn; }, setAttribute(key, value) { this[key] = value; } }));
      } });
    return nodes.get(id);
  }
  const context = vm.createContext({
    console, setTimeout, clearTimeout, Uint8ClampedArray, location: {},
    $: node, esc: (s) => String(s), toast() {}, myPlayer: () => player,
    document: { addEventListener(type, fn) { documentEvents.set(type, fn); }, getElementById: node, querySelectorAll() { return []; }, querySelector() { return null; } },
    makeTabs(options) { tabs = options; return { show() {} }; }, refreshMe: async () => {}, overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {},
    renderLeaderboardRows(_node, rows, { onDetail }) { leaderboard = rows; openLeaderboardDetail = onDetail; },
    avatarHtml: () => '<img>', loadingHtml: () => '正在读取…',
    WizardAppearancePresets: Presets,
    WizardResourceIndex: { handpaintedOnly: true }, WizardStageIndex: {}, WizardStreamedAssets: {},
    WizardAssets: { prepare() {} }, WizardPresentation: { createTrack() {} }, WizardDirector: { createPlayback() {} },
    WizardBoundedTransport: { createTransport() { return {}; } },
    WizardFrameResidency: { createPool() { return { trim() {} }; } },
    WizardRender: { SPELL_NAME: Object.fromEntries(personalSpells.map(sp => [sp.id, sp.name])), createLive(_canvas, options, hooks) {
      liveConfig = options;
      const live = { play() {}, playing() { return true; }, destroy() {}, setDir(dir) { directions.push(dir); }, cast(id) { casts.push(id); } };
      Promise.resolve().then(() => hooks.onReady(live));
      return live;
    } },
    Platform: { registerGame() {} },
    apiFetch: async (method, url, body) => {
      calls.push({ method, url, body });
      if (url.includes('/name-check')) return { ok: true, available: true };
      if (url.endsWith('/create')) return { ok: false, error: '测试中的服务器拒绝创建' };
      if (url.endsWith('/opponents')) return { ok: true, training: [] };
      if (url.endsWith('/practice/start')) return { ok: true, sessionId: 'test-session', revision: 0, maxTicks: 900,
        training: { id: 'steady', name: '练习对手' }, myName: player?.name || '演示巫师',
        appearances: { a: { kind: 'preset', preset: player ? 9 : 1, guardian: player ? 'fox' : null }, b: { kind: 'preset', preset: 2 } },
        spells: { a: player ? personalSpells.map(sp => sp.id) : ['fireball', 'shield', 'blast'], b: ['fireball', 'shield', 'blast'] } };
      if (url.endsWith('/leaderboard')) return { ok: true, leaderboard: [{ wizardId: 7, avatar: 'old-avatar' }] };
      if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 9 };
      if (url.endsWith('/8/spells')) return { ok: true, spells: [{ id: 'guardian', level: 3, name: '守护兽召唤' }], guardian: 'owl', guardianName: '猫头鹰' };
      if (url.endsWith('/spells')) return { ok: true, spells: personalSpells, guardian: 'fox', guardianName: '狐' };
      if (url.endsWith('/8/public')) return { ok: true, wizard: { name: '公开巫师' } };
      if (url.endsWith('/matches/public')) return { ok: true, battles: [] };
      return { ok: false };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8'), context);
  await node('wzCreateBtn').click();
  assert.equal(node('wzAppearanceModal').open, true);
  const list = node('wzAppearancePresets');
  assert.equal(list.buttons.length, 12);
  assert.match(list.innerHTML, /wizard-handpainted-12\.png/);
  assert.match(list.innerHTML, /南瓜灯小鬼/);
  assert.equal(node('wzAppearanceConfirm').disabled, true);
  const name = node('wzAppearanceName');
  name.value = ' 巫师甲 ';
  name.oninput();
  assert.equal(node('wzAppearanceConfirm').disabled, true);
  const chosen = list.buttons[11];
  chosen.click();
  assert.equal(chosen['aria-pressed'], 'true');
  assert.equal(list.buttons[0]['aria-pressed'], 'false');
  assert.equal(node('wzAppearanceConfirm').disabled, false);
  await node('wzAppearanceForm').onsubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.url.endsWith('/create')).body)), {
    name: '巫师甲', appearance: { kind: 'preset', preset: 12 },
  });
  assert.equal(node('wzAppearanceModal').open, true);
  assert.match(node('wzAppearanceError').textContent, /拒绝创建/);
  assert.equal(node('wzAppearanceConfirm').disabled, false);
  node('wzAppearanceCancel').onclick();
  assert.equal(node('wzAppearanceModal').open, false);
  await node('wzStartBtn').click();
  assert.deepEqual(Array.from(liveConfig.mySpells), ['fireball', 'shield', 'blast']);
  player = { id: 7, name: '巫师甲', currentVersion: 1, avatar: 'fresh-avatar' };
  node('wzStartBtn').focus();
  await node('wzStartBtn').click();
  assert.equal(liveConfig.appearances.a.preset, 9);
  assert.equal(liveConfig.appearances.a.guardian, 'fox');
  assert.deepEqual(Array.from(liveConfig.mySpells), personalSpells.map(spell => spell.id));
  const practiceStarts = calls.filter(x => x.url.endsWith('/practice/start'));
  assert.equal(practiceStarts.length, 2, '每次开始试玩均由服务器筹备独立的对局');
  assert.deepEqual(JSON.parse(JSON.stringify(practiceStarts.at(-1).body)), { training: 'steady' });
  assert.equal(liveConfig.remote.maxTicks, 900);
  assert.deepEqual(Array.from(liveConfig.bot.spells), ['fireball', 'shield', 'blast']);
  assert.deepEqual([...node('wzSpellBar').innerHTML.matchAll(/<kbd>([QWE])<\/kbd><span>([^<]+)<\/span>/g)].map(([, key, spell]) => [key, spell]), [
    ['Q', '昏雷咒'], ['W', '石缚咒'], ['E', '碎裂咒'],
  ]);
  assert.equal(focused.id, 'wzPlayCanvas', '开始后舞台接过焦点，方向键和施法键立即可用');
  documentEvents.get('keydown')({ key: 'ArrowRight', target: focused, preventDefault() {} });
  assert.deepEqual(Array.from(directions.at(-1)), [1, 0]);
  documentEvents.get('keyup')({ key: 'ArrowRight', target: focused });
  assert.equal(directions.at(-1), null);
  for (const key of ['q', 'w', 'E']) {
    documentEvents.get('keydown')({ key, target: focused, preventDefault() {} });
  }
  assert.deepEqual(casts, ['stun', 'petrify', 'shatter']);
  await tabs.onTab.wzleaderboard();
  assert.equal(leaderboard[0].avatar, 'fresh-avatar');
  openLeaderboardDetail(8);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(node('wzPublicBody').innerHTML, /wizard-handpainted-09\.png/);
  assert.match(node('wzPublicBody').innerHTML, /guardian-handpainted-owl\.png/);
});
