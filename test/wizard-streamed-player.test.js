'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { streamedPlayerHarness } = require('./helpers/wizard-streamed-player');
const { replayRecord, duelRecord, SPELLS } = require('./helpers/wizard-animation-player');
const Engine = require('../games/wizard/engine/engine');

function fixture(t, options) {
  const h = streamedPlayerHarness(options);
  const players = [];
  t.after(() => {
    for (const player of players) player.destroy();
    h.pool.destroy();
    h.transport.destroy();
    h.flushImages();
  });
  return { h, keep(player) { players.push(player); return player; } };
}

test('only committed 1x replay advancement schedules the next media bucket', async t => {
  const {h, keep} = fixture(t, {staged: true});
  const samples = [];
  let ready = false;
  const player = keep(h.replay({initialPlayback: {speed: 1}}));
  player.ready.then(() => { ready = true; });
  await h.until(() => ready);
  const selection = h.selection();
  let cancellations = 0;
  selection.prefetch = async sample => {
    samples.push([player.mediaTime(), sample().position.mediaMs]);
    return false;
  };
  selection.cancelPrefetch = () => { cancellations++; };
  assert.deepEqual(samples, []);
  player.play();
  h.pump(0);
  assert.deepEqual(samples, []);
  h.pump(20);
  assert.deepEqual(samples, [[20, 92]]);
  h.pump(19);
  assert.equal(samples.length, 1);
  h.pump(1);
  assert.deepEqual(samples, [[20, 92], [40, 112]]);
  player.setSpeed(2);
  h.pump(20);
  assert.equal(samples.length, 2);
  player.pause();
  player.seekMedia(250);
  assert.equal(cancellations, 3);
});

test('streamed replay draws the entire first target before notifying ready, and defers backing resize', async t => {
  const { h, keep } = fixture(t);
  const callbacks = [];
  h.slow = () => true;
  let promiseReady = false;
  const player = keep(h.replay({ artStyle: 'handpainted', budgetTier: 'compact',
    onReady() { callbacks.push('ready'); }, onFrame() { callbacks.push('frame'); }, onTick() { callbacks.push('tick'); },
  }));
  player.ready.then(() => { promiseReady = true; });
  assert.equal(h.canvas.width, 111);
  await h.until(() => h.deferred.length > 0);
  h.resize(2400);
  h.pump(1000);
  assert.deepEqual(callbacks, []);
  assert.equal(promiseReady, false);
  assert.equal(h.canvas.clears, 0);
  assert.equal(h.canvas.width, 111);
  assert.equal(h.selection().images.size, 0);
  h.slow = () => false;
  h.flushImages();
  await h.until(() => promiseReady);
  assert.deepEqual(callbacks, ['frame', 'tick', 'ready']);
  assert.deepEqual([h.canvas.width, h.canvas.height], [2560, 1440]);
  const first = h.draws.filter(draw => draw.target === h.canvas && draw.url);
  assert.equal(first.filter(draw => draw.url.includes('hall-handpainted-')).length, 4);
  const actors = first.filter(draw => draw.url.includes('/frames/'));
  assert.equal(actors.length, 2);
  assert.ok(actors.every(draw => draw.rect.length === 8 && draw.rect[0] === 0 && draw.rect[1] === 0));
  assert.equal(h.pool.snapshot().leaseCount, 1);
});

