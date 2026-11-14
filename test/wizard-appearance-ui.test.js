'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const Pixel = require('../games/wizard/public/pixelate');

function colorCount(data) {
  const set = new Set();
  for (let i = 0; i < data.length; i += 4) set.add(Array.from(data.subarray(i, i + 4)).join(','));
  return set.size;
}
function image(width, height, pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return { width, height, data };
}

test('2:3框选始终留在图片内，方图和横图都可裁切', () => {
  for (const [width, height] of [[300, 300], [640, 240], [64, 96]]) {
    const c = Pixel.cropRect(width, height, { zoom: 2, x: 100, y: 0 });
    assert.equal(c.width / c.height, 2 / 3);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.width <= width && c.y + c.height <= height);
  }
});

test('区域平均缩小到32×48，8/12/16色量化都守住上限', () => {
  const source = image(64, 96, (x, y) => [x * 4, y * 2, (x + y) % 256, 255]);
  for (const colors of [8, 12, 16]) {
    const out = Pixel.pixelate(source, Pixel.cropRect(64, 96), { colors });
    assert.deepEqual([out.width, out.height], [32, 48]);
    assert.ok(colorCount(out.data) <= colors);
  }
});

test('极宽和极高原图预处理保持比例，小于输出的短边仍可采样', () => {
  assert.equal(typeof Pixel.fitSourceSize, 'function', '原图尺寸按同一个比例缩小');
  for (const [width, height, want] of [[16000, 80, { width: 1600, height: 8 }], [80, 16000, { width: 8, height: 1600 }], [64, 96, { width: 64, height: 96 }]]) {
    assert.deepEqual(Pixel.fitSourceSize(width, height), want);
  }
  const source = image(8, 1600, (x) => x < 4 ? [200, 20, 40, 255] : [20, 40, 200, 255]);
  const out = Pixel.pixelate(source, Pixel.cropRect(8, 1600), { colors: 16 });
  assert.deepEqual([out.width, out.height], [32, 48]);
  assert.deepEqual(Array.from(out.data.subarray(0, 4)), [200, 20, 40, 255]);
  assert.deepEqual(Array.from(out.data.subarray(31 * 4, 32 * 4)), [20, 40, 200, 255]);
});

test('去背景和描边一起使用后仍不超色，并保留人物中心', () => {
  const source = image(32, 48, (x, y) => (x > 9 && x < 22 && y > 8 && y < 40 ? [190, 40, 60, 255] : [240, 240, 240, 255]));
  const out = Pixel.pixelate(source, Pixel.cropRect(32, 48), { colors: 8, removeBackground: true, outline: true });
  assert.equal(out.data[3], 0);
  assert.equal(out.data[(24 * 32 + 16) * 4 + 3], 255);
  assert.ok(colorCount(out.data) <= 8);
  assert.ok(out.data.some((v, i) => i % 4 === 0 && v === 11));
});

test('方形头像居中且不引入额外颜色', () => {
  const sprite = image(32, 48, (x) => [x % 16, (x % 16) * 5, (x % 16) * 9, 255]);
  const avatar = Pixel.squareAvatar(sprite);
  assert.deepEqual([avatar.width, avatar.height], [48, 48]);
  assert.equal(colorCount(avatar.data), 16);
  assert.deepEqual(Array.from(avatar.data.subarray(8 * 4, 9 * 4)), [0, 0, 0, 255]);
});

test('过小原图给出中文提示，普通方图允许进入框选', () => {
  assert.match(Pixel.validateSource({ type: 'image/png', width: 31, height: 48 }) || '', /太小|32/);
  assert.match(Pixel.validateSource({ type: 'image/jpeg', width: 64, height: 47 }) || '', /太小|48/);
  assert.equal(Pixel.validateSource({ type: 'image/webp', width: 100, height: 100 }), null);
  assert.match(Pixel.validateSource({ type: 'image/svg+xml', width: 100, height: 100 }) || '', /PNG|JPG|WebP/);
});

test('上传预览与取消不产生请求，只有确认才上传立绘和方形头像', async () => {
  const requests = [];
  const draft = Pixel.createDraft(async (url, body) => { requests.push({ url, body }); return { ok: true }; });
  draft.stageUpload({ spriteDataUrl: 'sprite-png', avatarDataUrl: 'avatar-png' });
  assert.equal(requests.length, 0);
  draft.cancel();
  assert.equal(requests.length, 0);
  assert.equal((await draft.confirm()).ok, false);
  assert.equal(requests.length, 0);
  const confirmed = Pixel.createDraft(async (url, body) => { requests.push({ url, body }); return { ok: true }; });
  confirmed.stageUpload({ spriteDataUrl: 'sprite-png', avatarDataUrl: 'avatar-png' });
  assert.equal((await confirmed.confirm()).ok, true);
  assert.equal(requests[0].url, '/api/games/wizard/me/appearance/upload');
  assert.deepEqual(requests[0].body, { spriteDataUrl: 'sprite-png', avatarDataUrl: 'avatar-png' });
});

test('预设也要本人确认才保存，而且连续点击不会重复提交', async () => {
  let done, count = 0;
  const draft = Pixel.createDraft(() => { count++; return new Promise((resolve) => { done = resolve; }); });
  draft.stagePreset(12);
  assert.equal(count, 0);
  const first = draft.confirm();
  const duplicate = await draft.confirm();
  assert.equal(duplicate.ok, false);
  assert.equal(count, 1);
  done({ ok: true }); await first;
});

