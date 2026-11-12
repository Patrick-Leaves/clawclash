'use strict';

// 正式像素资产离线检查器：只读 PNG，不启动浏览器、不读时间、不改文件。
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../../games/wizard/pixel_validate');

const ROOT = path.join(__dirname, '../../games/wizard/public/sprites');
const FORMAL_SOURCE_MAX_PIXELS = 4 * 1024 * 1024;
const ARENA = Object.freeze({ left: 48, right: 592, top: 120, bottom: 276 });
const MAX_FORMAL_COLORS = 4096;
const EXPECTED = Object.freeze({
  'scene-back': [640, 360, 1, 640, 360],
  'scene-arena': [640, 360, 1, 640, 360],
  'scene-environment': [640, 360, 1, 640, 360],
  'scene-front': [640, 360, 1, 640, 360],
  wizard: [768, 96, 8, 96, 96],
  fireball: [512, 64, 8, 64, 64],
  impact: [576, 96, 6, 96, 96],
});

function nearest(value, max) { return Math.max(0, Math.min(max - 1, Math.round(value))); }

function sourcePixel(info, x, y) {
  const xx = nearest(x, info.width), yy = nearest(y, info.height);
  const i = (yy * info.width + xx) * 4;
  return [info.rgba[i], info.rgba[i + 1], info.rgba[i + 2], info.rgba[i + 3]];
}

function quantizedChannel(value) { return Math.max(0, Math.min(255, Math.round(value / 32) * 32)); }

function quantize(r, g, b, a) {
  if (a === 0) return [0, 0, 0, 0];
  // 固定 5-bit 通道量化，保证正式 PNG 颜色数可控且跨机器确定。
  return [quantizedChannel(r), quantizedChannel(g), quantizedChannel(b), a];
}

function readFormalPng(file) {
  return parsePng(fs.readFileSync(file), { maxPixels: FORMAL_SOURCE_MAX_PIXELS });
}

function resizeNearest(info, width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = sourcePixel(info, x * info.width / width, y * info.height / height);
    const q = quantize(...p);
    rgba.set(q, (y * width + x) * 4);
  }
  return { width, height, rgba };
}

function maskArena(rgba, width, height, mode) {
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = x >= ARENA.left && x <= ARENA.right && y >= ARENA.top && y <= ARENA.bottom;
    const keep = mode === 'inside' ? inside : !inside;
    if (!keep) rgba[(y * width + x) * 4 + 3] = 0;
  }
}

function normalizeSceneLayer(input, output, kind) {
  const info = readFormalPng(input);
  const scaled = resizeNearest(info, 640, 360);
  if (kind === 'scene-arena') maskArena(scaled.rgba, 640, 360, 'inside');
  if (kind === 'scene-environment' || kind === 'scene-front') maskArena(scaled.rgba, 640, 360, 'outside');
  if (kind === 'scene-back') {
    for (let i = 3; i < scaled.rgba.length; i += 4) {
      scaled.rgba[i] = 255;
    }
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, require('../../games/wizard/pixel_validate').encodePng(640, 360, scaled.rgba));
  return output;
}

function removeBackground(info) {
  const corners = [sourcePixel(info, 0, 0), sourcePixel(info, info.width - 1, 0), sourcePixel(info, 0, info.height - 1), sourcePixel(info, info.width - 1, info.height - 1)];
  const bg = corners.reduce((acc, p) => acc.map((v, i) => v + p[i]), [0, 0, 0]).map((v) => v / corners.length);
  const rgba = Buffer.from(info.rgba);
  for (let i = 0; i < rgba.length; i += 4) {
    const d = Math.abs(rgba[i] - bg[0]) + Math.abs(rgba[i + 1] - bg[1]) + Math.abs(rgba[i + 2] - bg[2]);
    if (d < 48) rgba[i + 3] = 0;
    if (rgba[i + 3] === 0) rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
  }
  return { width: info.width, height: info.height, rgba };
}

