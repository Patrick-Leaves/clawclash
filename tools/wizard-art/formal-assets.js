'use strict';

// 正式像素资产离线检查器：只读 PNG，不启动浏览器、不读时间、不改文件。
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../../games/wizard/pixel_validate');

const ROOT = path.join(__dirname, '../../games/wizard/public/sprites');
const ARENA = Object.freeze({ left: 48, right: 592, top: 120, bottom: 276 });
const EXPECTED = Object.freeze({
  'scene-back': [640, 360, 1, 640, 360],
  'scene-arena': [640, 360, 1, 640, 360],
  'scene-environment': [640, 360, 1, 640, 360],
  'scene-front': [640, 360, 1, 640, 360],
  wizard: [512, 96, 8, 64, 96],
  fireball: [512, 64, 8, 64, 64],
  impact: [576, 96, 6, 96, 96],
});

function alphaStats(rgba) {
  const alpha = { opaque: 0, transparent: 0, partial: 0 };
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    if (a === 255) alpha.opaque++;
    else if (a === 0) alpha.transparent++;
    else alpha.partial++;
  }
  return alpha;
}

function checkAsset(file, kind) {
  const result = { file, width: 0, height: 0, frames: 0, alpha: { opaque: 0, transparent: 0, partial: 0 }, colors: 0, errors: [] };
  let info;
  try { info = parsePng(fs.readFileSync(file)); }
  catch (error) {
    result.errors.push(`文件不存在或无法读取：${error.message || error}`);
    return result;
  }
  result.width = info.width;
  result.height = info.height;
  result.colors = info.colors;
  result.alpha = alphaStats(info.rgba);
  const expected = EXPECTED[kind];
  if (!expected) { result.errors.push(`未知正式资产类型：${kind}`); return result; }
  const [width, height, frames, frameWidth] = expected;
  result.frames = kind.startsWith('scene-') ? 1 : Math.floor(info.width / frameWidth);
  if (info.width !== width || info.height !== height) result.errors.push(`尺寸应为 ${width}×${height}`);
  if (result.frames !== frames) result.errors.push(`帧数应为 ${frames}`);
  if (kind === 'scene-back' && result.alpha.transparent) result.errors.push('远景层必须全幅不透明');
  if (kind === 'scene-arena') {
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      const inside = x >= ARENA.left && x <= ARENA.right && y >= ARENA.top && y <= ARENA.bottom;
      if (!inside && info.rgba[(y * info.width + x) * 4 + 3] !== 0) {
        result.errors.push(`战台外必须透明：${x},${y}`);
        y = info.height;
        break;
      }
    }
  }
  if (kind === 'scene-environment') {
    for (let y = ARENA.top; y <= ARENA.bottom; y++) for (let x = ARENA.left; x <= ARENA.right; x++) {
      if (info.rgba[(y * info.width + x) * 4 + 3] !== 0) {
        result.errors.push(`环境层交战安全区被遮挡：${x},${y}`);
        y = ARENA.bottom + 1;
        break;
      }
    }
  }
  if (kind === 'scene-front') {
    for (let y = ARENA.top; y <= ARENA.bottom; y++) for (let x = ARENA.left; x <= ARENA.right; x++) {
      if (info.rgba[(y * info.width + x) * 4 + 3] !== 0) { result.errors.push(`前景安全区被遮挡：${x},${y}`); return result; }
    }
  }
  if (kind === 'wizard') {
    for (let frame = 0; frame < frames; frame++) {
      let bottom = -1;
      for (let y = 95; y >= 0 && bottom < 0; y--) for (let x = 0; x < frameWidth; x++) {
        if (info.rgba[(y * info.width + frame * frameWidth + x) * 4 + 3] > 0) { bottom = y; break; }
      }
      if (bottom !== 92) result.errors.push(`第 ${frame} 帧脚底应为 y=92，实际 ${bottom}`);
    }
  }
  if (kind === 'fireball' || kind === 'impact') {
    const pivotY = kind === 'fireball' ? 32 : 64;
    for (let frame = 0; frame < frames; frame++) {
      const fw = kind === 'fireball' ? 64 : 96;
      let visible = false;
      for (let x = 0; x < fw; x++) if (info.rgba[(pivotY * info.width + frame * fw + x) * 4 + 3] > 0) { visible = true; break; }
      if (!visible) result.errors.push(`第 ${frame} 帧 pivot y=${pivotY} 无可见像素`);
    }
  }
  return result;
}

function kindOf(file) {
  const name = path.basename(file).toLowerCase();
  if (name === 'hall-formal-back.png') return 'scene-back';
  if (name === 'hall-formal-arena.png') return 'scene-arena';
  if (name === 'hall-formal-environment.png') return 'scene-environment';
  if (name === 'hall-formal-front.png') return 'scene-front';
  if (/^wizard-formal-\d{2}\.png$/.test(name)) return 'wizard';
  if (name === 'spell-fireball-formal.png') return 'fireball';
  if (name === 'impact-fireball-formal.png') return 'impact';
  return null;
}

function runtimeFiles() {
  return [
    'hall-formal-back.png', 'hall-formal-arena.png', 'hall-formal-environment.png', 'hall-formal-front.png',
    'wizard-formal-01.png', 'wizard-formal-02.png', 'spell-fireball-formal.png', 'impact-fireball-formal.png',
  ].map((name) => path.join(ROOT, name));
}

function checkBatch(files = runtimeFiles()) { return files.map((file) => checkAsset(file, kindOf(file))); }

module.exports = { ROOT, ARENA, EXPECTED, kindOf, runtimeFiles, checkAsset, checkBatch };
