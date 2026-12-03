'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const codec = require('../../games/wizard/public/resource-codec');
const visual = require('../../games/wizard/public/visual');
const index = require('../../games/wizard/public/resource-index');
const PUBLIC = path.resolve(__dirname, '../../games/wizard/public');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// Charge container slots, keys and strings, even when V8 may intern them.
// This is a construction/residency ledger, independent of measured Chrome heap.
function estimatedBytes(value, seen = new Set()) {
  if (typeof value === 'string') return 32 + 2 * value.length;
  if (!value || typeof value !== 'object') return 8;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (Array.isArray(value)) {
    return 64 + value.reduce((sum, item) => sum + 8 + estimatedBytes(item, seen), 0);
  }
  return Object.entries(value).reduce((sum, [key, item]) =>
    sum + 64 + 2 * key.length + estimatedBytes(item, seen), 96);
}

function envelope(manifest) {
  const [rootX, rootY] = manifest.rootAnchor;
  const px = visual.motionPixelsPerUnit(manifest);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const {trim: [x, y, w, h]} of Object.values(manifest.frames)) {
    if (w <= 1 && h <= 1) continue;
    left = Math.min(left, (x - rootX) / px);
    top = Math.min(top, (y - rootY) / px);
    right = Math.max(right, (x + w - rootX) / px);
    bottom = Math.max(bottom, (y + h - rootY) / px);
  }
  return Number.isFinite(left) ? {left, top, right, bottom} : {left: -24, top: -24, right: 24, bottom: 12};
}

function packClip(full, name) {
  const {pages, frames, clips, audit, ...header} = full;
  const clip = clips[name], ids = new Set(clip.frames.map(ref => ref.id));
  const kept = Object.fromEntries(Object.entries(frames).filter(([id]) => ids.has(id)));
  const usedPages = new Set(Object.values(kept).map(frame => frame.page));
  const packed = codec.encode({
    ...header, pages: pages.filter(page => usedPages.has(page.id)), frames: kept, clips: {[name]: clip},
  }, {...audit, stage: name, originalFrameCount: ids.size});
  const decoded = codec.decode(packed);
  visual.validateMotionManifest(decoded);
  const bytes = Buffer.from(JSON.stringify(packed) + '\n');
  const inputBound = bytes.length * 3 + 65536;
  if (inputBound > 2097152) throw Error('Stage exceeds input budget: ' + audit.group + '/' + name);
  const pageMapBytes = decoded.pages.reduce((sum, p) => sum + 128 + 2 * (p.id.length + p.url.length), 128);
  const retainedBytes = estimatedBytes(decoded) + pageMapBytes + 2048;
  const constructionBytes = retainedBytes + estimatedBytes(packed) + packed.nodes.length * 16 +
    2 * bytes.length + pageMapBytes + 16 * ids.size;
  return {bytes, inputBound, metadataBounds: {retainedBytes, constructionBytes}};
}

// Existing files are accepted only byte-for-byte. Publish complete files with
// an exclusive hard link, so interrupted or concurrent builds expose no prefix.
function checkParents(file) {
  const dir = path.dirname(file), parent = path.dirname(dir);
  if (dir !== parent) checkParents(dir);
  const stat = fs.lstatSync(dir, {throwIfNoEntry: false});
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Unsafe output directory: ' + dir);
}
function matches(file, bytes) {
  checkParents(file);
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return false;
  if (!stat.isFile() || stat.isSymbolicLink() || !fs.readFileSync(file).equals(bytes)) throw Error('Output conflict: ' + file);
  return true;
}
function writeNew(file, bytes, { allowExclusiveCopy = false } = {}) {
  if (matches(file, bytes)) return;
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temp = path.join(path.dirname(file), '.wizard-stage-' + crypto.randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx');
  try {
    try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    try { fs.linkSync(temp, file); } catch (error) {
      if (allowExclusiveCopy && ['EPERM', 'ENOTSUP'].includes(error.code)) {
        // Some Windows sandboxes block hard links even inside the workspace.
        // The caller keeps the bundle unregistered until its files are complete.
        try { fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL); } catch (copyError) {
          if (copyError.code !== 'EEXIST' || !matches(file, bytes)) throw copyError;
        }
      } else if (error.code !== 'EEXIST' || !matches(file, bytes)) throw error;
    }
  } finally {
    fs.unlinkSync(temp);
  }
}

