'use strict';
// 任务 2：离线生成 640×360 的 32 色像素决斗厅背景（hall-back）与前景（hall-front）。
// 写法对齐 tools/wizard-art/gen.js：像素缓冲 + 整数几何，无随机数、无系统时间，输出可重复。
// 运行 node tools/wizard-art/hall.js 写出两张 PNG 到 games/wizard/public/sprites/。
const fs = require('fs');
const path = require('path');
const { encodePng } = require('../../games/wizard/pixel_validate');

const LAYOUT = { RAW_W: 640, RAW_H: 360, TILE_W: 32, TILE_H: 16, ORIGIN_X: 224, ORIGIN_Y: 100 };
const PALETTE = [
  '#0b0e1a', '#151a2e', '#232a45', '#343e63',
  '#4a4f63', '#62677d', '#7d8299', '#9a9fb5',
  '#3b2418', '#5c3a24', '#8a5a36', '#b88555',
  '#f2c9a0', '#d9a074', '#a8724c', '#6e4630',
  '#ff3b3b', '#ff7a1a', '#ffb02e', '#ffe066',
  '#2e7dff', '#5cc8ff', '#a8ecff', '#e6fbff',
  '#7b3fe4', '#b46cff', '#ff6fc8', '#2a2f7a',
  '#ffffff', '#d8e2f0', '#ffd84a', '#c99a2e',
];
const OUT = path.join(__dirname, '../../games/wizard/public/sprites');
const RGB = new Map(PALETTE.map((hex) => [hex, [
  parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
]]));
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]
  .map((row) => row.map((v) => (v + 0.5) / 16));
// 地砖由程序绘制；背景只给台面铺底色，并画 8px 石台侧面。
// 台面底色 #4a4f63 只属于舞台；地面从紧贴舞台的 #343e63 向外逐级压暗，舞台因此是最亮的“地面”。
const STAGE_TOP = '#4a4f63';
const FLOOR_RAMP = ['#343e63', '#232a45', '#151a2e', '#0b0e1a'];
const FLOOR_STEPS = [6.5, 10, 14];          // 距舞台菱形的距离阈值（单位：一格）
const POLE_BASE_Y = 166;
const BRAZIER_BOTTOM = 359;
const BRAZIER_BOWL_TOP = BRAZIER_BOTTOM - 35;
// 任务 3 画旗/火苗要对齐的锚点；渲染时直接复用这些值，避免两处坐标漂移。
const ANCHORS = {
  poles: [{ x: 56, yTop: 54 }, { x: 584, yTop: 54 }],
  braziers: [{ cx: 216, bowlTop: BRAZIER_BOWL_TOP }, { cx: 424, bowlTop: BRAZIER_BOWL_TOP }],
};

function hash(x, y, seed = 0) {
  let n = Math.imul(x + 1013, 374761393) ^ Math.imul(y + 2027, 668265263) ^ Math.imul(seed + 1, 2246822519);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return (n ^ (n >>> 16)) >>> 0;
}
function dither(a, b, t, x, y) { return t > BAYER[y & 3][x & 3] ? b : a; }

function canvas(w, h, fill) {
  const rgba = Buffer.alloc(w * h * 4);
  if (fill) {
    const c = RGB.get(fill);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
    }
  }
  function dot(x, y, hex) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const c = RGB.get(hex);
    if (!c) throw new Error(`未登记的颜色 ${hex}`);
    const i = (y * w + x) * 4;
    rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
  }
  function rect(x, y, width, height, hex) {
    for (let yy = y; yy < y + height; yy++) for (let xx = x; xx < x + width; xx++) dot(xx, yy, hex);
  }
  return { rgba, w, h, dot, rect };
}

