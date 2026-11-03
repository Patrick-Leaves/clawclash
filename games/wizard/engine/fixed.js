'use strict';
// 巫师对决整数几何（规则 §九）。全部输入为毫格整数；只用加减乘除与整数开方，
// 不用三角函数——保证 Node 子进程与浏览器重算结果分毫不差。
// 超出 2^53 的平方比较改用 BigInt。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.WizardFixed = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const STAGE_W = 18000;
  const STAGE_H = 6000;
  const TAN30_PERMILLE = 577; // tan 30° ≈ 0.57735

  // 整数开方（向下取整），先用浮点估计再校正，结果与浮点实现无关
  function isqrt(n) {
    if (n <= 0) return 0;
    let r = Math.floor(Math.sqrt(n));
    while (r * r > n) r--;
    while ((r + 1) * (r + 1) <= n) r++;
    return r;
  }

  function within(ax, ay, bx, by, r) {
    const dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy <= r * r;
  }

  // 点 P 到线段 AB 的距离是否 ≤ r
  function pointSegWithin(px, py, ax, ay, bx, by, r) {
    const dx = bx - ax, dy = by - ay;
    const wx = px - ax, wy = py - ay;
    const len2 = dx * dx + dy * dy;
    const dot = wx * dx + wy * dy;
    if (len2 === 0 || dot <= 0) return wx * wx + wy * wy <= r * r;
    if (dot >= len2) return within(px, py, bx, by, r);
    const cross = wx * dy - wy * dx; // 垂直距离² = cross² / len2
    return BigInt(cross) * BigInt(cross) <= BigInt(r * r) * BigInt(len2);
  }

  function orient(ax, ay, bx, by, cx, cy) {
    const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    return v > 0 ? 1 : v < 0 ? -1 : 0;
  }
  function onSeg(ax, ay, bx, by, px, py) {
    return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by);
  }
  function segIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const o1 = orient(ax, ay, bx, by, cx, cy), o2 = orient(ax, ay, bx, by, dx, dy);
    const o3 = orient(cx, cy, dx, dy, ax, ay), o4 = orient(cx, cy, dx, dy, bx, by);
    if (o1 !== o2 && o3 !== o4) return true;
    if (o1 === 0 && onSeg(ax, ay, bx, by, cx, cy)) return true;
    if (o2 === 0 && onSeg(ax, ay, bx, by, dx, dy)) return true;
    if (o3 === 0 && onSeg(cx, cy, dx, dy, ax, ay)) return true;
    if (o4 === 0 && onSeg(cx, cy, dx, dy, bx, by)) return true;
    return false;
  }

  // 两条线段之间的最近距离是否 ≤ r（光束对撞判定）
  function segSegWithin(ax, ay, bx, by, cx, cy, dx, dy, r) {
    if (segIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return true;
    return pointSegWithin(ax, ay, cx, cy, dx, dy, r) || pointSegWithin(bx, by, cx, cy, dx, dy, r) ||
      pointSegWithin(cx, cy, ax, ay, bx, by, r) || pointSegWithin(dx, dy, ax, ay, bx, by, r);
  }

  // 从 P 朝 A 的光束终点：延伸到舞台边缘；有射程时取较短者
  function beamEnd(px, py, ax, ay, range) {
    const dx = ax - px, dy = ay - py;
    if (dx === 0 && dy === 0) return [px, py];
    if (Number.isFinite(range)) {
      const len = isqrt(dx * dx + dy * dy);
      const ex = px + Math.trunc(dx * range / len), ey = py + Math.trunc(dy * range / len);
      if (ex >= 0 && ex <= STAGE_W && ey >= 0 && ey <= STAGE_H) return [ex, ey];
    }
    // 舞台边缘：比较各轴的参数 num/den，取最小
    let bn = Infinity, bd = 1;
    const consider = (num, den) => {
      if (den <= 0) return;
      if (bn === Infinity || num * bd < bn * den) { bn = num; bd = den; }
    };
    if (dx > 0) consider(STAGE_W - px, dx); else if (dx < 0) consider(px, -dx);
    if (dy > 0) consider(STAGE_H - py, dy); else if (dy < 0) consider(py, -dy);
    return [px + Math.trunc(dx * bn / bd), py + Math.trunc(dy * bn / bd)];
  }

  // 扇形命中：C 为施法者，A 为瞄准点，T 为目标圆心
  function coneHit(cx, cy, ax, ay, tx, ty, radius) {
    const ux = ax - cx, uy = ay - cy;
    const wx = tx - cx, wy = ty - cy;
    if (ux === 0 && uy === 0) return false;
    if (wx * wx + wy * wy > radius * radius) return false;
    const dot = ux * wx + uy * wy;
    if (dot <= 0) return false;
    const cross = Math.abs(ux * wy - uy * wx);
    return cross * 1000 <= TAN30_PERMILLE * dot;
  }

  // 从 S 朝 A 的方向前进 dist 后的位置
  function along(sx, sy, ax, ay, dist) {
    const dx = ax - sx, dy = ay - sy;
    const len = isqrt(dx * dx + dy * dy);
    if (len === 0) return [sx, sy];
    return [sx + Math.trunc(dx * dist / len), sy + Math.trunc(dy * dist / len)];
  }

  return { STAGE_W, STAGE_H, isqrt, within, pointSegWithin, segSegWithin, beamEnd, coneHit, along };
});
