'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const index = require('../games/wizard/public/resource-index');
const Assets = require('../games/wizard/public/streamed-assets');

const publicRoot = path.resolve(__dirname, '../games/wizard/public');
const request = { resourceIndex: index, artStyle: 'pixel', quality: 'low',
  appearances: { a: { kind: 'preset', preset: 1, guardian: 'deer' }, b: { kind: 'preset', preset: 1 } },
  spells: { a: ['guardian'], b: [] } };

function readGroup(spec) {
  return JSON.parse(fs.readFileSync(path.join(publicRoot, spec.url.replace('/games/wizard/', '')), 'utf8'));
}

test('production catalog exposes only the hand-painted battlefield and hand-painted groups', () => {
  assert.equal(index.handpaintedOnly, true);
  assert.ok(Object.keys(index.groups).every(id => id.startsWith('handpainted-')));
  assert.equal(index.hallTiles.length, 4);
  assert.deepEqual(Object.keys(index.staticImages), index.hallTiles);
  for (const url of index.hallTiles) assert.equal(index.staticImages[url].format, 'webp');
  assert.ok(Object.values(index.staticImages).every(image => image.compressedBytes <= 2 * 1024 * 1024));
});

test('production prepares high-quality hand-painted art, with the beast supplying the summoning animation', async t => {
  const calls = [];
  const selection = await Assets.prepare(request, { loadJson: async spec => {
    calls.push(spec.url);
    return readGroup(spec);
  } });
  t.after(() => selection.destroy());
  assert.equal(selection.artStyle, 'handpainted');
  assert.equal(selection.runtimeQuality, 'high');
  assert.equal(selection.actors.a.manifest.artStyle, 'handpainted');
  assert.ok(selection.guardians.deer);
  assert.equal(selection.spells.guardian, undefined);
  assert.ok(calls.every(url => !url.includes('/pixel-')));
});

test('a failed painted manifest never loads a pixel replacement and the same request can retry', async t => {
  const calls = [];
  await assert.rejects(Assets.prepare(request, { loadJson: async spec => {
    calls.push(spec.url);
    throw Error('fixture unavailable');
  } }), /fixture unavailable/);
  assert.ok(calls.length > 0 && calls.every(url => !url.includes('/pixel-')));
  const selection = await Assets.prepare(request, { loadJson: async spec => readGroup(spec) });
  t.after(() => selection.destroy());
  assert.equal(selection.actors.a.manifest.artStyle, 'handpainted');
});