// —— 远景：夜空色带 + 星点 ———————————————————————————————
function drawSky(c) {
  for (let y = 0; y < 92; y++) for (let x = 0; x < c.w; x++) {
    let col;
    if (y < 8) col = '#0b0e1a';
    else if (y < 20) col = dither('#0b0e1a', '#151a2e', (y - 8) / 12, x, y);
    else if (y < 30) col = '#151a2e';
    else if (y < 44) col = dither('#151a2e', '#232a45', (y - 30) / 14, x, y);
    else col = '#232a45';
    c.dot(x, y, col);
  }
}
function drawStars(c) {
  for (let y = 1; y < 92; y++) for (let x = 0; x < c.w; x++) {
    const h = hash(x, y, 7);
    if (h % 223 !== 0) continue;
    const m = h % 100;
    const col = m < 4 ? '#ffffff' : m < 22 ? '#d8e2f0' : m < 58 ? '#9a9fb5' : '#343e63';
    c.dot(x, y, col);
    if (m < 3) { c.dot(x + 1, y, '#9a9fb5'); c.dot(x, y - 1, '#9a9fb5'); c.dot(x - 1, y, '#343e63'); }
  }
}

// —— 两排拱形高窗 + 柱廊 ———————————————————————————————
const WINDOWS = [
  ...Array.from({ length: 6 }, (_, i) => ({ cx: 56 + i * 104, top: 2, w: 32, h: 26, arch: 9, upper: true })),
  ...Array.from({ length: 5 }, (_, i) => ({ cx: 96 + i * 112, top: 42, w: 58, h: 48, arch: 18, upper: false })),
];
function inOpening(win, x, y) {
  const half = win.w / 2;
  if (x < win.cx - half || x > win.cx + half || y < win.top || y > win.top + win.h) return false;
  const spring = win.top + win.arch;
  if (y >= spring) return true;
  const dx = (x - win.cx) / half, dy = (spring - y) / win.arch;
  return dx * dx + dy * dy <= 1;
}
function openingAt(x, y) { return WINDOWS.some((win) => inOpening(win, x, y)); }

