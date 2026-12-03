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

function stubBattlePreparation(h) {
  const assets = h.sandbox.WizardAssets;
  h.sandbox.WizardAssets = {
    ...assets,
    async prepare(request, options) {
      const selection = await assets.prepare(request, { ...options, battleReady: false });
      selection.prepareBattle = selection.primeBattle = selection.primeWindow = async () => {};
      return selection;
    },
  };
}

for (const mode of ['live', 'replay']) {
  test(`prepared ${mode} waits for the sealed battle and drawable opening before reporting readiness`, async t => {
    const { h, keep } = fixture(t, { staged: true });
    const stored = Promise.withResolvers(), primed = Promise.withResolvers();
    const phases = [], calls = [];
    const assets = h.sandbox.WizardAssets;
    h.sandbox.WizardAssets = {
      ...assets,
      async prepare(request, options) {
        assert.equal(options.battleReady, true);
        const selection = await assets.prepare(request, { ...options, battleReady: false });
        selection.prepareBattle = async input => {
          assert.equal(input.mode, mode);
          assert.ok(mode !== 'replay' || input.track.endTick() > 0);
          input.onProgress({ phase: 'download', completed: 1, total: 2 });
          calls.push('store');
          await stored.promise;
        };
        selection.primeBattle = async (sample, input) => {
          assert.equal(input.mode, mode);
          assert.equal(sample.position.sceneMs, 0);
          calls.push('prime');
          await primed.promise;
        };
        return selection;
      },
    };
    const player = keep(h[mode]({
      battlePreparation: true,
      onPrepareProgress(progress) { phases.push(progress.phase); },
      onFrame() { calls.push('frame'); },
      onReady() { calls.push('ready'); },
    }));
    await h.until(() => calls.includes('store'));
    player.play();
    assert.equal(player.playing(), false);
    player.pause();
    if (mode === 'replay') player.setSpeed(2);
    assert.equal(player._debug().resource.requested, null);
    assert.equal(player.state().tick, 0);
    assert.deepEqual(calls, ['store']);
    stored.resolve();
    await h.until(() => calls.includes('prime'));
    assert.deepEqual(calls, ['store', 'prime']);
    primed.resolve();
    await h.until(() => calls.includes('ready'));
    assert.deepEqual(calls, ['store', 'prime', 'frame', 'ready']);
    assert.deepEqual(phases, ['plan', 'download', 'prime']);
    player.play();
    assert.equal(player.playing(), true);
  });
}

test('a local image ready before the next refresh carries the animation clock through', async t => {
  const { h, keep } = fixture(t, { staged: true });
  const assets = h.sandbox.WizardAssets;
  h.sandbox.WizardAssets = {
    ...assets,
    async prepare(request, options) {
      const selection = await assets.prepare(request, { ...options, battleReady: false });
      selection.prepareBattle = selection.primeBattle = async () => {};
      return selection;
    },
  };
  const metrics = [];
  const player = keep(h.replay({ battlePreparation: true, initialPlayback: { speed: 1 },
    onFrameMetrics: result => metrics.push(result) }));
  await h.until(() => player._debug().resource.ready);
  const selection = h.selection();
  selection.prefetch = () => Promise.resolve(false);
  const acquire = selection.acquireReady;
  const prepare = selection.prepareFrame;
  const blocked = Promise.withResolvers();
  selection.acquireReady = (frame, options) => frame.position.mediaMs === 20 ? null : acquire(frame, options);
  selection.prepareFrame = async (frame, options) => {
    if (frame.position.mediaMs === 20) await blocked.promise;
    return prepare(frame, options);
  };
  player.play();
  h.pump();
  h.pump(20);
  assert.equal(player._debug().resource.pending, true);
  const originalNow = h.sandbox.performance.now;
  h.sandbox.performance.now = () => originalNow() + 4;
  blocked.resolve();
  await h.until(() => player.mediaTime() === 20, { pump: false });
  assert.equal(metrics.at(-1).clockWaitMs, 0);
  assert.equal(metrics.at(-1).missedRefreshes, 0);
  assert.equal(metrics.at(-1).waitMs, 4);
  h.sandbox.performance.now = originalNow;
  h.pump(20);
  assert.equal(player._debug().resource.requested.mediaMs, 40);
});

test('prepared replay waits for the latest local window after a seek or speed change', async t => {
  const { h, keep } = fixture(t, { staged: true });
  const assets = h.sandbox.WizardAssets;
  h.sandbox.WizardAssets = {
    ...assets,
    async prepare(request, options) {
      const selection = await assets.prepare(request, { ...options, battleReady: false });
      selection.prepareBattle = selection.primeBattle = async () => {};
      return selection;
    },
  };
  const player = keep(h.replay({ battlePreparation: true, initialPlayback: { speed: 1 } }));
  await h.until(() => player._debug().resource.ready);
  const windows = [];
  h.selection().primeWindow = (samples, { signal }) => {
    const job = Promise.withResolvers();
    windows.push({ ...job, positions: samples.map(sample => sample().position.sceneMs), signal });
    return job.promise;
  };
  player.play();
  player.seekTime(200);
  await h.until(() => windows.length === 1);
  player.seekTime(450);
  await h.until(() => windows.length === 2);
  player.setSpeed(2);
  player.play();
  await h.until(() => windows.length === 3);
  assert.equal(windows[0].signal.aborted, true);
  assert.equal(windows[1].signal.aborted, true);
  assert.equal(windows[2].positions[0], 450);
  assert.equal(player.time(), 0);
  windows[0].resolve();
  windows[1].resolve();
  h.pump(20);
  assert.equal(player.time(), 0);
  windows[2].resolve();
  await h.until(() => player.time() === 450);
  assert.equal(player.speed(), 2);
  assert.equal(player.playing(), true);
});

