'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let api = {};
try { api = require('../games/wizard/public/frame-residency'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const MiB = 1048576;
function measure(values = {}) {
  assert.equal(typeof api.measureResidencyBudget, 'function', 'budget implementation missing');
  return api.measureResidencyBudget({ imageBytes: 8 * MiB, variantBytes: 2 * MiB, canvasPixels: 3686400,
    metadataBytes: 6 * MiB, responseBytes: 2 * MiB, profile: 'compact', ...values });
}
test('compact and standard budgets itemize RGBA and separate extra graphics copies', () => {
  const a = measure(); assert.equal(a.totalBytes, 58851328); assert.equal(a.headroomBytes, 8257536);
  assert.equal(a.items.canvasBytes, 14745600); assert.equal(a.graphicsCopies.canvasBytes, 14745600);
  assert.equal(a.graphicsCopies.imageBytes, 8388608); assert.equal(a.graphicsCopies.variantBytes, 2097152);
  assert.equal(a.items.metadataBytes, 6291456); assert.equal(a.items.responseBytes, 2097152);
  assert.equal(a.pass, true); assert.equal(a.profiles.compact.pass, true); assert.equal(a.profiles.standard.pass, true);
  const b = measure({ canvasPixels: 8294400, profile: 'standard' });
  assert.equal(b.totalBytes, 95715328); assert.equal(b.headroomBytes, 4947968);
  assert.equal(b.profiles.compact.pass, false); assert.equal(b.profiles.standard.pass, true);
});
test('unknown, negative and oversized components cannot pass even with enough total headroom', () => {
  for (const values of [{ imageBytes: undefined }, { metadataBytes: null }, { responseBytes: NaN }, { variantBytes: -1 },
    { imageBytes: 8388609 }, { variantBytes: 2097153 }, { metadataBytes: 6291457 }, { responseBytes: 2097153 },
    { canvasPixels: 3686401 }, { profile: 'mystery' }]) {
    const result = measure(values); assert.equal(result.pass, false, JSON.stringify(values)); assert.ok(result.issues.length);
  }
  const unknown = measure({ imageBytes: undefined });
  assert.equal(unknown.items.imageBytes, null); assert.equal(unknown.totalBytes, null);
  assert.equal(unknown.profiles.standard.pass, false);
});
test('compressed bytes are solely input accounting and never substitute for decoded dimensions', () => {
  const result = measure({ imageBytes: 4 * MiB, responseBytes: 100 });
  assert.equal(result.items.imageBytes, 4194304); assert.equal(result.graphicsCopies.imageBytes, 4194304);
  assert.equal(result.items.responseBytes, 100);
});
test('empty variant cache still reserves its full two MiB plus a graphics copy', () => {
  const result = measure({ variantBytes: 0 });
  assert.equal(result.items.variantBytes, 0);
  assert.equal(result.reservations.variantBytes, 2097152);
  assert.equal(result.graphicsCopies.variantBytes, 2097152);
  assert.equal(result.totalBytes, 58851328);
});
