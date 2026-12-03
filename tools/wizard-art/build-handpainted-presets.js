'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const motion = require('../../games/wizard/public/motion');
const appearances = require('../../games/wizard/public/appearance-presets');
const { validateMotionManifest } = require('../../games/wizard/public/visual');
const { alphaBounds, composeMovingCast, loadSources, mirrorFrame, normalizePose, packFrames } = require('./build-handpainted-motion');
const { compileFrameDictionary, decodeRgba, encodeRgba } = require('./frame-dictionary');
const { build } = require('./build-runtime-resources');
const { compileStages, writeNew } = require('./build-stage-resources');

const project = path.resolve(__dirname, '../..');
const sources = path.join(__dirname, 'handpainted-completion/presets');
const publicRoot = path.join(project, 'games/wizard/public');
const qaRoot = path.join(project, 'QA/巫师对决全量手绘_2026-11-26/art');
const revision = 'wizard-handpainted-presets-2026-11-26-v1';
const names = appearances.names;
const gait = ['walk.0', 'walk.1', 'walk.2', 'walk.3', 'walk.4', 'walk.5'];
const backwardGait = ['walk.3', 'walk.2', 'walk.1', 'walk.0', 'walk.5', 'walk.4'];
const aims = ['up', 'up-mid', 'flat', 'down-mid', 'down'];
const casting = ['prepare', 'hold', 'release', 'recover'];
const stationaryPoses = {
  idle: ['idle', 'idle.breathe'],
  start: ['idle', 'walk.0', 'walk.1'],
  stop: ['walk.5', 'idle.breathe', 'idle'],
  'hurt.light': ['hurt.light', 'hurt.recover'],
  'hurt.heavy': ['hurt.heavy', 'hurt.recover'],
  interrupt: ['interrupt', 'hurt.recover'],
  guard: ['guard'],
  petrify: ['control.petrify'],
  hang: ['control.hang'],
  dance: ['control.dance', 'walk.1', 'control.dance', 'hurt.recover'],
  disarm: ['control.disarm', 'hurt.recover'],
  stun: ['interrupt', 'hurt.light', 'hurt.recover'],
  defeated: ['hurt.heavy', 'defeat.kneel', 'defeat.fall', 'defeat.down'],
};
const neededSockets = ['wandTip', 'hand', 'hitCenter', 'footNear', 'footFar', 'robeHem'];
const requiredPoses = [...new Set([
  ...Object.values(stationaryPoses).flat(), ...gait,
  ...casting.flatMap(stage => aims.map(aim => stage + '.' + aim)),
])];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const publish = (file, contents) => writeNew(file, contents, { allowExclusiveCopy: true });

function posesForClip(name) {
  if (name.startsWith('move.')) return name.includes('.back.') ? backwardGait : gait;
  if (name.startsWith('cast.')) {
    const parts = name.split('.');
    const stage = parts.find(part => casting.includes(part)) || 'hold';
    const aim = parts.at(-1);
    return {
      prepare: ['idle', 'prepare.' + aim],
      hold: ['hold.' + aim],
      release: ['hold.' + aim, 'release.' + aim],
      recover: ['release.' + aim, 'recover.' + aim, 'idle'],
    }[stage];
  }
  return stationaryPoses[name.replace(/\.(left|right)$/, '')];
}

function poseFingerprint(pose) {
  const [left, top, width, height] = alphaBounds(pose, 3);
  if (width === 1 && height === 1) throw Error('人物姿态缺少可见原画 ' + pose.sourcePose);
  const visible = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((top + y) * pose.width + left) * 4;
    pose.rgba.copy(visible, y * width * 4, start, start + width * 4);
  }
  for (let offset = 0; offset < visible.length; offset += 4) {
    if (visible[offset + 3] <= 3) visible.fill(0, offset, offset + 4);
  }
  return width + 'x' + height + '/' + hash(visible);
}

