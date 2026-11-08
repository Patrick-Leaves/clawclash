'use strict';

// 任务 3：横向 640×360 决斗厅背景与前景。
// 只使用整数像素和固定色板，运行多次得到完全相同的 PNG；不依赖浏览器、时间或随机数。
const fs = require('node:fs');
const path = require('node:path');
const { encodePng, parsePng } = require('../../games/wizard/pixel_validate');

const WIDTH = 640;
const HEIGHT = 360;
const ARENA = Object.freeze({ left: 48, right: 592, back: 120, front: 276 });
const SAFE = Object.freeze({ left: 48, right: 592, top: 120, bottom: 276 });
const PALETTE = Object.freeze([
  '#0b0e1a', '#151a2e', '#232a45', '#343e63', '#4a4f63', '#62677d', '#7d8299',
  '#5c3a24', '#8a5a36', '#b88555', '#c99a2e', '#2e7dff', '#5cc8ff', '#a8ecff', '#e6fbff',
  '#ff3b3b', '#ff7a1a', '#ffb02e', '#ffe066', '#d8e2f0', '#ffd84a', '#ffffff',
]);
const RGB = new Map(PALETTE.map((hex) => [hex, [
  parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
]]));
const OUT = path.join(__dirname, '../../games/wizard/public/sprites');

function canvas(fill = null) {
  const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
  function dot(x, y, color, alpha = 255) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const i = (y * WIDTH + x) * 4;
    if (alpha === 0) { rgba[i] = rgba[i + 1] = rgba[i + 2] = rgba[i + 3] = 0; return; }
    const rgb = RGB.get(color);
    if (!rgb) throw new Error(`未登记的颜色 ${color}`);
    rgba[i] = rgb[0]; rgba[i + 1] = rgb[1]; rgba[i + 2] = rgb[2]; rgba[i + 3] = alpha;
  }
  function rect(x, y, w, h, color, alpha = 255) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) dot(xx, yy, color, alpha);
  }
  if (fill) rect(0, 0, WIDTH, HEIGHT, fill);
  return { rgba, dot, rect };
}

function drawBack() {
  const c = canvas('#0b0e1a');
  // 夜空与石墙：横向构图让舞台上沿成为稳定的水平长边。
  c.rect(0, 0, WIDTH, 40, '#0b0e1a');
  c.rect(0, 40, WIDTH, 40, '#151a2e');
  c.rect(0, 80, WIDTH, 40, '#232a45');
  for (let x = 0; x < WIDTH; x += 32) c.rect(x, 112, 28, 8, '#343e63');
  c.rect(0, 116, WIDTH, 4, '#0b0e1a');
  // 横向舞台活动区，保留 48px 左右边界供角色投影。
  c.rect(0, 120, WIDTH, 156, '#343e63');
  c.rect(0, 120, WIDTH, 2, '#a8ecff');
  c.rect(0, 274, WIDTH, 2, '#0b0e1a');
  for (let y = 136; y < 276; y += 16) c.rect(48, y, 544, 1, y % 32 ? '#4a4f63' : '#62677d');
  for (let x = 48; x <= 592; x += 68) {
    c.rect(x, 120, 2, 156, '#4a4f63');
    c.rect(x + 2, 120, 1, 156, '#62677d');
  }
  c.rect(318, 120, 4, 156, '#5cc8ff');
  c.rect(320, 188, 1, 20, '#ffe066');
  // 台下地面向底部逐级变暗，覆盖整幅画面，不留下悬空黑缝。
  c.rect(0, 276, WIDTH, 20, '#343e63');
  c.rect(0, 296, WIDTH, 24, '#232a45');
  c.rect(0, 320, WIDTH, 40, '#151a2e');
  for (let x = 0; x < WIDTH; x += 48) {
    c.rect(x, 296, 1, 64, '#0b0e1a');
    c.rect(x + 24, 320, 1, 40, '#232a45');
  }
  // 两侧石柱与灯座，避免长边采样出现斜向边缘。
  for (const x of [24, 616]) {
    c.rect(x - 10, 150, 20, 126, '#4a4f63');
    c.rect(x - 8, 150, 3, 126, '#7d8299');
    c.rect(x + 7, 150, 2, 126, '#232a45');
    c.rect(x - 14, 144, 28, 6, '#62677d');
  }
  for (const x of [96, 544]) {
    c.rect(x - 2, 72, 4, 48, '#8a5a36');
    c.rect(x - 4, 68, 8, 4, '#c99a2e');
    c.rect(x - 7, 116, 14, 4, '#62677d');
  }
  // 远景少量固定星点。
  for (const [x, y, color] of [[52, 22, '#e6fbff'], [148, 61, '#d8e2f0'], [286, 18, '#a8ecff'], [414, 56, '#ffe066'], [574, 24, '#d8e2f0']]) c.rect(x, y, 2, 2, color);
  return c.rgba;
}

