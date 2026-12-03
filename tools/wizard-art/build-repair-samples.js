'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { decodeRgba, encodeRgba } = require('./frame-dictionary');
const runtime = require('./build-runtime-resources');
const { compileStages, writeNew } = require('./build-stage-resources');
const { validateMotionManifest } = require('../../games/wizard/public/visual');

const project = path.resolve(__dirname, '../..');
const publicRoot = path.join(project, 'games/wizard/public');
const artRoot = path.join(__dirname, 'handpainted-repair/skills');
const phases = ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire'];
const samplesBatch = {
  qa: '巫师对决三咒手绘小样_2026-11-24',
  revision: 'wizard-handpainted-repair-2026-11-24-v1',
  indexName: 'handpainted-samples-index.js',
  spells: {
    stun: { poseCount: 24, density: 4, loops: ['status'] },
    frost: { poseCount: 26, density: 4.5, loops: ['flight', 'status'] },
    hellfire: { poseCount: 22, density: 4, loops: ['status'], aliases: { flight: 'status', blocked: 'end' } },
  },
};
const expansionBatch = {
  qa: '巫师对决第二组三咒手绘_2026-11-25',
  revision: 'wizard-handpainted-expansion-2026-11-25-v1',
  indexName: 'handpainted-expansion-index.js',
  spells: {
    cleave: { sheetCount: 2, density: 4, loops: [], aliases: { status: 'end', expire: 'end' } },
    petrify: { sheetCount: 3, density: 4, loops: ['status'], statusIntroCount: 3 },
    dispel: { sheetCount: 2, density: 4, loops: [],
      aliases: { flight: 'impact', blocked: 'end', status: 'impact', expire: 'end' } },
  },
};
const completionBatch = {
  qa: '巫师对决全量手绘_2026-11-26',
  artDirectory: 'art/spells',
  revision: 'wizard-handpainted-spell-completion-2026-11-26-v1',
  indexName: 'handpainted-completion-spells-index.js',
  spells: {
    disarm: { density: 4, loops: ['status'] },
    tickle: { density: 4.5, loops: ['flight', 'status'] },
    impede: { density: 4, loops: ['flight', 'status'] },
    silence: { density: 5, loops: ['status'] },
    dance: { density: 4.5, loops: ['flight', 'status'] },
    shatter: { density: 4, loops: ['flight'], aliases: { status: 'end', expire: 'end' } },
    shadowblade: { density: 4.5, loops: ['status'] },
    hang: { density: 4.5, loops: ['status'] },
  },
};
const batchFor = spell => [samplesBatch, expansionBatch, completionBatch].find(batch => Object.hasOwn(batch.spells, spell));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value) + '\n');

function readSheets(spell, sourceRoot, files = [], count = 3) {
  return Array.from({ length: count }, (_, index) => {
    const stem = `sheet-${index + 1}`;
    const file = files[index] || `${stem}.png`;
    if (!new RegExp(`^${stem}(?:-v[1-9]\\d*)?\\.png$`).test(file)) throw Error(`无效原画文件名：${file}`);
    const bytes = fs.readFileSync(path.join(sourceRoot, 'source', file));
    const image = decodeRgba(bytes);
    const url = `tools/wizard-art/handpainted-repair/skills/${spell}/source/${file}`;
    return { image, bytes, page: { id: stem, url, size: [image.width, image.height], sha256: hash(bytes) } };
  });
}

function alphaBounds(image, rect, floor = 1) {
  const [x, y, width, height] = rect;
  const { rgba } = image;
  let left = width, right = -1, top = height, bottom = -1;
  let visible = 0, partial = 0, opaque = 0, edgeSolid = 0;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const alpha = rgba[((y + row) * image.width + x + col) * 4 + 3];
      if (alpha < floor) continue;
      visible++;
      if (alpha === 255) opaque++;
      else partial++;
      if (alpha >= 64 && (row === 0 || row === height - 1 || col === 0 || col === width - 1)) edgeSolid++;
      left = Math.min(left, col);
      top = Math.min(top, row);
      right = Math.max(right, col);
      bottom = Math.max(bottom, row);
    }
  }
  return { bounds: [left, top, right + 1 - left, bottom + 1 - top], visible, partial, opaque,
    transparent: width * height - visible, edgeSolid };
}

