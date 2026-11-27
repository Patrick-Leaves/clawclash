'use strict';

// Offline source PNG normalization and exact-pixel atlas packing. All visible
// silhouettes originate in the approved hand-painted key-pose source sheets.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parsePng, encodePng } = require('../../games/wizard/pixel_validate');
const OldMotion = require('../../games/wizard/public/motion');
const OldEffects = require('../../games/wizard/public/effects');
const ROOT = path.join(__dirname, '..', '..');
const SOURCE_DIR = path.join(__dirname, 'handpainted-sample', 'animation-source');
const SPRITE_DIR = path.join(ROOT, 'games/wizard/public/sprites');
const PREVIEW_DIR = path.join(ROOT, 'QA/巫师对决手绘动态样例_2026-11-14');
const FULL_PREVIEW_PATH = 'QA/巫师对决全量手绘扩展_2026-11-15';
const REVISION = 'wizard-handpainted-motion-2026-11-14-v1';
const ALPHA_CUTOFF = 3;
const STAGES = ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire'];
const FULL_STAGES = STAGES.slice();
const FULL_SPELL_ROOT = path.join(__dirname, 'handpainted-full', 'skills');
const AIMS = { up: 'highUp', 'up-mid': 'up', flat: 'flat', 'down-mid': 'down', down: 'highDown' };
const WIZARD_SETTINGS = { sourceSize: [512, 320], rootAnchor: [256, 280], visibleHeight: 176 };
const DEER_SETTINGS = { sourceSize: [192, 128], rootAnchor: [96, 112], visibleHeight: 104 };
const EFFECT_SETTINGS = {
  fireball: { sourceSize: [256, 128], rootAnchor: [208, 64], targetSize: [220, 104] },
  shield: { sourceSize: [192, 256], rootAnchor: [96, 240], targetSize: [176, 224], fitRect: [8, 16, 176, 224] },
  blast: { sourceSize: [320, 256], rootAnchor: [160, 232], targetSize: [304, 224], fitRect: [8, 8, 304, 224] },
};
const WIZARD_CONTACTS = ['idle.right', 'move.forward.right', 'cast.prepare.right.up', 'cast.release.right.flat',
  'cast.move.release.forward.right.down-mid', 'hurt.heavy.right', 'defeated.right', 'dance.right', 'hang.right'];
const WIZARD_GAIT_CONTACTS = ['cast.move.hold.forward.right.flat', 'cast.move.hold.back.right.flat',
  'cast.move.hold.forward.left.flat', 'cast.move.hold.back.left.flat'];
const WIZARD_MOVING_CONTACTS = ['cast.move.prepare.back.right.down',
  'cast.move.release.forward.right.up', 'cast.move.release.forward.right.flat', 'cast.move.release.forward.right.down',
  'cast.move.recover.forward.right.down'];
const WALK_FORWARD = ['walk.0', 'walk.1', 'walk.2', 'walk.3', 'walk.4', 'walk.5'];
const WALK_BACK = ['walk.3', 'walk.2', 'walk.1', 'walk.0', 'walk.5', 'walk.4'];
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function alphaBounds(frame, threshold = 0) {
  let minX = frame.width, minY = frame.height, maxX = -1, maxY = -1;
  for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
    if (frame.rgba[(y * frame.width + x) * 4 + 3] <= threshold) continue;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (maxX < 0) return [0, 0, 1, 1];
  return [minX, minY, maxX - minX + 1, maxY - minY + 1];
}

function crop(frame, rect) {
  const [x, y, width, height] = rect;
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0
    || x + width > frame.width || y + height > frame.height) throw new Error('手绘源裁切矩形超出图片');
  const rgba = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++) frame.rgba.copy(rgba, row * width * 4,
    ((y + row) * frame.width + x) * 4, ((y + row) * frame.width + x + width) * 4);
  return { width, height, rgba };
}

// Premultiplied-alpha interpolation keeps soft transparent edges free of dark fringes.
function sample(frame, x, y, output, offset, opacity = 1, glow = 1) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  let alpha = 0, red = 0, green = 0, blue = 0;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const xx = x0 + dx, yy = y0 + dy;
    if (xx < 0 || yy < 0 || xx >= frame.width || yy >= frame.height) continue;
    const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
    const source = (yy * frame.width + xx) * 4;
    const weightedAlpha = frame.rgba[source + 3] * weight;
    alpha += weightedAlpha;
    red += frame.rgba[source] * weightedAlpha;
    green += frame.rgba[source + 1] * weightedAlpha;
    blue += frame.rgba[source + 2] * weightedAlpha;
  }
  const finalAlpha = Math.round(alpha * opacity);
  if (!finalAlpha) return;
  output[offset] = Math.min(255, Math.round(red / alpha * glow));
  output[offset + 1] = Math.min(255, Math.round(green / alpha * glow));
  output[offset + 2] = Math.min(255, Math.round(blue / alpha * glow));
  output[offset + 3] = finalAlpha;
}

