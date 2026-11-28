'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const streamed = require('../games/wizard/public/streamed-assets');
const codec = require('../games/wizard/public/resource-codec');
const {resourceIndex: index, stageIndex: publishedStages, readResource} = require('./helpers/wizard-art-catalog');
const publicRoot = path.join(__dirname, '../games/wizard/public');
const qualified = (type, id, stage) => 'handpainted-' + type + '-' + id + '/' + stage;

function fixture({beforeRead, limit = 3000, loader = streamed, paintedSpell = null} = {}) {
  const requests = [], packets = new Map();
  const stageIndex = {version: index.version, metadataBounds: {indexBytes: 5000}, groups: {}};
  const read = spec => JSON.parse(readResource(spec.url));
  for (const id of ['handpainted-spell-shield', 'handpainted-spell-stun', 'handpainted-guardian-deer']) {
    const source = codec.decode(read(index.groups[id]));
    const stages = {};
    for (const [stage, clip] of Object.entries(source.clips)) {
      const frames = Object.fromEntries(clip.frames.map(ref => [ref.id, source.frames[ref.id]]));
      const pages = source.pages.filter(p => Object.values(frames).some(frame => frame.page === p.id));
      const audit = {...source.audit, stage, originalFrameCount: Object.keys(frames).length};
      const packet = codec.encode({...source, frames, pages, clips: {[stage]: clip}}, audit);
      const url = 'stage/' + id + '/' + stage;
      packets.set(url, packet);
      stages[stage] = {url, fileBytes: 100, metadataBounds: {retainedBytes: 500, constructionBytes: 800}};
    }
    stageIndex.groups[id] = {stages, bodyBounds: {left: -30, right: 30, top: -50, bottom: 3}};
  }
  if (paintedSpell) {
    const group = 'handpainted-spell-' + paintedSpell;
    stageIndex.groups[group] = publishedStages.groups[group];
  }
  const request = {artStyle: 'handpainted', resourceIndex: index,
    appearances: {a: {kind: 'preset', preset: 1, guardian: 'deer'}, b: {kind: 'preset', preset: 1}},
    spells: paintedSpell ? {a: [paintedSpell], b: [paintedSpell]} : {a: ['stun', 'shield', 'guardian'], b: ['stun']}};
  const open = () => loader.prepare(request, {stageIndex, stageCacheBytes: limit,
    async loadJson(spec, opts) {
      requests.push(spec.url);
      await beforeRead?.(spec, opts);
      return packets.get(spec.url) || read(spec);
    },
    async loadImage(spec) { return {width: spec.size[0], height: spec.size[1], close() {}}; },
  });
  return {open, requests};
}
const effects = (...entries) => ({fx: entries.map(([spell, stage]) => ({spell, stage}))});

function frostFrame(casting = null) {
  return {
    ...effects(...(casting ? [['frost', 'cast']] : [])),
    actors: {a: {casting}, b: {casting: null}},
    view: {game: {spellbook: {frost: {type: 'proj'}}}},
  };
}

const frostChant = {spell: 'frost', castId: 1, releaseIn: 0.2};
const frostFlight = /handpainted-spell-frost\/flight\.json$/;

test('live hand-painted chant lookahead prepares the flight manifest before release', async t => {
  const f = fixture({limit: null, paintedSpell: 'frost'}), s = await f.open();
  t.after(() => s.destroy());
  const casting = frostFrame(frostChant);
  assert.equal((await s.prepareFrame(casting)).status, 'resample');
  assert.ok(s.commitFrame(await s.prepareFrame(casting)));
  const before = f.requests.length;
  await s.prefetch(() => casting);
  assert.equal(f.requests.length, before);

  await s.prefetch(() => casting, {chantStages: true});
  const staged = f.requests.slice(before);
  assert.equal(staged.length, 1, 'the visible chant should prompt one manifest read');
  assert.match(staged[0], frostFlight);
  assert.equal((await s.prepareFrame(effects(['frost', 'flight']))).status, 'ready');
  assert.equal(f.requests.length, before + 1);
});

test('blast chant lookahead warms the flight manifest needed by the released zone', async t => {
  const f = fixture({limit: null, paintedSpell: 'blast'}), s = await f.open();
  t.after(() => s.destroy());
  const casting = {
    ...effects(['blast', 'cast']),
    actors: {a: {casting: {spell: 'blast', castId: 1, releaseIn: 0.2}}},
    view: {game: {spellbook: {blast: {type: 'area'}}}},
  };
  assert.equal((await s.prepareFrame(casting)).status, 'resample');
  assert.ok(s.commitFrame(await s.prepareFrame(casting)));
  const before = f.requests.length;
  assert.ok(await s.prefetch(() => casting, {chantStages: true}));
  const staged = f.requests.slice(before);
  assert.equal(staged.length, 1);
  assert.match(staged[0], /handpainted-spell-blast\/flight\.json$/);
  const released = {view: {game: {zones: [{spell: 'blast'}]}}};
  assert.equal((await s.prepareFrame(released)).status, 'ready');
  assert.equal(f.requests.length, before + 1);
});

