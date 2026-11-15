'use strict';

// Full hand-painted expansion contract. This module reads live registries at
// load time so a stale copied list cannot silently pass a batch review.
const fs = require('node:fs');
const path = require('node:path');
const spellbook = require('../../games/wizard/engine/spellbook');
const pixelate = require('../../games/wizard/public/pixelate');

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
    const decoded = byteValue(page.decodedBytes) || (Array.isArray(size) ? byteValue(size[0]) * byteValue(size[1]) * 4 : 0);
    pages.set(url, { compressed: byteValue(page.bytes || page.compressedBytes), decoded });
  };
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(visit);
    if (value.pages) value.pages.forEach(addPage);
    if (value.manifest) visit(value.manifest);
    for (const [key, child] of Object.entries(value)) if (!['pages','manifest'].includes(key) && child && typeof child === 'object') visit(child);
  };
  visit(selection);
  const compressedPngBytes = byteValue(selection.compressedPngBytes) || [...pages.values()].reduce((sum, p) => sum + p.compressed, 0);
  const decodedRgbaBytes = byteValue(selection.decodedRgbaBytes) || [...pages.values()].reduce((sum, p) => sum + p.decoded, 0);
  const atlasPages = byteValue(selection.atlasPages) || pages.size;
  const canvasBytes = byteValue(selection.canvasBytes) || byteValue(selection.canvas?.width) * byteValue(selection.canvas?.height) * 4;
  const jsHeapBytes = byteValue(selection.jsHeapBytes || selection.browser?.jsHeapBytes || selection.browser?.jsHeapSize);
  const gpuBytes = byteValue(selection.gpuBytes || selection.browser?.gpuBytes || selection.browser?.gpuMemoryBytes);
  const frameVariantReserveBytes = 2 * 1024 * 1024;
  const compactBytes = compressedPngBytes + decodedRgbaBytes + canvasBytes + jsHeapBytes + gpuBytes + frameVariantReserveBytes;
  const standardBytes = compactBytes;
  const compactLimit = 64 * 1024 * 1024, standardLimit = 96 * 1024 * 1024;
  return { compressedPngBytes, decodedRgbaBytes, atlasPages, canvasBytes, jsHeapBytes, gpuBytes,
    frameVariantReserveBytes, compactBytes, standardBytes, withinCompact: compactBytes <= compactLimit,
    withinStandard: standardBytes <= standardLimit, stopped: compactBytes > compactLimit,
    stopReason: compactBytes > compactLimit ? 'compact budget exceeded; stop batch' : null };
}

function batchEntries(batch) {
  if (batch === 1 || batch === 'first') return { spells: FIRST_BATCH, appearances: [], guardians: [] };
  if (batch === 2 || batch === 'second') return { spells: [], appearances: SECOND_BATCH, guardians: [] };
  if (batch === 3 || batch === 'third') return { spells: [], appearances: [], guardians: GUARDIAN_IDS };
  throw new RangeError('unknown hand-painted batch');
}
function buildHandPaintedBatch({ batch, sourceRoot, outRoot } = {}) {
  const entries = batchEntries(batch);
  if (sourceRoot && /https?:\/\//i.test(sourceRoot)) throw new Error('paid external API/source is not allowed');
  const output = outRoot ? path.resolve(outRoot) : path.join(ROOT, 'QA', 'handpainted-batches');
  fs.mkdirSync(output, { recursive: true });
  const manifest = { schemaVersion: 1, batch, sourceRoot: sourceRoot ? path.resolve(sourceRoot) : null,
    catalog: entries, generatedOffline: true, artStyle: 'handpainted', quality: ['high','low'] };
  const report = { batch, source: sourceRoot || 'repository-offline', provenance: [], calibration: [], budget: measureHandPaintedBudget({}), stopped: false };
  const manifestFile = path.join(output, `handpainted-batch-${batch}.json`);
  const reportFile = path.join(output, `handpainted-batch-${batch}-report.json`);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  return { manifest, report, files: [manifestFile, reportFile] };
}

module.exports = { FULL_HANDPAINTED_CATALOG, FIRST_BATCH, SECOND_BATCH, GUARDIAN_IDS, liveSpellIds, liveAppearanceNames, liveGuardianNames, measureHandPaintedBudget, buildHandPaintedBatch };