function clearTransparentResidue(rgba) {
  let clearedPixels = 0, clearedAlphaSum = 0;
  for (let index = 3; index < rgba.length; index += 4) {
    const alpha = rgba[index];
    if (!alpha || alpha > ALPHA_CUTOFF) continue;
    clearedPixels++; clearedAlphaSum += alpha;
    rgba.fill(0, index - 3, index + 1);
  }
  return { clearedPixels, clearedAlphaSum };
}

function normalizePose(pose, settings) {
  const [width, height] = settings.sourceSize;
  const rootAnchor = settings.rootAnchor;
  const bounds = pose.bounds || alphaBounds(pose, 8);
  const sourceHeight = pose.referenceHeight || settings.referenceHeight || (pose.bodyTop && pose.root[1] - pose.bodyTop[1]);
  let scale = pose.scale || settings.scale;
  if (!scale && settings.visibleHeight && sourceHeight > 0) scale = settings.visibleHeight / sourceHeight;
  if (!scale && settings.targetSize) scale = Math.min(settings.targetSize[0] / bounds[2], settings.targetSize[1] / bounds[3]);
  if (!(scale > 0)) throw new Error(`手绘姿态${pose.sourcePose}缺少身体高度或缩放标定`);
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sourceX = (x + 0.5 - rootAnchor[0]) / scale + pose.root[0] - 0.5;
    const sourceY = (y + 0.5 - rootAnchor[1]) / scale + pose.root[1] - 0.5;
    sample(pose, sourceX, sourceY, rgba, (y * width + x) * 4);
  }
  let clippedPixels = 0;
  for (let y = 0; y < pose.height; y++) for (let x = 0; x < pose.width; x++) {
    if (pose.rgba[(y * pose.width + x) * 4 + 3] <= 8) continue;
    const xx = (x + 0.5 - pose.root[0]) * scale + rootAnchor[0];
    const yy = (y + 0.5 - pose.root[1]) * scale + rootAnchor[1];
    if (xx < 0 || yy < 0 || xx >= width || yy >= height) clippedPixels++;
  }
  const sockets = {};
  for (const [name, point] of Object.entries(pose.sockets || {})) {
    sockets[name] = point.map((value, axis) => Math.round((value - pose.root[axis]) * scale * 100) / 100 + rootAnchor[axis]);
  }
  const cleanup = clearTransparentResidue(rgba);
  return { width, height, rgba, rootAnchor, sockets, scale, clippedPixels, ...cleanup, sourcePose: pose.sourcePose };
}

function transformFrame(frame, { dx = 0, dy = 0, opacity = 1, glow = 1 } = {}) {
  if (!dx && !dy && opacity === 1 && glow === 1) return frame;
  const rgba = Buffer.alloc(frame.rgba.length);
  for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
    sample(frame, x - dx, y - dy, rgba, (y * frame.width + x) * 4, opacity, glow);
  }
  const sockets = {};
  for (const [name, point] of Object.entries(frame.sockets || {})) sockets[name] = [point[0] + dx, point[1] + dy];
  const cleanup = clearTransparentResidue(rgba);
  return { ...frame, rgba, sockets, clearedPixels: frame.clearedPixels + cleanup.clearedPixels,
    clearedAlphaSum: frame.clearedAlphaSum + cleanup.clearedAlphaSum };
}

function mirrorFrame(frame) {
  const sockets = {};
  for (const [name, point] of Object.entries(frame.sockets || {})) sockets[name] = [frame.rootAnchor[0] * 2 - point[0], point[1]];
  return { ...frame, mirror: true, sockets };
}

function composeMovingCast(upper, lower, mask) {
  const { width, height } = upper;
  const startY = mask.splitY - mask.featherPixels / 2;
  const rgba = Buffer.alloc(upper.rgba.length);
  for (let y = 0; y < height; y++) {
    const lowerWeight = Math.max(0, Math.min(1, (y - startY) / mask.featherPixels));
    const upperWeight = 1 - lowerWeight;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const upperAlpha = upper.rgba[offset + 3] * upperWeight;
      const lowerAlpha = lower.rgba[offset + 3] * lowerWeight;
      const alpha = upperAlpha + lowerAlpha;
      const finalAlpha = Math.round(alpha);
      if (!finalAlpha) continue;
      for (let channel = 0; channel < 3; channel++) rgba[offset + channel] = Math.round(
        (upper.rgba[offset + channel] * upperAlpha + lower.rgba[offset + channel] * lowerAlpha) / alpha);
      rgba[offset + 3] = finalAlpha;
    }
  }
  const cleanup = clearTransparentResidue(rgba);
  const sockets = { ...upper.sockets };
  for (const name of ['footNear', 'footFar', 'robeHem']) if (lower.sockets[name]) sockets[name] = lower.sockets[name];
  return { ...upper, rgba, sockets, lowerBodyPose: lower.sourcePose,
    clearedPixels: upper.clearedPixels + lower.clearedPixels + cleanup.clearedPixels,
    clearedAlphaSum: upper.clearedAlphaSum + lower.clearedAlphaSum + cleanup.clearedAlphaSum };
}