test('streamed replay commits a ready advancing frame immediately and only counts time after that commit', async t => {
  const { h, keep } = fixture(t);
  const player = keep(h.replay({ initialPlayback: { speed: 1 } }));
  await h.until(() => player._debug().resource.ready);
  const blocked = Promise.withResolvers();
  const selection = h.selection();
  const acquire = selection.acquireReady;
  const prepare = selection.prepareFrame;
  let firstAttempt = true;
  selection.acquireReady = (frame, options) => {
    if (firstAttempt && frame.position.mediaMs === 20) {
      firstAttempt = false;
      return null;
    }
    return acquire(frame, options);
  };
  selection.prepareFrame = async (frame, options) => {
    if (frame.position.mediaMs === 20) await blocked.promise;
    return prepare(frame, options);
  };
  player.play();
  h.pump();
  h.pump(20);
  assert.equal(player._debug().resource.pending, true);
  h.pump(1250);
  assert.equal(player.mediaTime(), 0, 'the request wait must not advance the painted replay');

  const now = h.sandbox.performance.now;
  h.sandbox.performance.now = () => now() + 4;
  blocked.resolve();
  await h.until(() => !player._debug().resource.pending, { pump: false });
  assert.equal(player.mediaTime(), 20, 'the completed request must paint before the next animation callback');
  h.sandbox.performance.now = now;
  h.pump(0);
  assert.equal(player.mediaTime(), 20, 'a refresh timestamp earlier than the commit must not advance or rebase the clock');
  h.pump(20);
  assert.equal(player._debug().resource.requested.mediaMs, 36);
  await h.until(() => !player._debug().resource.pending, { pump: false });
  assert.equal(player.mediaTime(), 36, 'the next frame credits only the elapsed time since commit');
});

test('streamed live retains its last frame and held input during a cold target, then resumes from fresh wall time', async t => {
  const { h, keep } = fixture(t);
  const frames = [], ticks = [];
  const player = keep(h.live({ artStyle: 'handpainted', onFrame: frame => frames.push(frame), onTick: info => ticks.push(info) }));
  await h.until(() => frames.length === 1);
  const firstTick = player.state().simulationTick;
  h.slow = () => true;
  player.play();
  player.setDir([1, 0]);
  h.pump();
  for (let index = 0; index < 10 && !player._debug().resource.pending; index++) h.pump(100);
  await h.until(() => h.deferred.length > 0);
  const committed = player._debug().resource.committed.mediaMs;
  const previousTicks = ticks.length;
  const existingRuleTick = player.state().simulationTick;
  const previousClears = h.canvas.clears;
  player.cast('fireball');
  h.pump(1250);
  assert.ok(existingRuleTick >= firstTick);
  assert.equal(player.state().simulationTick, existingRuleTick);
  assert.equal(player._debug().resource.committed.mediaMs, committed);
  assert.equal(ticks.length, previousTicks);
  assert.equal(h.canvas.clears, previousClears);
  h.slow = () => false;
  h.flushImages();
  await h.until(() => !player._debug().resource.pending, { pump: false });
  const resumed = player._debug().resource.committed.mediaMs;
  assert.ok(resumed > committed, 'a ready advancing frame is painted without another animation callback');
  assert.equal(ticks.length, previousTicks + 1);
  assert.equal(h.queuedFrames(), 1, 'resume through one normal animation callback');
  const resumedRuleTick = player.state().simulationTick;
  const resumedElapsed = player._debug().elapsedMs;
  h.pump(16);
  await h.until(() => !player._debug().resource.pending, { pump: false });
  assert.equal(player._debug().elapsedMs, resumedElapsed + 16);
  assert.equal(player.state().simulationTick, resumedRuleTick);
  for (let index = 0; index < 8; index++) {
    h.pump(100);
    await h.until(() => !player._debug().resource.pending);
  }
  assert.equal(player.playing(), true);
  assert.ok(frames.at(-1).view.me.pos[0] > frames[0].view.me.pos[0]);
  assert.ok(ticks.some(info => info.events.some(event => event.spell === 'fireball')));
});

test('streamed replay finishes prescanning before fetching metadata', async t => {
  const { h, keep } = fixture(t);
  let ready = false;
  const player = keep(h.replay({}, replayRecord({ maxTicks: 90 })));
  player.ready.then(() => { ready = true; });
  await h.until(() => ready);
  assert.equal(h.trackAppends, 90);
  assert.ok(h.requests.some(url => url.endsWith('.json')));
  assert.equal(h.fetchTrackAppends[0], 90);
});

test('destroying streamed replay during prescan leaves no started metadata requests', async t => {
  const { h, keep } = fixture(t);
  const player = keep(h.replay({}, replayRecord({ maxTicks: 90 })));
  assert.ok(h.trackAppends < 90);
  player.destroy();
  await player.ready;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(h.requests, []);
  assert.equal(h.queuedFrames(), 0);
  assert.equal(h.canvas.clears, 0);
});

