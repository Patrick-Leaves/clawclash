'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { encodePng, parsePng } = require('../games/wizard/pixel_validate');

function loadVisual() {
  const file = path.join(__dirname, '..', 'games', 'wizard', 'public', 'visual.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

test('冻结正式四层场景、12 套巫师和两套炎弹清单', () => {
  const V = loadVisual();
  const manifest = V.formalManifest();
  assert.equal(Object.isFrozen(manifest), true);
  assert.equal(Object.isFrozen(manifest.scene), true);
  assert.equal(Object.isFrozen(manifest.fireball), true);
  assert.equal(Object.isFrozen(manifest.wizard), true);
  assert.equal(Object.isFrozen(manifest.scene.back), true);
  assert.equal(Object.isFrozen(manifest.fireball.flight), true);
  assert.equal(Object.isFrozen(manifest.fireball.flight.pivot), true);
  assert.equal(Object.isFrozen(manifest.wizard[0]), true);
  assert.equal(Object.isFrozen(manifest.wizard[0].anchor), true);
  assert.deepEqual(Object.keys(manifest.scene), ['back', 'arena', 'environment', 'front']);
  for (const [key, item] of Object.entries(manifest.scene)) {
    assert.equal(item.url, `/games/wizard/sprites/hall-formal-${key}.png`);
    assert.deepEqual([item.width, item.height, item.frames], [640, 360, 1]);
    assert.equal(typeof item.fallback, 'string');
  }
  assert.equal(manifest.wizard.length, 12);
  for (const item of manifest.wizard) {
    assert.match(item.url, /wizard-formal-(0[1-9]|1[0-2])\.png\?v=pixel-repack-3$/);
    assert.deepEqual([item.width, item.height, item.frames, item.frameWidth, item.frameHeight], [768, 96, 8, 96, 96]);
    assert.deepEqual(item.anchor, [48, 92]);
    assert.match(item.fallback, /wizard-hd-(0[1-9]|1[0-2])\.png$/);
  }
  assert.deepEqual(manifest.fireball.flight, {
    url: '/games/wizard/sprites/spell-fireball-formal.png',
    width: 512, height: 64, frames: 8, frameWidth: 64, frameHeight: 64,
    pivot: [32, 32], fallback: '/games/wizard/sprites/spell-fireball-hd.png',
  });
  assert.deepEqual(manifest.fireball.impact, {
    url: '/games/wizard/sprites/impact-fireball-formal.png',
    width: 576, height: 96, frames: 6, frameWidth: 96, frameHeight: 96,
    pivot: [48, 64], fallback: '/games/wizard/sprites/impact-fireball-hd.png',
  });
});

test('场景战台外和环境交战区透明规则由离线检查器执行', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-formal-contract-'));
  const opaque = Buffer.alloc(640 * 360 * 4, 255);
  const arenaFile = path.join(dir, 'hall-formal-arena.png');
  const environmentFile = path.join(dir, 'hall-formal-environment.png');
  fs.writeFileSync(arenaFile, encodePng(640, 360, opaque));
  fs.writeFileSync(environmentFile, encodePng(640, 360, opaque));
  assert.match(A.checkAsset(arenaFile, 'scene-arena').errors.join('；'), /战台外必须透明/);
  assert.match(A.checkAsset(environmentFile, 'scene-environment').errors.join('；'), /交战安全区被遮挡/);
});

test('正式资源组键名和回退 URL 稳定', () => {
  const V = loadVisual();
  assert.deepEqual(V.sceneAssetGroup(), {
    back: '/games/wizard/sprites/hall-formal-back.png',
    arena: '/games/wizard/sprites/hall-formal-arena.png',
    environment: '/games/wizard/sprites/hall-formal-environment.png',
    front: '/games/wizard/sprites/hall-formal-front.png',
    fallback: {
      back: '/games/wizard/sprites/hall-horizontal-back.png',
      arena: '/games/wizard/sprites/hall-horizontal-back.png',
      environment: '/games/wizard/sprites/hall-horizontal-back.png',
      front: '/games/wizard/sprites/hall-horizontal-front.png',
    },
  });
});

test('正式巫师图集 URL 带缩放修复版本，避免同名 PNG 命中旧缓存', () => {
  const V = loadVisual();
  for (const id of [1, 2]) {
    assert.match(V.formalManifest().wizard[id - 1].url, /wizard-formal-0[12]\.png\?v=pixel-repack-3$/);
  }
});

test('正式巫师时间映射覆盖循环、施法、受击和倒地锁定', () => {
  const V = loadVisual();
  assert.deepEqual(V.formalWizardFrame('idle', 0), { index: 0, width: 96, height: 96, anchor: [48, 92], holdMs: 125 });
  assert.deepEqual(V.formalWizardFrame('idle', 124), { index: 0, width: 96, height: 96, anchor: [48, 92], holdMs: 125 });
  assert.equal(V.formalWizardFrame('idle', 125).index, 1);
  assert.equal(V.formalWizardFrame('idle', 249).index, 1);
  assert.equal(V.formalWizardFrame('idle', 250).index, 2);
  assert.deepEqual(V.formalWizardFrame('casting', 0).index, 4);
  assert.deepEqual(V.formalWizardFrame('casting', 124).index, 4);
  assert.deepEqual(V.formalWizardFrame('casting', 125).index, 5);
  assert.deepEqual(V.formalWizardFrame('casting', 250).index, 5);
  assert.deepEqual(V.formalWizardFrame('hit', 120), { index: 6, width: 96, height: 96, anchor: [48, 92], holdMs: 120 });
  assert.deepEqual(V.formalWizardFrame('defeated', 999999), { index: 7, width: 96, height: 96, anchor: [48, 92], holdMs: 0 });
  assert.deepEqual(V.formalWizardFrame('idle', 125, 'legacy'), { index: 1, width: 32, height: 48, anchor: [16, 46], holdMs: 125 });
});

test('正式炎弹帧返回图集 URL、帧号和 pivot', () => {
  const V = loadVisual();
  assert.deepEqual(V.formalFireballFrame('flight', 0), {
    atlas: '/games/wizard/sprites/spell-fireball-formal.png', index: 0, pivot: [32, 32],
  });
  assert.equal(V.formalFireballFrame('flight', 1).index, 7);
  assert.deepEqual(V.formalFireballFrame('impact', 0), {
    atlas: '/games/wizard/sprites/impact-fireball-formal.png', index: 0, pivot: [48, 64],
  });
  assert.equal(V.formalFireballFrame('impact', 1).index, 5);
  assert.throws(() => V.formalFireballFrame('bogus', 0.5), /stage/i);
});

test('离线检查器在无文件时仍返回可读的契约错误', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const result = A.checkAsset(path.join(__dirname, 'fixtures', 'missing-formal.png'), 'scene-back');
  assert.deepEqual(result.errors.length > 0, true);
  assert.match(result.errors[0], /不存在|读取|ENOENT/i);
  assert.equal(typeof result.alpha, 'object');
  assert.equal(typeof result.colors, 'number');
});

