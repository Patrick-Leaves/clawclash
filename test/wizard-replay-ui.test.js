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

test('巫师脚本清单先载入按需组件再准备资源，导播早于渲染', () => {
  assert.deepEqual(require('../games/wizard').client.scripts, [
    '/wizard-engine.js',
    '/games/wizard/visual.js',
    '/games/wizard/resource-codec.js',
    '/games/wizard/frame-residency.js',
    '/games/wizard/battle-store.js',
    '/games/wizard/bounded-transport.js',
    '/games/wizard/resource-index.js',
    '/games/wizard/stage-index.js',
    '/games/wizard/handpainted-samples-index.js',
    '/games/wizard/handpainted-expansion-index.js',
    '/games/wizard/handpainted-completion-spells-index.js',
    '/games/wizard/handpainted-completion-guardians-index.js',
    '/games/wizard/handpainted-completion-presets-index.js',
    '/games/wizard/streamed-assets.js',
    '/games/wizard/assets.js',
    '/games/wizard/snapshot-history.js',
    '/games/wizard/presentation.js',
    '/games/wizard/director.js',
    '/games/wizard/render.js',
    '/games/wizard/appearance-presets.js',
    '/games/wizard/audio.js',
    '/games/wizard/app.js',
  ], '按需加载模块须早于 assets.js，导演层须早于渲染层');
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
    'wzRpStep', 'wzRpFull', 'wzPlayFull', 'wzRpMarks', 'wzRpRetry',
    'data-wz-music',
    'data-wz-speed="smart"', 'data-wz-speed="0.25"', 'data-wz-speed="0.5"',
    'data-wz-speed="1"', 'data-wz-speed="2"',
    '<details class="wz-eventlog-wrap"',
  ]) {
    assert.ok(panel.includes(token), `面板缺少 ${token}`);
  }
  // 两块画布下都有字幕行。
  for (const token of ['wzPlayCaption', 'wzRpCaption']) {
    assert.ok(panel.includes(token), `面板缺少 ${token}`);
  }
  assert.doesNotMatch(panel, /width="480"/, '旧 480×300 画布尺寸必须移除');
});

test('两个剧场的底部控制栏留在全屏容器内，回放时间轴占独立一行', () => {
  const panel = read('games/wizard/public/panel.html');
  const stages = [...panel.matchAll(/<div class="wz-stage-wrap">([\s\S]*?)\n      <\/div>/g)].map(match => match[1]);
  assert.equal(stages.length, 2);
  for (const [stage, canvas, expected] of [
    [stages[0], 'wzPlayCanvas', ['wzSpellBar', 'wzPlayFull']],
    [stages[1], 'wzReplayCanvas', ['wzRpFull', 'wzRpPlay', 'wzRpStep', 'wzRpProgress', 'wzRpMarks', 'wzRpTime', 'data-wz-speed']],
  ]) {
    const [picture, footer] = stage.split('class="wz-player-bar');
    assert.match(picture, new RegExp(`class="wz-picture"[\\s\\S]*id="${canvas}"`));
    for (const control of ['data-wz-music', 'data-wz-audio', ...expected]) {
      assert.ok(footer?.includes(control), `${control} 必须在同一个全屏容器的画面底部`);
      assert.ok(!picture.includes(control), `${control} 不应覆盖画面`);
    }
  }
  assert.ok(stages[1].indexOf('class="wz-timeline"') < stages[1].indexOf('class="wz-replay-tools"'));
});

test('试玩与回放使用手绘画布并可读出资源状态', () => {
  const panel = read('games/wizard/public/panel.html');
  assert.equal((panel.match(/class="wz-canvas wz-handpainted"/g) || []).length, 2);
  assert.match(panel, /id="wzPlayStatus"[^>]*aria-live="polite"/);
  assert.match(panel, /id="wzRpResult"[^>]*aria-live="polite"/);
  assert.doesNotMatch(panel, /像素版|简化特效|wzPlayArtStyle|wzRpArtStyle/);
});

