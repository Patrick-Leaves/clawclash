'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parsePng } = require('../games/wizard/pixel_validate');
const Visual = require('../games/wizard/public/visual');
const Motion = require('../games/wizard/public/motion');
const Source = require('../tools/wizard-art/motion-source');
const root = path.join(__dirname, '..');
const decoded = new Map();

function restored(manifest, ref) {
  const metadata = manifest.frames[ref.id];
  const page = manifest.pages.find(item => item.id === metadata.page);
  const filename = path.join(root, 'games/wizard/public/sprites', page.url.split('/').pop().split('?')[0]);
  if (!decoded.has(filename)) decoded.set(filename, parsePng(fs.readFileSync(filename)));
  const png = decoded.get(filename);
  const rgba = Buffer.alloc(manifest.sourceSize[0] * manifest.sourceSize[1] * 4);
  const [x, y, width, height] = metadata.rect;
  const [tx, ty] = metadata.trim;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const fromX = metadata.mirror ? x + width - 1 - column : x + column;
      const from = ((y + row) * png.width + fromX) * 4;
      png.rgba.copy(rgba, ((ty + row) * manifest.sourceSize[0] + tx + column) * 4, from, from + 4);
    }
  }
  return rgba;
}

test('十二套动作使用各自身份纹理、完整附件与真实分层源', () => {
  assert.equal(Object.keys(Motion.presets).length, 12);
  const hashes = new Set();
  for (let preset = 1; preset <= 12; preset++) {
    const source = Source.forPreset(preset);
    const manifest = Motion.presets[preset];
    Visual.validateMotionManifest(manifest);
    assert.equal(source.identity.preset, preset);
    assert.match(source.identity.textureFile, new RegExp(preset <= 2 ? `wizard-formal-0${preset}` : `wizard-${String(preset).padStart(2, '0')}`));
    assert.ok(Object.keys(source.layers).length >= 12);
    assert.ok(source.hiddenPatches.length >= 4);
    assert.ok(source.identity.attachments.length > 0);
    const frame = source.renderPose(source.poseFor('idle', 0, 6));
    hashes.add(crypto.createHash('sha256').update(frame.rgba).digest('hex'));
    assert.deepEqual(restored(manifest, manifest.clips['idle.right'].frames[0]), frame.rgba);
  }
  assert.equal(hashes.size, 12);
});

test('全套人物含独立控制与移动施法四阶段且实际像素随动作改变', () => {
  for (let preset = 1; preset <= 12; preset++) {
    const manifest = Motion.presets[preset];
    assert.ok(manifest, `缺少身份${preset}`);
    for (const state of ['stun', 'petrify', 'hang', 'dance', 'disarm']) {
      for (const side of ['left', 'right']) assert.ok(manifest.clips[`${state}.${side}`]);
    }
    for (const stage of ['prepare', 'hold', 'release', 'recover']) {
      const clip = manifest.clips[`cast.move.${stage}.forward.right.flat`];
      assert.ok(clip);
      assert.ok(clip.cycleDistance > 0);
      const images = clip.frames.map(ref => crypto.createHash('sha256').update(restored(manifest, ref)).digest('hex'));
      assert.ok(new Set(images).size >= 3, `身份${preset} ${stage}没有连续动作`);
      const source = Source.forPreset(preset);
      for (const index of [0, 2, clip.frames.length - 1]) {
        const frame = source.renderPose(source.poseFor(`cast.move.${stage}.forward`, index, clip.frames.length, 'flat'));
        assert.deepEqual(restored(manifest, clip.frames[index]), frame.rgba, `身份${preset} ${stage}源与图集不一致`);
      }
    }
  }
});

test('六兽每种五阶段均有实际物种像素动画并通过运行合同', () => {
  assert.ok(Motion.guardians);
  const source = require('../tools/wizard-art/guardian-motion-source');
  const silhouettes = new Set();
  for (const id of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
    const manifest = Motion.guardians[id];
    Visual.validateMotionManifest(manifest);
    for (const state of ['form', 'guard', 'intercept', 'charge', 'end']) {
      const clip = manifest.clips[state];
      assert.ok(clip.frames.length >= 6);
      const hashes = clip.frames.map(ref => crypto.createHash('sha256').update(restored(manifest, ref)).digest('hex'));
      assert.ok(new Set(hashes).size >= 4, `${id} ${state}没有真实连续帧`);
      const frame = source.renderFrame(id, state, 2, clip.frames.length);
      assert.deepEqual(restored(manifest, clip.frames[2]), frame.rgba);
    }
    silhouettes.add(crypto.createHash('sha256').update(restored(manifest, manifest.clips.guard.frames[0])).digest('hex'));
  }
  assert.equal(silhouettes.size, 6);
});

