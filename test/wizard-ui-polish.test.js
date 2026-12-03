'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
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
function extractDelimited(source, marker, open, close) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `未找到 ${marker}`);
  const begin = source.indexOf(open, start);
  assert.ok(begin >= 0, `${marker} 缺少起始符`);
  let depth = 0;
  for (let i = begin; i < source.length; i += 1) {
    if (source[i] === open) depth += 1;
    else if (source[i] === close && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${marker} 未闭合`);
}
function extractCssBlock(css, mediaPattern) {
  const re = new RegExp(mediaPattern.source, mediaPattern.flags.replace('g', '') + 'g');
  let match;
  while ((match = re.exec(css))) {
    const open = css.indexOf('{', match.index);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}' && --depth === 0) {
        const block = css.slice(match.index, i + 1);
        if (/\.wz-[\w-]+/.test(block)) return block;
        break;
      }
    }
  }
  assert.fail(`未找到包含巫师选择器的媒体块 ${mediaPattern}`);
}

test('巫师页面提供 favicon、专属首页海报和内嵌指南', () => {
  const home = read('public/index.html');
  const game = read('public/game.html');
  const platform = read('public/platform.js');
  const panel = read('games/wizard/public/panel.html');
  assert.match(home, /favicon\.svg/);
  assert.match(game, /favicon\.svg/);
  const poster = extractBlock(platform, 'function gamePoster(');
  assert.match(poster, /game\.id === 'wizard'\) return `<img [^>]*src="\/wizard-duel-poster\.webp"[^>]*alt=""[^>]*loading="lazy"/);
  const posterFile = fs.readFileSync(path.join(root, 'public/wizard-duel-poster.webp'));
  assert.equal(posterFile.toString('ascii', 8, 12), 'WEBP');
  assert.match(panel, /guide-content/);
  assert.match(panel, /Markdown/);
});

test('全站品牌徽标与 favicon 使用同一套对弈徽章视觉', () => {
  const favicon = read('public/favicon.svg');
  const platform = read('public/platform.js');
  const logoTokens = [
    '#12233f',
    '#6fd6c4',
    '#ff8a73',
    '#ffd45e',
    'viewBox="0 0 64 64"',
  ];
  for (const token of logoTokens) {
    assert.match(favicon, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `favicon 缺少 ${token}`);
    assert.match(platform, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `brandMarkSvg 缺少 ${token}`);
  }
  assert.match(favicon, /M14 20 L26 32 L14 44/);
  assert.match(favicon, /M50 20 L38 32 L50 44/);
  assert.match(favicon, /32 21 35 29 43 32 35 35 32 43 29 35 21 32 29 29/);
  assert.match(platform, /M14 20 L26 32 L14 44/);
  assert.match(platform, /M50 20 L38 32 L50 44/);
  assert.match(platform, /32 21 35 29 43 32 35 35 32 43 29 35 21 32 29 29/);
  assert.doesNotMatch(platform, /薄荷 vs 珊瑚两枚对望三角/);
});

