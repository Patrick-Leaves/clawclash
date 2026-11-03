'use strict';
// 巫师对决整数几何：规则 §九 的判定都建立在这些函数上（毫格整数，结果与平台无关）。
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../games/wizard/engine/fixed');

test('isqrt 对完全平方数精确，对非完全平方数向下取整', () => {
  assert.equal(F.isqrt(0), 0);
  assert.equal(F.isqrt(1), 1);
  assert.equal(F.isqrt(1000000), 1000);
  assert.equal(F.isqrt(999999), 999);
  assert.equal(F.isqrt(18000 * 18000 + 6000 * 6000), 18973);
});

test('点到线段距离：垂足落在线段内用垂直距离，边界值 600 恰好命中', () => {
  // 线段 y=3000，从 x=3000 到 x=18000
  assert.equal(F.pointSegWithin(15000, 3600, 3000, 3000, 18000, 3000, 600), true);
  assert.equal(F.pointSegWithin(15000, 3601, 3000, 3000, 18000, 3000, 600), false);
});

test('点到线段距离：垂足落在线段外时取到端点的距离', () => {
  assert.equal(F.pointSegWithin(2500, 3000, 3000, 3000, 18000, 3000, 600), true);
  assert.equal(F.pointSegWithin(2300, 3000, 3000, 3000, 18000, 3000, 600), false);
});

test('光束线段延伸到舞台边缘，射程限制时取较短者', () => {
  // 从 [3,3] 朝 [15,3]：延伸到 x=18000
  assert.deepEqual(F.beamEnd(3000, 3000, 15000, 3000, Infinity), [18000, 3000]);
  // 朝斜上方：先碰到 y=6000
  assert.deepEqual(F.beamEnd(3000, 3000, 6000, 6000, Infinity), [6000, 6000]);
  // 射程 7000
  assert.deepEqual(F.beamEnd(3000, 3000, 15000, 3000, 7000), [10000, 3000]);
});

test('线段间最近距离：相交为 0；平行相距 400 恰好算对撞，401 不算', () => {
  assert.equal(F.segSegWithin(0, 0, 10, 10, 0, 10, 10, 0, 400), true);
  assert.equal(F.segSegWithin(0, 3000, 18000, 3000, 0, 3400, 18000, 3400, 400), true);
  assert.equal(F.segSegWithin(0, 3000, 18000, 3000, 0, 3401, 18000, 3401, 400), false);
});

test('扇形：距离 ≤ 5400 且偏角 ≤ 30° 命中', () => {
  // 施法者 [8,3] 朝 +x
  assert.equal(F.coneHit(8000, 3000, 9000, 3000, 13400, 3000, 5400), true);
  assert.equal(F.coneHit(8000, 3000, 9000, 3000, 13401, 3000, 5400), false);
  // 偏角约 29.7°（tan≈0.570）命中；约 31° 不命中
  assert.equal(F.coneHit(8000, 3000, 9000, 3000, 11000, 4710, 5400), true);
  assert.equal(F.coneHit(8000, 3000, 9000, 3000, 11000, 4810, 5400), false);
  // 身后不命中
  assert.equal(F.coneHit(8000, 3000, 9000, 3000, 6000, 3000, 5400), false);
});

test('飞弹位置：沿方向整数推进', () => {
  assert.deepEqual(F.along(3000, 3000, 15000, 3000, 900), [3900, 3000]);
  assert.deepEqual(F.along(0, 0, 3000, 4000, 500), [300, 400]);
});

test('圆与圆相交判定用平方，不开方', () => {
  assert.equal(F.within(0, 0, 300, 400, 500), true);
  assert.equal(F.within(0, 0, 300, 401, 500), false);
});