test('正式资产规范化入口固定输出场景和图集尺寸', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-formal-normalize-'));
  const source = path.join(dir, 'source.png');
  const rgba = Buffer.alloc(64 * 64 * 4, 0);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) {
    const i = (y * 64 + x) * 4; rgba[i] = 255; rgba[i + 1] = 96; rgba[i + 2] = 32; rgba[i + 3] = 255;
  }
  fs.writeFileSync(source, encodePng(64, 64, rgba));
  const scene = path.join(dir, 'hall-formal-arena.png');
  const atlas = path.join(dir, 'wizard-formal-01.png');
  A.normalizeSceneLayer(source, scene, 'scene-arena');
  A.normalizeAtlas(source, atlas, 'wizard');
  assert.deepEqual([A.checkAsset(scene, 'scene-arena').width, A.checkAsset(scene, 'scene-arena').height], [640, 360]);
  assert.deepEqual([A.checkAsset(atlas, 'wizard').width, A.checkAsset(atlas, 'wizard').height], [768, 96]);
});

test('高清巫师母图按八个主体分组，分离的手杖和披风碎片不会被丢弃', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const raw = path.join(__dirname, '..', 'output', 'imagegen', 'wizard-formal-v1', 'raw', 'wizard-formal-01.png');
  const info = A.readFormalPng(raw);
  const frames = A.segmentWizardSheet(info);
  assert.equal(frames.length, 8);
  const visible = (source) => {
    let count = 0;
    for (let i = 3; i < source.rgba.length; i += 4) if (source.rgba[i] > 8) count++;
    return count;
  };
  assert.equal(frames.reduce((sum, frame) => sum + visible(frame), 0), visible(info));
});

test('正式量化将 255 安全钳制，不会通道溢出为 0', () => {
  const A = require('../tools/wizard-art/formal-assets');
  assert.deepEqual(A.quantize(255, 96, 32, 255), [255, 96, 32, 255]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-formal-quantize-'));
  const source = path.join(dir, 'source.png');
  const output = path.join(dir, 'hall-formal-back.png');
  fs.writeFileSync(source, encodePng(1, 1, Buffer.from([255, 96, 32, 255])));
  A.normalizeSceneLayer(source, output, 'scene-back');
  const info = parsePng(fs.readFileSync(output));
  assert.deepEqual(Array.from(info.rgba.subarray(0, 4)), [255, 96, 32, 255]);
});

test('远景层拒绝透明或半透明像素', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-formal-back-alpha-'));
  const file = path.join(dir, 'hall-formal-back.png');
  const rgba = Buffer.alloc(640 * 360 * 4, 0);
  for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 255; rgba[i + 1] = 96; rgba[i + 2] = 32; rgba[i + 3] = 128; }
  fs.writeFileSync(file, encodePng(640, 360, rgba));
  assert.match(A.checkAsset(file, 'scene-back').errors.join('；'), /全幅不透明/);
});