function isolatePose(pose) {
  const { outline, width, height } = pose;
  if (!outline) return { pose, discardedSourcePixels: 0 };
  if (!Array.isArray(outline) || outline.length < 3 || outline.some(point =>
    !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
    point[0] < 0 || point[1] < 0 || point[0] > width || point[1] > height)) {
    throw Error('人物原画隔离轮廓无效 ' + pose.sourcePose);
  }
  const rgba = Buffer.from(pose.rgba);
  let discardedSourcePixels = 0;
  for (let y = 0; y < height; y++) {
    const edges = [];
    for (let i = 0; i < outline.length; i++) {
      const [ax, ay] = outline[i];
      const [bx, by] = outline[(i + 1) % outline.length];
      if ((ay > y + 0.5) === (by > y + 0.5)) continue;
      edges.push(ax + (bx - ax) * (y + 0.5 - ay) / (by - ay));
    }
    edges.sort((a, b) => a - b);
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (rgba[offset + 3] === 0) continue;
      const inside = edges.some((left, index) => index % 2 === 0 && x + 0.5 >= left && x + 0.5 < edges[index + 1]);
      if (inside) continue;
      discardedSourcePixels += Number(rgba[offset + 3] > 3);
      rgba.fill(0, offset, offset + 4);
    }
  }
  return { pose: { ...pose, rgba }, discardedSourcePixels };
}

function buildPreset(id, source, config) {
  if (!Number.isInteger(id) || id < 2 || id > names.length) throw Error('无效的补全人物编号 ' + id);
  const { sourceSize, rootAnchor, movingCast, identity } = config;
  if (!sourceSize || !rootAnchor || !movingCast || identity?.name !== names[id - 1] ||
      !Number.isFinite(movingCast.splitY) || !(movingCast.featherPixels > 0)) {
    throw Error('人物构建缺少画布、根点、身份或移动施法分界 ' + id);
  }
  const calibrated = new Map();
  const poseHashes = new Set();
  for (const name of requiredPoses) {
    const input = source.poses.get(name);
    if (!input) throw Error('人物缺少独立关键姿态 ' + id + '/' + name);
    const { pose, discardedSourcePixels } = isolatePose(input.pose);
    const points = [pose.root, ...neededSockets.map(socket => pose.sockets?.[socket])];
    if (points.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
        point[0] < 0 || point[0] >= pose.width || point[1] < 0 || point[1] >= pose.height)) {
      throw Error('人物缺少独立关键姿态或六挂点 ' + id + '/' + name);
    }
    const poseHash = poseFingerprint(pose);
    if (poseHashes.has(poseHash)) throw Error('人物源图重复姿态 ' + id + '/' + name);
    poseHashes.add(poseHash);
    const frame = normalizePose(pose, { ...input.settings, sourceSize, rootAnchor });
    if (frame.clippedPixels > 0) throw Error('人物姿态超出画布 ' + id + '/' + name);
    calibrated.set(name, { ...frame, ...(discardedSourcePixels > 0 ? { discardedSourcePixels } : {}) });
  }
  const frames = {}, clips = {};
  for (const [name, clip] of Object.entries(motion.presets[1].clips)) {
    const poses = posesForClip(name);
    if (!poses) throw Error('人物剪辑缺少动作映射 ' + name);
    const moving = name.startsWith('cast.move.');
    const stepPoses = name.includes('.back.') ? backwardGait : gait;
    const mirrored = name.includes('.left');
    const duration = clip.frames.reduce((total, ref) => total + ref.durationMs, 0);
    let elapsed = 0;
    const refs = clip.frames.map((ref, index) => {
      const release = clip.markers?.release;
      const poseIndex = release !== undefined ? Number(elapsed >= release)
        : Math.min(poses.length - 1, Math.floor(index * poses.length / clip.frames.length));
      const upper = poses[poseIndex];
      const lower = moving ? stepPoses[Math.floor(elapsed * stepPoses.length / duration)] : null;
      const rightId = lower ? upper + '/' + lower : upper;
      const frameId = mirrored ? rightId + '/left' : rightId;
      const standingFrame = calibrated.get(upper);
      frames[rightId] ??= lower ? composeMovingCast(standingFrame, calibrated.get(lower), movingCast) : standingFrame;
      if (mirrored) frames[frameId] ??= mirrorFrame(frames[rightId]);
      elapsed += ref.durationMs;
      return { ...ref, id: frameId };
    });
    clips[name] = { ...clip, frames: refs };
  }
  const group = 'handpainted-wizard-' + id;
  const rendered = packFrames(group, sourceSize, rootAnchor, frames, clips, {
    assetRevision: revision + '/' + group,
    identity: { ...identity, preset: id, detail: 'independent-handpainted-key-poses' },
    animationLayers: { movingCast },
  });
  validateMotionManifest(rendered.manifest);
  return { ...rendered, calibrated };
}

