'use strict';
// 任务 2：离线生成的 640×360 像素决斗厅背景/前景图契约。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parsePng } = require('../games/wizard/pixel_validate');

const SPRITES = path.join(__dirname, '..', 'games', 'wizard', 'public', 'sprites');
const HALL = require('../tools/wizard-art/hall');
const { PALETTE, LAYOUT } = HALL;
const NIGHT = new Set(['#0b0e1a', '#151a2e', '#232a45']);
const PALETTE_SET = new Set(PALETTE);

function hexOf(r, g, b) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
function proj(x, y) {
  return [LAYOUT.ORIGIN_X + (x - y) * (LAYOUT.TILE_W / 2), LAYOUT.ORIGIN_Y + (x + y) * (LAYOUT.TILE_H / 2)];
}
function readPng(name) {
  const file = path.join(SPRITES, name);
  assert.ok(fs.existsSync(file), `缺少入库文件 ${file}`);
  return parsePng(fs.readFileSync(file));
}
function alphaAt(info, x, y) {
  return info.rgba[(y * info.width + x) * 4 + 3];
}
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

test('生成器接口与 LAYOUT 固定值', () => {
  assert.deepEqual(LAYOUT, { RAW_W: 640, RAW_H: 360, TILE_W: 32, TILE_H: 16, ORIGIN_X: 224, ORIGIN_Y: 100 });
  assert.equal(typeof HALL.renderBack, 'function');
  assert.equal(typeof HALL.renderFront, 'function');
  assert.equal(typeof HALL.generate, 'function');
  const back = HALL.renderBack();
  const front = HALL.renderFront();
  assert.equal(back.length, 640 * 360 * 4);
  assert.equal(front.length, 640 * 360 * 4);
  assert.deepEqual(proj(0, 0), [224, 100]);
  assert.deepEqual(proj(18, 6), [416, 292]);
});

test('两张图尺寸正确且只用 32 色', () => {
  assert.equal(PALETTE.length, 32);
  assert.equal(PALETTE_SET.size, 32);
  for (const c of PALETTE) assert.match(c, /^#[0-9a-f]{6}$/);
  for (const name of ['hall-back.png', 'hall-front.png']) {
    const info = readPng(name);
    assert.deepEqual([info.width, info.height], [640, 360], name);
    for (let i = 0; i < info.rgba.length; i += 4) {
      const a = info.rgba[i + 3];
      assert.ok(a === 0 || a === 255, `${name} 出现半透明像素 alpha=${a}`);
      if (a === 255) {
        const hex = hexOf(info.rgba[i], info.rgba[i + 1], info.rgba[i + 2]);
        assert.ok(PALETTE_SET.has(hex), `${name} 第 ${i / 4} 像素颜色 ${hex} 不在 32 色板`);
      }
    }
  }
});

test('背景不透明、前景不遮舞台菱形及巫师区', () => {
  const back = readPng('hall-back.png');
  for (let i = 3; i < back.rgba.length; i += 4) assert.equal(back.rgba[i], 255);
  const front = readPng('hall-front.png');
  for (let cy = 0; cy < 6; cy++) for (let cx = 0; cx < 18; cx++) {
    const [sx, sy] = proj(cx + 0.5, cy + 0.5);
    assert.equal(Number.isInteger(sx) && Number.isInteger(sy), true);
    for (let up = 0; up <= 56; up++) {
      assert.equal(alphaAt(front, sx, sy - up), 0, `前景遮住舞台格心上方 (${sx},${sy - up})`);
    }
  }
  // 菱形外扩 4px 必须同样全透明（按屏幕近似欧氏距离判断）。
  const pts = [[224, 100], [512, 244], [416, 292], [128, 148]];
  for (let y = 0; y < 360; y++) for (let x = 0; x < 640; x++) {
    const u = ((x - 224) + 2 * (y - 100)) / 32, v = (2 * (y - 100) - (x - 224)) / 32;
    const inside = u >= 0 && u <= 18 && v >= 0 && v <= 6;
    let near = inside;
    for (let k = 0; k < 4 && !near; k++) {
      const a = pts[k], b = pts[(k + 1) % 4];
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= 4) near = true;
    }
    if (near) assert.equal(alphaAt(front, x, y), 0, `前景遮住菱形外扩区 (${x},${y})`);
  }
});

test('生成确定且体积小', () => {
  const dirs = [fs.mkdtempSync(path.join(os.tmpdir(), 'wz-hall-a-')), fs.mkdtempSync(path.join(os.tmpdir(), 'wz-hall-b-'))];
  try {
    const names = HALL.generate(dirs[0]);
    assert.deepEqual(names, ['hall-back.png', 'hall-front.png']);
    HALL.generate(dirs[1]);
    for (const name of names) {
      const a = fs.readFileSync(path.join(dirs[0], name));
      const b = fs.readFileSync(path.join(dirs[1], name));
      assert.deepEqual(a, b, `${name} 两次生成字节不同`);
      assert.deepEqual(a, fs.readFileSync(path.join(SPRITES, name)), `${name} 与入库文件不同，请重新运行 node tools/wizard-art/hall.js`);
      assert.ok(a.length < 80 * 1024, `${name} ${(a.length / 1024).toFixed(1)}KB ≥ 80KB`);
    }
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('地面延伸到画面底部且不是纯夜空', () => {
  const back = readPng('hall-back.png');
  let ground = 0;
  for (let y = 300; y < 360; y++) for (let x = 0; x < 640; x++) {
    const i = (y * 640 + x) * 4;
    if (!NIGHT.has(hexOf(back.rgba[i], back.rgba[i + 1], back.rgba[i + 2]))) ground++;
  }
  const ratio = ground / (60 * 640);
  assert.ok(ratio > 0.3, `第 300–359 行非夜空色占比 ${(ratio * 100).toFixed(1)}% ≤ 30%`);
});

test('舞台外圈地面比台面暗（舞台不融进地面）', () => {
  const back = readPng('hall-back.png');
  const [cx, cy] = proj(9, 3);                    // 菱形中心，取台面底色
  const ci = (cy * 640 + cx) * 4;
  const stageHex = hexOf(back.rgba[ci], back.rgba[ci + 1], back.rgba[ci + 2]);
  assert.equal(stageHex, '#4a4f63', '菱形中心应是台面底色');
  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const stageLum = lum(back.rgba[ci], back.rgba[ci + 1], back.rgba[ci + 2]);
  const pts = [[224, 100], [512, 244], [416, 292], [128, 148]];
  let sum = 0, count = 0;
  for (let y = 98; y < 360; y++) for (let x = 0; x < 640; x++) {
    const u = ((x - 224) + 2 * (y - 100)) / 32, v = (2 * (y - 100) - (x - 224)) / 32;
    if (u >= 0 && u <= 18 && v >= 0 && v <= 6) continue;
    let d = Infinity;
    for (let k = 0; k < 4; k++) {
      const a = pts[k], b = pts[(k + 1) % 4];
      d = Math.min(d, distToSegment(x, y, a[0], a[1], b[0], b[1]));
    }
    if (d < 8 || d > 24) continue;                // 只取菱形外 8–24px 的一圈地面
    const o = (y * 640 + x) * 4;
    sum += lum(back.rgba[o], back.rgba[o + 1], back.rgba[o + 2]);
    count++;
  }
  assert.ok(count > 2000, `外圈地面样本太少：${count}`);
  const ringLum = sum / count;
  assert.ok(ringLum < stageLum,
    `外圈地面平均亮度 ${ringLum.toFixed(1)} 不低于台面 ${stageLum.toFixed(1)}（舞台会融进地面）`);
});
