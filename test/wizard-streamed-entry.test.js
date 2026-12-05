'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { startApp } = require('./helpers/app');

test('正式巫师页面加载按需脚本并用实际清单准备资源', async t => {
  const { base } = await startApp(t);
  const page = await fetch(base + '/g/wizard');
  assert.equal(page.status, 200);
  const html = await page.text();
  const srcs = [...html.matchAll(/<script src="([^"?]+)\?v=[^"]+" integrity="[^"]+"><\/script>/g)]
    .map(match => match[1])
    .filter(src => src === '/wizard-engine.js' || src.startsWith('/games/wizard/'));
  assert.deepEqual(srcs, require('../games/wizard').client.scripts);
  const assetsAt = srcs.indexOf('/games/wizard/assets.js');
  assert.ok(assetsAt > 0, '页面缺少 assets.js');

  const sandbox = {
    AbortController, TextDecoder, Uint8Array, clearTimeout, setTimeout,
    crypto: globalThis.crypto,
    fetch: (url, options) => fetch(new URL(url, base), options),
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  for (const [index, src] of srcs.entries()) {
    const response = await fetch(base + src);
    assert.equal(response.status, 200, src);
    const source = await response.text();
    if (index <= assetsAt) vm.runInContext(source, context, { filename: src });
  }
  for (const name of ['WizardMotion', 'WizardSpellEffects', 'WizardHandPainted']) {
    assert.equal(typeof sandbox[name], 'undefined', `${name} 不应再随正式页面加载`);
  }
  assert.equal(typeof sandbox.WizardResourceIndex, 'object');
  assert.equal(typeof sandbox.WizardStageIndex, 'object');

  const newStages = { stun: 'flight', frost: 'status', hellfire: 'expire' };
  for (const [spell, stage] of Object.entries(newStages)) {
    const id = `handpainted-spell-${spell}`;
    assert.ok(sandbox.WizardResourceIndex.groups[id], `${spell} 未接入普通页面的资源索引`);
    const spec = sandbox.WizardStageIndex.groups[id]?.stages[stage];
    assert.ok(spec, `${spell} 未接入普通页面的阶段清单`);
    const response = await fetch(base + spec.url);
    assert.equal(response.status, 200, spec.url);
    const stageBytes = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash('sha256').update(stageBytes).digest('hex'), spec.sha256);
    const manifest = sandbox.WizardResourceCodec.decode(JSON.parse(stageBytes));
    assert.equal(manifest.audit.group, id);
    assert.equal(manifest.audit.stage, stage);
    assert.ok(manifest.sourceSize[0] >= 256 && manifest.sourceSize[1] >= 192);
    const page = manifest.pages[0];
    const image = await fetch(base + page.url);
    assert.equal(image.status, 200, page.url);
    const pixels = Buffer.from(await image.arrayBuffer());
    assert.equal(createHash('sha256').update(pixels).digest('hex'), page.sha256);
    assert.equal((await fetch(base + page.url.replace(/-[a-f0-9]{64}\.png$/, '-' + '0'.repeat(64) + '.png'))).status, 404);
  }

  assert.equal(sandbox.WizardResourceIndex.handpaintedOnly, true);
  assert.ok(Object.keys(sandbox.WizardResourceIndex.groups).every(key => key.startsWith('handpainted-')));
  const selection = await sandbox.WizardAssets.prepare();
  t.after(() => selection.destroy?.());
  const { faults, metadata, transport } = selection.snapshot();
  assert.deepEqual(Array.from(faults), []);
  assert.equal(selection.artStyle, 'handpainted');
  assert.deepEqual(Array.from(metadata.groups), ['handpainted-wizard-1', 'handpainted-wizard-2']);
  assert.ok(metadata.stageCache.limitBytes > 0, '须使用阶段清单');
  assert.ok(transport.receivedBytes > 0, '须通过实际 HTTP 读取角色清单');
});