function wallPixel(x, y) {
  const row = Math.floor(y / 24), off = (row & 1) * 24;
  const col = Math.floor((x + off) / 48), lx = (x + off) % 48, ly = y % 24;
  if (ly === 0 || lx === 0) return '#0b0e1a';      // 灰缝
  if (ly <= 2) return '#232a45';                    // 每块石上沿受光
  if (ly > 4 && ly < 9 && lx > 5 && lx < 24 && hash(col, row, 31) % 9 === 0) return '#232a45';
  return '#151a2e';
}
function drawWall(c) {
  for (let y = 0; y < 92; y++) for (let x = 0; x < c.w; x++) {
    if (!openingAt(x, y)) c.dot(x, y, wallPixel(x, y));
  }
}
function drawWindow(c, win) {
  const half = win.w / 2, spring = win.top + win.arch, bottom = win.top + win.h;
  const x0 = Math.floor(win.cx - half) - 3, x1 = Math.ceil(win.cx + half) + 3;
  // 玻璃下缘的暖光（仍是夜空色板，用抖动点收边）。
  for (let y = bottom - 5; y <= bottom; y++) {
    const t = (y - (bottom - 5)) / 6;
    for (let x = -half; x <= half; x++) {
      if (inOpening(win, win.cx + x, y)) c.dot(win.cx + x, y, dither('#232a45', '#343e63', t, win.cx + x, y));
    }
  }
  for (let y = win.top - 3; y <= bottom + 3; y++) for (let x = x0; x <= x1; x++) {
    if (inOpening(win, x, y)) {
      // 玻璃内缘 1px 暗描边，让窗洞从石墙里“凹”进去。
      if (!inOpening(win, x - 1, y) || !inOpening(win, x + 1, y)
        || !inOpening(win, x, y - 1) || !inOpening(win, x, y + 1)) c.dot(x, y, '#0b0e1a');
      continue;
    }
    let d = 9;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      if (!inOpening(win, x + dx, y + dy)) continue;
      const dd = Math.max(Math.abs(dx), Math.abs(dy));
      if (dd < d) d = dd;
    }
    if (d > 2) continue;
    if (d === 2) c.dot(x, y, '#0b0e1a');
    else c.dot(x, y, (x <= win.cx || y <= spring) ? '#62677d' : '#4a4f63');
  }
  // 玻璃下缘的暖光已在上方铺设，这里只画描边与窗棂。
  const bars = win.upper ? [0] : [-Math.floor(win.w / 6), Math.floor(win.w / 6)];
  for (const off of bars) for (let y = win.top; y <= bottom; y++) {
    if (inOpening(win, win.cx + off, y)) c.dot(win.cx + off, y, '#0b0e1a');
  }
  for (const ry of [spring, Math.round(win.top + win.h * 0.7)]) {
    for (let x = -half; x <= half; x++) if (inOpening(win, win.cx + x, ry)) c.dot(win.cx + x, ry, '#0b0e1a');
  }
  // 窗台：亮面 + 阴影 + 暗描边。
  const sx = Math.floor(win.cx - half) - 4, sy = bottom + 1;
  c.rect(sx, sy, win.w + 8, 1, '#62677d');
  c.rect(sx, sy + 1, win.w + 8, 1, '#4a4f63');
  c.rect(sx, sy + 2, win.w + 8, 1, '#0b0e1a');
}
function drawPlinth(c) {
  c.rect(0, 92, c.w, 1, '#343e63');
  c.rect(0, 93, c.w, 4, '#232a45');
  c.rect(0, 97, c.w, 1, '#0b0e1a');
  for (let x = 0; x < c.w; x += 32) c.rect(x, 93, 1, 5, '#0b0e1a');
}
function drawColumn(c, cx) {
  c.rect(cx - 11, 28, 22, 1, '#0b0e1a');
  c.rect(cx - 10, 29, 20, 2, '#7d8299');
  c.rect(cx - 10, 31, 20, 5, '#62677d');
  c.rect(cx - 10, 36, 20, 1, '#343e63');
  c.rect(cx - 8, 37, 1, 51, '#0b0e1a');
  c.rect(cx - 7, 37, 1, 51, '#9a9fb5');
  c.rect(cx - 6, 37, 2, 51, '#7d8299');
  c.rect(cx - 4, 37, 7, 51, '#4a4f63');
  c.rect(cx + 3, 37, 3, 51, '#343e63');
  c.rect(cx + 6, 37, 1, 51, '#0b0e1a');
  c.rect(cx - 11, 88, 22, 1, '#0b0e1a');
  c.rect(cx - 10, 89, 20, 2, '#7d8299');
  c.rect(cx - 10, 91, 20, 5, '#4a4f63');
  c.rect(cx - 10, 96, 20, 2, '#343e63');
  c.rect(cx - 11, 89, 1, 9, '#0b0e1a');
  c.rect(cx + 10, 89, 1, 9, '#0b0e1a');
}
const COLUMNS = [33, 264, 376, 606];

// —— 中景看台阶梯（木椅 + 石阶梯） ——————————————————————
function drawStand(c, tiers) {
  for (const t of tiers) {
    const w = t.x1 - t.x0;
    c.rect(t.x0, t.y - 9, w, 2, '#3b2418');
    c.rect(t.x0, t.y - 7, w, 3, '#5c3a24');
    c.rect(t.x0, t.y - 7, w, 1, '#8a5a36');
    c.rect(t.x0, t.y - 4, w, 4, '#3b2418');
    c.rect(t.x0, t.y - 4, w, 1, '#8a5a36');
    for (let x = t.x0 + 7; x < t.x1 - 5; x += 22) c.rect(x, t.y - 6, 1, 2, '#0b0e1a');
    c.rect(t.x0, t.y, w, 2, '#62677d');
    c.rect(t.x0, t.y + 2, w, 8, '#4a4f63');
    c.rect(t.x0, t.y + 2, 1, 8, '#7d8299');
    c.rect(t.x0, t.y + 8, w, 2, '#343e63');
    c.rect(t.x0, t.y + 10, w, 1, '#0b0e1a');
    c.rect(t.x1 - 1, t.y - 9, 1, 20, '#343e63');
  }
}
const STANDS = {
  left: [{ x0: 0, x1: 62, y: 108 }, { x0: 0, x1: 84, y: 124 }, { x0: 0, x1: 104, y: 140 }],
  right: [{ x0: 578, x1: 640, y: 108 }, { x0: 556, x1: 640, y: 124 }, { x0: 534, x1: 640, y: 140 }],
};

