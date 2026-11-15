'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { measureHandPaintedBudget, buildHandPaintedBatch } = require('../tools/wizard-art/handpainted-full-catalog');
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
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'handpainted-batch-'));
  const result = buildHandPaintedBatch({ batch: 1, sourceRoot: path.join(process.cwd(), 'tools/wizard-art/handpainted-sample/animation-source'), outRoot: out });
  assert.equal(result.files.length, 2);
  assert.equal(fs.existsSync(result.files[0]), true);
  assert.equal(result.manifest.quality.join(','), 'high,low');
});
