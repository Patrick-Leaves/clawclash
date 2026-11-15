'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { parsePng, encodePng } = require('../games/wizard/pixel_validate');
const root = path.join(__dirname, '..');
const builderFile = path.join(root, 'tools/wizard-art/build-handpainted-motion.js');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function builder() {
  assert.ok(fs.existsSync(builderFile), '缺少手绘动态图集构建器');
  return require(builderFile);
}

function fixturePose() {
  // Synthetic pixels exercise the packer only. Production art always comes from source PNGs.
  const rgba = Buffer.alloc(12 * 14 * 4);
  for (let y = 2; y < 12; y++) for (let x = 3; x < 9; x++) {
    const offset = (y * 12 + x) * 4;
    rgba[offset] = 70 + x * 4; rgba[offset + 1] = 120; rgba[offset + 2] = 210;
    rgba[offset + 3] = x === 3 ? 90 : 245;
  }
  return { width: 12, height: 14, rgba, root: [6, 12], bodyTop: [6, 2],
    sockets: { wandTip: [10, 4], hand: [8, 8] }, sourcePose: 'test.idle' };
}

test('手绘源密度按根点与身体高度换算，根点和挂点均保留物理像素', () => {
  const output = builder().normalizePose(fixturePose(), { sourceSize: [48, 40], rootAnchor: [24, 36], visibleHeight: 20 });
  assert.deepEqual([output.width, output.height], [48, 40]);
  assert.deepEqual(output.rootAnchor, [24, 36]);
  assert.deepEqual(output.sockets.wandTip, [32, 20]);
  assert.deepEqual(output.sockets.hand, [28, 28]);
  assert.equal(output.sourcePose, 'test.idle');
  assert.equal(output.clippedPixels, 0);
});

test('规范化清除三阶以内透明残留并保留可见半透明笔触', () => {
  const source = fixturePose();
  source.rgba[0] = 255; source.rgba[3] = 2;
  const output = builder().normalizePose(source, { sourceSize: [48, 40], rootAnchor: [24, 36], visibleHeight: 20 });
  assert.ok(output.clearedPixels > 0);
  assert.ok(output.clearedAlphaSum > 0);
  assert.equal(output.rgba.some((value, index) => index % 4 === 3 && value > 0 && value <= 3), false);
  assert.ok(output.rgba.some((value, index) => index % 4 === 3 && value > 3 && value < 255));
  assert.equal(source.rgba[3], 2);
});

test('手绘打包裁边去重且保护两像素透明边，左右复用同一图片', () => {
  const Build = builder();
  const normalized = Build.normalizePose(fixturePose(), { sourceSize: [48, 40], rootAnchor: [24, 36], visibleHeight: 20 });
  const result = Build.packFrames('test-painted', [48, 40], [24, 36], {
    a: normalized, b: normalized, left: Build.mirrorFrame(normalized),
  }, { idle: { loop: true, frames: [{ id: 'a', durationMs: 100 }, { id: 'b', durationMs: 100 }] } });
  assert.equal(result.stats.uniqueFrames, 1);
  assert.equal(result.manifest.pixelsPerUnit, 2);
  assert.equal(result.manifest.sampling, 'smooth');
  assert.equal(result.manifest.artStyle, 'handpainted');
  assert.equal(result.manifest.frames.left.mirror, true);
  assert.deepEqual(result.manifest.frames.a.rect, result.manifest.frames.left.rect);
  assert.deepEqual(result.manifest.frames.left.sockets.wandTip, [16, 20]);
  const page = result.pages[0];
  const [x, y, width, height] = result.manifest.frames.a.rect;
  for (let yy = y - 2; yy < y + height + 2; yy++) for (let xx = x - 2; xx < x + width + 2; xx++) {
    if (xx >= x && xx < x + width && yy >= y && yy < y + height) continue;
    assert.equal(page.rgba[(yy * page.width + xx) * 4 + 3], 0);
  }
  assert.ok(page.rgba.some((value, index) => index % 4 === 3 && value > 0 && value < 255));
});