// —— 旗杆（只留杆与基座，旗面由程序动画绘制） ————————————————
function drawPole(c, x, topY, baseY) {
  c.rect(x - 10, baseY - 9, 20, 1, '#0b0e1a');
  c.rect(x - 9, baseY - 8, 18, 2, '#62677d');
  c.rect(x - 9, baseY - 6, 18, 5, '#4a4f63');
  c.rect(x - 9, baseY - 1, 18, 1, '#0b0e1a');
  const bottom = baseY - 8, len = bottom - (topY + 4);
  c.rect(x - 2, topY + 4, 4, len, '#8a5a36');
  c.rect(x - 2, topY + 4, 1, len, '#b88555');
  c.rect(x + 2, topY + 4, 1, len, '#3b2418');
  c.rect(x - 3, topY + 4, 1, len, '#0b0e1a');
  c.rect(x + 3, topY + 4, 1, len, '#0b0e1a');
  c.rect(x - 1, topY, 3, 4, '#c99a2e');
  c.rect(x - 2, topY + 3, 5, 1, '#0b0e1a');
  c.dot(x, topY - 1, '#ffd84a');
  c.rect(x - 3, topY + 18, 7, 1, '#c99a2e');
  c.rect(x - 3, topY + 34, 7, 1, '#c99a2e');
}

// —— 地面：与舞台同一套等距网格，2 格一块石板，整块取色；离舞台菱形越远越暗 ——
function floorDistance(u, v) {
  const du = Math.max(0, -u, u - 18), dv = Math.max(0, -v, v - 6);
  return Math.hypot(du, dv);                // 单位：一格（tile）
}
function drawFloor(c) {
  for (let y = 98; y < c.h; y++) for (let x = 0; x < c.w; x++) {
    const u = ((x - 224) + 2 * (y - 100)) / 32, v = (2 * (y - 100) - (x - 224)) / 32;
    const iu = Math.floor(u / 2), iv = Math.floor(v / 2);
    const fu = u / 2 - iu, fv = v / 2 - iv;
    const seam = fu < 0.04 || fv < 0.04;
    const n = (hash(iu, iv, 53) % 1000) / 1000;
    const uc = iu * 2 + 1, vc = iv * 2 + 1;
    const sy = 100 + 8 * (uc + vc);
    const dist = floorDistance(uc, vc);
    let val = dist < FLOOR_STEPS[0] ? 0 : dist < FLOOR_STEPS[1] ? 1 : dist < FLOOR_STEPS[2] ? 2 : 3;
    val += (n - 0.5) * 0.3;                 // 每块石板最多 ±0.15 档，避免地面像拼布
    if (sy < 106) val += 0.7;               // 靠墙一圈接触阴影
    if (seam) val += 0.7;                    // 石板缝降一档
    const idx = Math.max(0, Math.min(FLOOR_RAMP.length - 1, Math.round(val)));
    c.dot(x, y, FLOOR_RAMP[idx]);
  }
}

