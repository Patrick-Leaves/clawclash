'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('巫师页面提供 favicon、专属首页海报和内嵌指南', () => {
  const home = read('public/index.html');
  const game = read('public/game.html');
  const platform = read('public/platform.js');
  const panel = read('games/wizard/public/panel.html');
  assert.match(home, /favicon\.svg/);
  assert.match(game, /favicon\.svg/);
  assert.match(platform, /posterWizardSvg/);
  assert.match(panel, /guide-content/);
  assert.match(panel, /Markdown/);
});

test('试玩面板静态展示 1 到 6 的咒语映射并提供公开详情面板', () => {
  const panel = read('games/wizard/public/panel.html');
  for (const n of [1, 2, 3, 4, 5, 6]) assert.match(panel, new RegExp(`${n}[^\\n]{0,20}咒`));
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

