'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { playerHarness, replayRecord, duelRecord } = require('./helpers/wizard-animation-player');
const { makeSpellScenario, makeVisualReplay } = require('./helpers/wizard-full-scenarios');

for (const hz of [30, 60, 120]) test(`real live player consumes ten seconds at ${hz}Hz`, async () => {
  const h = playerHarness();
  let latest;
  const player = h.live({ onFrame: frame => { latest = frame; } });
  await player.ready;
  player.play();
  await h.run(10000, hz);
  assert.equal(player.state().simulationTick, 100);
  assert.ok(latest.position.sceneMs >= 9900 - 1e-6 && latest.position.sceneMs <= 10000);
  player.destroy();
});

test('prepared resources are reused by drawing with default historical seat identity', async () => {
  const h = playerHarness();
  const record = replayRecord({ leftSeat: 'b' });
  const player = h.sandbox.WizardRender.createReplay(h.canvas, record);
  await player.ready;
  const loaded = h.requests.length;
  h.draws.length = 0;
  h.pump(0);
  assert.equal(h.requests.length, loaded, 'drawing must use only prepared images');
  assert.equal(new Set(h.requests).size, h.requests.length, 'first draw must reuse the preparation image objects');
  assert.equal(h.selections[0].actors.b.kind, 'motion');
  assert.ok(h.draws.some(draw => draw[0]?.url?.includes('wizard-02-motion-v2')));
  const roles = h.draws.filter(draw => draw[0]?.url?.includes('/wizard-'));
  assert.ok(roles[0][0].url.includes('wizard-02-motion-v2'), 'physical left must retain seat b preset 02');
  player.destroy();
});

test('hidden and stalled live players pause with synchronized intent and clear input', async () => {
  for (const reason of ['hidden', 'stall']) {
    const h = playerHarness();
    let latest;
    const player = h.live({ onFrame: frame => { latest = frame; } });
    await player.ready;
    player.play(); player.setDir([1, 0]); player.cast('fireball'); h.pump(0);
    if (reason === 'hidden') h.hidden(true);
    else h.pump(300);
    h.pump(0);
    assert.equal(player.playing(), false);
    assert.equal(latest.pauseReason, reason);
    assert.equal(latest.playing, false);
    h.hidden(false); player.play(); await h.run(300);
    assert.equal(latest.view.me.pos[0], 3, 'held movement must be cleared');
    assert.equal(latest.view.me.casting, null, 'pending cast must be cleared');
    player.destroy();
  }
});

test('replay can finish, seek, and emit outcome and tail completion again', async () => {
  const h = playerHarness();
  let outcomes = 0, ends = 0;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord(), {
    onOutcome() { outcomes++; }, onEnd() { ends++; },
  });
  await player.ready;
  player.setSpeed(1); player.play(); await h.run(3000);
  assert.equal(ends, 1); assert.equal(outcomes, 1);
  player.seek(0); player.play(); await h.run(3000);
  assert.equal(ends, 2); assert.equal(outcomes, 2);
  player.destroy();
});

test('battle audio follows displayed events once and stays silent when replay seeks or steps', async () => {
  const h = playerHarness();
  const heard = [];
  let stops = 0;
  let displayed;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, duelRecord(), {
    onFrame(frame) { displayed = frame; },
    onPlaybackEvents(events) {
      for (const event of events) {
        assert.ok(displayed.view.game.events.includes(event));
        heard.push(event);
      }
    },
    onPlaybackStop() { stops++; },
  });
  await player.ready;
  player.setSpeed(2);
  player.play();
  await h.run(2200);
  assert.ok(heard.some(event => event.type === 'release'));
  assert.equal(new Set(heard.map(event => event.eventId)).size, heard.length);
  const firstRelease = heard.find(event => event.type === 'release').eventId;

  const beforePause = heard.length;
  player.pause();
  assert.equal(stops, 1);
  player.seekEvent(player.marks().find(event => event.kind === 'hit').eventId);
  player.stepFrame();
  await h.run(400);
  assert.equal(heard.length, beforePause);
  assert.equal(stops, 3);

  player.seek(0);
  player.play();
  await h.run(2200);
  assert.ok(heard.slice(beforePause).some(event => event.eventId === firstRelease));
  h.hidden(true);
  assert.equal(stops, 5);
  player.destroy();
  assert.equal(stops, 6);
});