test('reopening the painted replay keeps the visible backing and restores the media position', async t => {
  const { h, keep } = fixture(t);
  const record = duelRecord();
  const initial = keep(h.replay({}, record));
  await h.until(() => initial._debug().resource.ready);
  const hit = initial.marks().find(event => event.type === 'hit');
  assert.ok(hit);
  initial.seekEvent(hit.eventId);
  await h.until(() => !initial._debug().resource.pending);
  initial.setSpeed(0.5);
  await h.until(() => !initial._debug().resource.pending);
  initial.play();
  const snapshot = initial.playbackSnapshot();
  const old = [h.canvas.width, h.canvas.height, h.canvas.clears];
  initial.destroy({ preserveCanvas: true });
  assert.deepEqual([h.canvas.width, h.canvas.height, h.canvas.clears], old);
  assert.equal(h.pool.snapshot().leaseCount, 0);
  h.pool.trim();

  const frames = [], ticks = [];
  h.slow = () => true;
  const replacement = keep(h.replay({ artStyle: 'handpainted', initialPlayback: { snapshot },
    onFrame: frame => frames.push(frame), onTick: tick => ticks.push(tick) }, record));
  await h.until(() => h.deferred.length > 0);
  h.resize(2400);
  h.pump(1000);
  assert.deepEqual([h.canvas.width, h.canvas.height, h.canvas.clears], old);
  assert.equal(frames.length, 0);
  assert.equal(replacement._debug().resource.requested.mediaMs, snapshot.mediaMs);
  h.slow = () => false;
  h.flushImages();
  await h.until(() => frames.length === 1);
  assert.equal(frames[0].position.mediaMs, snapshot.mediaMs);
  assert.equal(frames[0].position.eventOrder, snapshot.eventOrder);
  assert.equal(frames[0].playing, true);
  assert.equal(replacement.speed(), 0.5);
  assert.equal(ticks[0].seeking, true);
  assert.equal(ticks[0].events.length, 0);
  assert.deepEqual([h.canvas.width, h.canvas.height], [3840, 2160]);
  replacement.destroy();
  assert.deepEqual([h.canvas.width, h.canvas.height], [0, 0]);
});

test('replacing a pending seek with a hot target keeps only the last generation', async t => {
  const { h, keep } = fixture(t);
  const frames = [], ticks = [], states = [];
  const player = keep(h.replay({ artStyle: 'handpainted', onFrame: frame => frames.push(frame),
    onTick: tick => ticks.push(tick), onResourceState: state => states.push(state) }, duelRecord()));
  await h.until(() => frames.length === 1);
  const hit = player.marks().find(event => event.type === 'hit');
  assert.ok(hit);
  h.slow = () => true;
  player.seekEvent(hit.eventId);
  await h.until(() => h.deferred.length > 0);
  assert.equal(h.selection().images.size, 0);
  assert.equal(player.mediaTime(), 0);
  assert.equal(player.playbackSnapshot().mediaMs, 0);
  assert.equal(player.playbackSnapshot().eventOrder, undefined);
  player.setSpeed(0.5);
  assert.equal(player.speed(), 0.5);
  assert.equal(player.playbackSnapshot().mediaMs, 0);
  assert.equal(frames.length, 1);
  const knownImages = h.bitmaps.length;
  player.seekTime(0);
  assert.equal(player._debug().resource.pending, false);
  assert.equal(states.at(-1).pending, false);
  assert.equal(frames.length, 2);
  assert.equal(ticks.at(-1).seeking, true);
  assert.equal(ticks.at(-1).events.length, 0);
  assert.equal(h.queuedFrames(), 0);
  h.slow = () => false;
  h.flushImages();
  await h.selection().waitForIdle();
  h.pump(1000);
  assert.equal(frames.length, 2);
  assert.equal(player.mediaTime(), 0);
  assert.ok(h.bitmaps.length > knownImages);
  assert.ok(h.bitmaps.slice(knownImages).every(image => image.closed === 1));
  assert.equal(h.pool.snapshot().leaseCount, 1);
});

