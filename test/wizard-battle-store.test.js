'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createTransport } = require('../games/wizard/public/bounded-transport');

const base = '/games/wizard/resources/runtime-v1-' + '1'.repeat(64);
const bytes = Buffer.from('{"ok":true}');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const spec = {
  url: base + '/groups/handpainted-wizard-1.json',
  sha256,
  fileBytes: bytes.length,
  compressedBytes: 3 * bytes.length + 65536,
};

function fakeCaches() {
  const entries = new Map();
  return {
    entries,
    async open(key) {
      const values = new Map();
      entries.set(key, values);
      return {
        async match(url) { return values.get(url)?.clone(); },
        async put(url, response) { values.set(url, response.clone()); },
      };
    },
    async keys() { return [...entries.keys()]; },
    async delete(key) { return entries.delete(key); },
  };
}

test('one battle collects the hall and both loadouts before a late stage renders offline', async () => {
  const assets = require('../games/wizard/public/streamed-assets');
  const visual = require('../games/wizard/public/visual');
  const { resourceIndex, stageIndex, readResource } = require('./helpers/wizard-art-catalog');
  const cacheStorage = fakeCaches();
  let online = true;
  const requests = [];
  const selection = await assets.prepare({
    resourceIndex,
    artStyle: 'handpainted',
    spells: { a: ['fireball'], b: [] },
  }, {
    battleReady: true,
    cacheStorage,
    stageIndex,
    async fetch(url) {
      assert.ok(online, 'sealed transport must never try the network');
      requests.push(url);
      return new Response(readResource(url));
    },
    async createImageBitmap(blob) {
      const header = new DataView(await blob.slice(0, 30).arrayBuffer());
      const webp = blob.type === 'image/webp';
      const bits = webp ? header.getUint32(21, true) : null;
      return {
        width: webp ? 1 + (bits & 0x3fff) : header.getUint32(16),
        height: webp ? 1 + ((bits >>> 14) & 0x3fff) : header.getUint32(20),
        close() {},
      };
    },
  });
  try {
    const progress = [];
    const plan = await selection.prepareBattle({ mode: 'live', onProgress: item => progress.push(item) });
    assert.equal(selection.snapshot().battle.sealed, true);
    const urls = new Set(plan.descriptors.map(item => item.url));
    assert.equal(urls.size, plan.descriptors.length);
    assert.ok(visual.HANDPAINTED_HALL.every(url => urls.has(url)));
    assert.ok(Object.values(stageIndex.groups['handpainted-spell-fireball'].stages).every(item => urls.has(item.url)));
    assert.ok(requests.every(url => !url.includes('handpainted-wizard-12')));
    assert.ok(requests.some(url => url.includes('/frames-batch?frames=')));
    assert.ok(requests.length < urls.size / 2, 'small frames should share one network round trip');
    assert.deepEqual(progress.at(-1), { phase: 'download', completed: urls.size, total: urls.size });
    online = false;
    const wizard = selection.actors.a.manifest;
    const frame = () => ({
      actors: { a: { motion: visual.sampleMotionFrame(wizard, 'idle.right', 0) } },
      view: { game: { zones: [], projectiles: [], guardians: [] } },
      fx: [{ spell: 'fireball', stage: 'expire',
        motion: selection.spells.fireball.stages.has('expire')
          ? visual.sampleMotionFrame(selection.spells.fireball.stages.get('expire'), 'expire', 0) : null }],
    });
    await selection.primeBattle(frame, { mode: 'live' });
    const current = frame();
    assert.ok(current.fx[0].motion?.url && urls.has(current.fx[0].motion.url));
    assert.ok(selection.commitFrame(await selection.prepareFrame(current)));
    assert.equal(selection.snapshot().transport.networkReads, requests.length);
    assert.ok(selection.snapshot().battle.pinnedBytes > 0);
  } finally {
    selection.destroy();
    await selection.waitForIdle();
  }
  assert.equal(cacheStorage.entries.size, 0);
});

