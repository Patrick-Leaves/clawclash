'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../games/wizard/public/visual');
const Motion = require('../games/wizard/public/motion');
const formalImages = Object.values(V.formalManifest()).flatMap(group => Object.values(group));
const sizes = new Map(formalImages.map(({ url, width, height }) => [url, [width, height]]));
for (const manifest of [...Object.values(Motion.presets), ...Object.values(Motion.guardians)]) {
  for (const { url, size } of manifest.pages) sizes.set(url, size);
}
for (let id = 1; id <= 12; id++) {
  const urls = V.asset('wizard', id);
  sizes.set(urls.legacy, [128, 48]);
  if (id < 3) sizes.set(urls.hd, [256, 96]);
}
for (const layer of ['back', 'front']) sizes.set('/games/wizard/sprites/hall-horizontal-' + layer + '.png', [640, 360]);
sizes.set('/own.png', [32, 48]);

function manifest() {
  return { schemaVersion: 1, assetRevision: 'test-motion-1', sourceSize: [128, 128], rootAnchor: [64, 120],
    pages: [{ id: 'p0', url: '/motion.png', size: [256, 128] }],
    frames: { one: { page: 'p0', rect: [2, 2, 96, 112], trim: [16, 8, 96, 112], sockets: { wandTip: [108, 28] } },
      two: { page: 'p0', rect: [102, 2, 96, 112], trim: [16, 8, 96, 112], sockets: { wandTip: [110, 30] } } },
    clips: { idle: { loop: true, frames: [{ id: 'one', durationMs: 50 }, { id: 'two', durationMs: 100 }], cycleDistance: 1, markers: { release: 50 } } } };
}
function fakeImages(settings = {}) {
  const created = [];
  class FakeImage {
    set src(url) {
      this.url = url; created.push(url);
      if (settings.hang && settings.hang(url)) return;
      setTimeout(() => {
        if (settings.fail && settings.fail(url)) { if (this.onerror) this.onerror(new Error('missing')); return; }
        const size = url === '/motion.png' ? [256, 128] : sizes.get(url);
        if (!size) { this.onerror?.(new Error('missing')); return; }
        this.naturalWidth = size[0]; this.naturalHeight = size[1];
        if (this.onload) this.onload();
      }, settings.delay || 1);
    }
    decode() { return settings.decodeFail && settings.decodeFail(this.url) ? Promise.reject(new Error('decode')) : Promise.resolve(); }
  }
  return { ImageCtor: FakeImage, created };
}
function assets() { return require('../games/wizard/public/assets'); }

