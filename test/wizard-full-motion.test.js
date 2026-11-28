'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createHash } = require('node:crypto');
const codec = require('../games/wizard/public/resource-codec');
const { decodeRgba } = require('../tools/wizard-art/frame-dictionary');
const base = require('../games/wizard/public/resource-index');
const { resources: presets } = require('../games/wizard/public/handpainted-completion-presets-index');
const { resources: guardians } = require('../games/wizard/public/handpainted-completion-guardians-index');
const root = path.resolve(__dirname, '../games/wizard/public');

function checkPreview(id, index, file, clip) {
  const spec = index.groups[id];
  assert.ok(spec, id);
  const groupPath = path.join(root, spec.url.replace('/games/wizard/', ''));
  const manifest = codec.decode(JSON.parse(fs.readFileSync(groupPath)));
  const frame = manifest.frames[manifest.clips[clip].frames[0].id];
  assert.equal(manifest.artStyle, 'handpainted');
  const bytes = fs.readFileSync(path.join(root, 'sprites', file));
  const { width, height, rgba } = decodeRgba(bytes);
  assert.deepEqual([width, height], frame.rect.slice(2), id);
  assert.ok(width >= 64 && height >= 64, id);
  assert.ok(rgba.some((value, offset) => offset % 4 === 3 && value === 0), id);
  assert.ok(rgba.some((value, offset) => offset % 4 === 3 && value >= 220), id);
  return { manifest, hash: createHash('sha256').update(bytes).digest('hex') };
}

test('all twelve hand-painted identities publish distinct full-sized previews and real action clips', () => {
  const hashes = new Set();
  for (let id = 1; id <= 12; id++) {
    const preview = 'wizard-handpainted-' + String(id).padStart(2, '0') + '.png';
    const { manifest, hash } = checkPreview('handpainted-wizard-' + id, id === 1 ? base : presets, preview, 'idle.right');
    for (const clip of ['idle.right', 'move.forward.right', 'cast.release.right.flat', 'hurt.light.right', 'defeated.right']) {
      assert.ok(manifest.clips[clip]?.frames.length > 0, id + ' ' + clip);
    }
    hashes.add(hash);
  }
  assert.equal(hashes.size, 12);
});

test('six hand-painted guardian previews retain their identities and complete action clips', () => {
  const hashes = new Set();
  for (const id of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
    const { manifest, hash } = checkPreview('handpainted-guardian-' + id, guardians, 'guardian-handpainted-' + id + '.png', 'guard');
    for (const clip of ['form', 'guard', 'intercept', 'charge', 'hit', 'exhaust', 'end']) {
      assert.ok(manifest.clips[clip]?.frames.length > 0, id + ' ' + clip);
    }
    hashes.add(hash);
  }
  assert.equal(hashes.size, 6);
});