test('a corrupt batched frame is rejected before any member is stored', async () => {
  const { open } = require('../games/wizard/public/battle-store');
  const { resourceIndex, readResource } = require('./helpers/wizard-art-catalog');
  const { decode } = require('../games/wizard/public/resource-codec');
  const store = await open({ cacheStorage: fakeCaches() });
  const group = resourceIndex.groups['handpainted-wizard-1'];
  const frames = decode(JSON.parse(readResource(group.url))).pages.slice(0, 2);
  const transport = createTransport({
    store,
    async fetch(url) {
      assert.match(url, /\/frames-batch\?frames=/);
      const payload = readResource(url);
      payload[payload.length - 1] ^= 1;
      return new Response(payload);
    },
  });
  try {
    await assert.rejects(transport.prepareFiles(frames), /SHA256/);
    assert.equal(store.snapshot().files, 0);
    assert.ok(transport.snapshot().peakInputBytes <= 2 * 1024 * 1024);
  } finally {
    transport.destroy();
    await store.close();
  }
});

test('sealed battle reads only verified local bytes and rejects a local miss', async () => {
  const { open } = require('../games/wizard/public/battle-store');
  const cacheStorage = fakeCaches();
  const store = await open({ cacheStorage });
  let fetches = 0;
  const transport = createTransport({
    store,
    async fetch() {
      fetches++;
      return new Response(fetches === 1 ? '{"ok":null}' : bytes);
    },
  });
  try {
    await assert.rejects(store.seal([spec]), /incomplete/i);
    await assert.rejects(transport.loadJson(spec), /SHA256/i);
    await assert.rejects(store.seal([spec]), /incomplete/i);
    assert.deepEqual(await transport.loadJson(spec), { ok: true });
    await store.seal([spec]);
    assert.deepEqual(await transport.loadJson(spec), { ok: true });
    assert.equal(fetches, 2);
    for (const entries of cacheStorage.entries.values()) entries.clear();
    await assert.rejects(transport.loadJson(spec), /missing/i);
    assert.equal(fetches, 2);
  } finally {
    transport.destroy();
    await store.close();
  }
  assert.equal(cacheStorage.entries.size, 0);
});

test('cancelled and simultaneous preparations keep their local bytes separate', async () => {
  const { open } = require('../games/wizard/public/battle-store');
  const cacheStorage = fakeCaches();
  const controller = new AbortController();
  const first = await open({ signal: controller.signal, cacheStorage });
  const second = await open({ cacheStorage });
  assert.equal(cacheStorage.entries.size, 2);
  controller.abort();
  await first.close();
  await first.close();
  assert.equal(cacheStorage.entries.size, 1);
  await assert.rejects(first.read(spec), { name: 'AbortError' });
  assert.equal(await second.read(spec), undefined);
  await second.close();
  assert.equal(cacheStorage.entries.size, 0);
});

test('quota rejection does not count an item as ready', async () => {
  const { open } = require('../games/wizard/public/battle-store');
  const cacheStorage = fakeCaches();
  const realOpen = cacheStorage.open;
  cacheStorage.open = async key => ({
    ...await realOpen(key),
    async put() { throw new DOMException('Storage quota exceeded', 'QuotaExceededError'); },
  });
  const store = await open({ cacheStorage });
  const transport = createTransport({ store, fetch: async () => new Response(bytes) });
  try {
    await assert.rejects(transport.loadJson(spec), { name: 'QuotaExceededError' });
    await assert.rejects(store.seal([spec]), /incomplete/i);
  } finally {
    transport.destroy();
    await store.close();
  }
  assert.equal(cacheStorage.entries.size, 0);
});

test('abandoned battle storage is reclaimed while another tab holds its session lock', async () => {
  const { open } = require('../games/wizard/public/battle-store');
  const cacheStorage = fakeCaches();
  const names = new Set();
  const locks = {
    async request(name, options, callback) {
      if (names.has(name)) {
        assert.equal(options.ifAvailable, true);
        return callback(null);
      }
      names.add(name);
      try { return await callback({ name }); }
      finally { names.delete(name); }
    },
  };
  const first = await open({ cacheStorage, locks });
  const liveKey = [...cacheStorage.entries.keys()][0];
  const stale = 'wizard-battle-15e91770-cea9-11f1-860f-f109a481bdd4';
  const unrelated = 'other-game-storage';
  await cacheStorage.open(stale);
  await cacheStorage.open(unrelated);
  const second = await open({ cacheStorage, locks });
  try {
    assert.equal(cacheStorage.entries.has(stale), false);
    assert.equal(cacheStorage.entries.has(liveKey), true);
    assert.equal(cacheStorage.entries.has(unrelated), true);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
