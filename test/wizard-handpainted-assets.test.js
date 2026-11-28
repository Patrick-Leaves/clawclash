'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Assets = require('../games/wizard/public/assets');

function manifest(url, size = [256, 256]) {
  return { schemaVersion: 1, assetRevision: url, sourceSize: [128, 128], rootAnchor: [64, 120],
    pages: [{ id: 'p0', url, size }],
    frames: { idle: { page: 'p0', rect: [2, 2, 120, 120], trim: [4, 4, 120, 120] } },
    clips: { idle: { loop: true, frames: [{ id: 'idle', durationMs: 100 }] } } };
}
function fixture() {
  const painted = url => Object.assign(manifest(url), { pixelsPerUnit: 2, sampling: 'smooth', artStyle: 'handpainted' });
  return {
    artStyle: 'handpainted',
    appearances: { a: { kind: 'preset', preset: 1, guardian: 'deer' }, b: { kind: 'preset', preset: 3, guardian: 'wolf' } },
    spells: { a: ['fireball', 'shield', 'guardian'], b: ['blast', 'frost'] },
    handpaintedManifest: { presets: { 1: painted('/painted-wizard.png') }, guardians: { deer: painted('/painted-deer.png') },
      spells: { fireball: painted('/painted-fireball.png'), shield: painted('/painted-shield.png'), blast: painted('/painted-blast.png') } },
    motionManifest: { presets: { 1: manifest('/old-01.png'), 3: manifest('/old-03.png') }, guardians: { deer: manifest('/old-deer.png'), wolf: manifest('/old-wolf.png') } },
    spellEffects: { spells: Object.fromEntries(['fireball', 'shield', 'blast', 'frost'].map(id => [id, manifest(`/old-${id}.png`)])) },
  };
}
function images(request, fail = () => false) {
  const formal = require('../games/wizard/public/visual').formalManifest();
  const sizes = new Map([...formal.wizard, ...Object.values(formal.scene), ...Object.values(formal.fireball)]
    .map(({ url, width, height }) => [url, [width, height]]));
  for (const collection of [request.handpaintedManifest, request.motionManifest, request.spellEffects]) {
    for (const group of ['presets', 'guardians', 'spells']) for (const m of Object.values(collection?.[group] || {})) {
      for (const page of m.pages) sizes.set(page.url, page.size);
    }
  }
  const created = [];
  class ImageCtor {
    set src(url) {
      created.push(url);
      setTimeout(() => {
        if (fail(url)) return this.onerror?.(new Error('missing'));
        let size = sizes.get(url);
        if (!size) {
          try {
            const bytes = fs.readFileSync(path.join(__dirname, '../games/wizard/public/sprites', url.split('/').pop().split('?')[0]));
            size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
          } catch { return this.onerror?.(new Error('missing')); }
        }
        [this.naturalWidth, this.naturalHeight] = size;
        this.onload?.();
      }, 1);
    }
    decode() { return Promise.resolve(); }
  }
  return { ImageCtor, created, drawProbe() {} };
}

test('手绘请求优先准备已装备样例且保持其他人物与技能身份', async () => {
  const request = fixture(), fake = images(request);
  const selected = await Assets.prepare(request, fake);
  assert.equal(selected.artStyle, 'handpainted');
  assert.equal(selected.actors.a.manifest, request.handpaintedManifest.presets[1]);
  assert.equal(selected.actors.b.manifest, request.motionManifest.presets[3]);
  assert.equal(selected.spells.fireball.manifest, request.handpaintedManifest.spells.fireball);
  assert.equal(selected.spells.frost.manifest, request.spellEffects.spells.frost);
  assert.equal(selected.guardians.deer.manifest, request.handpaintedManifest.guardians.deer);
  assert.equal(fake.created.some(url => /^\/old-(01|deer|fireball|shield|blast)\.png$/.test(url)), false);
  assert.equal(fake.created.some(url => /fireball-formal/.test(url)), false);
  assert.equal(selected.handpainted.loaded.length, 5);
  assert.deepEqual(selected.handpainted.fallback, []);
  selected.release(); assert.equal(selected.images.size, 0);
});

test('运行高低画质只改变运行档，不改变资源选择', async () => {
  const highRequest = fixture(); highRequest.quality = 'high';
  const lowRequest = fixture(); lowRequest.quality = 'low';
  const high = await Assets.prepare(highRequest, images(highRequest));
  const low = await Assets.prepare(lowRequest, images(lowRequest));
  assert.equal(high.runtimeQuality, 'high');
  assert.equal(low.runtimeQuality, 'low');
  assert.equal(high.budgetTier, 'standard');
  assert.equal(low.budgetTier, 'standard');
  assert.equal(high.actors.a.manifest, highRequest.handpaintedManifest.presets[1]);
  assert.equal(low.actors.a.manifest, lowRequest.handpaintedManifest.presets[1]);
  assert.equal(high.actors.b.manifest, highRequest.motionManifest.presets[3]);
  assert.equal(low.actors.b.manifest, lowRequest.motionManifest.presets[3]);
  assert.deepEqual(Object.keys(high.spells).sort(), Object.keys(low.spells).sort());
  assert.deepEqual(Object.keys(high.guardians).sort(), Object.keys(low.guardians).sort());
  high.release(); low.release();
});