test('live battle audio emits a cast once and stops immediately when playback stalls', async () => {
  const h = playerHarness();
  const heard = [];
  let stopped = false;
  const player = h.live({
    onPlaybackEvents(events) { heard.push(...events); },
    onPlaybackStop() { stopped = true; },
  });
  await player.ready;
  player.play();
  player.cast('fireball');
  await h.run(1000);
  assert.equal(heard.filter(event => event.type === 'release' && event.spell === 'fireball').length, 1);
  assert.equal(stopped, false);
  h.pump(300);
  assert.equal(stopped, true);
  player.destroy();
});

test('destroy cancels slow resource loading without a stale callback or cancellation error', async () => {
  const h = playerHarness({ slow: true });
  let frames = 0, errors = 0;
  const player = h.live({ onFrame() { frames++; }, onError() { errors++; } });
  player.play(); await h.run(500);
  assert.equal(player.state().tick, 0);
  player.destroy();
  await player.ready; await h.flushImages();
  assert.equal(errors, 0);
  assert.equal(frames, 0);
  assert.equal(player.status(), 'destroyed');
});

test('replay stall exposes pause state through real player callbacks', async () => {
  const h = playerHarness();
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord(), { onFrame: frame => { latest = frame; } });
  await player.ready; player.play(); h.pump(0); h.pump(300);
  assert.equal(player.playing(), false);
  assert.equal(latest.pauseReason, 'stall');
  player.destroy();
});

test('slow image preparation preserves the initial frame until the ready barrier opens', async () => {
  const h = playerHarness({ slow: true });
  let latest;
  const player = h.live({ onFrame: frame => { latest = frame; } });
  player.play(); await h.run(3000);
  assert.equal(player.status(), 'loading');
  assert.equal(player.state().simulationTick, 0);
  assert.equal(latest, undefined);
  await h.flushImages(); await player.ready;
  assert.equal(latest.tick, 0);
  await h.run(1000);
  assert.equal(player.state().simulationTick, 10);
  player.destroy();
});

test('locked fallback groups keep original identities and image instances across repeated frames', async () => {
  const h = playerHarness({ fail: url => /hall-formal|wizard-0[12]-motion|wizard-formal-02/.test(url) });
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord({ leftSeat: 'b' }));
  await player.ready;
  const assets = h.selections[0];
  assert.equal(assets.assetMode.scene, 'horizontal');
  assert.equal(assets.actors.a.preset, 1); assert.equal(assets.actors.b.preset, 2);
  assert.equal(assets.actors.b.mode, 'hd');
  assert.ok(h.draws.some(draw => draw[0] === assets.images.get(assets.actors.b.url)));
  const requests = h.requests.length;
  player.play(); await h.run(500);
  assert.equal(h.requests.length, requests);
  assert.equal(assets.assetMode.scene, 'horizontal');
  assert.equal(assets.actors.b.mode, 'hd');
  player.destroy();
});

test('real player frames query event windows while full event cloning stays outside the frame loop', async () => {
  const h = playerHarness();
  const player = h.live(); await player.ready;
  const clones = h.eventReads.all;
  player.play(); await h.run(10000, 120);
  assert.equal(h.eventReads.all, clones);
  assert.ok(h.eventReads.window > 1000);
  player.destroy();
});

