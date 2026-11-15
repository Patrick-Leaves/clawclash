'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../games/wizard/public/visual');
const P = require('../games/wizard/public/presentation');
const E = require('../games/wizard/engine/engine');
const M = require('../games/wizard/public/motion').presets[1];
const { playerHarness, replayRecord, duelRecord, SPELLS } = require('./helpers/wizard-animation-player');
const { makeShowcaseScenario, captureReplay } = require('./helpers/wizard-full-scenarios');
const clone = value => JSON.parse(JSON.stringify(value));

// Equivalent one- and two-density art uses the same scene geometry. The real
// page image supplies decoding and preparation through the production loader.
function actorManifest(density = 2) {
  const point = values => values.map(value => value * density);
  const frames = {};
  for (const facing of ['left', 'right']) {
    const side = facing === 'left' ? -1 : 1;
    frames[facing] = { page: 'p0', rect: [20, 30, 48 * density, 88 * density],
      trim: point([40, 32, 48, 88]), mirror: facing === 'left',
      sockets: { wandTip: point([64 + side * 42, 48]), hitCenter: point([64, 76]) } };
  }
  const clips = Object.fromEntries(Object.entries(M.clips).map(([name, clip]) => [name,
    { ...clone(clip), frames: clip.frames.map(ref => ({ ...ref, id: name.includes('.left') ? 'left' : 'right' })) }]));
  return { schemaVersion: 1, assetRevision: 'density-fixture', pixelsPerUnit: density,
    sampling: 'smooth', artStyle: 'handpainted', sourceSize: point([128, 128]), rootAnchor: point([64, 120]),
    pages: [clone(M.pages[0])], frames, clips };
}

function effectManifest() {
  return { schemaVersion: 1, assetRevision: 'effect-fixture', pixelsPerUnit: 2,
    sampling: 'smooth', artStyle: 'handpainted', sourceSize: [256, 256], rootAnchor: [128, 200],
    fitRect: [32, 24, 192, 208], pages: [clone(M.pages[0])],
    frames: { one: { page: 'p0', rect: [300, 200, 216, 220], trim: [20, 24, 216, 220] } },
    clips: Object.fromEntries(['cast', 'flight', 'impact', 'blocked', 'status', 'end', 'expire',
      'form', 'guard', 'intercept', 'charge', 'dissipate'].map(name => [name,
      { loop: name === 'flight' || name === 'status', frames: [{ id: 'one', durationMs: 500 }] }])) };
}

function selection(density) {
  const manifest = actorManifest(density);
  const guardian = actorManifest(density);
  guardian.clips = Object.fromEntries(['form', 'guard', 'intercept', 'charge', 'dissipate'].map(name =>
    [name, { loop: true, frames: [{ id: 'right', durationMs: 200 }] }]));
  return { actors: { a: { manifest }, b: { manifest } }, guardians: { deer: { manifest: guardian } } };
}

function handpaintedHarness({ dpr = 1, width = 960 } = {}) {
  const h = playerHarness();
  h.sandbox.devicePixelRatio = dpr;
  h.canvas.clientWidth = width;
  h.canvas.clientHeight = width * 9 / 16;
  const manifest = actorManifest();
  const effects = effectManifest();
  const collection = { presets: { 1: manifest, 2: manifest }, guardians: { deer: effects },
    spells: { fireball: effects, shield: effects, blast: effects } };
  h.sandbox.WizardHandPainted = collection;
  const prepare = h.sandbox.WizardAssets.prepare;
  const requests = [], sampledDraws = [];
  h.sandbox.WizardAssets.prepare = request => {
    requests.push(request);
    return prepare({ ...request, motionManifest: collection, spellEffects: collection });
  };
  const drawImage = h.ctx.drawImage;
  h.ctx.drawImage = (...args) => {
    sampledDraws.push({ args, smooth: h.ctx.imageSmoothingEnabled, origin: h.transforms.at(-1) });
    drawImage(...args);
  };
  return { ...h, prepareRequests: requests, sampledDraws };
}