// —— 舞台：菱形纯底色 + 后缘 1px 描边 + 两条前缘的 8px 石台侧面 + 落地接触阴影 ——
function drawStage(c) {
  for (let y = 100; y <= 292; y++) for (let x = 128; x <= 512; x++) {
    const u = ((x - 224) + 2 * (y - 100)) / 32, v = (2 * (y - 100) - (x - 224)) / 32;
    if (u >= 0 && u <= 18 && v >= 0 && v <= 6) c.dot(x, y, STAGE_TOP);
  }
  // 后面两条边压 1px #0b0e1a，让台面轮廓从地面里“切”出来。
  for (let x = 224; x <= 512; x++) c.dot(x, 100 + Math.round((x - 224) / 2), '#0b0e1a');
  for (let x = 128; x < 224; x++) c.dot(x, 100 + Math.round((224 - x) / 2), '#0b0e1a');
  // 前面两条边的石台侧面：左面受光（#62677d），右面背光（#343e63）；每 24px 一道石缝。
  const LEFT_FACE = ['#0b0e1a', '#9a9fb5', '#62677d', '#62677d', '#62677d', '#62677d', '#62677d', '#62677d', '#4a4f63', '#0b0e1a'];
  const RIGHT_FACE = ['#0b0e1a', '#4a4f63', '#343e63', '#343e63', '#343e63', '#343e63', '#343e63', '#343e63', '#232a45', '#0b0e1a'];
  const LEFT_SEAM = ['#0b0e1a', '#62677d', '#4a4f63', '#4a4f63', '#4a4f63', '#4a4f63', '#4a4f63', '#4a4f63', '#343e63', '#0b0e1a'];
  const RIGHT_SEAM = ['#0b0e1a', '#343e63', '#232a45', '#232a45', '#232a45', '#232a45', '#232a45', '#232a45', '#151a2e', '#0b0e1a'];
  for (let x = 128; x <= 512; x++) {
    const edge = x <= 416 ? 84 + x / 2 : 500 - x / 2;
    const y0 = Math.floor(edge), left = x <= 416, seam = x % 24 === 0;
    const face = left ? (seam ? LEFT_SEAM : LEFT_FACE) : (seam ? RIGHT_SEAM : RIGHT_FACE);
    for (let i = 0; i < face.length; i++) c.dot(x, y0 + 1 + i, face[i]);
    c.dot(x, y0 + 11, '#0b0e1a');                                 // 2~3px 落地接触阴影
    c.dot(x, y0 + 12, dither('#0b0e1a', '#151a2e', 0.5, x, y0));
    c.dot(x, y0 + 13, '#151a2e');
  }
  for (let d = 1; d <= 13; d++) { c.dot(127, 148 + d, '#0b0e1a'); c.dot(513, 244 + d, '#0b0e1a'); }
}

function renderBack() {
  const c = canvas(LAYOUT.RAW_W, LAYOUT.RAW_H, '#0b0e1a');
  drawSky(c);
  drawStars(c);
  drawWall(c);
  drawPlinth(c);
  for (const win of WINDOWS) drawWindow(c, win);
  drawFloor(c);
  for (const cx of COLUMNS) drawColumn(c, cx);
  drawStand(c, STANDS.left);
  drawStand(c, STANDS.right);
  for (const p of ANCHORS.poles) drawPole(c, p.x, p.yTop, POLE_BASE_Y);
  drawStage(c);
  return c.rgba;
}

