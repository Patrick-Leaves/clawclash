'use strict';

// Full hand-painted expansion contract. This module reads live registries at
// load time so a stale copied list cannot silently pass a batch review.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const spellbook = require('../../games/wizard/engine/spellbook');
const pixelate = require('../../games/wizard/public/pixelate');
const { parsePng } = require('../../games/wizard/pixel_validate');

const ROOT = path.join(__dirname, '..', '..');
const SERVER_FILE = path.join(ROOT, 'games/wizard/server.js');
const EXPECTED_SPELLS = ['stun','disarm','tickle','fireball','frost','cleave','shield','petrify','impede','silence','dispel','dance','shatter','blast','shadowblade','guardian','hang','hellfire'];
const FIRST_BATCH = ['stun','disarm','tickle','frost','cleave','petrify','impede','silence','dispel','dance','shatter','shadowblade','hang','hellfire'];
const SAMPLE_SPELLS = ['fireball','shield','blast'];
const APPEARANCE_IDS = Array.from({ length: 12 }, (_, i) => i + 1);
const SECOND_BATCH = APPEARANCE_IDS.slice(1);
const GUARDIAN_IDS = ['deer','wolf','fox','owl','hare','otter'];

function liveSpellIds() { return Object.keys(spellbook.book(2)); }
function liveAppearanceNames() {
  if (!Array.isArray(pixelate.NAMES)) throw new Error('pixelate.NAMES registry unavailable');
  return pixelate.NAMES.slice();
}
function liveGuardianNames() {
  const source = fs.readFileSync(SERVER_FILE, 'utf8');
  const match = source.match(/const GUARDIANS\s*=\s*\[([^\]]+)\]/);
  if (!match) throw new Error('guardian registry unavailable');
  return match[1].split(',').map(value => value.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}
function assertRegistry() {
  const spells = liveSpellIds();
  if (spells.join('|') !== EXPECTED_SPELLS.join('|')) throw new Error(`V2 spell registry changed: ${spells.join(',')}`);
  const names = liveAppearanceNames();
  if (names.length !== 12) throw new Error(`appearance registry changed: ${names.length}`);
  const guardians = liveGuardianNames();
  if (guardians.join('|') !== GUARDIAN_IDS.join('|')) throw new Error(`guardian registry changed: ${guardians.join(',')}`);
  return { spells, names, guardians };
}

const registry = assertRegistry();
const FULL_HANDPAINTED_CATALOG = Object.freeze({
  spells: Object.freeze(registry.spells.slice()),
  appearances: Object.freeze(registry.names.map((name, index) => ({ id: index + 1, name, batch: index === 0 ? 0 : 2, coveredBySample: index === 0 }))),
  guardians: Object.freeze(registry.guardians.slice()),
  completedBySample: Object.freeze({ spells: SAMPLE_SPELLS.concat('guardian'), appearances: [1], guardians: ['deer'] }),
});