function sliceHorizontal(info, startX, width) {
  const rgba = Buffer.alloc(width * info.height * 4);
  for (let y = 0; y < info.height; y++) {
    info.rgba.copy(rgba, y * width * 4, (y * info.width + startX) * 4, (y * info.width + startX + width) * 4);
  }
  return { width, height: info.height, rgba };
}

function cropOpaque(info) {
  let minX = info.width, minY = info.height, maxX = -1, maxY = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (info.rgba[(y * info.width + x) * 4 + 3] > 0) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  }
  if (maxX < 0) return { width: 1, height: 1, rgba: Buffer.from([255, 255, 255, 255]) };
  const width = maxX - minX + 1, height = maxY - minY + 1, rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) info.rgba.copy(rgba, y * width * 4, ((minY + y) * info.width + minX) * 4, ((minY + y) * info.width + minX + width) * 4);
  return { width, height, rgba };
}

function connectedComponents(info) {
  const width = info.width, height = info.height;
  const labels = new Int32Array(width * height);
  labels.fill(-1);
  const components = [];
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== -1 || info.rgba[start * 4 + 3] <= 8) continue;
    const id = components.length;
    const queue = [start];
    let count = 0, minX = width, minY = height, maxX = -1, maxY = -1;
    labels[start] = id;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const index = queue[cursor];
      const x = index % width, y = Math.floor(index / width);
      count++;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (labels[next] !== -1 || info.rgba[next * 4 + 3] <= 8) continue;
        labels[next] = id;
        queue.push(next);
      }
    }
    components.push({ id, count, minX, maxX, minY, maxY });
  }
  return { labels, components };
}

function segmentWizardSheet(info) {
  const { labels, components } = connectedComponents(info);
  const largest = components.reduce((max, component) => Math.max(max, component.count), 0);
  const mains = components.filter((component) => component.count >= Math.max(10000, largest * .15)).sort((a, b) => a.minX - b.minX);
  if (mains.length !== 8) throw new Error(`高清巫师母图应识别 8 个主体，实际 ${mains.length} 个`);
  const assignments = new Map();
  for (const component of components) {
    const center = (component.minX + component.maxX) / 2;
    let best = 0, bestDistance = Infinity;
    for (let i = 0; i < mains.length; i++) {
      const main = mains[i];
      const mainCenter = (main.minX + main.maxX) / 2;
      const gap = Math.max(0, main.minX - component.maxX, component.minX - main.maxX);
      const distance = gap * 2 + Math.abs(center - mainCenter);
      if (distance < bestDistance) { best = i; bestDistance = distance; }
    }
    assignments.set(component.id, best);
  }

  const boxes = mains.map((main) => ({ minX: main.minX, maxX: main.maxX, minY: main.minY, maxY: main.maxY }));
  for (const component of components) {
    const box = boxes[assignments.get(component.id)];
    box.minX = Math.min(box.minX, component.minX); box.maxX = Math.max(box.maxX, component.maxX);
    box.minY = Math.min(box.minY, component.minY); box.maxY = Math.max(box.maxY, component.maxY);
  }
  const frames = boxes.map((box) => ({
    width: box.maxX - box.minX + 1,
    height: box.maxY - box.minY + 1,
    rgba: Buffer.alloc((box.maxX - box.minX + 1) * (box.maxY - box.minY + 1) * 4),
  }));

  for (let index = 0; index < labels.length; index++) {
    const component = components[labels[index]];
    if (!component) continue;
    const frameIndex = assignments.get(component.id);
    const box = boxes[frameIndex], frame = frames[frameIndex];
    const x = index % info.width, y = Math.floor(index / info.width);
    const source = index * 4;
    const target = ((y - box.minY) * frame.width + x - box.minX) * 4;
    info.rgba.copy(frame.rgba, target, source, source + 4);
  }
  return frames;
}