function compileStages(index, versionRoot) {
  const prefix = '/games/wizard/resources/' + index.version + '/';
  const sidecar = {version: index.version, groups: {}, metadataBounds: {indexBytes: 0}};
  let offset = 0, stageCount = 0, largestStageBytes = 0;
  const chunks = [];
  for (const [id, spec] of Object.entries(index.groups)) {
    if (!/^(pixel|handpainted)-(guardian|spell)-[a-z0-9_-]+$/.test(id)) continue;
    if (spec.url !== prefix + 'groups/' + id + '.json') throw Error('Unexpected group URL: ' + id);
    const file = fs.readFileSync(path.join(versionRoot, 'groups', id + '.json'));
    if (file.length !== spec.fileBytes || hash(file) !== spec.sha256) throw Error('Registered group bytes differ: ' + id);
    const full = codec.decode(JSON.parse(file));
    visual.validateMotionManifest(full);
    if (full.audit.group !== id || full.audit.originalFrameCount !== Object.keys(full.frames).length) {
      throw Error('Invalid audit group: ' + id);
    }
    const group = sidecar.groups[id] = {stages: {}};
    if (id.includes('-guardian-')) group.bodyBounds = envelope(full);
    for (const name of Object.keys(full.clips)) {
      if (!/^[a-z0-9_-]+$/.test(name)) throw Error('Unexpected stage name: ' + name);
      const {bytes, inputBound, metadataBounds} = packClip(full, name);
      group.stages[name] = {url: prefix + 'stages/' + id + '/' + name + '.json', offset,
        sha256: hash(bytes), fileBytes: bytes.length, inputBound, compressedBytes: inputBound, metadataBounds};
      chunks.push(bytes);
      offset += bytes.length;
      stageCount++;
      largestStageBytes = Math.max(largestStageBytes, bytes.length);
    }
  }
  const pack = Buffer.concat(chunks);
  sidecar.pack = 'stages-v1-' + hash(pack) + '.pack';
  sidecar.metadataBounds.indexBytes = estimatedBytes(sidecar) + 4096;
  return { sidecar, pack, stageCount, largestStageBytes };
}

function stageIndexScript(sidecar) {
  return Buffer.from("(function(r,v){if(typeof module==='object'&&module.exports)module.exports=v;else r.WizardStageIndex=v;})(typeof globalThis!=='undefined'?globalThis:this," +
    JSON.stringify(sidecar) + ");\n");
}

function buildStages({outputRoot, checkOnly = false, resources = index, versionRoot = path.join(PUBLIC, 'resources', resources.version)} = {}) {
  if (!outputRoot) throw Error('Explicit outputRoot required');
  const {sidecar, pack, stageCount, largestStageBytes} = compileStages(resources, versionRoot);
  const script = stageIndexScript(sidecar);
  const outputs = [[path.resolve(outputRoot, 'resources', sidecar.pack), pack], [path.resolve(outputRoot, 'stage-index.js'), script]];
  for (const [file, bytes] of outputs) {
    if (!matches(file, bytes) && checkOnly) throw Error('Missing stage output: ' + file);
  }
  if (!checkOnly) for (const [file, bytes] of outputs) writeNew(file, bytes, {allowExclusiveCopy: true});
  return {version: resources.version, groups: Object.keys(sidecar.groups).length, stageCount, largestStageBytes,
    packBytes: pack.length, packSha256: hash(pack), indexFileBytes: script.length, indexHeapEstimate: sidecar.metadataBounds.indexBytes};
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === '--check')) throw Error('Expected only --check or no arguments');
  console.log(JSON.stringify(buildStages({outputRoot: PUBLIC, checkOnly: args[0] === '--check'})));
}
module.exports = {buildStages, compileStages, stageIndexScript, writeNew};