test('replacing the first cold target waits to reuse its abandoned scene images', async t => {
  const { h, keep } = fixture(t);
  const frames = [];
  h.slow = () => true;
  const player = keep(h.replay({ onFrame: frame => frames.push(frame) }));
  await h.until(() => h.deferred.length > 0);
  const abandoned = h.deferred.length;
  player.seekTime(500);
  assert.deepEqual(h.errors, []);
  assert.equal(player._debug().resource.requested.sceneMs, 500);
  assert.equal(frames.length, 0);
  assert.equal(h.canvas.clears, 0);
  h.slow = () => false;
  h.flushImages();
  await h.until(() => frames.length === 1);
  assert.equal(frames[0].position.sceneMs, 500);
  assert.ok(h.bitmaps.slice(0, abandoned).every(image => image.closed === 1));
});

test('changing speed while the final frame waits still commits the outcome and end once', async t => {
  const { h, keep } = fixture(t);
  const assets = h.sandbox.WizardAssets;
  const gate = Promise.withResolvers();
  let heldEnd = false;
  let ends = 0;
  h.sandbox.WizardAssets = { ...assets, async prepare(...args) {
    const selection = await assets.prepare(...args);
    const acquire = selection.acquireReady;
    const prepare = selection.prepareFrame;
    selection.acquireReady = (frame, options) => frame.position.phase === 'ended' && !heldEnd ? null : acquire(frame, options);
    selection.prepareFrame = async (frame, options) => {
      if (frame.position.phase === 'ended' && !heldEnd) {
        heldEnd = true;
        await gate.promise;
      }
      return prepare(frame, options);
    };
    return selection;
  } };
  const player = keep(h.replay({ onEnd() { ends++; } }, replayRecord({ maxTicks: 12 })));
  await h.until(() => player._debug().resource.ready);
  player.seekMedia(player.endMediaMs() - 10);
  await h.until(() => !player._debug().resource.pending);
  player.play();
  h.pump();
  h.pump(20);
  assert.equal(heldEnd, true);
  assert.equal(ends, 0);
  player.setSpeed(2);
  gate.resolve();
  await h.until(() => player.status() === 'ended');
  assert.equal(player.mediaTime(), player.endMediaMs());
  assert.equal(ends, 1);
  h.pump(100);
  assert.equal(ends, 1);
});

test('streamed painted identity retains flash and petrification variants and releases their canvases', async t => {
  const { h, keep } = fixture(t);
  const payload = Engine.playMatch({ a: { onTurn: () => ({}) }, b: { onTurn: (me, opponent, game) => {
    const spell = { 0: 'petrify', 12: 'fireball' }[game.tick];
    return spell ? { cast: { spell, aim: opponent.pos } } : {};
  } } }, 11, { version: 2, leftSeat: 'b', spells: { a: SPELLS, b: SPELLS }, maxTicks: 50, timing: false, log: true });
  payload.appearances = { a: { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } };
  let frame;
  const player = keep(h.replay({ artStyle: 'handpainted', onFrame: value => { frame = value; } }, payload));
  await h.until(() => !!frame);
  assert.equal(frame.display.right, 'a');
  assert.equal(h.selection().actors.a.manifest.audit.group, 'handpainted-wizard-1');
  assert.ok(h.draws.some(draw => draw.target === h.canvas && draw.url === frame.actors.a.motion.url));
  const hit = player.marks().find(event => event.type === 'hit' && event.spell === 'petrify');
  assert.ok(hit);
  player.seekMedia(hit.mediaMs + 20);
  await h.until(() => !player._debug().resource.pending);
  const fireball = player.marks().find(event => event.type === 'hit' && event.spell === 'fireball');
  assert.ok(fireball);
  player.seekMedia(fireball.mediaMs + 20);
  await h.until(() => !player._debug().resource.pending);
  const cached = h.selection().frameVariants;
  for (const kind of ['gray', 'white']) {
    assert.ok([...cached.keys()].some(key => key.endsWith('/' + kind)), `Painted ${kind} variant was not pooled`);
  }
  assert.ok(player._debug().variants.bytes > 0);
  assert.ok(player._debug().variants.auxPeakBytes > 0);
  player.destroy();
  assert.equal(cached.size, 0);
  assert.ok(h.variants.every(canvas => canvas.width === 0 && canvas.height === 0));
});