test('world projection preserves points outside arena and vectors retain reverse direction', () => {
  assert.deepEqual(V.projectWorld([0, 0]), [48, 276]);
  assert.deepEqual(V.projectWorld([18, 6]), [592, 120]);
  assert.deepEqual(V.projectWorld([-1, 7]), [48 - 544 / 18, 94]);
  assert.deepEqual(V.projectVector([-18, -6]), [-544, 156]);
});
test('motion manifest validates dependencies and sampling restores trim/root/socket with same transform', () => {
  const m = manifest(); assert.equal(V.validateMotionManifest(m), m);
  const frame = V.sampleMotionFrame(m, 'idle', 50, { scale: 2, mirror: true });
  assert.equal(frame.id, 'two'); assert.equal(frame.url, '/motion.png');
  assert.deepEqual(frame.draw, [-96, -224, 192, 224]);
  assert.deepEqual(frame.sockets.wandTip, [-92, -180]);
  assert.equal(V.sampleMotionFrame(m, 'idle', 150).id, 'one');
  m.clips.idle.loop = false; assert.equal(V.sampleMotionFrame(m, 'idle', 999).id, 'two');
});
test('motion manifest rejects invalid timing, missing dependency, rotation and out-of-source geometry', () => {
  for (const change of [m => { m.clips.idle.frames[0].durationMs = 0; }, m => { m.frames.one.page = 'missing'; },
    m => { m.frames.one.rotated = true; }, m => { m.frames.one.trim[0] = 80; }, m => { m.frames.one.sockets.wandTip = [200, 28]; },
    m => { m.clips.idle.markers.release = 999; }, m => { m.pages.push({ ...m.pages[0] }); }]) {
    const m = manifest(); change(m); assert.throws(() => V.validateMotionManifest(m));
  }
});
test('asset prepare decodes every dependency and chooses complete scene and role identity', async () => {
  const fake = fakeImages(); let probes = 0;
  const selected = await assets().prepare({ appearances: { a: { preset: 1 }, b: { preset: 3 } }, spells: { a: ['fireball'], b: ['guardian'] }, motionManifest: { presets: { 1: manifest() } } }, { ...fake, drawProbe() { probes++; } });
  assert.deepEqual(selected.assetMode, { scene: 'formal', wizard: ['motion', 'legacy'], fireball: 'formal' });
  assert.equal(selected.actors.a.kind, 'motion'); assert.equal(selected.actors.b.preset, 3);
  assert.ok(selected.images.has('/motion.png')); assert.ok(selected.memoryBytes > 0); assert.ok(probes > 0);
  selected.release(); selected.release(); assert.equal(selected.images.size, 0);
});
test('failed formal scene downgrades whole group and invalid motion falls back to matching formal wizard', async () => {
  const fake = fakeImages({ decodeFail: url => url.includes('hall-formal-arena') || url === '/motion.png' });
  const s = await assets().prepare({ motionManifest: { presets: { 1: manifest() } } }, fake);
  assert.equal(s.assetMode.scene, 'horizontal'); assert.equal(s.actors.a.mode, 'formal');
  assert.equal([...s.images.keys()].some(url => url.includes('hall-formal')), false);
  s.release();
});
test('upload keeps its own single-frame identity and failed upload uses its procedural fallback', async () => {
  const fake = fakeImages({ fail: url => url === '/own.png' });
  const s = await assets().prepare({ appearances: { a: { kind: 'upload', spriteUrl: '/own.png' }, b: { preset: 12 } } }, fake);
  assert.equal(s.actors.a.kind, 'procedural'); assert.equal(s.actors.a.appearance.spriteUrl, '/own.png');
  assert.equal(s.actors.b.preset, 12); assert.match(s.actors.b.url, /wizard-12/); s.release();
});
test('shared loads survive one consumer abort and are released after both selections finish', async () => {
  const fake = fakeImages({ delay: 15 }); const abort = new AbortController();
  const one = assets().prepare({}, { ...fake, signal: abort.signal });
  const two = assets().prepare({}, fake); abort.abort();
  await assert.rejects(one, { name: 'AbortError' }); const s = await two;
  assert.equal(fake.created.filter(url => url.includes('hall-formal-back')).length, 1);
  s.release(); const next = await assets().prepare({}, fake);
  assert.equal(fake.created.filter(url => url.includes('hall-formal-back')).length, 2); next.release();
});
test('timeout and draw failure advance fallbacks within bounded time', async () => {
  const fake = fakeImages({ hang: () => true });
  const s = await assets().prepare({}, { ...fake, timeoutMs: 5 });
  assert.equal(s.assetMode.scene, 'legacy'); assert.deepEqual(s.assetMode.wizard, ['legacy', 'legacy']); s.release();
  const good = fakeImages(); const g = await assets().prepare({}, { ...good, drawProbe() { throw new Error('gpu'); } });
  assert.equal(g.images.size, 0); assert.equal(g.assetMode.scene, 'legacy'); g.release();
});


test('dimension mismatch rejects whole motion set and formal group before matching hd fallback', async () => {
  const fake = fakeImages({ fail: url => url.includes('wizard-formal-01') });
  const m = manifest(); m.pages[0].size = [512, 128];
  const s = await assets().prepare({ motionManifest: { presets: { 1: m } } }, fake);
  assert.equal(s.actors.a.mode, 'hd'); assert.equal(s.images.has('/motion.png'), false); s.release();
});
test('successful uploaded sprite remains its own single frame', async () => {
  const fake = fakeImages(); const s = await assets().prepare({ appearances: { a: { kind: 'upload', spriteUrl: '/own.png' } } }, fake);
  assert.equal(s.actors.a.kind, 'single'); assert.equal(s.actors.a.url, '/own.png');
  assert.deepEqual(s.actors.a.sourceSize, [32, 48]); s.release();
});
test('shared image consumer timeout does not poison a slower consumer', async () => {
  const fake = fakeImages({ delay: 25 });
  const quick = assets().prepare({}, { ...fake, timeoutMs: 3 });
  const slow = assets().prepare({}, { ...fake, timeoutMs: 500 });
  const [a, b] = await Promise.all([quick, slow]);
  assert.equal(a.assetMode.scene, 'legacy'); assert.equal(b.assetMode.scene, 'formal');
  a.release(); assert.ok(b.images.size > 0); b.release();
});
test('motion markers and frame references cannot resolve inherited object properties', () => {
  const m = manifest(); m.clips.idle.frames[0].id = 'toString';
  assert.throws(() => V.validateMotionManifest(m));
});