test('two-density sampling preserves physical atlas rectangles and scene-sized mirrored sockets', () => {
  const m = actorManifest();
  assert.equal(V.validateMotionManifest(m), m);
  const sample = V.sampleMotionFrame(m, 'idle.right', 0, { mirror: true, scale: 1.5 });
  assert.deepEqual(sample.rect, [20, 30, 96, 176]);
  assert.deepEqual(sample.draw, [-36, -132, 72, 132]);
  assert.deepEqual(sample.sockets.wandTip, [-63, -108]);
  assert.equal(sample.pixelsPerUnit, 2);
  assert.equal(sample.sampling, 'smooth');
  assert.equal(sample.artStyle, 'handpainted');
  assert.deepEqual(V.sampleMotionFrame(effectManifest(), 'status', 0).fitRect, [32, 24, 192, 208]);
});

test('motion validation rejects invalid pixel density and fitting rectangles', () => {
  for (const value of [0, -1, NaN, Infinity, '2', null]) {
    const m = actorManifest(); m.pixelsPerUnit = value;
    assert.throws(() => V.validateMotionManifest(m), /pixelsPerUnit/);
  }
  for (const fitRect of [[0, 0, 0, 20], [-1, 0, 20, 20], [0, 0, 999, 20]]) {
    const m = effectManifest(); m.fitRect = fitRect;
    assert.throws(() => V.validateMotionManifest(m), /fitRect/);
  }
});

test('density conversion keeps real projectile contacts, mirrors and guardian separation in scene units', () => {
  for (const leftSeat of ['a', 'b']) {
    for (const pos of [{ a: [3000, 2000], b: [15000, 4000] }, { a: [8600, 3000], b: [9400, 3500] }]) {
      const state = E.initMatchState({ seed: 7, leftSeat, pos,
        spells: { a: SPELLS, b: SPELLS }, capturePresentation: true });
      const track = P.createTrack(E.takePresentationStep(state), { spellbook: state.book });
      for (let i = 0; i < 18; i++) {
        E.step(state, (seat, view) => i === 0 && seat === 'a'
          ? { cast: { spell: 'fireball', aim: view.opponent.pos } } : {});
        track.append(E.takePresentationStep(state));
      }
      const one = selection(1), two = selection(2);
      for (let sceneMs = 0; sceneMs <= 1800; sceneMs += 25) {
        const position = { sceneMs, mediaMs: sceneMs, tailMs: 0, phase: 'paused' };
        const geometry = selected => {
          const frame = track.sample(position, selected);
          return { actors: [frame.view.me, frame.view.opponent].map(actor =>
            ({ body: actor.bodyBounds, transform: actor.visualTransform, sockets: actor.motion.sockets })),
          projectiles: frame.view.game.projectiles.map(item => item.screen),
          contacts: frame.fx.filter(item => item.contactScreen).map(item => item.contactScreen) };
        };
        assert.deepEqual(geometry(two), geometry(one), `seat ${leftSeat}, time ${sceneMs}`);
      }
    }
  }
});

test('hanging height and guardian envelopes use the same units as one-density art', () => {
  const one = selection(1), two = selection(2);
  const state = E.initMatchState({ seed: 7, spells: { a: SPELLS, b: SPELLS }, capturePresentation: true });
  const initial = E.takePresentationStep(state);
  initial.finalSnapshot.actors.a.status.hang = 10;
  initial.finalSnapshot.actors.a.guardian = { charges: 3, expire: 20, castId: 'guardian-fixture' };
  const track = P.createTrack(initial);
  const position = { sceneMs: 0, mediaMs: 0, tailMs: 0, phase: 'paused' };
  const get = selected => {
    const frame = track.sample(position, selected);
    return { transform: frame.view.me.visualTransform, body: frame.view.me.bodyBounds,
      guardians: frame.view.game.guardians.map(item => ({ screen: item.screen, bounds: item.bodyBounds })) };
  };
  assert.deepEqual(get(two), get(one));
  const painted = get(two);
  const guardian = painted.guardians[0].bounds;
  assert.ok(guardian.right <= painted.body.left - 8 || guardian.left >= painted.body.right + 8,
    'the complete guardian envelope stays clear of the hanging wizard');
});