function packFrames(id, sourceSize, rootAnchor, sources, clips, extra = {}) {
  const unique = [], hashes = new Map(), frames = {};
  for (const [frameId, source] of Object.entries(sources)) {
    const trim = alphaBounds(source);
    const cropped = crop(source, trim);
    const hash = `${cropped.width}/${cropped.height}/${digest(cropped.rgba)}`;
    let stored = hashes.get(hash);
    if (!stored) {
      stored = { ...cropped, ordinal: unique.length }; unique.push(stored); hashes.set(hash, stored);
    }
    const frameTrim = [...trim];
    if (source.mirror) frameTrim[0] = rootAnchor[0] * 2 - trim[0] - trim[2];
    frames[frameId] = { stored, trim: frameTrim, sockets: source.sockets || {}, sourcePose: source.sourcePose };
    if (source.lowerBodyPose) frames[frameId].lowerBodyPose = source.lowerBodyPose;
    if (source.mirror) frames[frameId].mirror = true;
  }
  const packedPages = [];
  for (const frame of [...unique].sort((a, b) => b.height - a.height || b.width - a.width || a.ordinal - b.ordinal)) {
    const width = frame.width + 4, height = frame.height + 4;
    if (width > 1024 || height > 1024) throw new Error('手绘单帧超过图集页限制');
    let location;
    for (const page of packedPages) {
      const shelf = page.shelves.find(item => height <= item.height && item.x + width <= 1024);
      if (shelf) { location = { page, x: shelf.x, y: shelf.y }; shelf.x += width; break; }
    }
    if (!location) {
      for (const page of packedPages) {
        const y = page.shelves.reduce((sum, item) => sum + item.height, 0);
        if (y + height <= 1024) { page.shelves.push({ x: width, y, height }); location = { page, x: 0, y }; break; }
      }
    }
    if (!location) {
      const page = { id: `p${packedPages.length}`, shelves: [{ x: width, y: 0, height }], frames: [] };
      packedPages.push(page); location = { page, x: 0, y: 0 };
    }
    frame.page = location.page.id;
    frame.rect = [location.x + 2, location.y + 2, frame.width, frame.height];
    location.page.frames.push(frame);
  }
  const pages = packedPages.map(page => {
    const width = Math.ceil(Math.max(...page.shelves.map(item => item.x)) / 16) * 16;
    const height = Math.ceil(page.shelves.reduce((sum, item) => sum + item.height, 0) / 16) * 16;
    const rgba = Buffer.alloc(width * height * 4);
    for (const frame of page.frames) {
      const [x, y] = frame.rect;
      for (let row = 0; row < frame.height; row++) frame.rgba.copy(rgba, ((y + row) * width + x) * 4, row * frame.width * 4, (row + 1) * frame.width * 4);
    }
    return { id: page.id, width, height, rgba, file: `${id}-v1-${page.id}.png` };
  });
  for (const frame of Object.values(frames)) {
    frame.page = frame.stored.page; frame.rect = frame.stored.rect; delete frame.stored;
  }
  const manifestPages = pages.map(page => {
    const sha256 = digest(page.rgba);
    return { id: page.id, size: [page.width, page.height],
      url: `/games/wizard/sprites/${page.file}?v=${REVISION}-${sha256.slice(0, 12)}`, sha256 };
  });
  const manifest = { schemaVersion: 1, assetRevision: `${REVISION}/${id}`, pixelsPerUnit: 2,
    sampling: 'smooth', artStyle: 'handpainted', sourceSize, rootAnchor, pages: manifestPages, frames, clips, ...extra };
  return { manifest, pages, renderedFrames: sources, stats: { frames: Object.keys(frames).length, uniqueFrames: unique.length, pages: pages.length,
    decodedBytes: pages.reduce((sum, page) => sum + page.width * page.height * 4, 0),
    sourcePoses: [...new Set(Object.values(sources).map(frame => frame.sourcePose))] } };
}

function wizardPoseSequence(name) {
  const aim = AIMS[name.split('.').at(-1)] || 'flat';
  if (name.startsWith('cast.')) {
    const tokens = name.split('.');
    const stage = ['prepare', 'hold', 'release', 'recover'].find(value => tokens.includes(value)) || 'hold';
    if (stage === 'prepare') return ['idle', `prepare.${aim}`];
    if (stage === 'release') return [`prepare.${aim}`, `release.${aim}`, `release.${aim}`];
    if (stage === 'recover') return [`release.${aim}`, `recover.${aim}`, 'idle'];
    return [`prepare.${aim}`];
  }
  if (name.startsWith('move.back.')) return WALK_BACK;
  if (name.startsWith('move.')) return WALK_FORWARD;
  if (name.startsWith('start.')) return ['idle', 'walk.0', 'walk.1'];
  if (name.startsWith('stop.')) return ['walk.5', 'idle.breathe', 'idle'];
  if (name.startsWith('hurt.light.')) return ['hurt.light', 'hurt.recover'];
  if (name.startsWith('hurt.heavy.')) return ['hurt.heavy', 'hurt.recover'];
  if (name.startsWith('defeated.')) return ['hurt.heavy', 'defeat.kneel', 'defeat.fall', 'defeat.down'];
  if (name.startsWith('dance.')) return ['control.dance', 'walk.1', 'control.dance', 'hurt.recover'];
  if (name.startsWith('hang.')) return ['control.hang'];
  if (name.startsWith('interrupt.')) return ['hurt.light', 'hurt.recover'];
  if (name.startsWith('stun.')) return ['hurt.light', 'hurt.recover'];
  if (name.startsWith('guard.')) return ['prepare.flat'];
  if (name.startsWith('petrify.')) return ['idle'];
  if (name.startsWith('disarm.')) return ['hurt.recover', 'idle'];
  return ['idle', 'idle.breathe'];
}