function gridCells(width, height) {
  const x = Array.from({ length: 4 }, (_, i) => Math.round(width * i / 3));
  const y = Array.from({ length: 4 }, (_, i) => Math.round(height * i / 3));
  return Array.from({ length: 9 }, (_, i) => {
    const col = i % 3, row = Math.floor(i / 3);
    return [x[col], y[row], x[col + 1] - x[col], y[row + 1] - y[row]];
  });
}

function copyCrop(image, [x, y, width, height]) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * image.width + x) * 4;
    image.rgba.copy(pixels, row * width * 4, start, start + width * 4);
  }
  return pixels;
}

function pointOk(point, limits) {
  return Array.isArray(point) && point.length === 2 && point.every((n, axis) => Number.isInteger(n) && n >= 0 && n <= limits[axis]);
}

function verifySourceCell(rect, image, label) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(value => Number.isInteger(value) && value >= 0)) {
    throw Error(`缺少原图裁格坐标：${label}`);
  }
  const [x, y, width, height] = rect;
  if (width < 256 || height < 192 || x + width > image.width || y + height > image.height) {
    throw Error(`源格尺寸或边界有误：${label} [${rect}]`);
  }
}

function buildSpell(spell, sourceRoot = path.join(artRoot, spell)) {
  const batch = batchFor(spell);
  if (!batch) throw Error(`未知小样：${spell}`);
  const config = batch.spells[spell];
  const layout = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'layout.json'), 'utf8'));
  const generation = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'generation.json'), 'utf8'));
  const sheets = readSheets(spell, sourceRoot, layout.sourceFiles, config.sheetCount);
  const sourceRecords = new Map(sheets.map(({ page }) => {
    const record = generation.records?.find(item => item.sha256 === page.sha256);
    if (!record?.id || typeof record.prompt !== 'string' || !record.prompt || !record.transparentBackground) {
      throw Error(`原画摘要与透明来源记录不匹配：${spell}/${page.id}`);
    }
    return [page.id, record.id];
  }));
  const sourceSize = [1024, 1024], rootAnchor = [512, 512];
  const manifest = { schemaVersion: 1, assetRevision: `${batch.revision}/${spell}`, spell, artStyle: 'handpainted',
    sourceKind: 'handpainted-repair', sourceSize, rootAnchor, sampling: 'smooth', pixelsPerUnit: config.density,
    pages: sheets.map(sheet => sheet.page), frames: {}, clips: {} };
  const poses = {}, digests = new Set(), cells = new Set(), crops = new Map();
  for (const phase of phases) {
    if (config.aliases?.[phase]) {
      if (Object.hasOwn(layout, phase)) throw Error(`兼容入口不能同时声明独立原画：${spell}/${phase}`);
      continue;
    }
    const stage = layout[phase];
    if (!Array.isArray(stage) || !stage.length) throw Error(`缺少逻辑阶段：${spell}/${phase}`);
    manifest.clips[phase] = { loop: config.loops.includes(phase), frames: stage.map((pose, index) => {
      const id = `${phase}/${index}`, label = `${spell}/${id}`;
      const sheet = sheets[pose.sheet - 1];
      if (!sheet) throw Error(`未知源图：${label}`);
      verifySourceCell(pose.cell, sheet.image, label);
      const cellId = `${pose.sheet}/${pose.slot}`;
      if (!Number.isInteger(pose.slot) || pose.slot < 1 || pose.slot > 9 || cells.has(cellId)) {
        throw Error(`源格重复或编号有误：${label} ${cellId}`);
      }
      cells.add(cellId);
      const [x, y, cellWidth, cellHeight] = pose.cell;
      const dimensions = [cellWidth, cellHeight];
      if (!pointOk(pose.root, dimensions) || !Object.values(pose.sockets || {}).every(point => pointOk(point, dimensions))) {
        throw Error(`根点或挂点越过源格：${label}`);
      }
      const alpha = alphaBounds(sheet.image, pose.cell);
      // The generated alpha can leave isolated near-zero pixels on empty
      // gutters. Keep all painted contours and eight native pixels of halo.
      // No pixel inside the exported rectangle is changed, even at alpha 0.
      const edgeFloor = 12, edgePadding = 8;
      const paint = alphaBounds(sheet.image, pose.cell, edgeFloor);
      if (alpha.visible < 256 || alpha.partial < 128 || alpha.transparent < 256 || alpha.edgeSolid > 12) {
        throw Error(`可见像素、半透明边或裁格边缘异常：${label} ${JSON.stringify(alpha)}`);
      }
      const [paintX, paintY, paintWidth, paintHeight] = paint.bounds;
      if (paint.visible < 256) throw Error(`裁格没有足够的绘画内容：${label}`);
      const left = Math.max(0, paintX - edgePadding), top = Math.max(0, paintY - edgePadding);
      const width = Math.min(cellWidth, paintX + paintWidth + edgePadding) - left;
      const height = Math.min(cellHeight, paintY + paintHeight + edgePadding) - top;
      const rect = [x + left, y + top, width, height];
      const pixels = copyCrop(sheet.image, rect);
      const digest = hash(pixels);
      if (digests.has(digest)) throw Error(`重复原画姿态：${label}`);
      digests.add(digest);
      const dx = rootAnchor[0] - pose.root[0], dy = rootAnchor[1] - pose.root[1];
      const toSource = ([px, py]) => [px + dx, py + dy];
      const fit = pose.fitRect || paint.bounds;
      if (!Array.isArray(fit) || fit.length !== 4 || !fit.every(Number.isInteger) || fit[2] <= 0 || fit[3] <= 0 ||
        !pointOk(fit.slice(0, 2), dimensions) || !pointOk([fit[0] + fit[2], fit[1] + fit[3]], dimensions)) {
        throw Error(`拟合框越过源格：${label}`);
      }
      const sockets = Object.fromEntries(Object.entries({ ...pose.sockets, fitOrigin: fit.slice(0, 2),
        fitCorner: [fit[0] + fit[2], fit[1] + fit[3]] }).map(([name, point]) => [name, toSource(point)]));
      manifest.frames[id] = { page: sheet.page.id, rect, trim: [left + dx, top + dy, width, height], sockets };
      const promptRef = `generation.json#${sourceRecords.get(sheet.page.id)}`;
      poses[id] = { ...pose, source: sheet.page.url, sourceSize: sheet.page.size, sourcePngSha256: sheet.page.sha256,
        promptRef, fitRect: fit, sourceCrop: rect, alpha, trimAlphaFloor: edgeFloor, trimPadding: edgePadding,
        cropAlpha: alphaBounds(sheet.image, rect), rgbaSha256: digest, runtimeTrim: manifest.frames[id].trim };
      crops.set(id, { pixels, width, height });
      return { id, durationMs: pose.durationMs };
    }) };
  }
  if (spell === 'hellfire') {
    const formation = manifest.clips.cast.frames, steady = manifest.clips.status.frames;
    manifest.clips.status = { loop: true, frames: [...formation, ...steady],
      loopRange: [formation.length, formation.length + steady.length - 1] };
    manifest.clips.expire = { loop: false, frames: [...manifest.clips.end.frames, ...manifest.clips.expire.frames] };
  }
  if (config.statusIntroCount) {
    const status = manifest.clips.status;
    if (status.frames.length < config.statusIntroCount + 2) throw Error(`持续阶段缺少成熟姿态：${spell}`);
    status.loopRange = [config.statusIntroCount, status.frames.length - 1];
  }
  for (const [alias, target] of Object.entries(config.aliases || {})) {
    manifest.clips[alias] = manifest.clips[target];
  }
  // Preserve phase order for stage packs and reports even when compatibility aliases share poses.
  manifest.clips = Object.fromEntries(phases.map(phase => [phase, manifest.clips[phase]]));
  if (config.poseCount && crops.size !== config.poseCount) throw Error(`独立姿态数不符：${spell} ${crops.size}/${config.poseCount}`);
  validateMotionManifest(manifest);
  return { manifest, sheets, crops, calibration: { revision: manifest.assetRevision, sourceSize, rootAnchor,
    pixelsPerUnit: config.density, poseCount: crops.size, aliases: config.aliases ?? {}, sheets: manifest.pages,
    generationFile: 'generation.json', poses, phases: manifest.clips } };
}

