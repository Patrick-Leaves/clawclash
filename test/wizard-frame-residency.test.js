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

test('shared desktop limits are frozen and cap new pools', () => {
  assert.deepEqual(api.LIMITS, { imageBytes: 24 * MiB, variantBytes: 2 * MiB, responseBytes: 2 * MiB,
    auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB });
  assert.ok(Object.isFrozen(api.LIMITS));
  const loadImage = controlled().loadImage;
  const p = pool({ loadImage });
  assert.equal(p.snapshot().maxBytes, api.LIMITS.imageBytes);
  assert.equal(p.snapshot().maxResponseBytes, api.LIMITS.responseBytes);
  assert.throws(() => pool({ maxBytes: api.LIMITS.imageBytes + 1, loadImage }), /invalid pool limits/);
  p.destroy();
});

test('speculation leaves eight MiB free, never evicts, and drops its image lease', async t => {
  const p = pool({maxBytes: 10 * MiB, loadImage: async s => ({
    width: s.size[0], height: s.size[1], close() {},
  })});
  t.after(() => p.destroy());
  p.releaseLease((await p.prepare([spec('cold')])).lease);
  assert.equal(await p.prefetch([spec('large', 1024, 512)]), false);
  assert.equal(await p.prefetch([spec('extra')]), true);
  const state = p.snapshot();
  assert.deepEqual(state.images.map(e => e.url), ['cold', 'extra']);
  assert.equal(state.leaseCount, 0);
});

test('a battle with pinned opening poses can reserve less speculative space without raising the hard limit', async t => {
  const p = pool({ prefetchHeadroomBytes: 4 * MiB, loadImage: async s => ({
    width: s.size[0], height: s.size[1], close() {},
  }) });
  t.after(() => p.destroy());
  const pinned = await p.prepare([spec('opening', 2048, 2048)]);
  assert.equal(await p.prefetch([spec('next', 1024, 512)]), true);
  assert.equal(await p.prefetch([spec('too-much', 1536, 512)]), false);
  assert.equal(p.snapshot().maxBytes, 24 * MiB);
  assert.equal(p.snapshot().peakImageBytes, 18 * MiB);
  p.releaseLease(pinned.lease);
});

test('playback lookahead can reclaim an idle image without displacing any visible or imminent image', async t => {
  const p = pool({ maxBytes: 12 * MiB, loadImage: async s => ({
    width: s.size[0], height: s.size[1], close() {},
  }) });
  t.after(() => p.destroy());
  const idle = spec('idle', 1536, 1536);
  const visible = spec('visible', 1024, 512);
  const next = spec('next');
  const missing = spec('missing');
  p.releaseLease((await p.prepare([idle, next])).lease);
  const showing = await p.prepare([visible]);
  assert.equal(p.snapshot().imageBytes, 12 * MiB);
  assert.equal(await p.prefetch([next, missing], { reclaimIdle: true }), true);
  assert.deepEqual(p.snapshot().images.map(({ url }) => url).sort(), ['missing', 'next', 'visible']);
  assert.equal(p.snapshot().leaseCount, 1);
  assert.equal(p.snapshot().peakImageBytes, 12 * MiB);
  p.releaseLease(showing.lease);
});

test('evicts a single-use idle image before a recently recurring animation frame', async t => {
  const p = pool({ maxBytes: 3 * MiB, loadImage: async s => ({
    width: s.size[0], height: s.size[1], close() {},
  }) });
  t.after(() => p.destroy());
  const show = async url => p.releaseLease((await p.prepare([spec(url)])).lease);
  for (const id of ['reused', 'once-1', 'reused', 'once-2', 'once-2', 'once-1', 'incoming']) await show(id);
  assert.deepEqual(p.snapshot().images.map(({ url }) => url).sort(), ['incoming', 'once-1', 'reused']);
});