test('a hot frame that interrupts a chant cancels its unneeded manifest read', async t => {
  let finish, readSignal, onStart;
  const started = new Promise(resolve => { onStart = resolve; });
  const f = fixture({limit: null, paintedSpell: 'frost', beforeRead(spec, {signal}) {
    if (!frostFlight.test(spec.url)) return;
    readSignal = signal;
    return new Promise(resolve => {
      finish = resolve;
      onStart(true);
    });
  }});
  const s = await f.open();
  t.after(() => { s.destroy(); finish?.(); });
  const casting = frostFrame(frostChant);
  assert.equal((await s.prepareFrame(casting)).status, 'resample');
  assert.ok(s.commitFrame(await s.prepareFrame(casting)));

  const warming = s.prefetch(() => casting, {chantStages: true});
  assert.equal(await Promise.race([started, warming.then(() => false)]), true, 'flight read should begin');
  assert.ok(s.commitFrame(s.acquireReady(frostFrame())));
  assert.equal(readSignal.aborted, true);
  finish();
  await warming;
  assert.equal(s.spells.frost.stages.has('flight'), false);
  assert.equal(s.faults.length, 0);
});

test('stage cache defaults to the raised 2 MiB ceiling and rejects one byte more', async () => {
  const roomy = await fixture({limit: null}).open();
  try { assert.equal(roomy.snapshot().metadata.stageCache.limitBytes, 2 * 1024 * 1024); }
  finally { roomy.destroy(); }
  await assert.rejects(fixture({limit: 2 * 1024 * 1024 + 1}).open(), /Invalid stage cache capacity/);
});