test('试玩面板静态展示三个咒语和对应按键，并提供公开详情面板', () => {
  const panel = read('games/wizard/public/panel.html');
  const legend = panel.match(/<div id="wzSpellLegend"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.deepEqual([...legend.matchAll(/<b>(\d+)<\/b> · ([^<]+)<\/span>/g)].map(([, key, spell]) => [key, spell]), [
    ['1', '炎弹咒'], ['2', '护壁咒'], ['3', '爆燃咒'],
  ]);
  assert.match(panel, /数字键 1–3/);
  assert.match(panel, /wztab-wzpublic/);
  assert.match(panel, /wzPublicBody/);
});

test('巫师前端按本人 id 分流公开详情，且创建流程不再允许跳过外观', () => {
  const app = read('games/wizard/public/app.js');
  assert.match(app, /showPublicWizard/);
  assert.match(app, /mine\s*&&\s*mine\.id\s*===\s*id/);
  assert.match(app, /appearance/);
  assert.doesNotMatch(app, /wzChangeAppearance/);
});

test('我的巫师页提供列表与独立详情面板容器', () => {
  const panel = read('games/wizard/public/panel.html');
  const myStart = panel.indexOf('id="wztab-wzmybot"');
  const detailStart = panel.indexOf('id="wztab-wzdetail"');
  const publicStart = panel.indexOf('id="wztab-wzpublic"');
  assert.ok(myStart >= 0 && detailStart > myStart && publicStart > detailStart);
  const myChunk = panel.slice(myStart, detailStart);
  const detailChunk = panel.slice(detailStart, publicStart);
  assert.match(myChunk, /id="wzMyBody"/);
  assert.doesNotMatch(myChunk, /id="wzDetailBody"/);
  assert.match(detailChunk, /id="wzDetailBody"/);
  assert.doesNotMatch(detailChunk, /id="wzMyBody"/);
});

test('巫师列表渲染卡片并通过独立路径进入详情', () => {
  const app = read('games/wizard/public/app.js');
  assert.match(app, /function\s+renderWizardList\s*\(/);
  assert.match(app, /class=["'][^"']*\bbot-card\b[^"']*["']/);
  assert.match(app, /function\s+showWizardDetail\s*\(/);
  assert.match(app, /wzGoDetail/);
});

test('创建保存先刷新登录态、回到我的巫师列表再渲染列表', () => {
  const app = read('games/wizard/public/app.js');
  const body = extractBlock(app, 'function openWizardCreate');
  const refresh = body.search(/refreshMe\s*\(/);
  const tab = body.search(/showWzTab\s*\(\s*["']wzmybot["']\s*\)/);
  const render = body.search(/renderWizardList\s*\(/);
  assert.ok(refresh >= 0 && tab >= 0 && render >= 0, '保存回调缺少必要步骤');
  assert.ok(refresh < tab && tab < render, '保存回调顺序必须是刷新登录态→列表 tab→渲染列表');
  assert.doesNotMatch(body, /showWizardDetail\s*\(/, '创建保存回调不得直接打开详情');
});

test('天梯榜本人选择回到列表，详情按钮进入独立详情函数', () => {
  const app = read('games/wizard/public/app.js');
  const leaderboardCall = extractDelimited(app, 'renderLeaderboardRows', '(', ')');
  assert.match(leaderboardCall, /onDetail\s*:/, '天梯榜必须把详情回调传给 renderLeaderboardRows');
  const body = extractBlock(leaderboardCall, 'onDetail:');
  assert.match(body, /if\s*\([\s\S]*?mine[\s\S]*?\)\s*\{[\s\S]*?showWzTab\s*\(\s*["']wzmybot["']\s*\)/);
  assert.match(body, /else\s*(?:\{[\s\S]*?\b)?(?:wzGoDetail|showWizardDetail)\s*\(/);
  assert.match(body, /wzGoDetail\s*\(/, '详情按钮回调必须进入独立 wzGoDetail 路径');
  const goDetail = extractBlock(app, 'function wzGoDetail');
  assert.match(goDetail, /showWizardDetail\s*\(/);
});

test('共享天梯渲染器把详情按钮绑定到行 id 回调', () => {
  const platform = read('public/platform.js');
  const body = extractBlock(platform, 'function renderLeaderboardRows');
  assert.match(body, /data-lb-detail=\"\$\{r\[idField\]\}\"/);
  assert.match(body, /querySelectorAll\(['"]\[data-lb-detail\]['"]\)/);
  assert.match(body, /onDetail\s*\(\s*\+btn\.dataset\.lbDetail\s*\)/);
});

test('巫师详情渲染包含概览、接入、Hero 咒语与版本战绩分栏', () => {
  const app = read('games/wizard/public/app.js');
  const body = extractBlock(app, 'function showWizardDetail');
  for (const token of ['wizardBattleSummaryHtml', 'accessCardHtml', '咒语', 'guardianName', 'wizardGuardianHtml']) assert.match(body, new RegExp(token));
  assert.doesNotMatch(body, /overviewCardHtml\(b\)/, '巫师详情不得再次展示包含段位、排名和状态的通用概览卡');
  assert.match(body, /wz-wizard-hero/);
  assert.match(body, /wizardAppearanceHtml\(appearance/);
  assert.match(body, /wz-hero-spells/);
  assert.doesNotMatch(body, /外观已锁定/, '顶部 Hero 不得显示外观锁定标签');
  assert.doesNotMatch(body, /sp\.guardianName\s*\|\|\s*['"]—['"]/, '顶部 Hero 不得无条件显示守护兽名称');
  assert.doesNotMatch(body, /wz-appearance-card|wz-spells-card/, '详情页下方不得重复渲染 Hero 已展示的外观和咒语卡片');
  assert.match(body, /data-wz-detail-tab=["']versions["']/);
  assert.match(body, /data-wz-detail-tab=["']matches["']/);
  assert.match(body, /querySelectorAll\([^)]*data-wz-detail-tab/);
  assert.match(body, /versions[\s\S]*matches|matches[\s\S]*versions/);
});

test('巫师详情把状态、段位、分数和排名放入概览，并只在抽中守护兽召唤咒时展示守护兽', () => {
  const app = read('games/wizard/public/app.js');
  const summary = extractBlock(app, 'function wizardBattleSummaryHtml');
  for (const token of ['概览', '状态', '段位', '段位分', '当前排名']) assert.match(summary, new RegExp(token));
  assert.doesNotMatch(summary, /脚本状态/, '概览卡应使用与其他游戏一致的“状态”文案');
  assert.ok(summary.indexOf('<span>状态</span>') > summary.indexOf('当前版本'), '状态行必须位于当前版本之后');
  const chips = extractBlock(app, 'function spellChips');
  assert.match(chips, /s\.id\s*===\s*['"]guardian['"]/);
  assert.match(chips, /guardianName/);
  const guardian = extractBlock(app, 'function wizardGuardianHtml');
  assert.match(guardian, /s\.id\s*===\s*['"]guardian['"]/);
  assert.match(guardian, /guardian-handpainted-\$\{encodeURIComponent\(sp\.guardian\)\}/);
});

test('巫师专属样式包含 Hero/profile、响应式和减少动效规则', () => {
  const css = read('public/style.css');
  assert.match(css, /\.wz-[\w-]*hero[\w-]*\s*\{/i, '缺少巫师 Hero 样式');
  assert.match(css, /\.wz-hero-guardian\s*\{/i, '缺少守护兽 Hero 图片样式');
  assert.match(css, /\.wz-[\w-]*(?:profile|identity)[\w-]*\s*\{/i, '缺少巫师 profile 样式');
  const responsive = extractCssBlock(css, /@media\s*\([^)]*(?:max-width|min-width)[^)]*\)\s*\{/i);
  const reduced = extractCssBlock(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/i);
  assert.match(responsive, /\.wz-[\w-]+/, '响应式媒体块内缺少巫师选择器');
  assert.match(reduced, /\.wz-[\w-]+/, 'reduced-motion 媒体块内缺少巫师选择器');
});