function pngReport(filename) {
  const file = fs.readFileSync(filename);
  const { width, height, rgba } = decodeRgba(file);
  const alpha = { zero: 0, faint: 0, partial: 0, nearlyOpaque: 0, opaque: 0 };
  for (let index = 3; index < rgba.length; index += 4) {
    const value = rgba[index];
    if (value === 0) alpha.zero++;
    else if (value <= 3) alpha.faint++;
    else if (value < 250) alpha.partial++;
    else if (value < 255) alpha.nearlyOpaque++;
    else alpha.opaque++;
  }
  // The source renderer can leave RGB under alpha 1–3. The existing
  // normalizer clears precisely that fringe, so include it in this threshold.
  if (alpha.zero === 0 || alpha.zero + alpha.faint < width * height * 0.05 ||
      alpha.nearlyOpaque + alpha.opaque < width * height * 0.05) {
    throw Error('人物原画透明或实形区域不足 ' + filename);
  }
  return { file: path.basename(filename), sha256: hash(file), size: [width, height], alpha, bytes: file.length };
}

function makeContactSheet(result) {
  const [sourceWidth, sourceHeight] = result.manifest.sourceSize;
  const tileWidth = sourceWidth + 8, tileHeight = sourceHeight + 8;
  const columns = 5, width = tileWidth * columns;
  const height = tileHeight * Math.ceil(result.calibrated.size / columns);
  const image = Buffer.alloc(width * height * 4);
  for (const [index, [, frame]] of [...result.calibrated].entries()) {
    const left = index % columns * tileWidth + 4;
    const top = Math.floor(index / columns) * tileHeight + 4;
    for (let y = 0; y < sourceHeight; y++) {
      frame.rgba.copy(image, ((top + y) * width + left) * 4, y * sourceWidth * 4, (y + 1) * sourceWidth * 4);
    }
  }
  return encodeRgba(width, height, image);
}

function inspectSheet(filename, columns, rows) {
  const { width, height, rgba } = decodeRgba(fs.readFileSync(filename));
  return { size: [width, height], cells: Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns, row = Math.floor(index / columns);
    const left = Math.round(column * width / columns), top = Math.round(row * height / rows);
    const right = Math.round((column + 1) * width / columns), bottom = Math.round((row + 1) * height / rows);
    let minX = right, minY = bottom, maxX = -1, maxY = -1;
    const touching = [0, 0, 0, 0];
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (rgba[(y * width + x) * 4 + 3] <= 128) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        if (y === top) touching[0]++;
        if (x === right - 1) touching[1]++;
        if (y === bottom - 1) touching[2]++;
        if (x === left) touching[3]++;
      }
    }
    const soleCandidates = [];
    for (let x = left; x < right; x++) {
      let occupied = 0;
      for (let y = Math.max(top, maxY - 11); y <= maxY; y++) {
        if (rgba[(y * width + x) * 4 + 3] > 160) occupied++;
      }
      if (occupied < 3) continue;
      const position = x - left;
      const previous = soleCandidates.at(-1);
      if (previous && previous[1] + 1 === position) previous[1] = position;
      else soleCandidates.push([position, position]);
    }
    const bounds = maxX < 0 ? null : [minX - left, minY - top, maxX - minX + 1, maxY - minY + 1];
    return { slot: index + 1, rect: [left, top, right - left, bottom - top], bounds, touching, soleCandidates };
  }) };
}