test('试玩与回放都有舞台中央可访问进度和重试入口', () => {
  const panel = read('games/wizard/public/panel.html');
  for (const [prefix, canvas] of [['Play', 'Play'], ['Rp', 'Replay']]) {
    const stage = panel.split(`id="wz${canvas}Canvas"`)[1].split('class="wz-player-bar')[0];
    assert.match(stage, new RegExp(`id="wz${prefix}Prepare"[^>]*class="wz-prepare"[^>]*hidden`));
    assert.match(stage, new RegExp(`id="wz${prefix}PrepareText"[^>]*role="status"`));
    assert.match(stage, new RegExp(`<progress id="wz${prefix}PrepareProgress"[^>]*aria-labelledby="wz${prefix}PrepareText"`));
    assert.match(stage, new RegExp(`id="wz${prefix}Retry"[^>]*hidden`));
  }
  const style = extractRule(read('public/style.css'), '.wz-prepare');
  assert.match(style, /position:\s*absolute/);
  assert.match(style, /place-items:\s*center/);
});

test('样式去掉 480 限制、16:9 高清画布、全屏与四种标记形状', () => {
  const css = read('public/style.css');
  const canvas = extractRule(css, '.wz-canvas');
  assert.doesNotMatch(canvas, /max-width:\s*480px/, '画布不能再限制 480px 宽');
  assert.match(canvas, /aspect-ratio:\s*16\s*\/\s*9/);
  assert.doesNotMatch(canvas, /image-rendering:\s*pixelated/);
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
  assert.doesNotMatch(wz, /blur\(/, '剧场样式不模糊画面');
});

test('播放器控制栏、浅色页面日志、窄屏字幕使用对应的文字颜色', () => {
  const css = read('public/style.css');
  const darkText = /color:\s*var\(--(?:ink|muted)\b/;
  // 浅色页面背景上的文字：不能再用深色底的浅色文字。
  for (const selector of ['.wz-eventlog-wrap summary', '.wz-eventlog']) {
    const rule = extractRule(css, selector);
    assert.doesNotMatch(rule, /#d8e2f0|#a8ecff/i, `${selector} 不得再用深色底上的浅色文字`);
    assert.match(rule, darkText, `${selector} 要用平台的深色文字变量`);
  }
  assert.match(extractRule(css, '.wz-player-bar'), /background:\s*#151b2e/i);
  assert.match(extractRule(css, '.wz-time'), /color:\s*#d5e1f7/i);
  // 窄屏唯一的字幕通道：深色药丸 + 浅色字。
  const caption = extractRule(css, '.wz-caption');
  assert.doesNotMatch(caption, /#d8e2f0|#a8ecff/i, '.wz-caption 不得再用浅色文字');
  assert.match(caption, /background:\s*#151a2e/i, '字幕行要有深色底');
  assert.match(caption, /color:\s*#e6fbff/i, '深色底上要用浅色字');
  assert.match(caption, /padding:/, '字幕行要有内边距');
  assert.match(caption, /border-radius:/, '字幕行要做成药丸');
  // 默认选中的「智能」与未选速度使用不同的背景。
  const active = extractRule(css, '.wz-speed.active');
  assert.doesNotMatch(active, /#d8e2f0|#a8ecff/i, '.wz-speed.active 不得再用浅色高亮');
  assert.match(active, /background:\s*#2e7dff/i);
  assert.match(active, /color:\s*#fff\b/i);
  assert.match(active, /border-color:\s*#2e7dff/i);
  // 全屏叠加层是深色底，DOM HUD 文字要保持浅色。
  const overlay = /\.wz-stage-wrap:fullscreen \.wz-hud,\s*\.wz-stage-wrap\.wz-pseudo-full \.wz-hud\s*\{([^}]*)\}/.exec(css);
  assert.ok(overlay, '缺少全屏 DOM HUD 叠加规则');
  assert.match(overlay[1], /color:\s*#e6fbff/i, '全屏深色底上的 HUD 文字要保持浅色');
});

test('全屏小画布仍显示 DOM HUD 叠加条，只有启用画内 HUD 时才隐藏', () => {
  const css = read('public/style.css');
  // 全屏/伪全屏下 DOM HUD 必须是底部叠加条（小画布画内 HUD 关闭，否则两边都看不到血量）。
  const overlay = /\.wz-stage-wrap:fullscreen \.wz-hud,\s*\.wz-stage-wrap\.wz-pseudo-full \.wz-hud\s*\{([^}]*)\}/.exec(css);
  assert.ok(overlay, '缺少全屏 DOM HUD 叠加规则');
  assert.match(overlay[1], /display:\s*flex/, '全屏 HUD 必须显示');
  assert.match(overlay[1], /position:\s*absolute/, '全屏 HUD 叠在画布上');
  assert.match(overlay[1], /bottom:/, '全屏 HUD 压底显示');
  // 宽画布已有画内 HUD 时，DOM HUD 仍应隐藏，避免重复显示。
  assert.match(
    css,
    /\.wz-stage-wrap:fullscreen \.wz-hud-in-canvas \.wz-hud,\s*\.wz-stage-wrap\.wz-pseudo-full \.wz-hud-in-canvas \.wz-hud\s*\{\s*display:\s*none\s*;?\s*\}/,
    '启用画内 HUD 时必须隐藏 DOM HUD'
  );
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
  assert.match(extractRule(css, '.wz-replay-controls'), /display:\s*grid/);
  assert.match(css, /\.wz-practice-controls,\s*\.wz-replay-tools\s*\{[^}]*flex-wrap:\s*wrap/, '按钮可换行，时间轴独占一行');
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
  // 事件的完成步边界和姓名映射由 wizard-animation-page 的实际页面回调验证。
  assert.doesNotMatch(show, /\be\.time\b/, '规范化事件没有 time 字段，不能读 e.time');
  assert.doesNotMatch(show, /_debug\(\)/, '生产代码不应依赖调试用的 _debug()');
  const bind = extractBlock(app, 'function bindReplayControls');
  assert.match(bind, /'smart'/, '变速按钮要单独处理智能档');
  assert.match(bind, /stepFrame/, '逐帧按钮');
  assert.match(bind, /toggleFullscreen/, '两个全屏按钮');
  assert.doesNotMatch(bind, /setSpeed\(\+/, '不能把 smart 用 + 转成 NaN');
  const start = extractBlock(app, 'async function prepareLive');
  assert.match(start, /names\s*:\s*\{\s*left:\s*myName\s*,\s*right:\s*def\.name\s*\}/, '试玩要把双方名字交给播放器');
  assert.doesNotMatch(bind, /setQuality\(/, '普通页面不提供画质切换');
});

test('伪全屏可用 Esc 退出，且只在伪全屏生效', () => {
  const app = read('games/wizard/public/app.js');
  const block = extractBlock(app, 'function exitPseudoFullOnEscape');
  assert.match(block, /'Escape'/, '必须识别 Escape');
  assert.match(block, /wz-pseudo-full/, '只处理伪全屏');
  assert.match(block, /classList\.remove\('wz-pseudo-full'\)/, 'Esc 要移除伪全屏 class');
  assert.match(block, /if \(!wraps\.length\) return false;/, '没有伪全屏时必须直接放行，不影响试玩键盘控制');
  assert.ok(block.indexOf('wraps.length') < block.indexOf('classList.remove'), '先确认伪全屏激活，再退出');
  // 复用已有的 document keydown 监听（harness 只保留一个监听器），Escape 在试玩输入判断之前短路。
  const keydown = extractBlock(app, "document.addEventListener('keydown'");
  assert.match(keydown, /exitPseudoFullOnEscape\(e\)\) return;/, 'keydown 必须先尝试处理伪全屏 Esc');
  const practicePanel = keydown.indexOf("$('wztab-wzplay')");
  assert.ok(practicePanel >= 0 && keydown.indexOf('exitPseudoFullOnEscape') < practicePanel, 'Esc 处理要覆盖试玩和回放面板');
});
