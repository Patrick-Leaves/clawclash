'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Engine = require('../games/wizard/engine/engine');
const Book = require('../games/wizard/engine/spellbook').book(2);
const { playerHarness } = require('./helpers/wizard-animation-player');
const { captureReplay } = require('./helpers/wizard-full-scenarios');

function beamReplay(spell, actorSeat, leftSeat) {
  const loadout = [1, 2, 3].flatMap(level => [spell, ...Object.keys(Book)]
    .filter((id, index, ids) => Book[id].level === level && ids.indexOf(id) === index).slice(0, 2));
  const bots = Object.fromEntries(['a', 'b'].map(seat => [seat, { onTurn(me, opponent, game) {
    return { move: game.tick < 6 ? [1, 0] : null,
      ...(seat === actorSeat && game.tick === 30 ? { cast: { spell, aim: opponent.pos } } : {}) };
  } }]));
  return Engine.playMatch(bots, 5, { version: 2, leftSeat, maxTicks: 70,
    spells: { a: loadout, b: loadout }, log: true, timing: false });
}

for (const spell of ['stun', 'petrify', 'silence', 'hang', 'disarm']) {
  test(`real replay ${spell}: handpainted beam stays within its trimmed frame for both actors and screen directions`, async () => {
    for (const actorSeat of ['a', 'b']) for (const leftSeat of ['a', 'b']) {
      const h = playerHarness();
      vm.runInContext(fs.readFileSync(path.join(__dirname, '../games/wizard/public/handpainted.js'), 'utf8'), h.sandbox);
      const draws = [];
      const stack = [];
      let transform = {};
      h.ctx.save = () => { stack.push({ ...transform }); };
      h.ctx.restore = () => { transform = stack.pop() || {}; };
      h.ctx.translate = (...origin) => { transform.origin = origin; };
      h.ctx.rotate = angle => { transform.angle = angle; };
      h.ctx.drawImage = (...args) => draws.push({ args, smooth: h.ctx.imageSmoothingEnabled, ...transform });
      const replay = beamReplay(spell, actorSeat, leftSeat);
      const release = captureReplay(replay).events.find(event => event.type === 'release' && event.spell === spell);
      assert.ok(release, `${spell}/${actorSeat}/${leftSeat} has a real engine release`);
      let latest, frameDraws;
      const player = h.sandbox.WizardRender.createReplay(h.canvas, replay,
        { artStyle: 'handpainted', onFrame(frame) { latest = frame; frameDraws = draws.splice(0); } });
      await player.ready;
      draws.length = 0;
      player.seek(release.stepTick + 1);
      const beam = latest.fx.find(effect => effect.type === 'beam' && effect.spell === spell);
      assert.ok(beam, `${spell}/${actorSeat}/${leftSeat} reaches the actual beam renderer`);
      const motion = beam.motion;
      const angle = Math.atan2(beam.toScreen[1] - beam.fromScreen[1], beam.toScreen[0] - beam.fromScreen[0]);
      const actual = frameDraws.filter(draw => draw.args[0].url === motion.url &&
        draw.origin?.[0] === beam.fromScreen[0] && draw.origin?.[1] === beam.fromScreen[1] && draw.angle === angle).slice(-1);
      assert.ok(actual.length, `${spell} draws its selected atlas`);
      for (const { args, smooth } of actual) {
        const [sx, sy, sw, sh] = args.slice(1, 5);
        const [rx, ry, rw, rh] = motion.rect;
        assert.ok(sx >= rx && sy >= ry && sx + sw <= rx + rw && sy + sh <= ry + rh,
          `${spell}/${actorSeat}/${leftSeat} source ${[sx, sy, sw, sh]} escapes frame ${motion.rect}`);
        assert.deepEqual(args.slice(1, 5), Array.from(motion.rect));
        assert.equal(smooth, true);
        const [fitX, , fitWidth] = motion.fitRect || [0, 0, ...motion.sourceSize];
        const length = Math.hypot(beam.toScreen[0] - beam.fromScreen[0], beam.toScreen[1] - beam.fromScreen[1]);
        assert.ok(Math.abs(args[5] - (motion.trim[0] - fitX) * length / fitWidth) < 1e-9);
        assert.equal(args[6], (motion.trim[1] - motion.rootAnchor[1]) / motion.pixelsPerUnit);
        assert.ok(Math.abs(args[7] - motion.trim[2] * length / fitWidth) < 1e-9);
        assert.equal(args[8], motion.trim[3] / motion.pixelsPerUnit);
      }
      player.destroy();
    }
  });
}

test('synthetic legacy beam keeps its original central strip and endpoint mapping', async () => {
  const h = playerHarness();
  const url = '/fixture/legacy-beam.png';
  const manifest = {
    schemaVersion: 1, assetRevision: 'legacy-beam-fixture', sourceSize: [64, 64], rootAnchor: [32, 32], pixelsPerUnit: 1,
    pages: [{ id: 'beam', url, size: [72, 70] }],
    frames: { flight: { page: 'beam', rect: [4, 3, 64, 64], trim: [0, 0, 64, 64], sockets: {} } },
    clips: { flight: { loop: false, frames: [{ id: 'flight', durationMs: 180 }] } },
  };
  const assets = h.sandbox.WizardAssets;
  h.sandbox.WizardAssets = { ...assets, async prepare(...args) {
    const selection = await assets.prepare(...args);
    selection.spells.stun = { manifest };
    selection.images.set(url, { image: { url, width: 72, height: 70 } });
    return selection;
  } };
  const replay = beamReplay('stun', 'a', 'a');
  const release = captureReplay(replay).events.find(event => event.type === 'release');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, replay, { onFrame(frame) { latest = frame; } });
  await player.ready;
  h.draws.length = 0;
  player.seek(release.stepTick + 1);
  const beam = latest.fx.find(effect => effect.type === 'beam');
  assert.equal(beam.motion.url, url);
  const draw = h.draws.find(args => args[0].url === url && args[3] === 48 && args[4] === 24);
  assert.ok(draw);
  assert.deepEqual(draw.slice(1, 7), [beam.motion.rect[0] + 8, beam.motion.rect[1] + 20, 48, 24, 0, -9]);
  assert.equal(draw[7], Math.max(1, Math.hypot(beam.toScreen[0] - beam.fromScreen[0], beam.toScreen[1] - beam.fromScreen[1])));
  assert.equal(draw[8], 18);
  player.destroy();
});