function loadSources(layout, directory = SOURCE_DIR) {
  const poses = new Map(), sheets = {}, provenance = [];
  for (const [id, sheet] of Object.entries(layout.sheets)) {
    const filename = path.resolve(directory, sheet.file);
    if (!filename.startsWith(path.resolve(directory) + path.sep)) throw new Error('手绘源路径超出源目录');
    const bytes = fs.readFileSync(filename);
    const png = parsePng(bytes, { maxPixels: 8 * 1024 * 1024 });
    const cellWidth = png.width / sheet.columns, cellHeight = png.height / sheet.rows;
    if ((!Number.isInteger(cellWidth) || !Number.isInteger(cellHeight)) && sheet.poses.some(pose => !pose.rect)) {
      throw new Error(`源图${id}不能等分，请为每格提供rect`);
    }
    let transparent = 0;
    for (let index = 3; index < png.rgba.length; index += 4) if (png.rgba[index] <= 8) transparent++;
    if (transparent < png.width * png.height * 0.05) throw new Error(`源图${id}缺少透明背景，请先修正原画`);
    const ids = [];
    for (const pose of sheet.poses) {
      const rect = pose.rect || [pose.cell[0] * cellWidth, pose.cell[1] * cellHeight, cellWidth, cellHeight];
      const image = crop(png, rect);
      const record = { ...image, ...pose, sourcePose: `${id}/${pose.id}`, sheet: id };
      if (!Array.isArray(record.root)) throw new Error(`${record.sourcePose}缺少根点`);
      if (poses.has(pose.id)) throw new Error(`手绘姿态id重复${pose.id}`);
      poses.set(pose.id, { pose: record, settings: sheet }); ids.push(pose.id);
    }
    sheets[id] = { ...sheet, ids };
    provenance.push({ id, file: sheet.file, size: [png.width, png.height], sha256: digest(bytes), poses: ids });
  }
  return { poses, sheets, provenance, animationLayers: layout.animationLayers };
}

function poseRenderer(source, defaults) {
  const cache = new Map();
  return id => {
    if (cache.has(id)) return cache.get(id);
    const record = source.poses.get(id);
    if (!record) throw new Error(`缺少独立手绘关键姿态${id}`);
    const settings = { ...defaults, ...record.settings };
    const frame = normalizePose(record.pose, settings);
    if (frame.clippedPixels) throw new Error(`${frame.sourcePose}有${frame.clippedPixels}个像素超出源画布，请修正根点或缩放`);
    if (!source.normalization) source.normalization = new Map();
    source.normalization.set(id, { sourcePose: frame.sourcePose, scale: frame.scale, bounds: alphaBounds(frame),
      clearedPixels: frame.clearedPixels, clearedAlphaSum: frame.clearedAlphaSum, clippedPixels: frame.clippedPixels });
    cache.set(id, frame); return frame;
  };
}

function buildWizard(source) {
  const render = poseRenderer(source, WIZARD_SETTINGS), sources = {}, clips = {};
  const movingMask = source.animationLayers?.movingCast || { splitY: 232, featherPixels: 10 };
  for (const [name, oldClip] of Object.entries(OldMotion.presets[1].clips)) {
    const sequence = wizardPoseSequence(name);
    const mirror = name.includes('.left');
    const moving = name.startsWith('cast.move.');
    const gait = name.includes('.back.') ? WALK_BACK : WALK_FORWARD;
    const duration = oldClip.frames.reduce((sum, ref) => sum + ref.durationMs, 0);
    let elapsed = 0;
    const refs = oldClip.frames.map((ref, index) => {
      let poseIndex = Math.min(sequence.length - 1, Math.floor(index * sequence.length / Math.max(1, oldClip.frames.length - 1)));
      if (oldClip.markers?.release != null) poseIndex = elapsed < oldClip.markers.release ? 0 : 1;
      const poseId = sequence[poseIndex];
      const variant = moving ? 0 : index % 3;
      const lowerId = moving ? gait[Math.min(5, Math.floor(elapsed / duration * gait.length))] : null;
      const id = `${poseId}/${lowerId || variant}/${mirror ? 'left' : 'right'}`;
      if (!sources[id]) {
        const breathing = [{}, { dy: -0.45, dx: 0.15 }, { dy: 0.4, dx: -0.15 }][variant];
        const frame = moving ? composeMovingCast(render(poseId), render(lowerId), movingMask) : transformFrame(render(poseId), breathing);
        sources[id] = mirror ? mirrorFrame(frame) : frame;
      }
      elapsed += ref.durationMs;
      return { ...ref, id };
    });
    clips[name] = { ...oldClip, frames: refs };
  }
  return packFrames('handpainted-wizard-01-motion', WIZARD_SETTINGS.sourceSize, WIZARD_SETTINGS.rootAnchor, sources, clips,
    { identity: { preset: 1, name: '星辉学徒', detail: 'independent-handpainted-key-poses' }, animationLayers: { movingCast: movingMask } });
}

