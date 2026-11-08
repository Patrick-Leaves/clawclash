'use strict';
// 任务 6：剧场布局、全屏、智能变速控件、逐帧与可点击时间轴。
// 只读文件做静态断言（不启动浏览器、不起服务器），与 wizard-ui-polish.test.js 同一写法但不改动它。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 与 wizard-ui-polish 的 extractBlock 等价：从函数声明处开始按花括号配对截出函数体。
function extractBlock(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `未找到 ${marker}`);
  let open = source.indexOf('{', start);
  const firstParen = source.indexOf('(', start);
  const firstClose = firstParen >= 0 ? source.indexOf(')', firstParen) : -1;
  if (firstClose >= 0 && open < firstClose) open = source.indexOf('{', firstClose);
  assert.ok(open >= 0, `${marker} 缺少函数体`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  assert.fail(`${marker} 函数体未闭合`);
}
// 取一条顶层 CSS 规则（选择器必须位于行首），返回含选择器与花括号的整段。
function extractRule(css, selector) {
  const re = new RegExp('(?:^|\\n)' + escape(selector) + '\\s*\\{');
  const match = re.exec(css);
  assert.ok(match, `未找到 CSS 规则 ${selector}`);
  const open = css.indexOf('{', match.index);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && --depth === 0) return css.slice(match.index, i + 1);
  }
  assert.fail(`${selector} 规则未闭合`);
}

test('manifest 先载入导播再载入渲染，其它三款游戏不受影响', () => {
  assert.deepEqual(require('../games/wizard').client.scripts, [
    '/wizard-engine.js',
    '/games/wizard/director.js',
    '/games/wizard/render.js',
    '/games/wizard/pixelate.js',
    '/games/wizard/app.js',
  ], '导演层必须排在渲染层之前，否则 createReplay/createLive 会抛错');
  for (const id of ['clawclash', 'darkchess', 'reversi']) {
    const scripts = require('../games/' + id).client.scripts.join(',');
    assert.ok(!scripts.includes('director.js'), `${id} 不应载入巫师导播层`);
  }
});

test('面板提供剧场、全屏、逐帧、智能变速、标记层与可折叠事件列表', () => {
  const panel = read('games/wizard/public/panel.html');
  assert.equal((panel.match(/wz-theater/g) || []).length, 2, '试玩与回放两个 panel-page 都要有 wz-theater');
  assert.equal((panel.match(/width="640" height="360"/g) || []).length, 2, '两块画布都要 640×360 逻辑分辨率');
  for (const token of [
    'wzRpStep', 'wzRpFull', 'wzPlayFull', 'wzRpMarks', 'wzRpLow',
    'data-wz-speed="smart"', 'data-wz-speed="0.25"', 'data-wz-speed="0.5"',
    'data-wz-speed="1"', 'data-wz-speed="2"',
    '<details class="wz-eventlog-wrap"',
  ]) {
    assert.ok(panel.includes(token), `面板缺少 ${token}`);
  }
  // 窄屏：两块画布下都有 DOM 字幕行；试玩也有画质开关。
  for (const token of ['wzPlayCaption', 'wzRpCaption', 'wzPlayLow']) {
    assert.ok(panel.includes(token), `面板缺少 ${token}`);
  }
  assert.doesNotMatch(panel, /width="480"/, '旧 480×300 画布尺寸必须移除');
});

test('样式去掉 480 限制、16:9 像素画布、全屏与四种标记形状', () => {
  const css = read('public/style.css');
  const canvas = extractRule(css, '.wz-canvas');
  assert.doesNotMatch(canvas, /max-width:\s*480px/, '画布不能再限制 480px 宽');
  assert.match(canvas, /aspect-ratio:\s*16\s*\/\s*9/);
  assert.match(canvas, /image-rendering:\s*pixelated/);
  assert.match(canvas, /max-width:\s*none/);
  const hud = extractRule(css, '.wz-hud');
  assert.doesNotMatch(hud, /max-width:\s*480px/, 'HUD 去掉 480px 限制');
  assert.match(css, /\.wz-hud-in-canvas \.wz-hud\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.wz-pseudo-full/);
  for (const kind of ['chant', 'hit', 'clash', 'ko']) {
    assert.match(css, new RegExp('\\.wz-mark-' + kind + '\\b'), `缺少 .wz-mark-${kind} 标记形状`);
  }
  const wz = css.slice(css.indexOf('巫师对决（wizard）'));
  assert.ok(wz.length > 0, '未找到巫师样式段');
  assert.doesNotMatch(wz, /blur\(/, '像素风禁用模糊');
});

test('窄屏媒体块保证控件换行且不横向滚动', () => {
  const css = read('public/style.css');
  const marker = '/* 巫师对决 · 剧场窄屏';
  const idx = css.indexOf(marker);
  assert.ok(idx >= 0, '缺少剧场窄屏样式块');
  const narrow = css.slice(idx);
  assert.match(narrow, /@media \(max-width: 620px\)/);
  assert.match(narrow, /min-width:\s*0/);
  assert.match(narrow, /overflow-wrap:\s*anywhere/);
  assert.match(narrow, /flex:\s*1 1 100%/, '时间轴要独占一行，避免与按钮挤在同一行撑出横向滚动');
});

test('回放用去重事件、时间轴标记与智能/逐帧/全屏控件', () => {
  const app = read('games/wizard/public/app.js');
  const show = extractBlock(app, 'function showReplay');
  assert.match(show, /\.marks\(\)/, '回放必须读取导播层时间轴标记');
  assert.match(show, /\.endTick\(\)/, '进度条 max 必须用端到端 tick');
  assert.match(show, /e\.side/, '去重事件用 side 字段');
  assert.doesNotMatch(show, /e\.who/, '引擎的 who 字段必须换成 side');
  assert.match(show, /setNames\(names\)/, '回放必须把双方名字交给播放器');
  assert.match(show, /integrityOk/, '保留「与记录一致」的完整性判定');
  const bind = extractBlock(app, 'function bindReplayControls');
  assert.match(bind, /'smart'/, '变速按钮要单独处理智能档');
  assert.match(bind, /stepFrame/, '逐帧按钮');
  assert.match(bind, /toggleFullscreen/, '两个全屏按钮');
  assert.doesNotMatch(bind, /setSpeed\(\+/, '不能把 smart 用 + 转成 NaN');
  const start = extractBlock(app, 'async function startPlaying');
  assert.match(start, /names\s*:\s*\{\s*left:\s*myName\s*,\s*right:\s*def\.name\s*\}/, '试玩要把双方名字交给播放器');
});
