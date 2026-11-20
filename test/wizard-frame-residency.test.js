'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let api = {};
try { api = require('../games/wizard/public/frame-residency'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const MiB = 1048576;
const spec = (url, width = 512, height = 512, compressedBytes = 100) => ({ url, size: [width, height], decodedBytes: width * height * 4, compressedBytes });
const tick = () => new Promise(resolve => setImmediate(resolve));
function controlled() {
  const calls = [];
  return { calls, loadImage(s, options) {
    return new Promise((resolve, reject) => calls.push({ s, options, reject, finish(size = s.size) {
      const image = { width: size[0], height: size[1], closed: 0, close() { this.closed++; } };
      resolve(image); return image;
    } }));
  } };
}
function pool(options = {}) { assert.equal(typeof api.createPool, 'function', 'pool implementation missing'); return api.createPool(options); }

test('rejects unknown dimensions and oversized frames before invoking loader', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage });
  await assert.rejects(p.prepare([{ url: 'unknown', compressedBytes: 20 }]), /size/);
  await assert.rejects(p.prepare([{ url: 'unknown-input', size: [20, 20] }]), /input/);
  await assert.rejects(p.prepare([{ ...spec('wrong-bytes'), decodedBytes: 100 }]), /decoded/);
  await assert.rejects(p.prepare([spec('huge', 2048, 2048)]), /capacity/);
  await assert.rejects(p.prepare([spec('input', 32, 32, 2 * MiB + 1)]), /input/);
  assert.equal(c.calls.length, 0); assert.equal(p.snapshot().imageBytes, 0); p.destroy();
});

test('deduplicates URL loads and protects both async and synchronous hot leases', async () => {
  const c = controlled(); const p = pool({ maxBytes: MiB, loadImage: c.loadImage });
  const a = p.prepare([spec('a'), spec('a')], { generation: 1 });
  const b = p.prepare([spec('a')], { generation: 2 });
  assert.equal(c.calls.length, 1); const img = c.calls[0].finish();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.images.size, 1); assert.equal(ra.images.get('a'), img);
  p.releaseLease(ra.lease); p.releaseLease(rb.lease);
  const hot = p.acquireReady([spec('a')], { generation: 3 });
  assert.equal(hot.images.get('a'), img);
  await assert.rejects(p.prepare([spec('b')]), /capacity/);
  assert.equal(img.closed, 0); p.releaseLease(hot.lease); p.releaseLease(hot.lease);
  const next = p.prepare([spec('b')]); assert.equal(img.closed, 1);
  c.calls[1].finish(); p.releaseLease((await next).lease); p.destroy(); p.destroy();
  assert.equal(p.snapshot().imageBytes, 0);
});

test('two individually legal frames switch after old lease release, without holding their union', async () => {
  const c = controlled(); const p = pool({ maxBytes: 2 * MiB, loadImage: c.loadImage });
  const first = p.prepare([spec('a', 512, 1024)]); const old = c.calls[0].finish();
  const frame = await first;
  await assert.rejects(p.prepare([spec('b', 512, 1024)]), /capacity/);
  p.releaseLease(frame.lease);
  const second = p.prepare([spec('b', 512, 1024)]);
  assert.equal(old.closed, 1); assert.equal(p.snapshot().peakImageBytes, 2 * MiB);
  c.calls[1].finish(); p.releaseLease((await second).lease); p.destroy();
});

test('cancellation keeps uncooperative pending reservations and disposes late completion', async () => {
  const c = controlled(); const p = pool({ maxBytes: MiB, loadImage: c.loadImage });
  const pending = p.prepare([spec('a', 512, 512, MiB)], { generation: 'old' });
  p.cancel('old'); await assert.rejects(pending, /cancel/i);
  assert.equal(c.calls[0].options.signal.aborted, true);
  assert.equal(p.snapshot().pendingBytes, MiB); assert.equal(p.snapshot().responseBytes, MiB);
  assert.equal(p.acquireReady([spec('a', 512, 512, MiB)]), null);
  assert.equal(p.acquireReady([spec('a', 256, 256, MiB)]), null);
  await assert.rejects(p.prepare([spec('b')]), /capacity/);
  const late = c.calls[0].finish(); await tick();
  assert.equal(late.closed, 1); assert.equal(p.snapshot().imageBytes, 0);
  assert.equal(p.snapshot().responseBytes, 0); assert.equal(p.acquireReady([spec('a')]), null); p.destroy();
});