test('a shared stage is adopted by the foreground and its next stage goes first', {timeout: 3000}, async t => {
  const deferred = [];
  const f = fixture({limit: null, beforeRead: (spec, {signal}) => {
    if (spec.url.startsWith('stage/')) return new Promise(resolve => deferred.push({spec, signal, resolve}));
  }});
  const s = await f.open();
  t.after(() => { s.destroy(); deferred.forEach(call => call.resolve()); });
  const shared = ['stun', 'impact'], later = ['stun', 'flight'], visible = ['shield', 'blocked'];
  const warm = s.prefetch(() => effects(shared, later));
  assert.equal(deferred.length, 1);
  const current = s.prepareFrame(effects(shared, visible));
  assert.equal(deferred[0].signal.aborted, false);
  s.cancelPrefetch();
  assert.equal(deferred[0].signal.aborted, false, 'pause must preserve the already visible manifest');
  deferred[0].resolve();
  while (deferred.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(deferred[1].spec.url, /shield\/blocked$/);
  deferred[1].resolve();
  assert.equal((await current).status, 'resample');
  await warm;
  assert.equal(f.requests.filter(url => url.startsWith('stage/')).length, 2);
  assert.equal(s.faults.length, 0);
});

test('speculation respects stage headroom without fetching or evicting', async t => {
  const f = fixture(), s = await f.open();
  t.after(() => s.destroy());
  await s.prepareFrame(effects(['stun', 'impact']));
  const before = s.snapshot().metadata.stageCache;
  assert.equal(await s.prefetch(() => effects(['shield', 'blocked'])), false);
  assert.deepEqual(s.snapshot().metadata.stageCache, before);
});

test('unrelated speculative stage aborts without publishing and retains its reservation until actual cleanup', {timeout: 3000}, async t => {
  let finish, oldSignal;
  const f = fixture({limit: null, beforeRead: (spec, {signal}) => {
    if (!spec.url.endsWith('stun/impact')) return;
    oldSignal = signal;
    return new Promise(resolve => { finish = resolve; });
  }});
  const s = await f.open();
  t.after(() => { s.destroy(); finish?.(); });
  const revision = s.revision;
  const warm = s.prefetch(() => effects(['stun', 'impact'], ['stun', 'flight']));
  assert.equal(await s.prefetch(() => effects(['stun', 'flight'])), false);
  const current = s.prepareFrame(effects(['shield', 'blocked']));
  assert.equal(oldSignal.aborted, true);
  assert.equal(s.snapshot().metadata.stageCache.constructingBytes, 800);
  assert.equal(f.requests.length, 2);
  finish();
  assert.equal(await warm, false);
  assert.equal((await current).status, 'resample');
  assert.deepEqual(s.snapshot().metadata.stageCache.keys, [qualified('spell', 'shield', 'blocked')]);
  assert.equal(s.snapshot().metadata.stageCache.constructingBytes, 0);
  assert.equal(s.revision, revision);
  assert.equal(s.faults.length, 0);
});

test('a speculative stage failure is silent until visible, and retry can load the same painted stage', async t => {
  let failed = '';
  const f = fixture({limit: null, beforeRead: spec => {
    if (spec.url === failed) throw Error('stage unavailable');
  }});
  const s = await f.open();
  t.after(() => s.destroy());
  failed = 'stage/handpainted-spell-stun/impact';
  const sample = () => effects(['stun', 'impact']);
  const revision = s.revision;
  assert.equal(await s.prefetch(sample), false);
  assert.equal(s.revision, revision);
  assert.equal(s.faults.length, 0);
  assert.equal(s.snapshot().metadata.stageCache.retainedBytes, 0);
  await assert.rejects(s.prepareFrame(sample()), /stage unavailable/);
  assert.equal(s.revision, revision);
  assert.equal(s.snapshot().metadata.stageCache.retainedBytes, 0);
  failed = '';
  assert.equal((await s.prepareFrame(sample())).status, 'resample');
  assert.equal(s.spells.stun.stages.get('impact').audit.group, 'handpainted-spell-stun');
});

test('registering deferred spells and guardians does not rebuild the wizard image lookup on opening', async t => {
  const writes = new Map();
  class ObservedMap extends Map {
    set(key, value) {
      if (typeof key === 'string' && key.includes('/frames/') && key === value?.url) {
        writes.set(key, (writes.get(key) || 0) + 1);
      }
      return super.set(key, value);
    }
  }
  const filename = path.join(publicRoot, 'streamed-assets.js');
  const sandbox = {module: {exports: {}}, require: createRequire(filename), Map: ObservedMap, AbortController};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, {filename});
  const f = fixture({loader: sandbox.module.exports});
  const selection = await f.open();
  t.after(() => selection.destroy());
  const wizardPages = selection.actors.a.manifest.pages;
  assert.equal(writes.size, wizardPages.length);
  assert.ok(wizardPages.every(page => writes.get(page.url) === 1),
    'each of the shared actor pages should be indexed exactly once');
});

test('stage candidate opens only actor metadata and atomically resolves every spell and beast stage of the target', async t => {
  const f = fixture(), s = await f.open();
  t.after(() => s.destroy());
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0], /handpainted-wizard-1.json$/);
  const target = {...effects(['stun', 'impact'], ['shield', 'blocked'], ['stun', 'impact']),
    view: {game: {projectiles: [{spell: 'stun'}], guardians: [{guardianId: 'deer', state: 'intercept'}]}}};
  assert.equal(s.acquireReady(target), null);
  assert.equal((await s.prepareFrame(target)).status, 'resample');
  assert.deepEqual(f.requests.slice(1).sort(), [
    'stage/handpainted-spell-stun/impact', 'stage/handpainted-spell-shield/blocked',
    'stage/handpainted-spell-stun/flight', 'stage/handpainted-guardian-deer/intercept',
  ].sort());
  const ledger = s.snapshot().metadata.stageCache;
  assert.equal(ledger.retainedBytes, 2000);
  assert.ok(ledger.peakBytes <= ledger.limitBytes);
  assert.equal(s.images.size, 0);
  assert.deepEqual(s.guardians.deer.bodyBounds, {left: -30, right: 30, top: -50, bottom: 3});
});

test('stage cache evicts least recently used data and refuses an oversized visible target before IO', async t => {
  const f = fixture({limit: 1350}), s = await f.open();
  t.after(() => s.destroy());
  for (const stage of ['impact', 'flight']) assert.equal((await s.prepareFrame(effects(['stun', stage]))).status, 'resample');
  const first = effects(['stun', 'impact']);
  s.acquireReady(first);
  assert.equal((await s.prepareFrame(effects(['shield', 'blocked']))).status, 'resample');
  const ledger = s.snapshot().metadata.stageCache;
  assert.deepEqual(ledger.keys, [qualified('spell','stun','impact'), qualified('spell','shield','blocked')]);
  assert.equal(ledger.evictions, 1);
  const before = f.requests.length;
  await assert.rejects(s.prepareFrame(effects(['stun','impact'], ['stun','flight'], ['shield','blocked'])), /stage.*capacity/i);
  assert.equal(f.requests.length, before);
  assert.equal(s.faults.length, 0);
  assert.ok(s.snapshot().metadata.stageCache.peakBytes <= 1350);
});

