'use strict';
// 巫师对决离线平衡模拟的统计工具：组合枚举、胜率与 Wilson 区间、三档判定、可复现伪随机。
const S = require('../../games/wizard/engine/spellbook');

const BAND = [0.45, 0.55];   // 参考线：越接近 50% 越好
const GATE = [0.30, 0.70];   // 硬门槛（主人 2026-11-03）：任何组合都不能是必胜 / 必败
const Z95 = 1.96;

function pairs(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) out.push([ids[i], ids[j]]);
  return out;
}

// 全部本命组合：每级 6 选 2，三级相乘 = 15 × 15 × 15 = 3375
function allCombos(version) {
  const [p1, p2, p3] = [1, 2, 3].map((lv) => pairs(S.idsOfLevel(version, lv)));
  const out = [];
  for (const a of p1) for (const b of p2) for (const c of p3) out.push([...a, ...b, ...c]);
  return out;
}

// 平局记半场的胜率 + Wilson 95% 区间
function rate(wins, draws, games) {
  if (!games) return { p: NaN, lo: NaN, hi: NaN, n: 0 };
  const p = (wins + draws / 2) / games;
  const z2 = Z95 * Z95, n = games;
  const center = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { p, lo: center - half, hi: center + half, n };
}

// in：点估计在区间内；out：整个 95% 区间都在区间外（统计上确定越界）；unsure：其余
function classify(r, band = BAND) {
  if (r.p >= band[0] && r.p <= band[1]) return 'in';
  if (r.hi < band[0] || r.lo > band[1]) return 'out';
  return 'unsure';
}

function prng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = { BAND, GATE, allCombos, rate, classify, prng };