test('a foreground frame shares the active image and starts before queued speculation', async t => {
  const c = controlled(), p = pool({loadImage: c.loadImage});
  t.after(() => p.destroy());
  const warm = p.prefetch([spec('shared'), spec('later')]);
  assert.deepEqual(c.calls.map(call => call.s.url), ['shared']);
  const visible = p.prepare([spec('shared'), spec('visible')]);
  assert.deepEqual(c.calls.map(call => call.s.url), ['shared', 'visible']);
  c.calls[0].finish();
  await tick();
  assert.deepEqual(c.calls.map(call => call.s.url), ['shared', 'visible']);
  c.calls[1].finish();
  p.releaseLease((await visible).lease);
  assert.equal(await warm, false);
  assert.deepEqual(c.calls.map(call => call.s.url), ['shared', 'visible']);
  assert.equal(p.snapshot().leaseCount, 0);
});

test('capacity pressure cancels unrelated speculation but waits for actual image cleanup', async t => {
  const c = controlled(), p = pool({maxBytes: 10 * MiB, loadImage: c.loadImage});
  t.after(() => p.destroy());
  const warm = p.prefetch([spec('speculative')]);
  assert.equal(c.calls.length, 1);
  const visible = p.prepare([spec('full', 2048, 1280)]);
  assert.equal(c.calls[0].options.signal.aborted, true);
  assert.equal(p.snapshot().imageBytes, MiB);
  assert.equal(c.calls.length, 1);
  const discarded = c.calls[0].finish();
  await tick();
  assert.equal(discarded.closed, 1);
  assert.equal(c.calls[1].s.url, 'full');
  c.calls[1].finish();
  p.releaseLease((await visible).lease);
  assert.equal(await warm, false);
});

test('an unrelated speculative image yields a needed input allowance or pool slot', async t => {
  for (const maxConcurrent of [1, 2]) {
    const c = controlled(), p = pool({maxConcurrent, loadImage: c.loadImage});
    t.after(() => p.destroy());
    const reservedInput = maxConcurrent === 1 ? MiB : MiB + 1;
    const warm = p.prefetch([spec('speculative', 512, 512, reservedInput)]);
    const visible = p.prepare([spec('visible', 512, 512, MiB)]);
    visible.catch(() => {});
    assert.equal(c.calls[0].options.signal.aborted, true);
    assert.equal(p.snapshot().responseBytes, reservedInput);
    assert.deepEqual(c.calls.map(call => call.s.url), ['speculative']);
    c.calls[0].finish();
    await tick();
    assert.deepEqual(c.calls.map(call => call.s.url), ['speculative', 'visible']);
    c.calls[1].finish();
    p.releaseLease((await visible).lease);
    assert.equal(await warm, false);
  }
});

test('an abandoned speculative bitmap whose disposal fails remains charged without blocking other frames', async t => {
  let finish;
  const p = pool({loadImage: s => s.url === 'ahead' ? new Promise(resolve => { finish = resolve; })
    : {width: s.size[0], height: s.size[1], close() {}}});
  t.after(() => p.destroy());
  const controller = new AbortController();
  const warm = p.prefetch([spec('ahead')], {signal: controller.signal});
  controller.abort();
  finish({width: 512, height: 512, close() { throw Error('failed'); }});
  assert.equal(await warm, false);
  await tick();
  assert.equal(p.snapshot().images[0].status, 'release-failed');
  assert.equal(p.snapshot().imageBytes, MiB);
  assert.equal(p.hasAbandonedForeground(), false);
  await assert.rejects(p.prepare([spec('ahead')]), /failed cleanup/);
  p.releaseLease((await p.prepare([spec('visible')])).lease);
});

test('rejects unknown dimensions and oversized frames before invoking loader', async () => {
  const c = controlled(); const p = pool({ loadImage: c.loadImage });
  await assert.rejects(p.prepare([{ url: 'unknown', compressedBytes: 20 }]), /size/);
  await assert.rejects(p.prepare([{ url: 'unknown-input', size: [20, 20] }]), /input/);
  await assert.rejects(p.prepare([{ ...spec('wrong-bytes'), decodedBytes: 100 }]), /decoded/);
  await assert.rejects(p.prepare([spec('huge', 2561, 2561)]), /capacity/);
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