test('正式 raw 母图使用显式受控像素上限读取，默认上传上限仍保持不变', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const raw = path.join(__dirname, '..', 'output', 'imagegen', 'wizard-formal-v1', 'raw', 'hall-formal-back.png');
  const buffer = fs.readFileSync(raw);
  assert.throws(() => parsePng(buffer), /尺寸过大/);
  const info = parsePng(buffer, { maxPixels: A.FORMAL_SOURCE_MAX_PIXELS });
  assert.deepEqual([info.width, info.height], [1672, 941]);
});

test('运行时正式 PNG 全部存在并通过透明、锚点和颜色上限检查', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const files = A.runtimeFiles();
  for (const file of files) assert.equal(fs.existsSync(file), true, `缺少正式资产：${path.basename(file)}`);
  const results = A.checkBatch(files);
  assert.equal(results.length, 8);
  for (const result of results) {
    assert.deepEqual(result.errors, [], `${path.basename(result.file)}: ${result.errors.join('；')}`);
    assert.ok(result.colors <= A.MAX_FORMAL_COLORS, `${path.basename(result.file)} 颜色数超限`);
  }
  const byKind = Object.fromEntries(results.map((result) => [A.kindOf(result.file), result]));
  assert.equal(byKind['scene-back'].alpha.transparent, 0);
  assert.ok(byKind['scene-arena'].alpha.transparent > 0);
  assert.ok(byKind['scene-environment'].alpha.transparent > 0);
  assert.ok(byKind['scene-front'].alpha.transparent > 0);
  assert.ok(byKind.wizard.alpha.transparent > 0);
  assert.ok(byKind.fireball.alpha.transparent > 0);
  assert.ok(byKind.impact.alpha.transparent > 0);
});

test('正式巫师每个 96×96 宫格只包含一套连续剪影，不夹带相邻帧碎片', () => {
  for (const name of ['wizard-formal-01.png', 'wizard-formal-02.png']) {
    const file = path.join(__dirname, '..', 'games', 'wizard', 'public', 'sprites', name);
    const info = parsePng(fs.readFileSync(file));
    assert.deepEqual([info.width, info.height], [768, 96], name);
    for (let frame = 0; frame < 8; frame++) {
      const runs = [];
      let start = null;
      for (let x = 0; x < 96; x++) {
        let occupied = false;
        for (let y = 0; y < 96; y++) {
          if (info.rgba[(y * info.width + frame * 96 + x) * 4 + 3] > 0) {
            occupied = true;
            break;
          }
        }
        if (occupied && start === null) start = x;
        if (!occupied && start !== null) {
          runs.push([start, x - 1]);
          start = null;
        }
      }
      if (start !== null) runs.push([start, 95]);
      assert.deepEqual(runs.length, 1, `${name} 第 ${frame} 帧夹带了相邻帧碎片：${JSON.stringify(runs)}`);
    }
  }
});

test('正式巫师施法和受击帧不会因横向动作被压缩成矮化角色', () => {
  const V = loadVisual();
  const manifest = V.formalManifest();
  for (const preset of [1, 2]) {
    const item = manifest.wizard[preset - 1];
    const file = path.join(__dirname, '..', 'games', 'wizard', 'public', 'sprites', `wizard-formal-${String(preset).padStart(2, '0')}.png`);
    const info = parsePng(fs.readFileSync(file));
    const visibleHeight = (frame) => {
      let minY = info.height;
      let maxY = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < item.frameWidth; x++) {
          const alpha = info.rgba[(y * info.width + frame * item.frameWidth + x) * 4 + 3];
          if (alpha > 8) {
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
          }
        }
      }
      return maxY < 0 ? 0 : maxY - minY + 1;
    };
    const idleHeights = [0, 1, 2, 3].map(visibleHeight);
    const normalHeight = idleHeights.reduce((sum, height) => sum + height, 0) / idleHeights.length;
    for (const frame of [4, 5, 6]) {
      assert.ok(
        visibleHeight(frame) >= normalHeight * 0.8,
        `预设 ${preset} 的第 ${frame} 帧角色高度只有 ${visibleHeight(frame)}px，正常帧平均 ${normalHeight}px`,
      );
    }
  }
});

test('离线检查器拒绝夹带相邻帧碎片的巫师宫格', () => {
  const A = require('../tools/wizard-art/formal-assets');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-formal-bleed-'));
  const file = path.join(dir, 'wizard-formal-01.png');
  const rgba = Buffer.alloc(512 * 96 * 4, 0);
  for (let frame = 0; frame < 8; frame++) {
    for (let y = 40; y <= 92; y++) for (let x = 8; x <= 40; x++) {
      const i = (y * 512 + frame * 64 + x) * 4;
      rgba.set([255, 96, 32, 255], i);
    }
    for (let y = 10; y <= 20; y++) for (let x = 54; x <= 56; x++) {
      const i = (y * 512 + frame * 64 + x) * 4;
      rgba.set([255, 96, 32, 255], i);
    }
  }
  fs.writeFileSync(file, encodePng(512, 96, rgba));
  assert.match(A.checkAsset(file, 'wizard').errors.join('；'), /相邻帧碎片/);
});
