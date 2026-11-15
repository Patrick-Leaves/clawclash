'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../games/wizard/pixel_validate');
const { FIRST_BATCH } = require('../tools/wizard-art/handpainted-full-catalog');
const Painted = require('../games/wizard/public/handpainted');
const Visual = require('../games/wizard/public/visual');

const root = path.join(__dirname, '..');
const stages = ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire'];

test('首批14个咒语均提供独立透明源图、标定和七阶段动作', () => {
  for (const id of FIRST_BATCH) {
    const dir = path.join(root, 'tools/wizard-art/handpainted-full/skills', id);
    const sourceDir = path.join(dir, 'source');
    assert.ok(fs.existsSync(path.join(dir, 'provenance.md')), `${id} 缺少 provenance.md`);
    const calibration = JSON.parse(fs.readFileSync(path.join(dir, 'calibration.json'), 'utf8'));
    assert.deepEqual(calibration.stages, stages);
    const files = stages.map(stage => path.join(sourceDir, `${stage}.png`));
    for (const file of files) {
      assert.ok(fs.existsSync(file), `${id} 缺少 ${path.basename(file)}`);
      const png = parsePng(fs.readFileSync(file), { maxPixels: 4 * 1024 * 1024 });
      assert.ok(png.rgba.some((value, index) => index % 4 === 3 && value > 0 && value < 255), `${id} 源图必须保留半透明边缘`);
    }
    const manifest = Painted.spells[id];
    assert.ok(manifest, `缺少 ${id} 手绘 manifest`);
    assert.equal(manifest.artStyle, 'handpainted');
    assert.equal(manifest.spell, id);
    Visual.validateMotionManifest(manifest);
    assert.ok(Array.isArray(manifest.contact) && manifest.contact.length === 2);
    assert.ok(Array.isArray(manifest.fitRect) && manifest.fitRect.length === 4);
    const stageKeys = new Set();
    for (const stage of stages) {
      const clip = manifest.clips[stage];
      assert.ok(clip, `${id}/${stage} 阶段缺失`);
      assert.ok(clip.frames.length >= 8 && clip.frames.length <= 12, `${id}/${stage} 帧数不在8–12`);
      const identity = clip.stageIdentity || clip.frames.map(frame => frame.id).join('|');
      assert.ok(!stageKeys.has(identity), `${id}/${stage} 与其他阶段重复`);
      stageKeys.add(identity);
      for (const ref of clip.frames) {
        const frame = manifest.frames[ref.id];
        for (const point of Object.values(frame.sockets || {})) {
          assert.ok(point.every((value, axis) => value >= 0 && value <= manifest.sourceSize[axis]), `${id}/${stage} 挂点越界`);
        }
      }
    }
  }
});

test('首批 manifest 使用独立版本并且不选择通用 procedural fallback', () => {
  const revisions = new Set();
  for (const id of FIRST_BATCH) {
    const manifest = Painted.spells[id];
    revisions.add(manifest.assetRevision);
    assert.match(manifest.assetRevision, /handpainted-full/);
    assert.equal(manifest.fallbackPainter, null);
  }
  assert.equal(revisions.size, FIRST_BATCH.length);
});
