'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { parsePng } = require('../games/wizard/pixel_validate');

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

test('高清垂直切片图集尺寸、帧数与透明脚底契约成立', () => {
  const root = path.join(__dirname, '..', 'games', 'wizard', 'public', 'sprites');
  const expected = [
    ['wizard-hd-01.png', 256, 96, 4, 64, 96, 92],
    ['wizard-hd-02.png', 256, 96, 4, 64, 96, 92],
    ['spell-fireball-hd.png', 512, 64, 8, 64, 64, 32],
    ['impact-fireball-hd.png', 576, 96, 6, 96, 96, 64],
  ];
  for (const [name, width, height, frames, frameWidth, frameHeight, anchorY] of expected) {
    const info = parsePng(fs.readFileSync(path.join(root, name)));
    assert.equal(info.width, width, name);
    assert.equal(info.height, height, name);
    assert.equal(width / frameWidth, frames, name + ' 帧数');
    assert.ok(info.rgba.some((v, i) => i % 4 === 3 && v === 0), name + ' 应有透明背景');
    for (let frame = 0; frame < frames; frame++) {
      if (name.includes('spell-fireball') || name.includes('impact-fireball')) {
        const pivotY = anchorY;
        let hasPivot = false;
        for (let x = 0; x < frameWidth; x++) if (info.rgba[(pivotY * width + frame * frameWidth + x) * 4 + 3] > 0) hasPivot = true;
        assert.ok(hasPivot, `${name} 第 ${frame} 帧应经过 pivot y=${pivotY}`);
        continue;
      }
      const x0 = frame * frameWidth;
      let bottom = -1;
      for (let y = frameHeight - 1; y >= 0 && bottom < 0; y--) {
        for (let x = 0; x < frameWidth; x++) {
          if (info.rgba[(y * width + x0 + x) * 4 + 3] > 0) { bottom = y; break; }
        }
      }
      assert.equal(bottom, anchorY, `${name} 第 ${frame} 帧脚底`);
    }
  }
});

test('角色帧明确区分高清与上传旧单帧通道', () => {
  const V = loadVisual();
  assert.deepEqual(V.frame('wizard', 'casting', 0, 'hd'), { index: 1, width: 64, height: 96, anchor: [32, 92] });
  assert.deepEqual(V.frame('wizard', 'casting', 0, 'legacy'), { index: 1, width: 32, height: 48, anchor: [16, 46] });
  assert.deepEqual(V.frame('wizard-upload', 'idle', 0, 'legacy'), { index: 0, width: 32, height: 48, anchor: [16, 46] });
});