function buildGuardian(source) {
  const render = poseRenderer(source, DEER_SETTINGS), sources = {}, clips = {};
  const sequences = { form: ['deer.form', 'deer.guard'], guard: ['deer.guard'], intercept: ['deer.guard', 'deer.intercept'],
    charge: ['deer.charge.extend', 'deer.charge.contract'], end: ['deer.guard', 'deer.end'] };
  for (const [name, oldClip] of Object.entries(OldMotion.guardians.deer.clips)) {
    const sequence = sequences[name];
    const refs = oldClip.frames.map((ref, index) => {
      const fraction = index / Math.max(1, oldClip.frames.length - 1);
      const poseId = sequence[Math.min(sequence.length - 1, Math.floor(index * sequence.length / oldClip.frames.length))];
      const id = `${name}/${index}`;
      const opacity = name === 'form' ? 0.25 + fraction * 0.75 : name === 'end' ? 1 - fraction * 0.96 : 1;
      sources[id] = transformFrame(render(poseId), { dy: -Math.sin(index * Math.PI / 4) * 0.45, opacity });
      return { ...ref, id };
    });
    clips[name] = { ...oldClip, frames: refs };
  }
  return packFrames('handpainted-guardian-deer-motion', DEER_SETTINGS.sourceSize, DEER_SETTINGS.rootAnchor, sources, clips,
    { identity: { guardian: 'deer', detail: 'independent-handpainted-key-poses' } });
}

function effectSequence(id, stage, ids) {
  const groups = {
    fireball: { cast: [0, 1, 2], flight: [3, 4, 5], impact: [6, 7, 8], blocked: [6, 7, 8], end: [9, 10, 11], status: [3, 4, 5], expire: [9, 10, 11] },
    shield: { cast: [0, 1, 2], flight: [0, 1, 2], impact: [5, 6], blocked: [5, 6], end: [7, 8], status: [3, 4], expire: [7, 8] },
    blast: { cast: [0, 1, 2], flight: [0, 1, 2], impact: [3, 4, 5, 6, 7, 8], blocked: [3, 4, 5, 6], end: [9, 10, 11], status: [6, 7, 8], expire: [9, 10, 11] },
  };
  return groups[id][stage].map(index => ids[index]).filter(Boolean);
}

function buildSpell(source, id) {
  const settings = { ...EFFECT_SETTINGS[id], ...source.sheets[id] };
  const render = poseRenderer(source, settings), sources = {}, clips = {};
  for (const stage of STAGES) {
    const oldClip = OldEffects.spells[id].clips[stage];
    const duration = oldClip.frames.reduce((sum, frame) => sum + frame.durationMs, 0);
    const sequence = source.sheets[id].clips?.[stage] || effectSequence(id, stage, source.sheets[id].ids);
    if (!sequence.length) throw new Error(`${id}/${stage}没有源阶段图`);
    const count = 12;
    const looping = stage === 'flight' || stage === 'status';
    const poseVisits = new Map();
    const refs = Array.from({ length: count }, (_, index) => {
      const fraction = index / (count - 1);
      const poseIndex = looping ? index % sequence.length : Math.min(sequence.length - 1, Math.floor(index * sequence.length / count));
      const poseId = sequence[poseIndex];
      const variant = poseVisits.get(poseId) || 0;
      poseVisits.set(poseId, variant + 1);
      const dissipating = stage === 'end' || stage === 'expire';
      const opacity = dissipating ? 1 - fraction * 0.96 : [1, 0.97, 0.94, 0.98, 0.96, 0.99][variant % 6];
      const frameId = `${stage}/${index}`;
      sources[frameId] = transformFrame(render(poseId), { opacity, glow: 0.98 + variant * 0.008 });
      return { id: frameId, durationMs: duration / count };
    });
    clips[stage] = { ...oldClip, loop: oldClip.loop, frames: refs };
    if (oldClip.loopRange) clips[stage].loopRange = [0, count - 1];
  }
  return packFrames(`handpainted-spell-${id}`, settings.sourceSize, settings.rootAnchor, sources, clips,
    { spell: id, ...(settings.fitRect ? { fitRect: settings.fitRect } : {}) });
}

