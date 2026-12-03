'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { decodeRgba, encodeRgba } = require('./frame-dictionary');
const { indexScript } = require('./build-repair-samples');
const runtime = require('./build-runtime-resources');
const { compileStages, writeNew } = require('./build-stage-resources');
const { validateMotionManifest } = require('../../games/wizard/public/visual');

const project = path.resolve(__dirname, '../..');
const publicRoot = path.join(project, 'games/wizard/public');
const assetPrefix = 'tools/wizard-art/handpainted-completion/guardians';
const qaRoot = path.join(project, 'QA/巫师对决全量手绘_2026-11-26/art/guardians');
const revision = 'wizard-handpainted-guardian-completion-2026-11-26-v1';
const species = ['wolf', 'fox', 'owl', 'hare', 'otter'];
const rootAnchor = [512, 512];
const sourceSize = [1024, 1024];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const publish = (file, bytes) => writeNew(file, bytes, { allowExclusiveCopy: true });

const sequences = {
  form: ['2/1', '2/1', '1/1', '1/1', '2/2', '2/3'],
  guard: ['1/2', '1/2', '2/2', '2/3', '2/3', '2/2'],
  intercept: ['1/3', '1/3', '2/4', '2/4', '1/4', '2/5'],
  charge: ['1/4', '1/5', '1/5', '1/6', '1/6', '2/5'],
  hit: ['1/7', '1/7', '2/6', '2/6', '2/7', '2/7'],
  exhaust: ['2/7', '2/7', '1/8', '1/8', '2/8', '2/8'],
  end: ['2/8', '2/8', '1/9', '1/9', '2/9', '2/9'],
};
const timings = { form: 360, guard: 540, intercept: 130, charge: 264, hit: 170, exhaust: 250, end: 360 };

function inspectCell(image, cell) {
  const [x, y, width, height] = cell;
  let left = width, right = -1, top = height, bottom = -1;
  let transparent = 0, translucent = 0, opaque = 0, solidAtBoundary = 0;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const alpha = image.rgba[((y + row) * image.width + x + col) * 4 + 3];
      if (alpha === 0) transparent++;
      else if (alpha === 255) opaque++;
      else translucent++;
      if (alpha < 12) continue;
      if (alpha >= 64 && (row === 0 || col === 0 || row === height - 1 || col === width - 1)) solidAtBoundary++;
      left = Math.min(left, col);
      right = Math.max(right, col);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
    }
  }
  if (right < left || bottom < top || opaque + translucent < 256 || translucent < 128
      || transparent < 256 || solidAtBoundary > 4) throw Error('不完整的透明原画格：' + JSON.stringify(cell));
  const x0 = Math.max(left - 8, 0), y0 = Math.max(top - 8, 0);
  const w = Math.min(right + 9, width) - x0, h = Math.min(bottom + 9, height) - y0;
  return { crop: [x0, y0, w, h], transparent, translucent, opaque, solidAtBoundary };
}

function buildGuardian(id) {
  const source = path.join(project, assetPrefix, id);
  const layout = JSON.parse(fs.readFileSync(path.join(source, 'layout.json'), 'utf8'));
  if (layout.sheets.length !== 2 || !Number.isFinite(layout.density)) throw Error('缺少两张原画或密度：' + id);
  const frames = {}, pages = [], originals = new Map(), calibration = {};
  for (const [sheetIndex, spec] of layout.sheets.entries()) {
    const filename = `sheet-${sheetIndex + 1}.png`;
    const bytes = fs.readFileSync(path.join(source, filename));
    const generation = JSON.parse(fs.readFileSync(path.join(source, `generation-${sheetIndex + 1}.json`), 'utf8'));
    if (generation.sha256 !== hash(bytes) || generation.file !== filename || !generation.transparentBackground || !generation.prompt) {
      throw Error('原画与生成记录不符：' + id + '/' + filename);
    }
    const image = decodeRgba(bytes);
    const page = { id: `sheet${sheetIndex + 1}`, url: `${assetPrefix}/${id}/${filename}`,
      size: [image.width, image.height], sha256: generation.sha256 };
    pages.push(page);
    originals.set(page.url, bytes);
    if (spec.anchors.length !== 9) throw Error('缺少九个挂点记录：' + id + '/' + filename);
    for (const [slot, anchor] of spec.anchors.entries()) {
      const col = slot % 3, row = Math.floor(slot / 3);
      const left = Math.round(image.width * col / 3), top = Math.round(image.height * row / 3);
      const cell = [left, top, Math.round(image.width * (col + 1) / 3) - left,
        Math.round(image.height * (row + 1) / 3) - top];
      const { crop, ...alpha } = inspectCell(image, cell);
      const [root, contact, pawNear, pawFar] = anchor;
      if (anchor.length !== 4 || !anchor.every(point => point.length === 2 && point.every((n, axis) =>
        Number.isInteger(n) && n >= 0 && n < cell[axis + 2]))) {
        throw Error('守护兽挂点越过原画：' + id + '/' + filename + '/' + (slot + 1));
      }
      const offset = rootAnchor.map((point, axis) => point - root[axis]);
      const place = point => point.map((n, axis) => n + offset[axis]);
      const [x, y, w, h] = crop;
      const sockets = { root: rootAnchor, contact: place(contact), pawNear: place(pawNear), pawFar: place(pawFar) };
      const key = `${sheetIndex + 1}/${slot + 1}`;
      frames[key] = { page: page.id, rect: [x + left, y + top, w, h],
        trim: [...place([x, y]), w, h], sockets, sourcePose: `${id}/${key}` };
      calibration[key] = { cell, sourceCrop: frames[key].rect, alpha, root, contact, pawNear, pawFar,
        sockets, trim: frames[key].trim, sourceSize: page.size, source: page.url, sha256: page.sha256 };
    }
  }
  const clips = Object.fromEntries(Object.entries(sequences).map(([name, sequence]) => [name, {
    loop: ['guard', 'charge'].includes(name),
    frames: sequence.map(pose => ({ id: pose, durationMs: timings[name] / sequence.length })),
  }]));
  const manifest = { schemaVersion: 1, assetRevision: `${revision}/${id}`, sampling: 'smooth', artStyle: 'handpainted',
    identity: { guardian: id, detail: layout.identity }, pixelsPerUnit: layout.density, rootAnchor, sourceSize, frames, pages, clips };
  validateMotionManifest(manifest);
  return { manifest, originals, audit: { poses: calibration, phases: clips, rootAnchor, sourceSize, density: layout.density } };
}