function byteValue(value) { return Number.isFinite(value) && value >= 0 ? value : 0; }
function measureHandPaintedBudget(selection = {}) {
  const pages = new Map();
  const addPage = page => {
    if (!page) return;
    const url = page.url || page.file || `${page.id || pages.size}`;
    const size = page.size || [page.width, page.height];
    const decoded = Number.isFinite(page.decodedBytes) ? byteValue(page.decodedBytes) : (Array.isArray(size) ? byteValue(size[0]) * byteValue(size[1]) * 4 : 0);
    const compressed = byteValue(page.bytes || page.compressedBytes);
    pages.set(url, { compressed, decoded, measured: compressed > 0 || decoded > 0 });
  };
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (value.pages) value.pages.forEach(addPage);
    if (value.manifest) visit(value.manifest);
    for (const [key, child] of Object.entries(value)) if (!['pages','manifest'].includes(key) && child && typeof child === 'object') visit(child);
  };
  visit(selection);
  const hasExplicitCompressed = Object.prototype.hasOwnProperty.call(selection, 'compressedPngBytes');
  const hasExplicitDecoded = Object.prototype.hasOwnProperty.call(selection, 'decodedRgbaBytes');
  const hasMeasuredPages = [...pages.values()].some(page => page.measured);
  const hasPositiveExplicitBytes = (hasExplicitCompressed && byteValue(selection.compressedPngBytes) > 0)
    || (hasExplicitDecoded && byteValue(selection.decodedRgbaBytes) > 0);
  const hasMeasuredBytes = hasMeasuredPages || hasPositiveExplicitBytes;
  const compressedPngBytes = hasMeasuredPages ? [...pages.values()].reduce((sum, p) => sum + p.compressed, 0) : byteValue(selection.compressedPngBytes);
  const decodedRgbaBytes = hasMeasuredPages ? [...pages.values()].reduce((sum, p) => sum + p.decoded, 0) : byteValue(selection.decodedRgbaBytes);
  const atlasPages = hasMeasuredPages ? pages.size : byteValue(selection.atlasPages);
  const canvasBytes = byteValue(selection.canvasBytes) || byteValue(selection.canvas?.width) * byteValue(selection.canvas?.height) * 4;
  const jsHeapBytes = byteValue(selection.jsHeapBytes || selection.browser?.jsHeapBytes || selection.browser?.jsHeapSize);
  const gpuBytes = byteValue(selection.gpuBytes || selection.browser?.gpuBytes || selection.browser?.gpuMemoryBytes);
  const frameVariantReserveBytes = 2 * 1024 * 1024;
  const compactBytes = compressedPngBytes + decodedRgbaBytes + canvasBytes + jsHeapBytes + gpuBytes + frameVariantReserveBytes;
  const standardBytes = compactBytes;
  const compactLimit = 64 * 1024 * 1024, standardLimit = 96 * 1024 * 1024;
  const stopped = !hasMeasuredBytes || compactBytes > compactLimit;
  return { compressedPngBytes, decodedRgbaBytes, atlasPages, canvasBytes, jsHeapBytes, gpuBytes,
    frameVariantReserveBytes, compactBytes, standardBytes, withinCompact: !stopped && compactBytes <= compactLimit,
    withinStandard: !stopped && standardBytes <= standardLimit, stopped,
    stopReason: !hasMeasuredBytes ? 'no valid transparent PNG page or positive measured bytes; stop batch' : compactBytes > compactLimit ? 'compact budget exceeded; stop batch' : null };
}