test('打包优先填充已有页的空行空间以控制真实解码预算', () => {
  const Build = builder();
  const frame = (width, height) => {
    const rgba = Buffer.alloc(920 * 620 * 4);
    const row = Buffer.alloc(width * 4, 200);
    for (let y = 0; y < height; y++) row.copy(rgba, y * 920 * 4);
    return { width: 920, height: 620, rgba, sockets: {}, sourcePose: `fixture/${width}x${height}` };
  };
  const result = Build.packFrames('test-efficient', [920, 620], [460, 610], {
    a: frame(900, 600), b: frame(600, 500), c: frame(400, 300),
  }, { idle: { loop: true, frames: [{ id: 'a', durationMs: 100 }] } });
  assert.equal(result.manifest.frames.b.page, result.manifest.frames.c.page);
  assert.equal(result.manifest.frames.b.rect[1], result.manifest.frames.c.rect[1]);
});

test('人物语义映射使用独立迈步、施法五档和受击倒地关键姿态', () => {
  const Build = builder();
  const mapped = name => Build.wizardPoseSequence(name);
  assert.deepEqual(mapped('move.forward.right'), ['walk.0', 'walk.1', 'walk.2', 'walk.3', 'walk.4', 'walk.5']);
  assert.deepEqual(mapped('idle.right'), ['idle', 'idle.breathe']);
  assert.deepEqual(mapped('defeated.right'), ['hurt.heavy', 'defeat.kneel', 'defeat.fall', 'defeat.down']);
  assert.deepEqual(mapped('hurt.light.right'), ['hurt.light', 'hurt.recover']);
  assert.ok(mapped('cast.prepare.right.up').includes('prepare.highUp'));
  assert.ok(mapped('cast.release.left.down').includes('release.highDown'));
  assert.ok(mapped('cast.move.release.forward.right.flat').includes('release.flat'));
  assert.ok(mapped('dance.right').includes('control.dance'));
  assert.ok(mapped('hang.right').includes('control.hang'));
});

test('非整除网格可用逐格矩形读取并拒绝带实色底的源图', t => {
  const Build = builder();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-painted-source-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = fixturePose();
  fs.writeFileSync(path.join(directory, 'odd.png'), encodePng(source.width, source.height, source.rgba));
  const layout = { sheets: { odd: { file: 'odd.png', columns: 5, rows: 3,
    poses: [{ id: 'test', rect: [1, 1, 10, 12], root: [5, 11], bodyTop: [5, 1] }] } } };
  const loaded = Build.loadSources(layout, directory);
  assert.deepEqual([loaded.poses.get('test').pose.width, loaded.poses.get('test').pose.height], [10, 12]);
  const opaque = Buffer.from(source.rgba);
  for (let index = 3; index < opaque.length; index += 4) opaque[index] = 255;
  fs.writeFileSync(path.join(directory, 'odd.png'), encodePng(source.width, source.height, opaque));
  assert.throws(() => Build.loadSources(layout, directory), /透明/);
});

test('施法释放关键姿态与既有发射标记在同一帧开始', () => {
  const Build = builder(), Old = require('../games/wizard/public/motion');
  const ids = new Set(Object.keys(Old.presets[1].clips).flatMap(name => Build.wizardPoseSequence(name)));
  const poses = new Map([...ids].map(id => [id, { pose: { ...fixturePose(), sourcePose: `fixture/${id}` },
    settings: { sourceSize: [512, 320], rootAnchor: [256, 280], visibleHeight: 176 } }]));
  const result = Build.buildWizard({ poses });
  for (const name of ['cast.release.right.flat', 'cast.move.release.forward.left.up']) {
    const clip = result.manifest.clips[name];
    let elapsed = 0;
    const release = clip.frames.find(ref => {
      if (elapsed >= clip.markers.release) return true;
      elapsed += ref.durationMs; return false;
    });
    assert.match(result.manifest.frames[release.id].sourcePose, /\/release\./);
  }
});