function makeContactSheet(sample) {
  // A form-in prefix belongs to its own row in the visual inspection sheet.
  const rows = Object.entries(sample.manifest.clips).filter(([phase]) => !sample.calibration.aliases[phase])
    .map(([phase, clip]) => clip.frames.filter(frame => frame.id.startsWith(phase + '/')));
  const gap = 12, cellWidth = Math.max(...Array.from(sample.crops.values(), crop => crop.width)) + gap;
  const cellHeight = Math.max(...Array.from(sample.crops.values(), crop => crop.height)) + gap;
  const width = Math.max(...rows.map(frames => frames.length)) * cellWidth + gap;
  const height = rows.length * cellHeight + gap;
  const canvas = Buffer.alloc(width * height * 4, 18);
  for (let i = 3; i < canvas.length; i += 4) canvas[i] = 255;
  for (let row = 0; row < rows.length; row++) {
    rows[row].forEach(({ id }, col) => {
      const crop = sample.crops.get(id);
      const x0 = col * cellWidth + gap + Math.floor((cellWidth - gap - crop.width) / 2);
      const y0 = row * cellHeight + gap + Math.floor((cellHeight - gap - crop.height) / 2);
      for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
        const from = (y * crop.width + x) * 4, to = ((y0 + y) * width + x0 + x) * 4;
        const a = crop.pixels[from + 3] / 255;
        for (let channel = 0; channel < 3; channel++) {
          canvas[to + channel] = Math.round(a * crop.pixels[from + channel] + (1 - a) * canvas[to + channel]);
        }
      }
    });
  }
  return encodeRgba(width, height, canvas);
}

