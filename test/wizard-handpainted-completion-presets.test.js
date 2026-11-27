'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const oldMotion = require('../games/wizard/public/motion');
const visual = require('../games/wizard/public/visual');

function pose(id, color) {
  const width = 24;
  const height = 24;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 2; y < 22; y++) {
    for (let x = 5; x < 19; x++) {
      const offset = (y * width + x) * 4;
      rgba[offset] = color;
      rgba[offset + 1] = x * 10;
      rgba[offset + 3] = 255;
    }
  }
  return {
    pose: {
      width, height, rgba, root: [12, 21], sourcePose: 'fixture/' + id,
      sockets: { wandTip: [17, 6], hand: [15, 10], hitCenter: [11, 11],
        footNear: [9, 21], footFar: [15, 21], robeHem: [11, 17] },
    },
    settings: { scale: 2 },
  };
}

test('新手绘巫师沿用动作时间，移动施法显出本人的六步态，左右不存两份图片', () => {
  const { buildPreset, requiredPoses } = require('../tools/wizard-art/build-handpainted-presets');
  const source = { poses: new Map(requiredPoses.map((id, i) => [id, pose(id, i * 4)])) };
  const { manifest } = buildPreset(2, source, { sourceSize: [128, 96], rootAnchor: [64, 72],
    movingCast: { splitY: 54, featherPixels: 8 }, identity: { name: '赤焰术士' } });
  visual.validateMotionManifest(manifest);
  assert.deepEqual(Object.keys(manifest.clips), Object.keys(oldMotion.presets[1].clips));
  assert.equal(manifest.identity.preset, 2);
  const moving = manifest.clips['cast.move.hold.forward.right.flat'];
  assert.equal(new Set(moving.frames.map(({ id }) => manifest.frames[id].lowerBodyPose)).size, 6);
  const left = visual.sampleMotionFrame(manifest, 'cast.release.left.flat', 50);
  const right = visual.sampleMotionFrame(manifest, 'cast.release.right.flat', 50);
  assert.equal(left.url, right.url);
  assert.deepEqual(left.rect, right.rect);
  assert.equal(left.mirror, true);
  assert.equal(right.mirror, false);
  assert.deepEqual(left.sockets.wandTip, [-right.sockets.wandTip[0], right.sockets.wandTip[1]]);
  assert.equal(manifest.frames[right.id].sourcePose, 'fixture/release.flat');
});

test('人物构建拒绝把同一幅原画平移后登记成独立关键姿态', () => {
  const { buildPreset, requiredPoses } = require('../tools/wizard-art/build-handpainted-presets');
  const source = { poses: new Map(requiredPoses.map((id, i) => [id, pose(id, i * 4)])) };
  const original = source.poses.get('idle').pose;
  const shifted = source.poses.get('idle.breathe').pose;
  const stride = original.width * 4;
  for (let y = 0; y < original.height; y++) {
    const start = y * stride;
    original.rgba.copy(shifted.rgba, start + 4, start, start + stride - 4);
  }
  assert.throws(() => buildPreset(2, source, { sourceSize: [128, 96], rootAnchor: [64, 72],
    movingCast: { splitY: 54, featherPixels: 8 }, identity: { name: '赤焰术士' } }), /重复姿态/);
});

test('相邻画格的原画用标定轮廓隔离，挂点与保留像素不受隔离影响', () => {
  const { buildPreset, requiredPoses } = require('../tools/wizard-art/build-handpainted-presets');
  const source = { poses: new Map(requiredPoses.map((id, i) => [id, pose(id, i * 4)])) };
  const config = { sourceSize: [128, 96], rootAnchor: [64, 72],
    movingCast: { splitY: 54, featherPixels: 8 }, identity: { name: '赤焰术士' } };
  const calibration = buildPreset(2, source, config).calibrated.get('idle');
  const original = source.poses.get('idle').pose;
  for (let y = 7; y < 12; y++) original.rgba[(y * original.width + 22) * 4 + 3] = 255;
  original.outline = [[0, 0], [20, 0], [20, 24], [0, 24]];
  const corrected = buildPreset(2, source, config).calibrated.get('idle');
  assert.equal(corrected.discardedSourcePixels, 5);
  assert.deepEqual(corrected.rgba, calibration.rgba);
  assert.deepEqual(corrected.sockets, calibration.sockets);
});