function indexScript(resources, stages) {
  return Buffer.from(`(function (root, bundle) {
  if (typeof module === 'object' && module.exports) {
    module.exports = bundle;
    return;
  }
  const base = root.WizardResourceIndex;
  if (!base || root.WizardStageIndex?.version !== base.version || bundle.resources.version !== bundle.stages.version ||
      base.runtimeEncoding !== bundle.resources.runtimeEncoding || base.runtimeProjection !== bundle.resources.runtimeProjection) {
    throw Error('Incompatible handpainted preset index');
  }
  for (const id of Object.keys(bundle.resources.groups)) {
    if (!/^handpainted-wizard-(?:[2-9]|1[0-2])$/.test(id) || Object.hasOwn(base.groups, id)) {
      throw Error('Conflicting handpainted preset group: ' + id);
    }
  }
  root.WizardResourceIndex = {...base, groups: {...base.groups, ...bundle.resources.groups},
    metadataBounds: {...base.metadataBounds, indexBytes: base.metadataBounds.indexBytes + bundle.resources.metadataBounds.indexBytes}};
})(typeof globalThis !== 'undefined' ? globalThis : this, ${JSON.stringify({ resources, stages })});\n`);
}

function preparePreset(id) {
  const number = String(id).padStart(2, '0');
  const directory = path.join(sources, number);
  const layout = JSON.parse(fs.readFileSync(path.join(directory, 'layout.json'), 'utf8'));
  const generation = JSON.parse(fs.readFileSync(path.join(directory, 'generation.json'), 'utf8'));
  const loaded = loadSources(layout, directory);
  const parts = layout.parts;
  if (!parts || !/^parts-v[0-9]+\.png$/.test(parts.file) || parts.columns !== 4 || parts.rows !== 3 ||
      !Array.isArray(parts.order) || parts.order.length !== 12 ||
      new Set(parts.order).size !== 12 || parts.order.some(name => typeof name !== 'string' || !name.trim())) {
    throw Error('人物缺少独立身份部件表 ' + number);
  }
  const partGrid = inspectSheet(path.join(directory, parts.file), parts.columns, parts.rows);
  if (partGrid.size.some((value, axis) => value !== parts.sourceSize?.[axis]) ||
      partGrid.cells.some(cell => !cell.bounds || cell.bounds[2] * cell.bounds[3] < 16)) {
    throw Error('人物部件图和登记尺寸不符或缺部件 ' + number);
  }
  const originalFiles = [...new Set([...loaded.provenance.map(sheet => sheet.file), layout.parts.file])];
  const originals = originalFiles.map(file => pngReport(path.join(directory, file)));
  for (const original of originals) {
    const record = generation.find(entry => entry.file === original.file);
    if (!record?.prompt || record.sha256 !== original.sha256 || !record.generatedImage) {
      throw Error('人物原画缺少完整生成证明 ' + number + '/' + original.file);
    }
  }
  const rendered = buildPreset(id, loaded, layout);
  const calibration = Object.fromEntries([...rendered.calibrated].map(([name, frame]) => [name, {
    sourcePose: frame.sourcePose, scale: frame.scale, bounds: alphaBounds(frame),
    root: frame.rootAnchor, sockets: frame.sockets, clippedPixels: frame.clippedPixels,
    clearedPixels: frame.clearedPixels, clearedAlphaSum: frame.clearedAlphaSum,
    ...(frame.discardedSourcePixels ? { discardedSourcePixels: frame.discardedSourcePixels } : {}),
  }]));
  const contactSheetOrder = [...rendered.calibrated.keys()];
  const proofRevision = layout.proofRevision ?? 1;
  if (!Number.isSafeInteger(proofRevision) || proofRevision < 1) {
    throw Error('人物联系表版本无效 ' + number);
  }
  const suffix = proofRevision === 1 ? '' : '-v' + proofRevision;
  const contactSheetName = 'preset-' + number + '-contact-sheet' + suffix + '.png';
  const calibrationName = 'calibration' + suffix + '.json';
  const record = { id, identity: layout.identity, originals, contactSheetOrder,
    contactSheet: contactSheetName, calibration: calibrationName,
    clips: Object.keys(rendered.manifest.clips).length, poses: rendered.calibrated.size, ...rendered.stats };
  const proofs = [
    [path.join(qaRoot, contactSheetName), makeContactSheet(rendered)],
    [path.join(directory, calibrationName), json({ originals, parts: layout.parts, calibration, motion: rendered.stats,
      contactSheetOrder })],
  ];
  return { rendered, record, proofs };
}