function indexScript(index, stages, { replace = [] } = {}) {
  // Node uses the registered bundle to serve exact URLs. The browser folds
  // descriptors into the existing selectors before the ordinary loader runs.
  const existing = 'Object.hasOwn(base.groups, id) || Object.hasOwn(stages.groups, id)';
  const conflicts = replace.length
    ? `(${JSON.stringify(replace)}.includes(id) ? (!Object.hasOwn(base.groups, id) || !Object.hasOwn(stages.groups, id)) : (${existing}))`
    : existing;
  return Buffer.from(`(function (root, bundle) {
  if (typeof module === 'object' && module.exports) {
    module.exports = bundle;
    return;
  }
  const base = root.WizardResourceIndex;
  const stages = root.WizardStageIndex;
  if (!base || stages?.version !== base.version || bundle.resources.version !== bundle.stages.version ||
      base.runtimeEncoding !== bundle.resources.runtimeEncoding || base.runtimeProjection !== bundle.resources.runtimeProjection) {
    throw Error('Incompatible handpainted spell sample index');
  }
  for (const id of Object.keys(bundle.resources.groups)) {
    if (${conflicts} || !Object.hasOwn(bundle.stages.groups, id)) {
      throw Error('Conflicting handpainted spell sample group: ' + id);
    }
  }
  root.WizardResourceIndex = {...base, groups: {...base.groups, ...bundle.resources.groups},
    metadataBounds: {...base.metadataBounds, indexBytes: base.metadataBounds.indexBytes + bundle.resources.metadataBounds.indexBytes}};
  root.WizardStageIndex = {...stages, groups: {...stages.groups, ...bundle.stages.groups},
    metadataBounds: {indexBytes: stages.metadataBounds.indexBytes + bundle.stages.metadataBounds.indexBytes}};
})(typeof globalThis !== 'undefined' ? globalThis : this, ${JSON.stringify({ resources: index, stages })});\n`);
}