function drawFront() {
  const c = canvas();
  // 中央舞台安全区完全透明；前景只占最底部和左右边缘。
  c.rect(0, 312, WIDTH, 4, '#b88555');
  c.rect(0, 316, WIDTH, 3, '#8a5a36');
  c.rect(0, 319, WIDTH, 2, '#0b0e1a');
  for (let x = 20; x < WIDTH; x += 48) {
    c.rect(x, 316, 4, 44, '#5c3a24');
    c.rect(x + 4, 316, 1, 44, '#b88555');
  }
  c.rect(0, 248, 28, 112, '#4a4f63');
  c.rect(28, 248, 4, 112, '#7d8299');
  c.rect(612, 248, 28, 112, '#4a4f63');
  c.rect(608, 248, 4, 112, '#343e63');
  for (const x of [96, 544]) {
    c.rect(x - 10, 338, 20, 22, '#4a4f63');
    c.rect(x - 10, 338, 20, 2, '#62677d');
    c.rect(x - 12, 336, 24, 2, '#0b0e1a');
  }
  return c.rgba;
}

function generate(outDir = OUT) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = [
    ['hall-horizontal-back.png', drawBack()],
    ['hall-horizontal-front.png', drawFront()],
  ];
  for (const [name, rgba] of files) fs.writeFileSync(path.join(outDir, name), encodePng(WIDTH, HEIGHT, rgba));
  return files.map(([name]) => name);
}

function checkAsset(file, kind = null) {
  const info = parsePng(fs.readFileSync(file));
  const frames = kind === 'back' || kind === 'front' ? 1
    : kind === 'impact-hd' ? 6
      : kind === 'wizard-hd' ? 4
    : info.height === 96 && info.width % 64 === 0 ? info.width / 64
      : info.height === 64 && info.width % 64 === 0 ? info.width / 64
      : info.height === 48 && info.width % 32 === 0 ? info.width / 32
        : info.height === 32 && info.width % 48 === 0 ? info.width / 48 : 1;
  const alpha = { opaque: 0, transparent: 0, partial: 0 };
  for (let i = 3; i < info.rgba.length; i += 4) {
    const a = info.rgba[i];
    if (a === 255) alpha.opaque++; else if (a === 0) alpha.transparent++; else alpha.partial++;
  }
  const errors = [];
  if ((kind === 'back' || kind === 'front') && (info.width !== WIDTH || info.height !== HEIGHT)) errors.push(`尺寸应为 ${WIDTH}×${HEIGHT}`);
  if (kind === 'back' && alpha.transparent) errors.push(`背景存在 ${alpha.transparent} 个透明像素`);
  if (kind === 'front') {
    for (let y = SAFE.top; y <= SAFE.bottom; y++) for (let x = SAFE.left; x <= SAFE.right; x++) {
      if (info.rgba[(y * info.width + x) * 4 + 3] !== 0) { errors.push(`前景安全区被遮挡：${x},${y}`); y = SAFE.bottom + 1; break; }
    }
  }
  const expected = {
    'wizard-hd': [256, 96, 4, 64, 92],
    'fireball-hd': [512, 64, 8, 64, 32],
    'impact-hd': [576, 96, 6, 96, 64],
  }[kind];
  if (expected) {
    const [width, height, expectedFrames, frameWidth, anchorY] = expected;
    if (info.width !== width || info.height !== height) errors.push(`尺寸应为 ${width}×${height}`);
    if (frames !== expectedFrames) errors.push(`帧数应为 ${expectedFrames}`);
    for (let frame = 0; frame < expectedFrames; frame++) {
      if (kind === 'fireball-hd' || kind === 'impact-hd') {
        let hasPivot = false;
        for (let x = 0; x < frameWidth; x++) if (info.rgba[(anchorY * info.width + frame * frameWidth + x) * 4 + 3] > 0) hasPivot = true;
        if (!hasPivot) errors.push(`第 ${frame} 帧 pivot y=${anchorY} 无可见像素`);
        continue;
      }
      let bottom = -1;
      for (let y = height - 1; y >= 0 && bottom < 0; y--) {
        for (let x = 0; x < frameWidth; x++) {
          if (info.rgba[(y * info.width + frame * frameWidth + x) * 4 + 3] > 0) { bottom = y; break; }
        }
      }
      if (bottom !== anchorY) errors.push(`第 ${frame} 帧锚点 y 应为 ${anchorY}，实际 ${bottom}`);
    }
  }
  return { file, width: info.width, height: info.height, frames, colors: info.colors, alpha, anchors: { arena: ARENA, safe: SAFE }, errors };
}

if (require.main === module) {
  const files = generate();
  console.log(`已生成 ${files.length} 张横向战场 PNG：${files.join('、')}`);
}

module.exports = { WIDTH, HEIGHT, ARENA, SAFE, PALETTE, drawBack, drawFront, generate, checkAsset };