function fitTransparent(info, width, height, anchorY, mode) {
  const cropped = cropOpaque(info);
  const scale = Math.min((width - 8) / cropped.width, (height - 8) / cropped.height);
  const sw = Math.max(1, Math.round(cropped.width * scale)), sh = Math.max(1, Math.round(cropped.height * scale));
  const scaled = resizeNearest(cropped, sw, sh);
  const rgba = Buffer.alloc(width * height * 4);
  const left = Math.floor((width - sw) / 2);
  // 角色和命中特效的锚点落在最后一个可见像素；飞弹 pivot 在画布中心。
  const top = mode === 'center'
    ? Math.floor((height - sh) / 2)
    : Math.max(0, anchorY - sh + 1);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const sx = (y * sw + x) * 4, dx = ((top + y) * width + left + x) * 4;
    if (top + y >= 0 && top + y < height && left + x >= 0 && left + x < width) scaled.rgba.copy(rgba, dx, sx, sx + 4);
  }
  if (mode === 'bottom') {
    let last = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3] > 0) last = Math.max(last, y);
    const delta = anchorY - last;
    if (last >= 0 && delta !== 0) {
      const shifted = Buffer.alloc(rgba.length);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const ny = y + delta;
        if (ny < 0 || ny >= height) continue;
        rgba.copy(shifted, (ny * width + x) * 4, (y * width + x) * 4, (y * width + x + 1) * 4);
      }
      shifted.copy(rgba);
    }
  }
  return rgba;
}

function normalizeAtlas(input, output, kind) {
  const decoded = readFormalPng(input);
  const isWizard = kind === 'wizard';
  const isImpact = kind === 'impact';
  const frameWidth = isWizard || isImpact ? 96 : 64;
  const frameHeight = isWizard || isImpact ? 96 : 64;
  const frames = isImpact ? 6 : 8;
  const anchorY = isWizard ? 92 : isImpact ? 64 : 32;
  const strip = decoded.width / decoded.height > 1.5 && decoded.width >= frames * 2;
  const sourceFrames = isWizard && decoded.width >= 1000
    ? segmentWizardSheet(decoded)
    : strip
    ? Array.from({ length: frames }, (_, i) => {
      const start = Math.floor(i * decoded.width / frames);
      const end = Math.floor((i + 1) * decoded.width / frames);
      return removeBackground(sliceHorizontal(decoded, start, Math.max(1, end - start)));
    })
    : Array.from({ length: frames }, () => removeBackground(decoded));
  const rgba = Buffer.alloc(frameWidth * frames * frameHeight * 4);
  for (let i = 0; i < frames; i++) {
    const frame = fitTransparent(sourceFrames[i], frameWidth, frameHeight, anchorY, isWizard || isImpact ? 'bottom' : 'center');
    for (let y = 0; y < frameHeight; y++) frame.copy(rgba, (y * frameWidth * frames + i * frameWidth) * 4, y * frameWidth * 4, (y + 1) * frameWidth * 4);
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, require('../../games/wizard/pixel_validate').encodePng(frameWidth * frames, frameHeight, rgba));
  return output;
}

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
  if (result.colors > MAX_FORMAL_COLORS) result.errors.push(`颜色数不得超过 ${MAX_FORMAL_COLORS} 色`);
  if (kind === 'scene-back' && (result.alpha.transparent || result.alpha.partial)) result.errors.push('远景层必须全幅不透明');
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
      let visibleRun = false;
      let visibleRuns = 0;
      for (let x = 0; x < frameWidth; x++) {
        let occupied = false;
        for (let y = 0; y < 96; y++) {
          if (info.rgba[(y * info.width + frame * frameWidth + x) * 4 + 3] > 0) { occupied = true; break; }
        }
        if (occupied && !visibleRun) visibleRuns++;
        visibleRun = occupied;
      }
      if (visibleRuns > 1) result.errors.push(`第 ${frame} 帧夹带相邻帧碎片`);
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

module.exports = { ROOT, ARENA, FORMAL_SOURCE_MAX_PIXELS, MAX_FORMAL_COLORS, EXPECTED, kindOf, runtimeFiles, checkAsset, checkBatch, normalizeSceneLayer, normalizeAtlas, readFormalPng, segmentWizardSheet, quantize };
