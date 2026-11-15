'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { measureHandPaintedBudget, buildHandPaintedBatch } = require('../tools/wizard-art/handpainted-full-catalog');
const { encodePng } = require('../games/wizard/pixel_validate');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('budget reports decoded, auxiliary and reserved bytes', () => {
  const report = measureHandPaintedBudget({ pages: [{ url: 'a', size: [1024, 1024], bytes: 1000 }], canvas: { width: 640, height: 360 }, jsHeapBytes: 123, gpuBytes: 456 });
  assert.equal(report.decodedRgbaBytes, 4194304);
  assert.equal(report.frameVariantReserveBytes, 2 * 1024 * 1024);
  assert.equal(report.withinCompact, true);
  assert.equal(report.withinStandard, true);
});

test('over budget is stopped instead of silently lowering quality', () => {
  const report = measureHandPaintedBudget({ decodedRgbaBytes: 63 * 1024 * 1024, compressedPngBytes: 2 * 1024 * 1024 });
  assert.equal(report.withinCompact, false);
  assert.equal(report.stopped, true);
  assert.match(report.stopReason, /stop batch/);
});

test('batch builder writes manifest and report metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-source-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-batch-'));
  const rgba = Buffer.from([255, 40, 20, 255, 0, 0, 0, 0, 20, 30, 40, 128, 0, 0, 0, 0]);
  fs.writeFileSync(path.join(root, 'sample.png'), encodePng(2, 2, rgba));
  const result = buildHandPaintedBatch({ batch: 1, sourceRoot: root, outRoot: out });
  assert.ok(result.files.length >= 5);
  assert.equal(fs.existsSync(result.files[0]), true);
  assert.equal(result.manifest.quality.join(','), 'high,low');
  assert.equal(result.report.budget.atlasPages, 1);
  assert.equal(result.report.budget.compressedPngBytes, fs.statSync(path.join(out, 'sample.png')).size);
  assert.equal(result.report.budget.decodedRgbaBytes, 2 * 2 * 4);
  assert.ok(fs.existsSync(path.join(out, 'sample.png.provenance.json')));
  assert.ok(fs.existsSync(path.join(out, 'sample.png.summary.json')));
  assert.ok(fs.existsSync(path.join(out, 'sample.png.calibration.json')));
});

test('batch builder rejects a missing source directory', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-batch-'));
  assert.throws(() => buildHandPaintedBatch({ batch: 1, sourceRoot: path.join(out, 'missing'), outRoot: out }), /sourceRoot|源目录|不存在/i);
});

test('batch builder rejects a source directory without transparent PNG', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-source-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-batch-'));
  fs.writeFileSync(path.join(root, 'opaque.png'), encodePng(1, 1, Buffer.from([255, 255, 255, 255])));
  assert.throws(() => buildHandPaintedBatch({ batch: 1, sourceRoot: root, outRoot: out }), /transparent|透明|PNG/i);
});

test('budget with no measured pages is stopped instead of reporting a compact fit', () => {
  const report = measureHandPaintedBudget({});
  assert.equal(report.stopped, true);
  assert.equal(report.withinCompact, false);
  assert.match(report.stopReason, /PNG|page|source/i);
});

test('zero-byte pages and explicit measurements stop with a clear reason', () => {
  for (const selection of [
    { compressedPngBytes: 0, decodedRgbaBytes: 0 },
    { pages: [{ url: 'empty.png', bytes: 0, size: [0, 0] }] },
  ]) {
    const report = measureHandPaintedBudget(selection);
    assert.equal(report.stopped, true);
    assert.equal(report.withinCompact, false);
    assert.match(report.stopReason, /positive|PNG|page|measure/i);
  }
});