test('另选文件时清除旧预览，坏图不能把上一次的外观误保存', async () => {
  let count = 0;
  const draft = Pixel.createDraft(async () => { count++; return { ok: true }; });
  draft.stageUpload({ spriteDataUrl: 'old-sprite', avatarDataUrl: 'old-avatar' });
  draft.clear();
  assert.equal((await draft.confirm()).ok, false);
  assert.equal(count, 0);
});

test('创建巫师打开同一张昵称+外观弹窗，试玩带上本人外观及守护兽', async () => {
  const nodes = new Map(), calls = [], pickers = [], documentEvents = new Map(), directions = [], casts = [];
  let player = null, liveConfig = null, tabs = null, leaderboard = null, focused = null;
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, { id, value: 'steady', dataset: {}, style: {}, disabled: false, innerHTML: '', textContent: '',
      tagName: id === 'wzPlayCanvas' ? 'CANVAS' : 'BUTTON', tabIndex: -1, focus() { if (this.tabIndex >= 0 || this.tagName === 'BUTTON') focused = this; },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return id === 'wzAppearanceModal' || id === 'wztab-wzplay'; } },
      addEventListener(event, fn) { this[event] = fn; }, querySelectorAll() { return []; }, querySelector() { return null; } });
    return nodes.get(id);
  }
  const context = vm.createContext({
    console, setTimeout, clearTimeout, Uint8ClampedArray, location: {},
    $: node, esc: (s) => String(s), toast() {}, myPlayer: () => player,
    document: { addEventListener(type, fn) { documentEvents.set(type, fn); }, getElementById: node, querySelectorAll() { return []; }, querySelector() { return null; } },
    makeTabs(options) { tabs = options; return { show() {} }; }, refreshMe: async () => {}, overviewCardHtml: () => '', accessCardHtml: () => '', bindAccessCard() {},
    renderLeaderboardRows(_node, rows) { leaderboard = rows; }, avatarHtml: () => '<img>', openCreatePlayer() {},
    WizardPixelate: { ...Pixel, open(options) { pickers.push(options); return true; } },
    WizardSpellbook: { LATEST: 2, book() { return { stun: { name: '昏雷咒' }, fireball: { name: '炎弹咒' }, shield: { name: '护壁咒' }, petrify: { name: '石缚咒' }, shatter: { name: '碎裂咒' }, blast: { name: '爆燃咒' } }; } }, WizardTrainingBots: { TRAINING: [{ id: 'steady', name: '练习对手' }] },
    WizardRender: { createLive(_canvas, options) { liveConfig = options; return { play() {}, destroy() {}, setDir(dir) { directions.push(dir); }, cast(id) { casts.push(id); } }; } },
    Platform: { registerGame() {} },
    apiFetch: async (method, url) => {
      calls.push({ method, url });
      if (url.endsWith('/opponents')) return { ok: true, training: [] };
      if (url.endsWith('/leaderboard')) return { ok: true, leaderboard: [{ wizardId: 7, avatar: 'old-avatar' }] };
      if (url.endsWith('/appearance')) return { ok: true, kind: 'preset', preset: 9 };
      if (url.endsWith('/spells')) return { ok: true, spells: [{ id: 'stun', level: 1, name: '昏雷咒' }], guardian: 'fox', guardianName: '狐' };
      return { ok: false };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../games/wizard/public/app.js'), 'utf8'), context);
  await node('wzCreateBtn').click();
  assert.equal(pickers.length, 1);
  player = { id: 7, name: '巫师甲', currentVersion: 1, avatar: 'fresh-avatar' };
  node('wzStartBtn').focus();
  await node('wzStartBtn').click();
  assert.equal(liveConfig.appearances.a.preset, 9);
  assert.equal(liveConfig.appearances.a.guardian, 'fox');
  assert.equal(focused.id, 'wzPlayCanvas', '开始后舞台接过焦点，方向键和数字键立即可用');
  documentEvents.get('keydown')({ key: 'ArrowRight', target: focused, preventDefault() {} });
  assert.deepEqual(Array.from(directions.at(-1)), [1, 0]);
  documentEvents.get('keyup')({ key: 'ArrowRight', target: focused });
  assert.equal(directions.at(-1), null);
  documentEvents.get('keydown')({ key: '1', target: focused, preventDefault() {} });
  assert.equal(casts.at(-1), 'stun');
  await tabs.onTab.wzleaderboard();
  assert.equal(leaderboard[0].avatar, 'fresh-avatar');
});

test('浏览器生成的方形头像与服务器规范生成的每个像素一致', () => {
  const { encodePng, parsePng, makeSquareAvatarBuffer } = require('../games/wizard/pixel_validate');
  for (const transparent of [false, true]) {
    const sprite = image(32, 48, (x, y) => transparent && x < 8 ? [0, 0, 0, 0] : [x % 12, y % 12, (x + y) % 12, 255]);
    // 先限制到16色，与实际上传流程相同。
    const pixelated = Pixel.pixelate(sprite, Pixel.cropRect(32, 48), { colors: 16 });
    const browser = Pixel.squareAvatar(pixelated);
    const server = parsePng(makeSquareAvatarBuffer(encodePng(32, 48, pixelated.data)));
    assert.deepEqual(Array.from(browser.data), Array.from(server.rgba));
  }
});