function calibratedDeer() {
  const approved = require('../../games/wizard/public/handpainted').guardians.deer;
  const manifest = structuredClone(approved);
  manifest.assetRevision = `${revision}/deer`;
  const phases = manifest.clips;
  const hitFrames = [...phases.intercept.frames.slice(4), ...phases.guard.frames.slice(0, 2)];
  const exhaustFrames = [...phases.intercept.frames.slice(-2), ...phases.end.frames.slice(4)];
  for (const [name, refs] of [['hit', hitFrames], ['exhaust', exhaustFrames]]) {
    phases[name] = { loop: false, frames: refs.map(({ id }) => ({ id, durationMs: timings[name] / refs.length })) };
  }
  validateMotionManifest(manifest);
  return manifest;
}

function contactSheet(result) {
  const width = 684, height = 472;
  const rgba = Buffer.alloc(width * height * 4);
  for (let p = 0; p < rgba.length; p += 4) { rgba[p] = 22; rgba[p + 1] = 28; rgba[p + 2] = 40; rgba[p + 3] = 255; }
  const sheets = new Map(result.manifest.pages.map(page => [page.id, decodeRgba(result.originals.get(page.url))]));
  Object.values(result.manifest.frames).forEach(({ page, rect: [sx, sy, sw, sh] }, i) => {
    const src = sheets.get(page);
    const scale = Math.min(103 / sw, 135 / sh);
    const w = Math.round(sw * scale), h = Math.round(sh * scale);
    const x0 = i % 6 * 114 + Math.floor((114 - w) / 2);
    const y0 = Math.floor(i / 6) * 157 + Math.floor((157 - h) / 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const from = ((sy + Math.floor(y / scale)) * src.width + sx + Math.floor(x / scale)) * 4;
      const to = ((y0 + y) * width + x0 + x) * 4;
      const alpha = src.rgba[from + 3] / 255;
      for (let c = 0; c < 3; c++) rgba[to + c] = Math.round(rgba[to + c] * (1 - alpha) + src.rgba[from + c] * alpha);
    }
  });
  return encodeRgba(width, height, rgba);
}

async function build(outputPublic = publicRoot) {
  const beasts = new Map(species.map(id => [id, buildGuardian(id)]));
  const deer = calibratedDeer();
  const groups = [{ id: 'handpainted-guardian-deer', manifest: deer }, ...Array.from(beasts, ([id, entry]) =>
    ({ id: 'handpainted-guardian-' + id, manifest: entry.manifest }))];
  const originals = new Map(Array.from(beasts.values()).flatMap(entry => [...entry.originals]));
  const outputRoot = path.join(outputPublic, 'resources');
  const { index, report } = await runtime.build({ outputRoot, groups, includeStaticImages: false, readPage: page =>
    originals.get(page.url) || fs.readFileSync(path.join(publicRoot, 'sprites', path.basename(page.url.split('?')[0]))) });
  const { sidecar, pack, stageCount, largestStageBytes } = compileStages(index, path.join(outputRoot, index.version));
  if (stageCount !== groups.length * Object.keys(sequences).length) throw Error('六兽七阶段构建不完整');
  publish(path.join(outputRoot, sidecar.pack), pack);
  if (outputPublic === publicRoot) {
    for (const [id, result] of beasts) {
      publish(path.join(project, assetPrefix, id, 'calibration.json'), json(result.audit));
      publish(path.join(qaRoot, `${id}-contact-sheet.png`), contactSheet(result));
    }
    publish(path.join(qaRoot, 'deer-calibration.json'), json({ revision: deer.assetRevision, sourceSize: deer.sourceSize,
      rootAnchor: deer.rootAnchor, sourcePages: deer.pages, hit: deer.clips.hit, exhaust: deer.clips.exhaust }));
    publish(path.join(qaRoot, 'build-report.json'), json({ ...report, revision, stageCount, largestStageBytes,
      stagePack: sidecar.pack, stagePackBytes: pack.length, newOriginalPoses: species.length * 18 }));
  }
  publish(path.join(outputPublic, 'handpainted-completion-guardians-index.js'),
    indexScript(index, sidecar, { replace: ['handpainted-guardian-deer'] }));
  return { version: index.version, stageCount, stagePack: sidecar.pack };
}

if (require.main === module) build().then(report => console.log(JSON.stringify(report))).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { buildGuardian, calibratedDeer, build };