test('compact decoded-pixel budget downgrades an entire oversized motion atlas', async () => {
  const m = manifest(); m.pages[0].size = [4096, 4096];
  const fake = fakeImages();
  class LargeImage extends fake.ImageCtor {
    decode() { if (this.url === '/motion.png') { this.naturalWidth = 4096; this.naturalHeight = 4096; } return Promise.resolve(); }
  }
  const compact = await assets().prepare({ budgetTier: 'compact', motionManifest: { presets: { 1: m } } }, { ImageCtor: LargeImage });
  assert.equal(compact.actors.a.mode, 'formal'); assert.equal(compact.images.has('/motion.png'), false);
  assert.ok(compact.memoryBytes <= 64 * 1024 * 1024); compact.release();
  const standard = await assets().prepare({ motionManifest: { presets: { 1: m } } }, { ImageCtor: LargeImage });
  assert.equal(standard.actors.a.mode, 'motion'); assert.ok(standard.memoryBytes <= 96 * 1024 * 1024); standard.release();
});
test('selection becomes visible only after asynchronous decoding and first-frame draw probe finish', async () => {
  const fake = fakeImages(); let finishDecode, finishProbe, resolved = false;
  const decoding = new Promise(resolve => { finishDecode = resolve; });
  const probing = new Promise(resolve => { finishProbe = resolve; });
  class GatedImage extends fake.ImageCtor { decode() { return decoding; } }
  const pending = assets().prepare({}, { ImageCtor: GatedImage, drawProbe() { return probing; } }).then(result => { resolved = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(resolved, false);
  finishDecode(); await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(resolved, false);
  finishProbe(); const s = await pending; assert.equal(s.assetMode.scene, 'formal'); s.release();
});

test('compact budget rejects oversized known pages before download or decode starts', async () => {
  const m = manifest();
  m.pages[0].size = [4096, 4096];
  const fake = fakeImages();
  const selected = await assets().prepare({ budgetTier: 'compact', motionManifest: { presets: { 1: m } } }, fake);
  assert.equal(fake.created.includes('/motion.png'), false);
  assert.equal(selected.actors.a.mode, 'formal');
  selected.release();
});

test('production asset selection loads only two identities, equipped spells and their actual guardian', async () => {
  const motion = require('../games/wizard/public/motion');
  const fake = fakeImages();
  const selected = await assets().prepare({ budgetTier: 'compact', motionManifest: motion,
    spellEffects: { spells: { fireball: manifest(), frost: manifest(), blast: manifest() } },
    appearances: { a: { preset: 3, guardian: 'fox' }, b: { preset: 8, guardian: 'wolf' } },
    spells: { a: ['fireball', 'guardian'], b: ['frost'] } }, fake);
  assert.equal(selected.actors.a.kind, 'motion');
  assert.equal(selected.actors.b.kind, 'motion');
  assert.deepEqual(Object.keys(selected.spells).sort(), ['fireball', 'frost']);
  assert.deepEqual(Object.keys(selected.guardians), ['fox']);
  assert.ok(selected.guardians.fox.manifest.clips.charge);
  assert.ok(fake.created.some(url => url.includes('wizard-03-motion-v2')));
  assert.ok(fake.created.some(url => url.includes('wizard-08-motion-v2')));
  assert.equal(fake.created.some(url => /wizard-(01|02|04|05|06|07|09|10|11|12)-motion-v2/.test(url)), false);
  assert.equal(fake.created.some(url => /guardian-(wolf|deer|owl|hare|otter)-motion/.test(url)), false);
  assert.ok(selected.memoryBytes + selected.variantBudgetBytes <= 64 * 1024 * 1024);
  selected.release();
  assert.equal(selected.images.size, 0);
});

test('two instances of the same original identity share every image page', async () => {
  const motion = require('../games/wizard/public/motion');
  const fake = fakeImages();
  const selected = await assets().prepare({ motionManifest: motion, appearances: { a: { preset: 12 }, b: { preset: 12 } }, spells: { a: [], b: [] } }, fake);
  assert.equal(selected.actors.a.manifest, selected.actors.b.manifest);
  for (const page of motion.presets[12].pages) assert.equal(fake.created.filter(url => url === page.url).length, 1);
  selected.release();
});

test('complete pair budget is checked before either large identity starts loading', async () => {
  const one = manifest(), two = manifest();
  one.pages[0].url = '/large-a.png'; one.pages[0].size = [3072, 3072];
  two.pages[0].url = '/large-b.png'; two.pages[0].size = [3072, 3072];
  const fake = fakeImages();
  const selected = await assets().prepare({ budgetTier: 'compact', motionManifest: { presets: { 1: one, 2: two } },
    appearances: { a: { preset: 1 }, b: { preset: 2 } } }, fake);
  assert.equal(fake.created.some(url => url.startsWith('/large-')), false);
  assert.deepEqual(selected.assetMode.wizard, ['formal', 'formal']);
  selected.release();
});

test('historical guardian equipment without an appearance identity prepares its default deer', async () => {
  const fake = fakeImages();
  const selected = await assets().prepare({ motionManifest: require('../games/wizard/public/motion'),
    appearances: { a: { preset: 3 }, b: { preset: 4 } }, spells: { a: ['guardian'], b: [] } }, fake);
  assert.deepEqual(Object.keys(selected.guardians), ['deer']);
  assert.ok(fake.created.some(url => url.includes('guardian-deer-motion')));
  selected.release();
});