function batchEntries(batch) {
  if (batch === 1 || batch === 'first') return { spells: FIRST_BATCH, appearances: [], guardians: [] };
  if (batch === 2 || batch === 'second') return { spells: [], appearances: SECOND_BATCH, guardians: [] };
  if (batch === 3 || batch === 'third') return { spells: [], appearances: [], guardians: GUARDIAN_IDS };
  throw new RangeError('unknown hand-painted batch');
}
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function isWithin(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}
function sourcePngFiles(sourceRoot, outRoot) {
  if (!sourceRoot) throw new Error('sourceRoot is required; provide a local transparent PNG directory');
  const root = path.resolve(sourceRoot);
  let stat;
  try { stat = fs.statSync(root); } catch { throw new Error(`sourceRoot directory does not exist: ${root}`); }
  if (!stat.isDirectory()) throw new Error(`sourceRoot is not a directory: ${root}`);
  const excluded = outRoot ? path.resolve(outRoot) : null;
  const files = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (excluded && isWithin(file, excluded)) continue;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && /\.png$/i.test(entry.name)) files.push(file);
    }
  };
  walk(root);
  return files;
}
function readTransparentSources(sourceRoot, outRoot) {
  const candidates = sourcePngFiles(sourceRoot, outRoot);
  const accepted = [], rejected = [];
  for (const file of candidates) {
    try {
      const bytes = fs.readFileSync(file);
      const png = parsePng(bytes, { maxPixels: 16 * 1024 * 1024 });
      let transparentPixels = 0;
      for (let index = 3; index < png.rgba.length; index += 4) if (png.rgba[index] < 255) transparentPixels++;
      if (!transparentPixels) throw new Error('PNG has no transparent pixels');
      accepted.push({ file, bytes, png, transparentPixels });
    } catch (error) {
      rejected.push({ file, reason: error.message || 'invalid PNG' });
    }
  }
  if (!accepted.length) {
    const detail = rejected.length ? ` (${rejected.map(item => `${path.basename(item.file)}: ${item.reason}`).join('; ')})` : '';
    throw new Error(`sourceRoot contains no valid transparent PNG${detail}`);
  }
  return { accepted, rejected };
}
function writeBatchPage(source, sourceRoot, outRoot, batch, index) {
  const relative = path.relative(path.resolve(sourceRoot), source.file);
  const output = path.join(path.resolve(outRoot), relative);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, source.bytes);
  const outputBytes = fs.readFileSync(output);
  const outputPng = parsePng(outputBytes, { maxPixels: 16 * 1024 * 1024 });
  const compressedPngBytes = outputBytes.length;
  const decodedRgbaBytes = outputPng.width * outputPng.height * 4;
  const provenance = { schemaVersion: 1, batch, source: relative, sourceSha256: sha256(outputBytes), transparentPixels: source.transparentPixels };
  const summary = { schemaVersion: 1, file: relative, width: outputPng.width, height: outputPng.height, compressedPngBytes, decodedRgbaBytes, pageIndex: index };
  const calibration = { schemaVersion: 1, channels: 4, bytesPerPixel: 4, alpha: 'straight', sourceSize: [outputPng.width, outputPng.height], transparent: true };
  const metadataFiles = [];
  for (const [suffix, data] of [['provenance', provenance], ['summary', summary], ['calibration', calibration]]) {
    const file = `${output}.${suffix}.json`;
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    metadataFiles.push(file);
  }
  return { output, metadataFiles, provenance, summary, calibration, page: { id: `page-${index}`, url: relative.replace(/\\/g, '/'), file: relative, size: [outputPng.width, outputPng.height], bytes: compressedPngBytes, decodedBytes: decodedRgbaBytes } };
}
function buildHandPaintedBatch({ batch, sourceRoot, outRoot } = {}) {
  const entries = batchEntries(batch);
  if (sourceRoot && /https?:\/\//i.test(sourceRoot)) throw new Error('paid external API/source is not allowed');
  const output = outRoot ? path.resolve(outRoot) : path.join(ROOT, 'QA', 'handpainted-batches');
  const sources = readTransparentSources(sourceRoot, output);
  fs.mkdirSync(output, { recursive: true });
  const pages = sources.accepted.map((source, index) => writeBatchPage(source, sourceRoot, output, batch, index));
  const manifest = { schemaVersion: 1, batch, sourceRoot: sourceRoot ? path.resolve(sourceRoot) : null,
    catalog: entries, generatedOffline: true, artStyle: 'handpainted', quality: ['high','low'], pages: pages.map(item => item.page) };
  const reportPages = pages.map(item => item.page);
  const report = { batch, source: path.resolve(sourceRoot), provenance: pages.map(item => item.provenance), calibration: pages.map(item => item.calibration), summary: pages.map(item => item.summary), rejected: sources.rejected, budget: measureHandPaintedBudget({ pages: reportPages }), stopped: false };
  if (report.budget.stopped) throw new Error(`hand-painted batch stopped: ${report.budget.stopReason}`);
  const manifestFile = path.join(output, `handpainted-batch-${batch}.json`);
  const reportFile = path.join(output, `handpainted-batch-${batch}-report.json`);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  return { manifest, report, files: [manifestFile, reportFile, ...pages.flatMap(item => [item.output, ...item.metadataFiles])] };
}

module.exports = { FULL_HANDPAINTED_CATALOG, FIRST_BATCH, SECOND_BATCH, GUARDIAN_IDS, liveSpellIds, liveAppearanceNames, liveGuardianNames, measureHandPaintedBudget, buildHandPaintedBatch };