// —— 前景：底部栏杆、两只火盆底座、左右下角半截柱；舞台与巫师区保持透明 ——
function drawBrazier(c, cx) {
  const bottom = BRAZIER_BOTTOM;
  c.rect(cx - 11, bottom - 7, 22, 8, '#4a4f63');
  c.rect(cx - 11, bottom - 7, 22, 1, '#62677d');
  c.rect(cx - 11, bottom, 22, 1, '#0b0e1a');
  c.rect(cx - 12, bottom - 8, 24, 1, '#0b0e1a');
  c.rect(cx - 4, bottom - 22, 8, 15, '#4a4f63');
  c.rect(cx - 4, bottom - 22, 1, 15, '#62677d');
  c.rect(cx + 3, bottom - 22, 1, 15, '#343e63');
  c.rect(cx - 5, bottom - 22, 1, 15, '#0b0e1a');
  c.rect(cx + 4, bottom - 22, 1, 15, '#0b0e1a');
  for (let y = bottom - 34; y < bottom - 21; y++) {
    const half = 12 - Math.floor((y - (bottom - 34)) * 7 / 12);
    for (let x = cx - half; x <= cx + half; x++) {
      const edge = x === cx - half || x === cx + half;
      let col;
      if (edge) col = '#0b0e1a';
      else if (y <= bottom - 33) col = '#7d8299';
      else if (y <= bottom - 30) col = '#232a45';
      else col = '#4a4f63';
      c.dot(x, y, col);
    }
  }
  c.rect(cx - 13, bottom - 35, 27, 1, '#0b0e1a');
}
function drawRail(c, x0, x1) {
  c.rect(x0, 312, x1 - x0, 1, '#b88555');
  c.rect(x0, 313, x1 - x0, 3, '#8a5a36');
  c.rect(x0, 316, x1 - x0, 1, '#3b2418');
  for (let x = x0 + 4; x < x1 - 4; x += 32) {
    c.rect(x - 1, 311, 16, 1, '#0b0e1a');
    c.rect(x, 312, 14, 3, '#8a5a36');
    c.rect(x, 315, 14, 1, '#0b0e1a');
    c.rect(x + 7, 316, 6, 44, '#5c3a24');
    c.rect(x + 7, 316, 1, 44, '#8a5a36');
    c.rect(x + 12, 316, 1, 44, '#3b2418');
    c.rect(x + 6, 316, 1, 44, '#0b0e1a');
    c.rect(x + 13, 316, 1, 44, '#0b0e1a');
    c.rect(x + 5, 356, 10, 3, '#4a4f63');
    c.rect(x + 5, 359, 10, 1, '#0b0e1a');
  }
}
function drawHalfColumn(c, left) {
  const x0 = left ? 0 : 604;
  const w = 36, x1 = x0 + w - 1;
  const outline = left ? x1 + 1 : x0 - 1;
  c.rect(x0, 244, w, 3, '#7d8299');
  c.rect(x0, 247, w, 6, '#62677d');
  c.rect(x0, 253, w, 2, '#4a4f63');
  c.rect(x0, 255, w, 102, '#4a4f63');
  c.rect(left ? x0 + 4 : x0 + 6, 244, 6, 113, '#9a9fb5');
  c.rect(left ? x0 + 10 : x0 + 12, 244, 8, 113, '#7d8299');
  c.rect(left ? x1 - 10 : x1 - 14, 244, 6, 113, '#343e63');
  c.rect(outline, 244, 1, 116, '#0b0e1a');
  c.rect(x0, 243, w, 1, '#0b0e1a');
  c.rect(x0, 256, w, 1, '#0b0e1a');
}

function renderFront() {
  const c = canvas(LAYOUT.RAW_W, LAYOUT.RAW_H, null);
  drawHalfColumn(c, true);
  drawHalfColumn(c, false);
  drawRail(c, 54, 170);
  drawRail(c, 470, 586);
  for (const b of ANCHORS.braziers) drawBrazier(c, b.cx);
  return c.rgba;
}

function generate(outDir = OUT) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = [['hall-back.png', renderBack()], ['hall-front.png', renderFront()]];
  for (const [name, rgba] of files) fs.writeFileSync(path.join(outDir, name), encodePng(LAYOUT.RAW_W, LAYOUT.RAW_H, rgba));
  return files.map(([name]) => name);
}

if (require.main === module) {
  const files = generate();
  console.log(`已生成 ${files.length} 张决斗厅背景：${OUT}（${files.join('、')}）`);
}

module.exports = { PALETTE, LAYOUT, ANCHORS, renderBack, renderFront, generate };