test('two-density movement and already displayed sockets remain stable after future records append', () => {
  const state = E.initMatchState({ seed: 7, spells: { a: SPELLS, b: SPELLS }, capturePresentation: true });
  const track = P.createTrack(E.takePresentationStep(state), { spellbook: state.book });
  const selected = selection(2);
  E.step(state, (seat, view) => seat === 'a' ? { move: [1, 1], cast: { spell: 'fireball', aim: view.opponent.pos } } : {});
  track.append(E.takePresentationStep(state));
  const at = { sceneMs: 75, mediaMs: 75, tailMs: 0, phase: 'paused' };
  const before = track.sample(at, selected);
  E.step(state, () => ({ move: [-1, 0] }));
  track.append(E.takePresentationStep(state));
  assert.deepEqual(track.sample(at, selected), before);
});

test('real live and replay players request handpainted art before ready and use CSS-times-DPR backing', async () => {
  for (const dpr of [1, 2]) for (const mode of ['live', 'replay']) {
    const h = handpaintedHarness({ dpr });
    const order = [];
    let latest;
    const hooks = { artStyle: 'handpainted', onAssets() { order.push('assets'); }, onFrame(frame) { latest = frame; } };
    const player = mode === 'live'
      ? h.sandbox.WizardRender.createLive(h.canvas, { mySpells: SPELLS, artStyle: 'handpainted',
        bot: { spells: SPELLS, make: () => ({ onTurn: () => ({}) }) } }, hooks)
      : h.sandbox.WizardRender.createReplay(h.canvas, replayRecord(), hooks);
    await player.ready; order.push('ready');
    assert.equal(h.prepareRequests[0].artStyle, 'handpainted');
    assert.deepEqual(order, ['assets', 'ready']);
    assert.equal(h.canvas.width, 960 * dpr);
    assert.equal(h.canvas.height, 540 * dpr);
    const actorDraw = h.sampledDraws.find(draw => draw.args[3] === 96 && draw.args[4] === 176);
    assert.ok(actorDraw);
    assert.equal(actorDraw.smooth, true);
    assert.equal(actorDraw.args[7], 48);
    assert.equal(actorDraw.args[8], 88);
    assert.ok(h.transforms.some(item => item[0] === 'translate' && item[1] === latest.view.me.screen[0]
      && item[2] === latest.view.me.screen[1]), 'smooth images retain the same fractional root as their sockets');
    player.destroy();
  }
});

test('real handpainted replay uses full trimmed effect art for fireball, body shield and blast', async () => {
  for (const spell of ['fireball', 'shield', 'blast']) {
    const h = handpaintedHarness();
    const scenario = makeShowcaseScenario(spell);
    let latest;
    const player = h.sandbox.WizardRender.createReplay(h.canvas, scenario.replay,
      { artStyle: 'handpainted', onFrame(frame) { latest = frame; } });
    await player.ready;
    const capture = captureReplay(scenario.replay);
    const contact = capture.events.find(event => event.spell === spell &&
      (spell === 'shield' ? event.type === 'release' : event.type === 'hit'));
    assert.ok(contact, spell);
    h.sampledDraws.length = 0;
    player.seek(contact.stepTick + 1);
    const effects = h.sampledDraws.filter(draw => draw.args[1] === 300 && draw.args[2] === 200);
    assert.ok(effects.length > 0, `${spell} uses its selected motion page`);
    assert.ok(effects.every(draw => draw.smooth && draw.args[3] === 216 && draw.args[4] === 220));
    if (spell === 'shield') {
      const effect = latest.fx.find(item => item.spell === 'shield' && item.bodyBounds);
      const { left, top, right, bottom } = effect.bodyBounds;
      const width = right - left + 14, height = bottom - top + 12;
      const draw = effects.find(item => item.args[5] === 0 && item.args[6] === 0);
      assert.ok(draw, 'body art is placed through its calibrated source rectangle');
      assert.deepEqual(draw.origin, ['translate', left - 7 - 12 * width / 192, top - 6]);
      assert.equal(draw.args[7], 216 * width / 192);
      assert.equal(draw.args[8], 220 * height / 208);
    }
    player.destroy();
  }
});