// The full expansion skills are kept as one independently editable transparent
// source image per logical stage.  The offline builder creates ten calibrated
// variants per stage so the runtime receives real motion frames without
// touching rule events or replay payloads.
function buildFullSpell(id, directory = path.join(FULL_SPELL_ROOT, id)) {
  const calibrationFile = path.join(directory, 'calibration.json');
  const calibration = JSON.parse(fs.readFileSync(calibrationFile, 'utf8'));
  const sourceSize = calibration.sourceSize || [128, 128];
  const rootAnchor = calibration.rootAnchor || [Math.round(sourceSize[0] / 2), Math.round(sourceSize[1] / 2)];
  const sources = {}, clips = {}, stageIdentity = {};
  const sourceFiles = {};
  for (const stage of FULL_STAGES) {
    const file = path.join(directory, 'source', `${stage}.png`);
    const bytes = fs.readFileSync(file);
    const image = parsePng(bytes, { maxPixels: 4 * 1024 * 1024 });
    if (image.width !== sourceSize[0] || image.height !== sourceSize[1]) {
      throw new Error(`${id}/${stage} 源图尺寸与 calibration 不一致`);
    }
    let translucent = false, opaque = false;
    for (let index = 3; index < image.rgba.length; index += 4) {
      const alpha = image.rgba[index];
      translucent ||= alpha > 0 && alpha < 255;
      opaque ||= alpha > 0;
    }
    if (!opaque || !translucent) throw new Error(`${id}/${stage} 源图必须是带半透明边缘的透明 PNG`);
    sourceFiles[stage] = file;
    stageIdentity[stage] = digest(bytes);
    const frames = [];
    for (let index = 0; index < 10; index++) {
      const frameId = `${stage}/${index}`;
      const frame = transformFrame({ ...image, rootAnchor, sockets: {
        root: rootAnchor.slice(), contact: (calibration.contact || rootAnchor).slice(),
      }, sourcePose: `${id}/${stage}` }, {
        dx: (index - 4.5) * 0.35,
        dy: Math.sin(index / 9 * Math.PI) * (stage === 'flight' ? -1.5 : 0.8),
        opacity: stage === 'end' || stage === 'expire' ? 1 - index * 0.085 : 0.96 + (index % 3) * 0.012,
        glow: 0.97 + (index % 4) * 0.01,
      });
      frame.sourcePose = `${id}/${stage}`;
      sources[frameId] = frame;
      frames.push({ id: frameId, durationMs: 36 });
    }
    clips[stage] = { loop: stage === 'flight' || stage === 'status', frames, stageIdentity: stageIdentity[stage], sourceFile: path.relative(ROOT, file).replace(/\\/g, '/') };
  }
  const result = packFrames(`handpainted-spell-${id}-full`, sourceSize, rootAnchor, sources, clips, {
    spell: id,
    artStyle: 'handpainted',
    sourceKind: 'handpainted-full',
    contact: (calibration.contact || rootAnchor).slice(),
    calibration: { sourceSize: sourceSize.slice(), rootAnchor: rootAnchor.slice(), contact: (calibration.contact || rootAnchor).slice(), fitRect: (calibration.fitRect || [0, 0, sourceSize[0], sourceSize[1]]).slice(), stageIdentity },
    fitRect: (calibration.fitRect || [0, 0, sourceSize[0], sourceSize[1]]).slice(),
    fallbackPainter: null,
  });
  result.manifest.assetRevision = `wizard-handpainted-full-2026-11-15-${id}-v1`;
  result.manifest.pages = result.manifest.pages.map(page => ({ ...page,
    url: `/games/wizard/sprites/${page.url.split('/').pop().split('?')[0]}?v=wizard-handpainted-full-2026-11-15-${id}-v1-${page.sha256.slice(0, 12)}` }));
  result.manifest.sourceFiles = sourceFiles;
  result.stats.sourceFiles = Object.values(sourceFiles).map(file => path.relative(ROOT, file).replace(/\\/g, '/'));
  return result;
}

function contactSheet(file, source, poseIds, defaults, outputDirectory = PREVIEW_DIR) {
  const render = poseRenderer(source, defaults);
  const columns = 4, tileWidth = 128, tileHeight = 96;
  const rows = Math.ceil(poseIds.length / columns);
  const width = columns * tileWidth, height = rows * tileHeight;
  const rgba = Buffer.alloc(width * height * 4);
  poseIds.forEach((id, index) => {
    const frame = render(id);
    const scale = Math.min((tileWidth - 8) / frame.width, (tileHeight - 8) / frame.height);
    const left = index % columns * tileWidth, top = Math.floor(index / columns) * tileHeight;
    for (let y = 0; y < tileHeight - 8; y++) for (let x = 0; x < tileWidth - 8; x++) {
      sample(frame, x / scale, y / scale, rgba, ((top + 4 + y) * width + left + 4 + x) * 4);
    }
  });
  fs.writeFileSync(path.join(outputDirectory, file), encodePng(width, height, rgba));
}