test('a replaced seek releases its pending stage without publishing late metadata or losing its reservation early', async t => {
  let finish, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { finish = resolve; });
  const f = fixture({beforeRead: async spec => {
    if (spec.url === 'stage/handpainted-spell-stun/impact') { started(); await gate; }
  }});
  const s = await f.open();
  t.after(() => { finish(); s.destroy(); });
  assert.equal(f.requests.length, 1);
  const old = s.prepareFrame(effects(['stun', 'impact']), {generation: 1});
  const aborted = assert.rejects(old, {name: 'AbortError'});
  await waiting;
  s.cancel(1);
  assert.equal(s.snapshot().metadata.stageCache.constructingBytes, 800);
  const latest = s.prepareFrame(effects(['shield','blocked']), {generation: 2});
  finish();
  await aborted;
  assert.equal((await latest).status, 'resample');
  assert.deepEqual(s.snapshot().metadata.stageCache.keys, [qualified('spell','shield','blocked')]);
  assert.equal(s.faults.length, 0);
});

const {streamedPlayerHarness} = require('./helpers/wizard-streamed-player');
const {makeInteractionScenarios, makeVisualReplay} = require('./helpers/wizard-full-scenarios');

test('a real replay warms a stage and its decoded image before reaching that stage', async t => {
  const scenario = makeInteractionScenarios({leftSeat: 'b'}).shieldReflection;
  const h = streamedPlayerHarness({staged: true});
  const player = h.replay({initialPlayback: {speed: 1}}, makeVisualReplay(scenario.replay));
  t.after(() => { player.destroy(); h.transport.destroy(); h.pool.destroy(); });
  let ready = false;
  player.ready.then(() => { ready = true; });
  await h.until(() => ready);
  player.seekMedia(3050);
  await h.until(() => player.mediaTime() === 3050);
  const s = h.selection();
  assert.equal(s.spells.shield.stages.has('status'), false);
  player.play();
  h.pump(0);
  h.pump(16);
  await h.until(() => player.mediaTime() === 3066);
  const speculativeImage = () => {
    const urls = new Set(s.spells.shield.stages.get('status')?.pages.map(page => page.url));
    return h.pool.snapshot().images.find(image => urls.has(image.url) && image.status === 'ready');
  };
  await h.until(speculativeImage, {pump: false});
  assert.equal(player.mediaTime(), 3066);
  assert.equal(speculativeImage().leaseCount, 0);
  assert.equal(s.images.has(speculativeImage().url), false);
  assert.equal(s.faults.length, 0);
});