test('移动施法叠加独立步态下身并按前后方向与行走周期取样', () => {
  const Painted = require('../games/wizard/public/handpainted');
  const Visual = require('../games/wizard/public/visual');
  const wizard = Painted.presets[1];
  const still = wizard.frames[wizard.clips['cast.hold.right.flat'].frames[0].id];
  const movement = wizard.clips['cast.move.hold.forward.right.flat'];
  const lowerPoses = movement.frames.map(ref => wizard.frames[ref.id].lowerBodyPose);
  assert.equal(new Set(lowerPoses).size, 6);
  assert.ok(lowerPoses.every(value => /locomotion\/walk\.[0-5]$/.test(value)));
  assert.ok(movement.frames.every(ref => wizard.frames[ref.id].sourcePose === still.sourcePose));
  assert.ok(movement.frames.some(ref => wizard.frames[ref.id].rect.join(',') !== still.rect.join(',')));
  for (const [direction, expected] of [['forward', 'walk.1'], ['back', 'walk.2']]) {
    const name = `cast.move.hold.${direction}.right.flat`, clip = wizard.clips[name];
    const duration = clip.frames.reduce((sum, frame) => sum + frame.durationMs, 0);
    const frame = Visual.sampleMotionFrame(wizard, name, clip.cycleDistance / 6 / clip.cycleDistance * duration + 0.01);
    assert.match(wizard.frames[frame.id].lowerBodyPose, new RegExp(`${expected}$`));
  }
});

