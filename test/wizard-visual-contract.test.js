'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function loadVisual() {
  const file = path.join(__dirname, '..', 'games', 'wizard', 'public', 'visual.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

test('exports the fixed horizontal arena and clamps/project coordinates', () => {
  const V = loadVisual();
  assert.deepEqual(V.ARENA, { left: 48, right: 592, back: 120, front: 276 });
  assert.deepEqual(V.clampLogical([-2, 99]), [0, 6]);
  assert.deepEqual(V.project([0, 0]), [48, 276]);
  assert.deepEqual(V.project([18, 6]), [592, 120]);
  for (const p of [[-100, 3], [100, 3], [3, -10], [3, 10], [NaN, 2]]) {
    const out = V.project(p);
    assert.ok(out.every(Number.isFinite));
    assert.ok(out[0] >= 48 && out[0] <= 592);
    assert.ok(out[1] >= 120 && out[1] <= 276);
  }
});

test('projection is monotonic across the logical arena', () => {
  const V = loadVisual();
  const xs = [0, 3, 9, 18].map((x) => V.project([x, 2])[0]);
  const ys = [0, 1, 3, 6].map((y) => V.project([2, y])[1]);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
  assert.deepEqual(ys, [...ys].sort((a, b) => b - a));
  assert.ok(xs.every((x, i) => i === 0 || x > xs[i - 1]));
  assert.ok(ys.every((y, i) => i === 0 || y < ys[i - 1]));
});

test('returns stable asset URLs for HD and legacy channels', () => {
  const V = loadVisual();
  assert.deepEqual(V.asset('wizard', 1), {
    hd: '/games/wizard/sprites/wizard-hd-01.png',
    legacy: '/games/wizard/sprites/wizard-01.png',
  });
  assert.deepEqual(V.asset('guardian', 'deer'), {
    hd: '/games/wizard/sprites/guardian-hd-deer.png',
    legacy: '/games/wizard/sprites/guardian-deer.png',
  });
  assert.deepEqual(V.asset('fireball', 'fireball'), {
    hd: '/games/wizard/sprites/spell-fireball-hd.png',
    legacy: '/games/wizard/sprites/spell-fireball.png',
  });
  for (const id of [0, 13, 'abc', NaN]) {
    assert.throws(() => V.asset('wizard', id), /invalid wizard asset id.*1\.\.12/i);
  }
  assert.throws(() => V.asset('unknown', 'x'), /unknown visual asset kind/i);
});

test('selects wizard and legacy frame dimensions with fixed anchors', () => {
  const V = loadVisual();
  for (const state of ['idle', 'casting', 'hit', 'defeated']) {
    const frame = V.frame('wizard', state, 0);
    assert.equal(frame.width, 64);
    assert.equal(frame.height, 96);
    assert.deepEqual(frame.anchor, [32, 92]);
    assert.ok(frame.index >= 0 && frame.index < 4);
  }
  assert.deepEqual(V.frame('wizard-legacy', 'idle', 0), {
    index: 0, width: 32, height: 48, anchor: [16, 46],
  });
});

test('returns eight fireball and six impact frames and rejects invalid stages', () => {
  const V = loadVisual();
  assert.deepEqual(V.fireballFrame('flight', 0), {
    atlas: '/games/wizard/sprites/spell-fireball-hd.png', index: 0, pivot: [32, 32],
  });
  assert.equal(V.fireballFrame('flight', 1).index, 7);
  assert.equal(V.fireballFrame('impact', 1).index, 5);
  assert.deepEqual(V.fireballFrame('impact', 0).pivot, [48, 64]);
  assert.throws(() => V.fireballFrame('bogus', 0.5), /stage/i);
});

test('formal fireball frames use the formal atlases and clamp atlas boundaries', () => {
  const V = loadVisual();
  assert.deepEqual(V.formalFireballFrame('flight', 0), {
    atlas: '/games/wizard/sprites/spell-fireball-formal.png', index: 0, pivot: [32, 32],
  });
  assert.equal(V.formalFireballFrame('flight', 0.999).index, 7);
  assert.equal(V.formalFireballFrame('flight', 1).index, 7);
  assert.deepEqual(V.formalFireballFrame('impact', 0), {
    atlas: '/games/wizard/sprites/impact-fireball-formal.png', index: 0, pivot: [48, 64],
  });
  assert.equal(V.formalFireballFrame('impact', 0.999).index, 5);
  assert.equal(V.formalFireballFrame('impact', 1).index, 5);
  assert.throws(() => V.formalFireballFrame('bogus', 0.5), /stage/i);
});

test('returns the fixed eight-layer render order', () => {
  const V = loadVisual();
  assert.deepEqual(V.layerOrder(), [
    'background', 'arena', 'ground-effects', 'shadows',
    'actors', 'impacts', 'foreground', 'hud',
  ]);
});

test('visual module is deterministic and has no runtime randomness or clock access', () => {
  const V = loadVisual();
  const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'games', 'wizard', 'public', 'visual.js'), 'utf8');
  assert.doesNotMatch(source, /Date\.now|Math\.random|new\s+Date\s*\(/);
  assert.deepEqual(V.frame('wizard', 'casting', 1234), V.frame('wizard', 'casting', 1234));
  assert.deepEqual(V.fireballFrame('flight', 0.25), V.fireballFrame('flight', 0.25));
});

test('角色帧明确区分高清与上传旧单帧通道', () => {
  const V = loadVisual();
  assert.deepEqual(V.frame('wizard', 'casting', 0, 'hd'), { index: 1, width: 64, height: 96, anchor: [32, 92] });
  assert.deepEqual(V.frame('wizard', 'casting', 0, 'legacy'), { index: 1, width: 32, height: 48, anchor: [16, 46] });
  assert.deepEqual(V.frame('wizard-upload', 'idle', 0, 'legacy'), { index: 0, width: 32, height: 48, anchor: [16, 46] });
});
