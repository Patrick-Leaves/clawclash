'use strict';
// Agent 指南草稿落地为 guide.js 后的内容检查：结构、契约与「不泄露原著专名」。
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGuide } = require('../games/wizard/guide');

const g = buildGuide({ scoredLimit: 10 });

test('指南包含平台段落与全部必备章节', () => {
  for (const s of ['# 巫师对决 Agent 指南', '## 鉴权', '## 你的巫师有什么', '## 舞台与坐标', '## 咒语怎么生效',
    '## 光束对撞与角力', '## 胜负', '## 代码契约', '## 接口一览', '## 烟雾测试', '## 示例脚本', '## 良好 Agent 行为']) {
    assert.ok(g.includes(s), '缺少：' + s);
  }
  assert.ok(g.includes('30%–70%') === false, '平衡门槛不需要写进指南');
});

test('指南只用自创名，不出现原著咒语名或作品名', () => {
  for (const w of ['哈利', '波特', 'Stupefy', 'Expelliarmus', 'Petrificus', 'Expecto', 'Sectumsempra', 'Fiendfyre']) {
    assert.ok(!g.includes(w), '指南泄露了原著专名：' + w);
  }
  for (const w of ['昏雷咒', '缴杖咒', '石缚咒', '守护兽召唤', '魔焰']) assert.ok(g.includes(w), '缺少自创名：' + w);
});

test('指南给出规范接口路径与正确的脚本契约', () => {
  assert.ok(g.includes('/api/games/wizard/agent/code/submit'));
  assert.ok(g.includes('/api/games/wizard/agent/challenge'));
  assert.ok(g.includes('/api/games/wizard/players/'));
  assert.ok(g.includes('onTurn(me, opponent, game)'));
  assert.ok(g.includes('自己在左半场') || g.includes('永远在左半场'));
  assert.ok(!g.includes('/api/agent-') && !g.includes('legacy'));
});

test('指南说明三咒抽取和提交测试安排', () => {
  assert.match(g, /3 个本命咒/);
  assert.match(g, /一级、二级、三级各随机抽 1 个/);
  assert.match(g, /共 6 局/);
  assert.doesNotMatch(g, /6 个本命咒|会见到每一种/);
});