test('trimming closes idle images while protecting active leases and abandoned decodes', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage });
  const coldFrame = p.prepare([spec('cold')]); const cold = c.calls[0].finish();
  p.releaseLease((await coldFrame).lease);
  const keptFrame = p.prepare([spec('kept')]); const kept = c.calls[1].finish();
  const keptLease = (await keptFrame).lease;
  const cancelled = p.prepare([spec('late')], { generation: 'leave' });
  p.cancel('leave'); await assert.rejects(cancelled, /cancel/i);
  p.trim();
  assert.equal(cold.closed, 1);
  assert.equal(kept.closed, 0);
  assert.equal(p.snapshot().pendingBytes, MiB);
  const late = c.calls[2].finish(); await tick();
  assert.equal(late.closed, 1);
  p.releaseLease(keptLease);
  p.trim();
  assert.equal(kept.closed, 1);
  assert.equal(p.snapshot().imageBytes, 0);
  p.destroy();
});

test('concurrency and aggregate compressed-input reservations gate queued work', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage });
  const pending = p.prepare([spec('a', 64, 64, 1500000), spec('b', 64, 64, 1500000), spec('c', 64, 64, 100)]);
  assert.equal(c.calls.length, 2); assert.deepEqual(c.calls.map(x => x.s.url), ['a', 'c']);
  assert.equal(p.snapshot().responseBytes, 1500100);
  c.calls[0].finish(); await tick(); assert.equal(c.calls.length, 3);
  assert.equal(p.snapshot().activeLoads, 2); c.calls[1].finish(); c.calls[2].finish();
  const ready = await pending; assert.ok(p.snapshot().peakResponseBytes <= 2 * MiB);
  p.releaseLease(ready.lease); p.destroy();
});

test('size mismatch and loader failure free resources and allow retry', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage });
  const bad = p.prepare([spec('a')]); const wrong = c.calls[0].finish([1, 1]);
  await assert.rejects(bad, /dimensions/); assert.equal(wrong.closed, 1);
  assert.equal(p.snapshot().imageBytes, 0);
  const fail = p.prepare([spec('a')]); c.calls[1].reject(new Error('network broken'));
  await assert.rejects(fail, /network broken/); assert.equal(p.snapshot().responseBytes, 0);
  const retry = p.prepare([spec('a')]); c.calls[2].finish(); await retry; p.destroy();
});

test('timeout and destroy reject callers immediately but retain live underlying allocations', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage, timeoutMs: 10 });
  const pending = p.prepare([spec('a')]); await assert.rejects(pending, /timeout/);
  assert.equal(p.snapshot().imageBytes, MiB); p.destroy(); p.destroy();
  assert.equal(p.snapshot().activeLoads, 1);
  const img = c.calls[0].finish(); await tick(); assert.equal(img.closed, 1);
  assert.equal(p.snapshot().imageBytes, 0); await assert.rejects(p.prepare([]), /destroy/);
});

test('abort only detaches its own waiter from shared load and cancels queued unused work', async () => {
  const c = controlled(); const p = pool({ maxConcurrent: 1, loadImage: c.loadImage });
  const aborter = new AbortController();
  const a = p.prepare([spec('a')], { signal: aborter.signal });
  const b = p.prepare([spec('a')]); aborter.abort(); await assert.rejects(a, /abort/i);
  assert.equal(c.calls[0].options.signal.aborted, false);
  const queued = p.prepare([spec('b')], { generation: 9 }); p.cancel(9);
  await assert.rejects(queued, /cancel/i); assert.equal(p.snapshot().imageBytes, MiB);
  c.calls[0].finish(); await b; p.destroy(); assert.equal(c.calls.length, 1);
});

test('collects actual motion page sizes plus explicit static and compatibility branches only', () => {
  assert.equal(typeof api.collectFrameImages, 'function', 'collector missing');
  const motion = { url: 'atlas', rect: [0, 0, 10, 10], sourcePose: { url: 'never-load' } };
  const actor = { motion }; const frame = { actors: { a: actor, b: {} }, view: { me: actor, game: {
    projectiles: [{ motion: { url: 'bolt' } }], zones: [], guardians: [{ motion: { url: 'beast' } }],
  } }, fx: [{ motion }] };
  const resources = [spec('atlas', 1024, 1024), spec('bolt'), spec('beast')];
  const result = api.collectFrameImages(frame, { resources, staticImages: [spec('scene')], compatibilityImages: [spec('fireball')] });
  assert.deepEqual(result.map(x => x.url), ['atlas', 'bolt', 'beast', 'scene', 'fireball']);
  assert.equal(result[0].decodedBytes, 4 * MiB);
  assert.throws(() => api.collectFrameImages(frame), /metadata/);
});

