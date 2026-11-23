'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startApp } = require('./helpers/app');

test('正式巫师页面加载按需脚本并用实际清单准备资源', async t => {
  const { base } = await startApp(t);
  const page = await fetch(base + '/g/wizard');
  assert.equal(page.status, 200);
  const html = await page.text();
  const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)]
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

  const selection = await sandbox.WizardAssets.prepare({ artStyle: 'pixel', motionManifest: sandbox.WizardMotion });
  t.after(() => selection.destroy?.());
  const { faults, metadata, transport } = selection.snapshot();
  assert.deepEqual(Array.from(faults), []);
  assert.deepEqual(Array.from(metadata.groups), ['pixel-wizard-1', 'pixel-wizard-2']);
  assert.ok(metadata.stageCache.limitBytes > 0, '须使用阶段清单');
  assert.ok(transport.receivedBytes > 0, '须通过实际 HTTP 读取角色清单');
});