async function buildBatch({ spells, qa, revision, indexName, artDirectory = 'art' }, outputPublic = publicRoot) {
  const qaRoot = path.join(project, 'QA', qa);
  const samples = Object.keys(spells).map(spell => buildSpell(spell));
  const pages = new Map(samples.flatMap(sample => sample.sheets.map(sheet => [sheet.page.url, sheet.bytes])));
  const groups = samples.map(({ manifest }) => ({ id: `handpainted-spell-${manifest.spell}`, manifest }));
  const resources = path.join(outputPublic, 'resources');
  const { index, report } = await runtime.build({ outputRoot: resources, groups, includeStaticImages: false,
    readPage: page => pages.get(page.url) });
  const { sidecar, pack, stageCount, largestStageBytes } = compileStages(index, path.join(resources, index.version));
  const poseCount = samples.reduce((sum, sample) => sum + sample.crops.size, 0);
  if (report.logicalFrames !== poseCount || report.uniquePNGs !== poseCount || stageCount !== phases.length * samples.length) {
    throw Error('手绘字典的独立原画或逻辑入口数量不符');
  }
  const publish = (file, bytes) => writeNew(file, bytes, { allowExclusiveCopy: true });
  publish(path.join(resources, sidecar.pack), pack);
  const result = { revision, version: index.version, ...report, stageCount, largestStageBytes,
    stagePack: sidecar.pack, stagePackBytes: pack.length, indexMetadataBytes: index.metadataBounds.indexBytes,
    stageIndexMetadataBytes: sidecar.metadataBounds.indexBytes };
  if (outputPublic === publicRoot) {
    for (const sample of samples) {
      const name = sample.manifest.spell;
      publish(path.join(qaRoot, artDirectory, `${name}-contact-sheet.png`), makeContactSheet(sample));
      publish(path.join(artRoot, name, 'calibration.json'), json(sample.calibration));
    }
    publish(path.join(qaRoot, artDirectory, 'build-report.json'), json(result));
  }
  publish(path.join(outputPublic, indexName), indexScript(index, sidecar));
  return result;
}

if (require.main === module) {
  const [option, spell, count] = process.argv.slice(2);
  const batch = batchFor(spell);
  if (option === '--inspect' && batch) {
    const sourceRoot = path.join(artRoot, spell), layoutFile = path.join(sourceRoot, 'layout.json');
    const files = fs.existsSync(layoutFile) ? JSON.parse(fs.readFileSync(layoutFile, 'utf8')).sourceFiles : undefined;
    const sheetCount = count === undefined ? batch.spells[spell].sheetCount : Number(count);
    if (sheetCount !== undefined && (!Number.isInteger(sheetCount) || sheetCount < 1 || sheetCount > 3)) {
      throw Error('源图检查张数须为 1–3');
    }
    const inspection = readSheets(spell, sourceRoot, files, sheetCount).map(({ page, image }) => ({ page,
      cells: gridCells(...page.size).map((cell, i) => ({ slot: i + 1, cell, ...alphaBounds(image, cell, 12) })) }));
    console.log(JSON.stringify(inspection, null, 2));
  } else if (option === undefined || option === '--expansion' || option === '--completion') {
    const selected = option === '--completion' ? completionBatch : option === '--expansion' ? expansionBatch : samplesBatch;
    buildBatch(selected).then(result => console.log(JSON.stringify({ version: result.version, frames: result.uniquePNGs,
      stageCount: result.stageCount, stagePackBytes: result.stagePackBytes }))).catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
  } else {
    throw Error('用法：node tools/wizard-art/build-repair-samples.js [--expansion | --completion | --inspect 咒语 [张数]]');
  }
}

module.exports = { buildSpell, indexScript, buildBatch, spellBatches: [samplesBatch, expansionBatch, completionBatch] };