test('移动施法的实际像素保留上身并替换袍摆双腿，挂点分别跟随来源', () => {
  const Build = builder(), Old = require('../games/wizard/public/motion');
  const ids = new Set(Object.keys(Old.presets[1].clips).flatMap(name => Build.wizardPoseSequence(name)));
  const poses = new Map([...ids].map(id => {
    const pose = fixturePose();
    for (let offset = 0; offset < pose.rgba.length; offset += 4) {
      pose.rgba[offset] = id.startsWith('walk.') ? 220 : 40;
      pose.rgba[offset + 1] = id.startsWith('walk.') ? 60 : 170;
    }
    pose.sockets.footNear = [5, 12]; pose.sockets.footFar = [7, 12]; pose.sockets.robeHem = [6, 10];
    return [id, { pose: { ...pose, sourcePose: `fixture/${id}` },
      settings: { sourceSize: [512, 320], rootAnchor: [256, 280], visibleHeight: 176 } }];
  }));
  const mask = { splitY: 232, featherPixels: 10 };
  const result = Build.buildWizard({ poses, animationLayers: { movingCast: mask } });
  const frame = name => result.renderedFrames[result.manifest.clips[name].frames[0].id];
  const moving = frame('cast.move.hold.forward.right.flat');
  const upper = frame('cast.hold.right.flat');
  const lower = frame('move.forward.right');
  const pixel = (image, x, y) => [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
  assert.deepEqual(pixel(moving, 256, 180), pixel(upper, 256, 180));
  assert.deepEqual(pixel(moving, 256, 260), pixel(lower, 256, 260));
  assert.notDeepEqual(pixel(moving, 256, 260), pixel(upper, 256, 260));
  const upperPixel = pixel(upper, 256, mask.splitY), lowerPixel = pixel(lower, 256, mask.splitY);
  const alpha = (upperPixel[3] + lowerPixel[3]) / 2;
  assert.deepEqual(pixel(moving, 256, mask.splitY), [0, 1, 2].map(channel => Math.round(
    (upperPixel[channel] * upperPixel[3] + lowerPixel[channel] * lowerPixel[3]) / (alpha * 2))).concat(Math.round(alpha)));
  assert.deepEqual(moving.sockets.wandTip, upper.sockets.wandTip);
  assert.deepEqual(moving.sockets.hand, upper.sockets.hand);
  for (const name of ['footNear', 'footFar', 'robeHem']) assert.deepEqual(moving.sockets[name], lower.sockets[name]);
  const right = result.manifest.frames[result.manifest.clips['cast.move.hold.forward.right.flat'].frames[0].id];
  const left = result.manifest.frames[result.manifest.clips['cast.move.hold.forward.left.flat'].frames[0].id];
  assert.equal(right.sourcePose, 'fixture/prepare.flat');
  assert.equal(right.lowerBodyPose, 'fixture/walk.0');
  assert.deepEqual(left.rect, right.rect);
  assert.deepEqual(left.sockets.wandTip, [512 - right.sockets.wandTip[0], right.sockets.wandTip[1]]);
});

test('生成的手绘样例覆盖既有动作且保留时长和全部有效图片引用', () => {
  const filename = path.join(root, 'games/wizard/public/handpainted.js');
  assert.ok(fs.existsSync(filename), '手绘动作素材尚未构建');
  const Painted = require(filename), Old = require('../games/wizard/public/motion');
  const Visual = require('../games/wizard/public/visual');
  assert.ok(Painted.assetRevision);
  const wizard = Painted.presets[1];
  assert.deepEqual(wizard.sourceSize, [512, 320]);
  assert.deepEqual(wizard.rootAnchor, [256, 280]);
  for (const [name, clip] of Object.entries(Old.presets[1].clips)) {
    const next = wizard.clips[name];
    assert.ok(next, `缺少${name}`);
    assert.equal(next.loop, clip.loop);
    assert.equal(next.frames.reduce((sum, item) => sum + item.durationMs, 0), clip.frames.reduce((sum, item) => sum + item.durationMs, 0));
  }
  assert.ok(new Set(Object.values(wizard.frames).map(frame => frame.sourcePose)).size >= 30);
  const walkingPoses = wizard.clips['move.forward.right'].frames.map(ref => wizard.frames[ref.id].sourcePose);
  assert.equal(new Set(walkingPoses).size, 6);
  const aimSockets = ['up', 'up-mid', 'flat', 'down-mid', 'down'].map(aim => {
    const clip = wizard.clips[`cast.release.right.${aim}`];
    return wizard.frames[clip.frames[1].id].sockets.wandTip.join(',');
  });
  assert.equal(new Set(aimSockets).size, 5);
  const decoded = new Map();
  for (const manifest of [wizard, Painted.guardians.deer, ...Object.values(Painted.spells)]) {
    Visual.validateMotionManifest(manifest);
    assert.equal(manifest.pixelsPerUnit, 2);
    assert.equal(manifest.sampling, 'smooth');
    assert.equal(manifest.artStyle, 'handpainted');
    for (const page of manifest.pages) {
      const bytes = fs.readFileSync(path.join(root, 'games/wizard/public/sprites', page.url.split('/').pop().split('?')[0]));
      const png = parsePng(bytes); decoded.set(`${manifest.assetRevision}/${page.id}`, png);
      assert.deepEqual([png.width, png.height], page.size);
      assert.equal(digest(png.rgba), page.sha256);
    }
    for (const clip of Object.values(manifest.clips)) for (const ref of clip.frames) {
      const frame = manifest.frames[ref.id];
      assert.ok(frame, `丢失帧${ref.id}`);
      const png = decoded.get(`${manifest.assetRevision}/${frame.page}`);
      assert.ok(png);
      const [x, y, w, h] = frame.rect;
      assert.ok(x >= 2 && y >= 2 && x + w + 2 <= png.width && y + h + 2 <= png.height);
      assert.ok(frame.sourcePose, '帧需可追溯到新手绘关键姿态');
    }
  }
  for (const id of ['fireball', 'shield', 'blast']) for (const stage of ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire']) {
    const clip = Painted.spells[id].clips[stage];
    assert.ok(clip.frames.length >= 10, `${id}/${stage}阶段画面不足`);
    const frames = clip.frames.map(ref => Painted.spells[id].frames[ref.id]);
    assert.ok(new Set(frames.map(frame => `${frame.page}/${frame.rect.join(',')}`)).size >= 10, `${id}/${stage}没有真实像素变化`);
  }
  const budget = builder().measureCombination(Painted);
  assert.ok(budget.decodedAndVariantBytes <= 64 * 1024 * 1024);
  assert.equal(budget.variantReserveBytes, 2 * 1024 * 1024);
  assert.equal(budget.sceneBytes, 4 * 640 * 360 * 4);
});