test('handpainted fireball contact adds deterministic local illumination to the actual player frame', async () => {
  const h = handpaintedHarness();
  const lights = [];
  h.ctx.createRadialGradient = (...coordinates) => {
    const light = { coordinates, stops: [] }; lights.push(light);
    return { addColorStop(...values) { light.stops.push(values); } };
  };
  const scenario = makeShowcaseScenario('fireball');
  const player = h.sandbox.WizardRender.createReplay(h.canvas, scenario.replay, { artStyle: 'handpainted' });
  await player.ready;
  const hit = captureReplay(scenario.replay).events.find(event => event.type === 'hit' && event.spell === 'fireball');
  lights.length = 0; player.seek(hit.stepTick + 1);
  assert.ok(lights.length > 0, 'contact emits a local warm light');
  const first = clone(lights);
  lights.length = 0; h.pump(1000);
  assert.deepEqual(lights, first);
  player.destroy();
});

test('scene-time restore and paused handpainted frames are independent of RAF wall time', async () => {
  const h = handpaintedHarness();
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord(), { artStyle: 'handpainted' });
  await player.ready;
  player.setSpeed(.5);
  player.seekTime(375);
  assert.equal(player.time(), 375);
  assert.equal(player.speed(), .5);
  const snapshot = () => h.draws.map(args => [args[0]?.url || 'variant', ...args.slice(1)]);
  h.draws.length = 0; h.pump(0); const first = snapshot();
  h.draws.length = 0; h.pump(2000);
  assert.deepEqual(snapshot(), first);
  assert.equal(player.time(), 375);
  player.destroy();
});

test('real replay exposes its exact media clock while the terminal scene clock stays fixed', async () => {
  const h = handpaintedHarness();
  const player = h.sandbox.WizardRender.createReplay(h.canvas, duelRecord(), { artStyle: 'handpainted' });
  await player.ready;
  const target = player.endMediaMs() - 500;
  player.seekMedia(target);
  assert.equal(player.mediaTime(), target);
  assert.equal(player.time(), player.endTick() * 100);
  h.draws.length = 0; h.pump(0);
  const first = h.draws.map(args => [args[0]?.url || 'variant', ...args.slice(1)]);
  player.seekTime(0); player.seekMedia(target);
  h.draws.length = 0; h.pump(0);
  assert.deepEqual(h.draws.map(args => [args[0]?.url || 'variant', ...args.slice(1)]), first);
  player.destroy();
});

test('real handpainted replay restores changed-speed history with the same immediate frame and later advance', async () => {
  const scenario = makeShowcaseScenario('fireball');
  const hit = captureReplay(scenario.replay).events.find(event => event.type === 'hit' && event.spell === 'fireball');
  const sourceHarness = handpaintedHarness();
  const restoredHarness = handpaintedHarness();
  let sourceFrame, restoredFrame;
  const source = sourceHarness.sandbox.WizardRender.createReplay(sourceHarness.canvas, scenario.replay,
    { artStyle: 'handpainted', onFrame(frame) { sourceFrame = frame; } });
  const restored = restoredHarness.sandbox.WizardRender.createReplay(restoredHarness.canvas, scenario.replay,
    { artStyle: 'handpainted', onFrame(frame) { restoredFrame = frame; } });
  await Promise.all([source.ready, restored.ready]);
  source.seekEvent(hit.eventId);
  const hitMedia = source.mediaTime();
  source.seekMedia(hitMedia + 200);
  source.setSpeed(.25);
  source.play();
  sourceHarness.pump(0);
  sourceHarness.pump(100);
  sourceHarness.draws.length = 0;
  sourceHarness.pump(0);
  restoredHarness.draws.length = 0;
  restored.restorePlaybackSnapshot(source.playbackSnapshot());
  assert.equal(restored.speed(), .25);
  assert.equal(restored.playing(), true);
  assert.equal(restored.mediaTime(), hitMedia + 225);
  assert.deepEqual(clone(restoredFrame.position), clone(sourceFrame.position));
  const draws = h => h.draws.map(args => [args[0]?.url || 'variant', ...args.slice(1)]);
  assert.deepEqual(draws(restoredHarness), draws(sourceHarness));
  assert.deepEqual(clone(restored.marks()), clone(source.marks()));
  restoredHarness.pump(0);
  sourceHarness.pump(100);
  restoredHarness.pump(100);
  assert.deepEqual(clone(restoredFrame.position), clone(sourceFrame.position));
  assert.deepEqual(clone(restoredFrame.fx), clone(sourceFrame.fx));
  source.destroy();
  restored.destroy();
});

