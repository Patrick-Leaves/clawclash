'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parsePng } = require('../games/wizard/pixel_validate');
const Visual = require('../games/wizard/public/visual');
const root = path.join(__dirname, '..');

function manifest() {
  const file = path.join(root, 'games/wizard/public/motion.js');
  assert.ok(fs.existsSync(file), '首套分层动作清单尚未生成');
  return require(file).presets[1];
}

test('首套动作通过运行时合同并保持统一原画布和根点', () => {
  const m = manifest();
  assert.equal(Visual.validateMotionManifest(m), m);
  assert.deepEqual(m.sourceSize, [128, 128]);
  assert.deepEqual(m.rootAnchor, [64, 120]);
  assert.equal(m.capabilities.fullMotion, true);
  for (const page of m.pages) {
    const file = path.join(root, 'games/wizard/public', page.url.split('/games/wizard/')[1].split('?')[0]);
    const png = parsePng(fs.readFileSync(file), { maxPixels: 1024 * 1024 });
    assert.deepEqual([png.width, png.height], page.size);
    assert.ok(png.width <= 1024 && png.height <= 1024);
    assert.match(page.sha256, /^[a-f0-9]{64}$/);
    assert.equal(crypto.createHash('sha256').update(png.rgba).digest('hex'), page.sha256);
    assert.equal(new URL(page.url, 'http://localhost').searchParams.get('v'), m.assetRevision);
  }
});

test('完整片段含左右身体、五档瞄准、四向移动及移动吟唱', () => {
  const m = manifest();
  const expected = [];
  for (const side of ['right', 'left']) {
    for (const name of ['idle', 'start', 'stop', 'hurt.light', 'hurt.heavy', 'interrupt', 'guard', 'defeated']) expected.push(`${name}.${side}`);
    for (const direction of ['forward', 'back', 'far', 'near']) {
      expected.push(`move.${direction}.${side}`);
      for (const aim of ['up', 'up-mid', 'flat', 'down-mid', 'down']) expected.push(`cast.move.${direction}.${side}.${aim}`);
    }
    for (const stage of ['prepare', 'hold', 'release', 'recover']) {
      for (const aim of ['up', 'up-mid', 'flat', 'down-mid', 'down']) expected.push(`cast.${stage}.${side}.${aim}`);
    }
  }
  assert.ok(Object.keys(m.clips).length >= expected.length);
  for (const name of expected) {
    const clip = m.clips[name];
    assert.ok(clip, name);
    assert.ok(clip.frames.length >= 4, name);
    for (const frame of clip.frames) assert.equal(frame.durationMs % 50, 0);
    assert.equal(clip.loop, /^(idle\.|move\.|cast\.hold\.|cast\.move\.)/.test(name), name);
    if (/^(move\.|cast\.move\.)/.test(name)) assert.ok(clip.cycleDistance > 0);
  }
});

test('步态有交替落脚、衣袍响应和独立持杖手臂', () => {
  const m = manifest();
  const clip = m.clips['move.forward.right'];
  const frames = clip.frames.map(ref => m.frames[ref.id]);
  const relativeFeet = frames.map(frame => frame.sockets.footNear[0] - frame.sockets.footFar[0]);
  assert.ok(Math.min(...relativeFeet) < -3);
  assert.ok(Math.max(...relativeFeet) > 3);
  assert.ok(new Set(frames.map(frame => frame.sockets.robeHem.join(','))).size >= 4);
  assert.ok(new Set(frames.map(frame => frame.sockets.hand.join(','))).size >= 4);
  assert.ok(new Set(clip.frames.map(frame => frame.id)).size >= 8);
  assert.notDeepEqual(m.clips['cast.move.forward.right.flat'].frames, clip.frames);
});

test('五档法杖真实指向、镜像挂点与释放标记一致', () => {
  const m = manifest();
  for (const side of ['right', 'left']) {
    const angles = [];
    for (const aim of ['up', 'up-mid', 'flat', 'down-mid', 'down']) {
      const clip = m.clips[`cast.release.${side}.${aim}`];
      const frame = m.frames[clip.frames[1].id];
      const [x, y] = frame.sockets.wandTip;
      const [hx, hy] = frame.sockets.hand;
      angles.push(Math.atan2(y - hy, side === 'right' ? x - hx : hx - x));
      assert.equal(clip.markers.release, 50);
      for (const socket of ['wandTip', 'hand', 'hitCenter', 'footNear', 'footFar']) assert.ok(frame.sockets[socket]);
    }
    assert.ok(angles[0] < -1);
    assert.ok(Math.abs(angles[2]) < 0.2);
    assert.ok(angles[4] > 1);
  }
  const right = m.frames[m.clips['idle.right'].frames[0].id];
  const left = m.frames[m.clips['idle.left'].frames[0].id];
  for (const key of Object.keys(right.sockets)) assert.deepEqual(left.sockets[key], [128 - right.sockets[key][0], right.sockets[key][1]]);
});

