'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Assets = require('../games/wizard/public/assets');
const Painted = require('../games/wizard/public/handpainted');
const Visual = require('../games/wizard/public/visual');
const Director = require('../games/wizard/public/director');
const { FIRST_BATCH } = require('../tools/wizard-art/handpainted-full-catalog');

function request() {
  return {
    artStyle: 'handpainted',
    appearances: { a: { kind: 'preset', preset: 1, guardian: 'deer' }, b: { kind: 'preset', preset: 2, guardian: 'wolf' } },
    spells: { a: FIRST_BATCH.slice(0, 7), b: FIRST_BATCH.slice(7) },
    handpaintedManifest: { spells: Painted.spells },
    spellEffects: { spells: Painted.spells },
    motionManifest: { presets: {}, guardians: {} },
  };
}

function images() {
  const created = [];
  const sizes = new Map(Object.values(Painted.spells).flatMap(manifest => manifest.pages.map(page => [page.url, page.size])));
  class ImageCtor {
    set src(url) {
      created.push(url);
      const size = sizes.get(url) || [1024, 1024];
      this.naturalWidth = size[0]; this.naturalHeight = size[1];
      queueMicrotask(() => this.onload?.());
    }
    decode() { return Promise.resolve(); }
  }
  return { ImageCtor, created, drawProbe() {} };
}

test('资产准备会加载首批全部技能并按技能身份报告', async () => {
  const fake = images();
  const selection = await Assets.prepare(request(), fake);
  assert.deepEqual(selection.handpainted.fallback, ['wizard:1']);
  for (const id of FIRST_BATCH) {
    assert.equal(selection.spells[id].manifest, Painted.spells[id]);
    assert.ok(selection.handpainted.loaded.includes(`spell:${id}`));
  }
  selection.release();
  assert.equal(selection.images.size, 0);
  assert.ok(fake.created.length >= FIRST_BATCH.length);
});

test('表现采样保留技能阶段、接触挂点与时间连续性', () => {
  const id = FIRST_BATCH[0];
  const manifest = Painted.spells[id];
  const frame = Visual.sampleMotionFrame(manifest, 'impact', 42);
  assert.equal(frame.artStyle, 'handpainted');
  assert.ok(frame.sockets.contact.every(value => Number.isFinite(value)));
  const playback = Director.createPlayback({ endTick: 4, live: false, events: [
    { eventId: 'release', stepTick: 0, type: 'release', spell: id, actorSeat: 'a', targetSeat: 'b', castId: 'c1' },
    { eventId: 'hit', stepTick: 1, type: 'hit', spell: id, actorSeat: 'a', targetSeat: 'b', castId: 'c1', damage: 1 },
  ] });
  playback.play();
  const before = playback.position().mediaMs;
  playback.advance(40);
  assert.ok(playback.position().mediaMs > before);
});