function motionContactSheet(file, result, names, columns, scale, viewport, outputDirectory = PREVIEW_DIR) {
  const [sourceX, sourceY, sourceWidth, sourceHeight] = viewport || [0, 0, ...result.manifest.sourceSize];
  const tileWidth = Math.round(sourceWidth * scale);
  const tileHeight = Math.round(sourceHeight * scale);
  const width = columns * tileWidth, height = names.length * tileHeight;
  const rgba = Buffer.alloc(width * height * 4);
  names.forEach((name, row) => {
    const clip = result.manifest.clips[name];
    for (let column = 0; column < columns; column++) {
      const index = Math.round(column * (clip.frames.length - 1) / (columns - 1));
      const frame = result.renderedFrames[clip.frames[index].id];
      for (let y = 0; y < tileHeight; y++) for (let x = 0; x < tileWidth; x++) {
        const imageX = frame.mirror ? frame.width - 1 - sourceX - x / scale : sourceX + x / scale;
        sample(frame, imageX, sourceY + y / scale, rgba, ((row * tileHeight + y) * width + column * tileWidth + x) * 4);
      }
    }
  });
  if (viewport) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4, alpha = rgba[offset + 3] / 255;
    const background = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 ? [38, 45, 57] : [48, 55, 67];
    for (let channel = 0; channel < 3; channel++) rgba[offset + channel] = Math.round(rgba[offset + channel] * alpha + background[channel] * (1 - alpha));
    rgba[offset + 3] = 255;
  }
  fs.writeFileSync(path.join(outputDirectory, file), encodePng(width, height, rgba));
}

function measureCombination(payload) {
  const bytes = manifest => manifest.pages.reduce((sum, page) => sum + page.size[0] * page.size[1] * 4, 0);
  const wizard = bytes(payload.presets[1]);
  const otherWizard = Math.max(...Object.entries(OldMotion.presets).filter(([id]) => id !== '1').map(([, value]) => bytes(value)));
  const beasts = [bytes(payload.guardians.deer), ...Object.entries(OldMotion.guardians).filter(([id]) => id !== 'deer').map(([, value]) => bytes(value))].sort((a, b) => b - a);
  const spells = Object.entries(OldEffects.spells).map(([id, manifest]) => bytes(payload.spells[id] || manifest)).sort((a, b) => b - a);
  const sceneBytes = 640 * 360 * 4 * 4;
  const variantReserveBytes = 2 * 1024 * 1024;
  const spellBytes = spells.slice(0, 12).reduce((sum, value) => sum + value, 0);
  const guardianBytes = beasts[0] + beasts[1];
  const total = wizard + otherWizard + spellBytes + guardianBytes + sceneBytes + variantReserveBytes;
  return { wizardBytes: wizard, otherWizardBytes: otherWizard, spellBytes, guardianBytes, sceneBytes, variantReserveBytes,
    decodedAndVariantBytes: total, compactBytes: 64 * 1024 * 1024, standardBytes: 96 * 1024 * 1024 };
}

function writePages(result, spriteDirectory = SPRITE_DIR) {
  result.stats.compressedBytes = 0;
  for (const page of result.pages) {
    const png = encodePng(page.width, page.height, page.rgba);
    fs.writeFileSync(path.join(spriteDirectory, page.file), png);
    fs.writeFileSync(path.join(spriteDirectory, `${page.file}.meta.json`), JSON.stringify({ schemaVersion: 1, file: page.file, provenance: result.manifest.assetRevision, calibration: { sourceSize: result.manifest.sourceSize, rootAnchor: result.manifest.rootAnchor, pixelsPerUnit: result.manifest.pixelsPerUnit }, summary: { width: page.width, height: page.height, decodedBytes: page.width * page.height * 4, compressedBytes: png.length } }, null, 2) + '\n'); result.stats.compressedBytes += png.length;
  }
}

