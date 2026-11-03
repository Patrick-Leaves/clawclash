'use strict';
// 离线平衡模拟的统计工具（tools/wizard-sim/stats.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../tools/wizard-sim/stats');

test('本命组合恰好 3375 种，每种每级 2 个、互不重复', () => {
  const combos = T.allCombos(1);
  assert.equal(combos.length, 3375);
  assert.equal(new Set(combos.map((c) => c.join(','))).size, 3375);
  for (const c of combos.slice(0, 50)) assert.equal(new Set(c).size, 6);
});

test('胜率把平局记半场；Wilson 95% 区间包住点估计', () => {
  const r = T.rate(60, 10, 100);
  assert.equal(r.p, 0.65);
  assert.ok(r.lo < 0.65 && r.hi > 0.65);
  assert.ok(Math.abs(r.lo - 0.552) < 0.01 && Math.abs(r.hi - 0.737) < 0.01);
});

test('三档判定：区间内 / 点估计越界但统计上不显著 / 显著越界', () => {
  assert.equal(T.classify(T.rate(50, 0, 100)), 'in');
  assert.equal(T.classify(T.rate(57, 0, 100)), 'unsure');
  assert.equal(T.classify(T.rate(700, 0, 1000)), 'out');
  assert.equal(T.classify(T.rate(300, 0, 1000)), 'out');
});

test('可复现的伪随机：同种子同序列', () => {
  const a = T.prng(42), b = T.prng(42);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
});