test('paused speed changes leave the committed replay event cursor intact', async t => {
  const { h, keep } = fixture(t, { staged: true });
  const ticks = [];
  stubBattlePreparation(h);
  const player = keep(h.replay({ battlePreparation: true, onTick: info => ticks.push(info) }));
  await h.until(() => player._debug().resource.ready);
  const first = ticks.length;
  player.setSpeed(2);
  await h.until(() => ticks.length > first);
  assert.equal(ticks.at(-1).seeking, false);
  assert.equal(player.playing(), false);
});

test('a paused seek applies a deferred speed when the target draws', async t => {
  const { h, keep } = fixture(t, { staged: true });
  stubBattlePreparation(h);
  const player = keep(h.replay({ battlePreparation: true, initialPlayback: { speed: 1 } }));
  await h.until(() => player._debug().resource.ready);
  const selection = h.selection(), blocked = Promise.withResolvers();
  const acquire = selection.acquireReady, prepare = selection.prepareFrame;
  let blocking = true;
  selection.acquireReady = (frame, options) => blocking && frame.position.mediaMs === 100 ? null : acquire(frame, options);
  selection.prepareFrame = async (frame, options) => {
    if (blocking && frame.position.mediaMs === 100) await blocked.promise;
    return prepare(frame, options);
  };
  player.seekTime(100);
  await h.until(() => player._debug().resource.pending);
  player.setSpeed(2);
  blocking = false;
  blocked.resolve();
  await h.until(() => player.time() === 100);
  assert.equal(player.playing(), false);
  assert.equal(player.playbackSnapshot().speed, 2);
});

test('prepared replay downloads artwork for recorded actions and excludes unused loadout spells', async t => {
  const { h, keep } = fixture(t, { staged: true });
  const assets = h.sandbox.WizardAssets;
  const equipped = {a: ['fireball', 'shield', 'guardian'], b: ['frost', 'silence', 'blast']};
  const payload = Engine.playMatch({
    a: { onTurn: () => ({ cast: { spell: 'fireball', aim: [13, 3] } }) },
    b: { onTurn: () => ({}) },
  }, 42, { version: 3, spells: equipped, maxTicks: 20, log: true, timing: false });
  let selected;
  h.sandbox.WizardAssets = {
    ...assets,
    async prepare(request, options) {
      selected = JSON.parse(JSON.stringify(request.spells));
      const selection = await assets.prepare(request, { ...options, battleReady: false });
      selection.prepareBattle = selection.primeBattle = async () => {};
      return selection;
    },
  };
  const player = keep(h.replay({ battlePreparation: true }, payload));
  await h.until(() => player._debug().resource.ready);
  assert.deepEqual(selected, { a: ['fireball'], b: [] });
});

test('a change of speed lets the pending replay frame deliver its sound event once', async t => {
  const { h, keep } = fixture(t, { staged: true });
  stubBattlePreparation(h);
  const payload = Engine.playMatch({
    a: { onTurn: (_me, _opponent, game) => game.tick === 0 ? { cast: { spell: 'fireball', aim: [10, 1] } } : {} },
    b: { onTurn: () => ({}) },
  }, 11, { version: 2, spells: { a: SPELLS, b: SPELLS }, maxTicks: 12, timing: false, log: true });
  const sounds = [];
  const player = keep(h.replay({
    battlePreparation: true,
    initialPlayback: { speed: 1 },
    onPlaybackEvents(events) { sounds.push(...events.map(event => event.type)); },
  }, payload));
  await h.until(() => player._debug().resource.ready);
  const selection = h.selection(), blocked = Promise.withResolvers();
  const acquire = selection.acquireReady, prepare = selection.prepareFrame;
  let blocking = true;
  selection.acquireReady = (frame, options) => blocking && frame.position.mediaMs === 100 ? null : acquire(frame, options);
  selection.prepareFrame = async (frame, options) => {
    if (blocking && frame.position.mediaMs === 100) await blocked.promise;
    return prepare(frame, options);
  };
  player.play();
  h.pump();
  for (let frame = 1; frame <= 4; frame++) {
    h.pump(20);
    await h.until(() => player.mediaTime() === frame * 20, { pump: false });
  }
  h.pump(20);
  assert.equal(player._debug().resource.pending, true);
  player.setSpeed(2);
  blocking = false;
  blocked.resolve();
  await h.until(() => player.mediaTime() === 100);
  assert.deepEqual(sounds, ['chant']);
});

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
  assert.equal(first.filter(draw => h.sandbox.WizardVisual.HANDPAINTED_HALL.includes(draw.url)).length, 4);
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