test('a real replay shows only the latest jump when stage metadata is late, including a second jump followed by close', async t => {
  const scenario = makeInteractionScenarios({leftSeat: 'b'}).shieldReflection;
  const at = scenario.events.find(event => event.type === 'reflect').eventId;
  const h = streamedPlayerHarness({staged: true}), shown = [];
  let finish, blockedUrl;
  h.beforeStage = url => {
    if (finish) return;
    blockedUrl = url;
    return new Promise(resolve => { finish = resolve; });
  };
  const player = h.replay({artStyle: 'handpainted', onFrame: frame => shown.push(frame.position.mediaMs)}, makeVisualReplay(scenario.replay));
  t.after(() => { finish?.(); player.destroy(); h.transport.destroy(); h.pool.destroy(); });
  await h.until(() => shown.length);
  const selection = h.selection();
  for (const closing of [false, true]) {
    finish = null;
    const before = shown.length, clears = h.canvas.clears;
    player.seekEvent(at);
    await h.until(() => !!finish);
    assert.match(blockedUrl, /\/stages\//);
    assert.equal(shown.length, before);
    assert.equal(h.canvas.clears, clears);
    assert.ok(selection.snapshot().metadata.stageCache.constructingBytes > 0);
    if (closing) player.destroy();
    else {
      player.seekTime(0);
      await h.until(() => shown.length === before + 1);
      assert.equal(shown.at(-1), 0);
    }
    // The old fetch keeps its reservation until the transport actually settles.
    assert.ok(selection.snapshot().metadata.stageCache.constructingBytes > 0);
    finish();
    await selection.waitForIdle();
    h.pump(100);
    assert.equal(shown.length, before + (closing ? 0 : 1));
    const ledger = selection.snapshot().metadata.stageCache;
    assert.equal(ledger.constructingBytes, 0);
    assert.equal(ledger.retainedBytes, 0);
    assert.equal(selection.faults.length, 0);
  }
});

test('a guardian image or stage fault keeps the last good frame, and replay retry paints the actual hand-painted charge', async t => {
  const {replay, events} = makeInteractionScenarios({leftSeat: 'b'}).guardianCharge;
  const record = makeVisualReplay(replay);
  const release = events.find(e => e.type === 'release' && e.spell === 'guardian').eventId;
  const charge = events.find(e => e.type === 'charge').eventId;
  for (const early of [true, false]) {
    const h = streamedPlayerHarness({staged: true});
    let current, failed = false;
    h.fail = url => {
      if (failed) return false;
      const formMetadata = url.endsWith('/handpainted-guardian-deer/form.json');
      const chargeImages = h.selection()?.guardians.deer?.stages?.get('charge')?.pages;
      failed = early ? formMetadata : !!chargeImages?.some(page => page.url === url);
      return failed;
    };
    const player = h.replay({onFrame: frame => { current = frame; }}, record);
    t.after(() => { player.destroy(); h.transport.destroy(); h.pool.destroy(); });
    await h.until(() => current);
    if (!early) {
      player.seekEvent(release);
      await h.until(() => !player._debug().resource.pending);
    }
    const lastGoodFrame = current;
    const clears = h.canvas.clears;
    player.seekEvent(early ? release : charge);
    await h.until(() => h.errors.length > 0);
    assert.ok(failed, 'the selected fault must have occurred');
    assert.match(h.errors[0].message, /HTTP 404/);
    assert.equal(current, lastGoodFrame);
    assert.equal(h.canvas.clears, clears);
    assert.ok(h.requests.every(url => !url.includes('/pixel-')));
    player.destroy();

    current = null;
    h.errors.length = 0;
    h.fail = () => false;
    const retry = h.replay({onFrame: frame => { current = frame; }}, record);
    t.after(() => retry.destroy());
    await h.until(() => current);
    retry.seekEvent(charge);
    await h.until(() => !retry._debug().resource.pending);
    const manifest = h.selection().guardians.deer.stages.get('charge');
    assert.equal(manifest.audit.group, 'handpainted-guardian-deer');
    const motion = current.view.game.guardians.find(g => g.state === 'charge').motion;
    assert.ok(manifest.pages.some(page => page.url === motion.url));
    assert.ok(h.draws.some(draw => draw.url === motion.url));
  }
});

test('the real staged replay matches complete-manifest frames at reflection, knockback and guardian event anchors in reverse seek order', async t => {
  const scenarios = makeInteractionScenarios({leftSeat: 'b'});
  for (const [name, types] of [
    ['shieldReflection', ['blocked', 'reflect', 'hit']],
    ['wallKnockback', ['release', 'hit', 'entityEnd']],
    ['guardianCharge', ['release', 'charge', 'hit', 'entityEnd']],
  ]) {
    const {events, replay} = scenarios[name];
    const record = makeVisualReplay(replay);
    const players = [false, true].map(staged => {
      const h = streamedPlayerHarness({staged});
      let current;
      const player = h.replay({artStyle: 'handpainted', onFrame: frame => { current = frame; }}, record);
      t.after(() => { player.destroy(); h.pool.destroy(); h.transport.destroy(); });
      return {h, player, frame: () => current};
    });
    await Promise.all(players.map(({h, frame}) => h.until(() => frame())));
    const staged = players[1].h;
    assert.ok(!staged.requests.some(url => /groups\/[^/]*(?:spell|guardian)-/.test(url)), 'opening must not expand whole spell or beast groups');
    const anchors = types.map(type => {
      const event = events.find(e => e.type === type);
      assert.ok(event, name + '/' + type);
      return event.eventId;
    });
    for (const anchor of [...anchors.reverse(), ...anchors.slice().reverse()]) {
      await Promise.all(players.map(async ({h, player}) => {
        player.seekEvent(anchor);
        await h.until(() => !player._debug().resource.pending);
      }));
      assert.deepEqual(structuredClone(players[1].frame()), structuredClone(players[0].frame()), name + '/event ' + anchor);
    }
    assert.ok(staged.requests.some(url => url.includes('/stages/')));
    assert.equal(staged.selection().faults.length, 0);
    const ledger = staged.selection().snapshot().metadata.stageCache;
    assert.ok(ledger.peakBytes <= ledger.limitBytes);
    players.forEach(({player}) => player.destroy());
  }
});