test('drawing uses sampled screen sockets and projected velocity even after passing the aim point', async () => {
  const h = playerHarness();
  let latest;
  const player = h.live({ onFrame: frame => { latest = frame; } }); await player.ready;
  const frame = latest;
  frame.view.game.projectiles = [{ spell: 'fireball', pos: [16, 3], aim: [15, 3], vel: [8, 4], radius: .25, screen: [321, 177], progress: .3 }];
  h.transforms.length = 0; h.paths.length = 0;
  h.sandbox.WizardRender.drawScene(h.ctx, { view: frame.view, fx: [
    { type: 'beam', from: [3, 3], to: [15, 3], fromScreen: [111, 122], toScreen: [333, 144], life: 450, time: 0 },
    { type: 'fireball-impact', at: [15, 3], contactScreen: [555, 155], life: 360, time: 0 },
  ], flash: {}, time: 0, assetSelection: h.selections[0], assetMode: { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' } });
  const translation = h.transforms.findIndex(item => item[0] === 'translate' && item[1] === 321 && item[2] === 177);
  assert.ok(translation >= 0);
  const angle = h.transforms[translation + 1][1];
  const V = h.sandbox.WizardVisual;
  const velocity = V.projectVector([8, 4]);
  assert.equal(angle, Math.atan2(velocity[1], velocity[0]));
  assert.ok(h.paths.some(item => item[0] === 'moveTo' && item[1] === 111 && item[2] === 122));
  assert.ok(h.paths.some(item => item[0] === 'lineTo' && item[1] === 333 && item[2] === 144));
  assert.ok(h.draws.some(draw => draw[0]?.url?.includes('impact-fireball-formal') && draw[5] === 507 && draw[6] === 91));
  player.destroy();
});

test('compatibility defeated sprites reconstruct the same angle at the same tail position after seek', async () => {
  const h = playerHarness();
  const record = duelRecord();
  record.appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 4 } };
  assert.equal(record.reason, 'ko');
  const player = h.sandbox.WizardRender.createReplay(h.canvas, record); await player.ready; player.setSpeed(1);
  player.seekMedia(player.endMediaMs() - 1100);
  player.seekMedia(player.endMediaMs() - 600);
  h.transforms.length = 0; h.pump(0);
  const first = h.transforms.filter(item => item[0] === 'rotate').map(item => item[1]);
  assert.ok(first.length > 0);
  player.seek(0); player.seekMedia(player.endMediaMs() - 600);
  h.transforms.length = 0; h.pump(0);
  const again = h.transforms.filter(item => item[0] === 'rotate').map(item => item[1]);
  assert.deepEqual(again, first);
  player.destroy();
});

test('motion grayscale and flash variants stay within a bounded single-frame pixel cache', async () => {
  const h = playerHarness();
  let latest;
  const player = h.live({ onFrame: frame => { latest = frame; } }); await player.ready;
  const selection = h.selections[0];
  const manifest = selection.motionManifest.a;
  assert.ok(manifest);
  const frames = Object.values(manifest.frames);
  const visited = new Set();
  for (const motion of frames) {
    visited.add(`${manifest.pages.find(page => page.id === motion.page).url}/${motion.rect.join(',')}/gray`);
    latest.view.me.status.petrify = 1;
    latest.view.me.motion = { ...motion, url: manifest.pages.find(page => page.id === motion.page).url,
      draw: [-64, -92, motion.rect[2], motion.rect[3]] };
    h.sandbox.WizardRender.drawScene(h.ctx, { view: latest.view, fx: [], flash: { left: 120 }, time: 0,
      assetSelection: selection, assetMode: { scene: 'formal', wizard: { left: 'formal', right: 'formal' }, fireball: 'formal' } });
  }
  assert.ok(h.pixelReads.length > 0);
  assert.ok(h.pixelReads.every(([width, height]) => width <= 128 && height <= 128));
  assert.ok(selection.variantMemoryBytes <= selection.variantBudgetBytes);
  assert.ok(selection.frameVariants.size < visited.size, '遍历真实裁边帧后必须发生缓存淘汰');
  assert.ok([...visited].some(key => !selection.frameVariants.has(key)), '旧帧变体应被淘汰');
  const retainedBytes = [...selection.frameVariants.values()].reduce((bytes, canvas) => bytes + canvas.width * canvas.height * 4, 0);
  assert.equal(selection.variantMemoryBytes, retainedBytes);
  player.destroy();
  assert.equal(selection.variantMemoryBytes, 0);
  assert.equal(selection.frameVariants.size, 0);
});

test('real replay pause freezes a complete frame and event seeks retain complete markers', async () => {
  const h = playerHarness();
  let latest;
  const seen = [];
  const player = h.sandbox.WizardRender.createReplay(h.canvas, duelRecord(), {
    onFrame(frame) { latest = frame; }, onTick(info) { seen.push(...info.events.map(event => event.eventId)); },
  });
  await player.ready;
  player.setNames({ left: '甲', right: '乙' });
  player.setSpeed(1); player.play(); await h.run(1500);
  player.pause();
  const frozen = JSON.stringify(latest);
  await h.run(1000);
  assert.equal(JSON.stringify(latest), frozen);
  assert.equal(new Set(seen).size, seen.length);
  const mark = player.marks().find(event => event.kind === 'hit');
  assert.ok(mark?.eventId);
  assert.equal(mark.tick, mark.stepTick + 1);
  assert.ok(player.marks().every(event => ['chant', 'hit', 'clash', 'ko'].includes(event.kind)));
  player.seekEvent(mark.eventId);
  assert.equal(player.playing(), false);
  assert.equal(latest.tick, mark.tick);
  assert.ok(latest.fx.length > 0);
  assert.ok(latest.captions.length > 0);
  assert.ok(Object.values(latest.names).every(name => ['甲', '乙'].includes(name)));
  player.stepFrame(); assert.equal(latest.tick, mark.tick + 1);
  player.destroy();
});

test('historical swapped seats expose display names and preserve hidden pause until explicit resume', async () => {
  const h = playerHarness();
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord({ leftSeat: 'b' }), { onFrame: frame => { latest = frame; } });
  await player.ready; player.setNames({ left: '甲', right: '乙' }); h.pump(0);
  assert.equal(latest.names.left, '乙'); assert.equal(latest.names.right, '甲');
  player.play(); await h.run(200); h.hidden(true);
  assert.equal(latest.pauseReason, 'hidden'); assert.equal(player.playing(), false);
  const position = latest.position.mediaMs;
  h.hidden(false); await h.run(1000);
  assert.equal(latest.position.mediaMs, position);
  player.play(); await h.run(100);
  assert.equal(latest.pauseReason, null); assert.ok(latest.position.mediaMs > position);
  player.destroy();
});