test('裁边可逐像素还原已验收首套，完整清单控制在1MiB以内', () => {
  const manifest = Motion.presets[1];
  assert.ok(manifest.pages.length <= 6);
  assert.ok(Object.values(manifest.frames).some(frame => frame.trim[2] < 128));
  for (const name of ['move.forward.right', 'cast.release.left.down', 'defeated.right']) {
    const clip = manifest.clips[name];
    const side = name.includes('.left') ? 'left' : 'right';
    const action = name.replace(new RegExp(`\\.${side}(?:\\.[^.]+)?$`), '');
    const aim = name.split('.').at(-1);
    for (let index = 0; index < clip.frames.length; index++) {
      const original = Source.renderPose(Source.poseFor(action, index, clip.frames.length, aim), side);
      assert.deepEqual(restored(manifest, clip.frames[index]), original.rgba, `${name} ${index}`);
    }
  }
  assert.ok(fs.statSync(path.join(root, 'games/wizard/public/motion.js')).size < 1024 * 1024);
});

test('首套原有584帧逐像素等于返修版本的既有图集', () => {
  const manifest = Motion.presets[1];
  const names = [];
  for (const side of ['right', 'left']) {
    for (const name of ['idle', 'start', 'stop', 'hurt.light', 'hurt.heavy', 'interrupt', 'guard', 'defeated']) names.push(`${name}.${side}`);
    for (const direction of ['forward', 'back', 'far', 'near']) {
      names.push(`move.${direction}.${side}`);
      for (const aim of ['up', 'up-mid', 'flat', 'down-mid', 'down']) names.push(`cast.move.${direction}.${side}.${aim}`);
    }
    for (const stage of ['prepare', 'hold', 'release', 'recover']) {
      for (const aim of ['up', 'up-mid', 'flat', 'down-mid', 'down']) names.push(`cast.${stage}.${side}.${aim}`);
    }
  }
  let originalIndex = 0;
  const pages = new Map();
  for (const name of names) for (const ref of manifest.clips[name].frames) {
    const pageIndex = Math.floor(originalIndex / 64);
    const cell = originalIndex % 64;
    if (!pages.has(pageIndex)) pages.set(pageIndex, parsePng(fs.readFileSync(path.join(root, `games/wizard/public/sprites/wizard-01-motion-v1-p${pageIndex}.png`))));
    const page = pages.get(pageIndex);
    const expected = Buffer.alloc(128 * 128 * 4);
    const x = cell % 8 * 128, y = Math.floor(cell / 8) * 128;
    for (let row = 0; row < 128; row++) page.rgba.copy(expected, row * 128 * 4, ((y + row) * page.width + x) * 4, ((y + row) * page.width + x + 128) * 4);
    assert.ok(restored(manifest, ref).equals(expected), `${name} 第${originalIndex}帧改变了已验收像素`);
    originalIndex++;
  }
  assert.equal(originalIndex, 584);
});

test('每个身份的实际图集页哈希与透明隔离边通过检查', () => {
  for (const manifest of [...Object.values(Motion.presets), ...Object.values(Motion.guardians)]) {
    Visual.validateMotionManifest(manifest);
    const pages = new Map();
    for (const item of manifest.pages) {
      const png = parsePng(fs.readFileSync(path.join(root, 'games/wizard/public/sprites', item.url.split('/').pop().split('?')[0])));
      assert.deepEqual([png.width, png.height], item.size);
      assert.equal(crypto.createHash('sha256').update(png.rgba).digest('hex'), item.sha256);
      pages.set(item.id, png);
    }
    const checked = new Set();
    for (const frame of Object.values(manifest.frames)) {
      const key = `${frame.page}/${frame.rect.join(',')}`;
      if (checked.has(key)) continue;
      checked.add(key);
      const png = pages.get(frame.page), [x, y, width, height] = frame.rect;
      assert.ok(x >= 2 && y >= 2 && x + width + 2 <= png.width && y + height + 2 <= png.height);
      for (let xx = x - 2; xx < x + width + 2; xx++) for (const yy of [y - 2, y - 1, y + height, y + height + 1]) assert.equal(png.rgba[(yy * png.width + xx) * 4 + 3], 0);
      for (let yy = y; yy < y + height; yy++) for (const xx of [x - 2, x - 1, x + width, x + width + 1]) assert.equal(png.rgba[(yy * png.width + xx) * 4 + 3], 0);
    }
  }
});