test('evicts the least recently used unheld image, retains other cold cache within capacity', async () => {
  const c = controlled(); const p = pool({ maxBytes: 2 * MiB, loadImage: c.loadImage });
  const first = p.prepare([spec('a'), spec('b')]); const a = c.calls[0].finish(); const b = c.calls[1].finish();
  p.releaseLease((await first).lease);
  const hot = p.acquireReady([spec('a')]); p.releaseLease(hot.lease);
  const third = p.prepare([spec('c')]); assert.equal(a.closed, 0); assert.equal(b.closed, 1);
  c.calls[2].finish(); p.releaseLease((await third).lease);
  assert.equal(p.snapshot().coldBytes, 2 * MiB); p.destroy();
});

test('failed image disposal stays charged instead of claiming released bytes', async () => {
  const p = pool({ maxBytes: MiB, loadImage: async s => ({
    image: { width: s.size[0], height: s.size[1] }, dispose() { throw new Error('host refused cleanup'); },
  }) });
  const ready = await p.prepare([spec('a')]); p.releaseLease(ready.lease);
  await assert.rejects(p.prepare([spec('b')]), /capacity/);
  assert.equal(p.snapshot().imageBytes, MiB);
  assert.equal(p.snapshot().images[0].status, 'release-failed');
  await assert.rejects(p.prepare([spec('a')]), /cleanup|cancelled/);
  p.destroy(); assert.equal(p.snapshot().imageBytes, MiB);
});

test('destroy cancels pending callers, releases queued reservations and waits for actual abort cleanup', async () => {
  const c = controlled(); const states = [];
  const p = pool({ maxConcurrent: 1, loadImage: c.loadImage, onState: s => states.push(s) });
  const pending = p.prepare([spec('a'), spec('b')]);
  p.destroy(); await assert.rejects(pending, /destroy/);
  assert.equal(p.snapshot().pendingBytes, MiB); assert.equal(p.snapshot().responseBytes, 100);
  c.calls[0].reject(new Error('abort cleanup complete')); await tick();
  assert.equal(p.snapshot().imageBytes, 0); assert.equal(p.snapshot().responseBytes, 0);
  assert.equal(c.calls.length, 1); assert.equal(states.at(-1).destroyed, true);
});

test('image without any supported release method cannot free capacity or make destroy report zero', async () => {
  let loads = 0;
  const p = pool({ maxBytes: 4, loadImage: async () => { loads++; return { width: 1, height: 1 }; } });
  const first = await p.prepare([spec('a', 1, 1)]); p.releaseLease(first.lease);
  await assert.rejects(p.prepare([spec('b', 1, 1)]), /capacity/);
  assert.equal(loads, 1); assert.equal(p.snapshot().imageBytes, 4);
  assert.equal(p.snapshot().images[0].status, 'release-failed');
  p.destroy(); assert.equal(p.snapshot().imageBytes, 4);
});

test('pending asynchronous disposer retains capacity and safely consumes later rejection', async () => {
  let rejectCleanup, loads = 0;
  const cleanup = new Promise((_, reject) => { rejectCleanup = reject; });
  const p = pool({ maxBytes: 4, loadImage: async () => {
    loads++; return { image: { width: 1, height: 1 }, dispose() { return cleanup; } };
  } });
  const first = await p.prepare([spec('a', 1, 1)]); p.releaseLease(first.lease);
  await assert.rejects(p.prepare([spec('b', 1, 1)]), /capacity/);
  assert.equal(loads, 1); assert.equal(p.snapshot().imageBytes, 4);
  assert.equal(p.snapshot().images[0].status, 'release-failed');
  p.destroy(); assert.equal(p.snapshot().imageBytes, 4);
  rejectCleanup(new Error('async cleanup failed')); await tick();
  assert.equal(p.snapshot().imageBytes, 4);
});