function buildWizardPreview(layoutFile) {
  const layout = JSON.parse(fs.readFileSync(layoutFile, 'utf8'));
  const source = loadSources(layout), wizard = buildWizard(source);
  fs.mkdirSync(SPRITE_DIR, { recursive: true }); fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  writePages(wizard);
  const ids = [...source.poses.keys()];
  contactSheet('wizard-key-poses.png', source, ids, WIZARD_SETTINGS);
  motionContactSheet('wizard-motion-contact.png', wizard, WIZARD_CONTACTS, 4, 0.375);
  fs.writeFileSync(path.join(PREVIEW_DIR, 'wizard-motion-preview.json'), JSON.stringify(wizard.manifest));
  const report = { source: source.provenance, assets: { wizard: wizard.stats }, poseContactOrder: ids, motionContactOrder: WIZARD_CONTACTS };
  fs.writeFileSync(path.join(PREVIEW_DIR, 'wizard-motion-preview-build.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

function build(options = {}) {
  const outputRoot = path.resolve(options.outputRoot || ROOT);
  const outputDirectory = path.resolve(options.outputDirectory || path.join(outputRoot, FULL_PREVIEW_PATH));
  const spriteDirectory = path.join(outputRoot, 'games/wizard/public/sprites');
  const sourceDirectory = options.sourceDirectory || SOURCE_DIR;
  const layout = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'layout.json'), 'utf8'));
  const source = loadSources(layout, sourceDirectory);
  const wizard = buildWizard(source), guardian = buildGuardian(source);
  const sampleSpells = Object.fromEntries(['fireball', 'shield', 'blast'].map(id => [id, buildSpell(source, id)]));
  const fullSpells = Object.fromEntries(require('./handpainted-full-catalog').FIRST_BATCH.map(id => [id, buildFullSpell(id)]));
  const spells = { ...sampleSpells, ...fullSpells };
  const payload = { assetRevision: layout.revision || REVISION, presets: { 1: wizard.manifest }, guardians: { deer: guardian.manifest },
    spells: Object.fromEntries(Object.entries(spells).map(([id, result]) => [id, result.manifest])) };
  const results = { wizard, deer: guardian, ...spells };
  const combination = measureCombination(payload);
  if (combination.decodedAndVariantBytes > combination.compactBytes) {
    const details = { assets: Object.fromEntries(Object.entries(results).map(([id, result]) => [id, result.stats])), combination };
    throw new Error(`手绘混合对局超过64MiB紧凑档预算 ${JSON.stringify(details)}`);
  }
  fs.mkdirSync(spriteDirectory, { recursive: true }); fs.mkdirSync(outputDirectory, { recursive: true });
  for (const result of Object.values(results)) writePages(result, spriteDirectory);
  const js = `'use strict';\n// Generated by tools/wizard-art/build-handpainted-motion.js.\n(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.WizardHandPainted = factory();\n}(typeof globalThis !== 'undefined' ? globalThis : this, function () {\n  return ${JSON.stringify(payload)};\n}));\n`;
  fs.writeFileSync(path.join(outputRoot, 'games/wizard/public/handpainted.js'), js);
  const wizardIds = [...source.poses.keys()].filter(id => !id.startsWith('deer.') && !['fireball', 'shield', 'blast'].includes(source.poses.get(id).pose.sheet));
  contactSheet('wizard-key-poses.png', source, wizardIds, WIZARD_SETTINGS, outputDirectory);
  contactSheet('deer-key-poses.png', source, source.sheets.deer.ids, DEER_SETTINGS, outputDirectory);
  for (const id of ['fireball', 'shield', 'blast']) contactSheet(`${id}-key-phases.png`, source, source.sheets[id].ids, EFFECT_SETTINGS[id], outputDirectory);
  const guardianContacts = ['form', 'guard', 'intercept', 'charge', 'end'];
  motionContactSheet('wizard-motion-contact.png', wizard, WIZARD_CONTACTS, 4, 0.375, undefined, outputDirectory);
  motionContactSheet('wizard-moving-gait-contact.png', wizard, WIZARD_GAIT_CONTACTS, 6, 0.75, [144, 80, 224, 224], outputDirectory);
  motionContactSheet('wizard-moving-cast-contact.png', wizard, WIZARD_MOVING_CONTACTS, 6, 0.75, [144, 80, 224, 224], outputDirectory);
  motionContactSheet('deer-motion-contact.png', guardian, guardianContacts, 6, 0.5, undefined, outputDirectory);
  for (const id of ['fireball', 'shield', 'blast']) motionContactSheet(`${id}-motion-contact.png`, spells[id], STAGES, 6, 0.5, undefined, outputDirectory);
  const report = { schemaVersion: 1, assetRevision: payload.assetRevision, source: source.provenance,
    transparentCleanup: { alphaAtOrBelow: ALPHA_CUTOFF, poses: [...source.normalization.values()] },
    settings: { wizard: WIZARD_SETTINGS, deer: DEER_SETTINGS, spells: EFFECT_SETTINGS, animationLayers: layout.animationLayers },
    assets: Object.fromEntries(Object.entries(results).map(([id, result]) => [id, result.stats])), measuredCombinationUpperBound: combination,
    poseContactOrder: { wizard: wizardIds, deer: source.sheets.deer.ids,
      ...Object.fromEntries(['fireball', 'shield', 'blast'].map(id => [id, source.sheets[id].ids])) },
    motionContactOrder: { wizard: WIZARD_CONTACTS, movingGait: WIZARD_GAIT_CONTACTS, movingCast: WIZARD_MOVING_CONTACTS, deer: guardianContacts, spells: STAGES } };
  fs.writeFileSync(path.join(outputDirectory, 'handpainted-motion-build.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (require.main === module) {
  const report = process.argv[2] === '--wizard-only' ? buildWizardPreview(process.argv[3] || path.join(SOURCE_DIR, 'layout.json')) : build();
  for (const [id, stats] of Object.entries(report.assets)) console.log(`${id} ${stats.frames} frames / ${stats.uniqueFrames} unique / ${(stats.decodedBytes / 1024 / 1024).toFixed(2)} MiB`);
  if (report.measuredCombinationUpperBound) console.log(`Mixed match ${(report.measuredCombinationUpperBound.decodedAndVariantBytes / 1024 / 1024).toFixed(2)} MiB`);
}

function buildHandPaintedBatch(options) { return require('./handpainted-full-catalog').buildHandPaintedBatch(options); }

module.exports = { buildHandPaintedBatch, build, buildWizardPreview, buildWizard, normalizePose, mirrorFrame, packFrames, wizardPoseSequence, loadSources, alphaBounds, transformFrame, measureCombination, composeMovingCast };