test('报告预算档独立于运行画质，compact 只作为 budgetTier 输入', async () => {
  const legacyQuality = fixture(); legacyQuality.quality = 'compact';
  const legacy = await Assets.prepare(legacyQuality, images(legacyQuality));
  assert.equal(legacy.runtimeQuality, 'high');
  assert.equal(legacy.budgetTier, 'standard');
  legacy.release();

  const explicitBudget = fixture(); explicitBudget.quality = 'high'; explicitBudget.budgetTier = 'compact';
  const compact = await Assets.prepare(explicitBudget, images(explicitBudget));
  assert.equal(compact.runtimeQuality, 'high');
  assert.equal(compact.budgetTier, 'compact');
  compact.release();
});

test('手绘资源组失败后按同身份完整回退且报告部分回退', async () => {
  const request = fixture();
  request.handpaintedManifest.presets[1].pages.push({ id: 'p1', url: '/painted-second.png', size: [256, 256] });
  const fake = images(request, url => url === '/painted-second.png' || url === '/painted-shield.png');
  const selected = await Assets.prepare(request, fake);
  assert.equal(selected.actors.a.manifest, request.motionManifest.presets[1]);
  assert.equal(selected.spells.shield.manifest, request.spellEffects.spells.shield);
  assert.equal(selected.images.has('/painted-wizard.png'), false);
  assert.equal(selected.handpainted.loaded.includes('spell:fireball'), true);
  assert.deepEqual(selected.handpainted.fallback.sort(), ['spell:shield', 'wizard:1']);
  selected.release();
});

test('像素默认与上传身份无需读取手绘样例', async () => {
  const request = fixture(); request.artStyle = 'pixel';
  const fake = images(request); const selected = await Assets.prepare(request, fake);
  assert.equal(selected.artStyle, 'pixel');
  assert.equal(selected.actors.a.manifest, request.motionManifest.presets[1]);
  assert.equal(fake.created.some(url => url.startsWith('/painted-')), false);
  selected.release();
  request.artStyle = 'handpainted'; request.appearances.a = { kind: 'upload', spriteUrl: '/own.png' };
  const own = images(request); const uploaded = await Assets.prepare(request, own);
  assert.equal(uploaded.actors.a.kind, 'procedural');
  assert.equal(uploaded.actors.a.appearance.spriteUrl, '/own.png');
  assert.equal(own.created.includes('/painted-wizard.png'), false); uploaded.release();
});

test('手绘预算预计算使用优先组并共享重复身份', async () => {
  const request = fixture(); request.budgetTier = 'compact'; request.appearances.b = request.appearances.a;
  request.motionManifest.presets[1].pages[0].size = [4096, 4096];
  const fake = images(request), selected = await Assets.prepare(request, fake);
  assert.equal(selected.budgetPlan.motionAllowed, true);
  assert.equal(selected.actors.a.manifest, selected.actors.b.manifest);
  assert.equal(fake.created.filter(url => url === '/painted-wizard.png').length, 1);
  assert.equal(fake.created.includes('/old-01.png'), false);
  assert.ok(selected.budgetPlan.plannedBytes < 64 * 1024 * 1024);
  assert.ok(selected.memoryBytes + selected.variantBudgetBytes <= 64 * 1024 * 1024);
  selected.release();
});

test('缺少手绘模块时同身份兼容回退仍可使用', async () => {
  const request = fixture(); request.handpaintedManifest = {};
  const fake = images(request), selected = await Assets.prepare(request, fake);
  assert.equal(selected.actors.a.manifest, request.motionManifest.presets[1]);
  assert.equal(selected.artStyle, 'handpainted');
  assert.equal(selected.handpainted.loaded.length, 0);
  assert.equal(selected.handpainted.fallback.length, 5);
  selected.release();
});

test('手绘准备取消时释放自身引用且共享中的另一播放器仍可完成', async () => {
  const request = fixture(), fake = images(request), controller = new AbortController();
  const cancelled = Assets.prepare(request, { ...fake, signal: controller.signal });
  const active = Assets.prepare(request, fake);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const selection = await active;
  assert.equal(selection.handpainted.loaded.length, 5);
  assert.equal(fake.created.filter(url => url === '/painted-wizard.png').length, 1);
  selection.release(); selection.release();
  const reopened = await Assets.prepare(request, fake);
  assert.equal(fake.created.filter(url => url === '/painted-wizard.png').length, 2);
  reopened.release();
});

test('手绘超出完整组合预算时在解码前回退且预留帧变体空间', async () => {
  const request = fixture(); request.budgetTier = 'compact';
  request.handpaintedManifest.presets[1].pages[0].size = [4096, 4096];
  const fake = images(request), selected = await Assets.prepare(request, fake);
  assert.equal(selected.budgetPlan.motionAllowed, false);
  assert.equal(fake.created.includes('/painted-wizard.png'), false);
  assert.equal(selected.actors.a.preset, 1);
  assert.equal(selected.actors.a.mode, 'formal');
  assert.equal(selected.handpainted.fallback.includes('wizard:1'), true);
  assert.equal(selected.variantBudgetBytes, 2 * 1024 * 1024);
  assert.ok(selected.memoryBytes + selected.variantBudgetBytes <= 64 * 1024 * 1024);
  selected.release();
});