test('destroyed slow replay cannot publish frames or errors into a newly opened replay', async () => {
  const h = playerHarness({ slow: true });
  let oldFrames = 0, oldErrors = 0, current;
  const old = h.sandbox.WizardRender.createReplay(h.canvas, duelRecord(), {
    onFrame() { oldFrames++; }, onError() { oldErrors++; },
  });
  old.play(); old.destroy(); await old.ready;
  const next = h.sandbox.WizardRender.createReplay(h.canvas, replayRecord({ leftSeat: 'b' }), {
    onFrame(frame) { current = frame; },
  });
  await h.flushImages(); await next.ready;
  assert.equal(current.tick, 0); assert.equal(current.display.left, 'b');
  assert.equal(oldFrames, 0); assert.equal(oldErrors, 0);
  assert.equal(old.status(), 'destroyed'); assert.equal(next.status(), 'ready');
  next.destroy();
});

test('repeated real player teardown releases owned images and frame variants', async () => {
  const h = playerHarness();
  for (let round = 0; round < 8; round++) {
    const player = h.live(); await player.ready;
    player.play(); await h.run(200);
    const selection = h.selections[round];
    assert.ok(selection.images.size > 0);
    player.destroy();
    assert.equal(selection.images.size, 0);
    assert.equal(selection.frameVariants.size, 0);
  }
  assert.equal(h.errors.length, 0);
});

for (const fallback of [false, true]) test(`historical guardian keeps its owning appearance across swapped seats, fallback=${fallback}`, async () => {
  const h = playerHarness({ fail: url => fallback && /guardian-.*-motion-v2/.test(url) });
  let latest;
  const scenario = makeSpellScenario('guardian', { leftSeat: 'b' });
  const record = makeVisualReplay(scenario.replay, { guardianA: 'owl', guardianB: 'hare' });
  const player = h.sandbox.WizardRender.createReplay(h.canvas, record, { onFrame(frame) { latest = frame; } });
  await player.ready;
  h.draws.length = 0;
  const charge = scenario.checkpoints.find(point => point.stage === 'charge');
  player.seek(charge.completedSteps);
  const guardian = latest.view.game.guardians.find(item => item.ownerSeat === 'a');
  assert.equal(guardian.guardianId, 'owl');
  assert.equal(guardian.state, 'charge');
  const expected = fallback ? /guardian-owl\.png$/ : /guardian-owl-motion-v2-p0\.png/;
  assert.ok(h.draws.some(draw => expected.test(draw[0]?.url || '')));
  assert.ok(!h.draws.some(draw => /guardian-hare/.test(draw[0]?.url || '')));
  player.destroy();
});