test('real handpainted replay restores a smart hold and the terminal tail with their remaining durations', async () => {
  const scenario = makeShowcaseScenario('fireball');
  const hit = captureReplay(scenario.replay).events.find(event => event.type === 'hit' && event.spell === 'fireball');
  for (const location of ['hold', 'tail']) {
    const sourceHarness = handpaintedHarness();
    const restoredHarness = handpaintedHarness();
    let sourceFrame, restoredFrame, ends = 0;
    const source = sourceHarness.sandbox.WizardRender.createReplay(sourceHarness.canvas, scenario.replay,
      { artStyle: 'handpainted', onFrame(frame) { sourceFrame = frame; } });
    const restored = restoredHarness.sandbox.WizardRender.createReplay(restoredHarness.canvas, scenario.replay,
      { artStyle: 'handpainted', onFrame(frame) { restoredFrame = frame; }, onEnd() { ends++; } });
    await Promise.all([source.ready, restored.ready]);
    if (location === 'hold') {
      source.seekEvent(hit.eventId);
      source.seekMedia(source.mediaTime() + 75);
    } else source.seekMedia(source.endMediaMs() - 500);
    source.play();
    sourceHarness.pump(0);
    restored.restorePlaybackSnapshot(source.playbackSnapshot());
    assert.deepEqual(clone(restoredFrame.position), clone(sourceFrame.position));
    assert.equal(restored.playing(), true);
    restoredHarness.pump(0);
    for (const dt of [25, 75]) {
      sourceHarness.pump(dt);
      restoredHarness.pump(dt);
      assert.deepEqual(clone(restoredFrame.position), clone(sourceFrame.position));
    }
    if (location === 'hold') {
      assert.ok(restored.time() > (hit.stepTick + 1) * 100, 'remaining hold is consumed before scene time resumes');
    } else {
      assert.equal(restoredFrame.position.tailMs, 800);
      for (let index = 0; index < 4; index++) restoredHarness.pump(100);
      assert.equal(restored.status(), 'ended');
      assert.equal(ends, 1);
    }
    source.destroy();
    restored.destroy();
  }
});

test('real replay snapshot restore preserves pause reason and cannot reactivate a destroyed player', async () => {
  const h = handpaintedHarness();
  let latest, frames = 0;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord(),
    { artStyle: 'handpainted', onFrame(frame) { latest = frame; frames++; } });
  assert.equal(player.playbackSnapshot(), null);
  await player.ready;
  player.seekTime(375);
  player.play();
  h.hidden(true);
  const snapshot = player.playbackSnapshot();
  player.seekTime(0);
  player.restorePlaybackSnapshot(snapshot);
  assert.equal(player.time(), 375);
  assert.equal(player.playing(), false);
  assert.equal(latest.pauseReason, 'hidden');
  assert.equal(latest.playing, false);
  snapshot.mediaMs = 0;
  assert.equal(player.mediaTime(), 375);
  player.destroy();
  const before = frames;
  player.restorePlaybackSnapshot(snapshot);
  h.pump(100);
  assert.equal(frames, before);
  assert.equal(player.playbackSnapshot(), null);
  assert.equal(player.status(), 'destroyed');
});