async function buildAll(outputPublic = publicRoot) {
  const ids = Array.from({ length: names.length - 1 }, (_, index) => index + 2);
  const pages = new Map(), groups = [], buildRecords = [];
  const proofs = [];
  for (const id of ids) {
    const prepared = preparePreset(id);
    const { rendered } = prepared;
    for (const [index, { width, height, rgba }] of rendered.pages.entries()) {
      const page = rendered.manifest.pages[index];
      pages.set(page.url, encodeRgba(width, height, rgba));
    }
    groups.push({ id: 'handpainted-wizard-' + id, manifest: rendered.manifest });
    proofs.push(...prepared.proofs);
    buildRecords.push(prepared.record);
  }
  const resourcesRoot = path.join(outputPublic, 'resources');
  const { index, report } = await build({ outputRoot: resourcesRoot, groups, includeStaticImages: false, readPage: page => pages.get(page.url) });
  const { sidecar, pack } = compileStages(index, path.join(resourcesRoot, index.version));
  publish(path.join(resourcesRoot, sidecar.pack), pack);
  if (outputPublic === publicRoot) {
    for (const [file, contents] of proofs) publish(file, contents);
    publish(path.join(qaRoot, 'presets-build-report.json'), json({ ...report, revision, records: buildRecords }));
  }
  publish(path.join(outputPublic, 'handpainted-completion-presets-index.js'), indexScript(index, sidecar));
  return report;
}

async function audit(id) {
  const { rendered, record, proofs } = preparePreset(id);
  const atlasBytes = new Map(rendered.pages.map(({ width, height, rgba }, index) => [
    rendered.manifest.pages[index].url, encodeRgba(width, height, rgba),
  ]));
  const { manifest, stats } = await compileFrameDictionary(rendered.manifest, {
    readPage: page => atlasBytes.get(page.url), writeFile: async () => {},
  });
  validateMotionManifest(manifest);
  for (const [file, contents] of proofs) publish(file, contents);
  return { ...record, frameDictionary: stats };
}

if (require.main === module) {
  const [option, number, filename, columnCount, rowCount] = process.argv.slice(2);
  const id = Number(number);
  const validId = /^0[2-9]$|^1[0-2]$/.test(number);
  if (option === '--inspect' && validId && /^[a-z0-9-]+-v[0-9]+\.png$/.test(filename) &&
      /^[1-8]$/.test(columnCount) && /^[1-8]$/.test(rowCount)) {
    console.log(JSON.stringify(inspectSheet(path.join(sources, number, filename), Number(columnCount), Number(rowCount))));
  } else if (option === '--audit' && validId) {
    audit(id).then(record => console.log(JSON.stringify(record)))
      .catch(error => { console.error(error); process.exitCode = 1; });
  } else if (option === undefined) {
    buildAll().then(report => console.log(JSON.stringify({ version: report.version, groups: report.groups.length,
      logicalFrames: report.logicalFrames, uniquePNGs: report.uniquePNGs, runtimeMetadataBytes: report.runtimeMetadataBytes })))
      .catch(error => { console.error(error); process.exitCode = 1; });
  } else {
    throw Error('用法：node tools/wizard-art/build-handpainted-presets.js [--inspect 两位编号 原图 文件列数 文件行数 | --audit 两位编号]');
  }
}

module.exports = { buildPreset, requiredPoses, buildAll };