test('可编辑源显式保留各肢体分层、遮挡补画与确定性姿态生成', () => {
  const file = path.join(root, 'tools/wizard-art/motion-source.js');
  assert.ok(fs.existsSync(file), '可编辑分层源尚未建立');
  const Source = require(file);
  for (const name of ['headHat', 'torso', 'robe', 'upperArmNear', 'forearmNear', 'handNear', 'upperArmFar', 'forearmFar', 'handFar', 'wand', 'legNear', 'legFar', 'footNear', 'footFar']) {
    assert.ok(Source.layers[name], name);
  }
  assert.ok(Source.hiddenPatches.length >= 4);
  const a = Source.renderPose(Source.poseFor('move.forward', 3, 12));
  const b = Source.renderPose(Source.poseFor('move.forward', 3, 12));
  assert.deepEqual(a.rgba, b.rgba);
  assert.equal(a.rgba.length, 128 * 128 * 4);
  assert.ok(a.rgba.filter((value, i) => i % 4 === 3 && value > 0).length > 1400);
});

test('全部动作源帧保留透明隔离边，完整倒地轮廓不碰画布边界', () => {
  const Source = require('../tools/wizard-art/motion-source');
  const m = manifest();
  let checkedFrames = 0;
  for (const [name, clip] of Object.entries(m.clips)) {
    const parts = name.split('.');
    const side = parts.includes('left') ? 'left' : 'right';
    const action = name.replace(new RegExp(`\\.${side}(?:\\.[^.]+)?$`), '');
    const aim = Object.hasOwn(Source.aimAngles, parts.at(-1)) ? parts.at(-1) : 'flat';
    for (let index = 0; index < clip.frames.length; index++) {
      const pose = Source.poseFor(action, index, clip.frames.length, aim);
      const frame = Source.renderPose(pose, side);
      assert.deepEqual([frame.width, frame.height], m.sourceSize, name);
      for (let x = 0; x < frame.width; x++) {
        assert.equal(frame.rgba[x * 4 + 3], 0, `${name} 帧${index} 顶边 x=${x}`);
        assert.equal(frame.rgba[((frame.height - 1) * frame.width + x) * 4 + 3], 0,
          `${name} 帧${index} 底边 x=${x}，轮廓可能被裁断`);
      }
      for (let y = 0; y < frame.height; y++) {
        assert.equal(frame.rgba[y * frame.width * 4 + 3], 0, `${name} 帧${index} 左边 y=${y}`);
        assert.equal(frame.rgba[(y * frame.width + frame.width - 1) * 4 + 3], 0,
          `${name} 帧${index} 右边 y=${y}`);
      }
      checkedFrames++;
    }
  }
  assert.equal(checkedFrames, Object.values(m.clips).reduce((sum, clip) => sum + clip.frames.length, 0));
});

test('源像素越界时明确拒绝生成，禁止静默丢弃轮廓', () => {
  const Source = require('../tools/wizard-art/motion-source');
  const pose = Source.poseFor('idle', 0, 6);
  pose.x = -200;
  assert.throws(() => Source.renderPose(pose), /Motion source pixel outside canvas/);
});

test('倒地全部源帧与图集像素一致，运行时采样保留同一尺寸和根点', () => {
  const Source = require('../tools/wizard-art/motion-source');
  const m = manifest();
  const decodedPages = new Map();
  for (const side of ['right', 'left']) {
    const name = `defeated.${side}`;
    const clip = m.clips[name];
    for (let index = 0; index < clip.frames.length; index++) {
      const metadata = m.frames[clip.frames[index].id];
      if (!decodedPages.has(metadata.page)) {
        const page = m.pages.find(page => page.id === metadata.page);
        const filename = path.join(root, 'games/wizard/public', page.url.split('/games/wizard/')[1].split('?')[0]);
        decodedPages.set(metadata.page, parsePng(fs.readFileSync(filename), { maxPixels: 1024 * 1024 }));
      }
      const page = decodedPages.get(metadata.page);
      const source = Source.renderPose(Source.poseFor('defeated', index, clip.frames.length), side);
      const [x, y, width, height] = metadata.rect;
      const [tx, ty] = metadata.trim;
      const restored = Buffer.alloc(source.rgba.length);
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        const fromX = metadata.mirror ? x + width - 1 - column : x + column;
        const start = ((y + row) * page.width + fromX) * 4;
        page.rgba.copy(restored, ((ty + row) * source.width + tx + column) * 4, start, start + 4);
      }
      assert.deepEqual(restored, source.rgba, `${name} 帧${index}`);
      const sampled = Visual.sampleMotionFrame(m, name, index * 50);
      assert.deepEqual(sampled.rootAnchor, [64, 120]);
      assert.deepEqual(sampled.draw, [sampled.mirror ? 64 - tx - width : tx - 64, ty - 120, width, height]);
    }
  }
});
