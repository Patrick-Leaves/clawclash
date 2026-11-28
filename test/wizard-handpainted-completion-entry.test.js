'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const { startApp } = require('./helpers/app');
const { decode } = require('../games/wizard/public/resource-codec');
const spellbook = require('../games/wizard/engine/spellbook');
const { names: NAMES } = require('../games/wizard/public/appearance-presets');

const publicRoot = path.join(__dirname, '../games/wizard/public');
const guardians = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
const bundleNames = ['resource-index', 'stage-index', 'handpainted-samples-index', 'handpainted-expansion-index',
  'handpainted-completion-spells-index', 'handpainted-completion-guardians-index', 'handpainted-completion-presets-index'];

function ordinaryManifestDescriptors() {
  const context = vm.createContext({});
  for (const name of bundleNames) {
    vm.runInContext(fs.readFileSync(path.join(publicRoot, name + '.js'), 'utf8'), context);
  }
  return context;
}

test('普通页面登记 12 套手绘、18 咒和六兽，鹿的新阶段保留旧包读取', async t => {
  const { WizardResourceIndex: resources, WizardStageIndex: stages } = ordinaryManifestDescriptors();
  const spells = Object.keys(spellbook.book(spellbook.LATEST)).filter(id => id !== 'guardian');
  const groups = [...NAMES.map((_, i) => 'handpainted-wizard-' + (i + 1)),
    ...spells.map(id => 'handpainted-spell-' + id), ...guardians.map(id => 'handpainted-guardian-' + id)];
  assert.deepEqual(Object.keys(resources.groups).filter(id => id.startsWith('handpainted-')).sort(), groups.sort());

  const { base } = await startApp(t);
  const html = await (await fetch(base + '/g/wizard')).text();
  let previous = -1;
  for (const name of [...bundleNames, 'streamed-assets']) {
    const current = html.indexOf('/games/wizard/' + name + '.js');
    assert.ok(current > previous, name + ' should follow the preceding resource script');
    previous = current;
  }

  async function loadDescriptor(spec, type) {
    const response = await fetch(base + spec.url);
    assert.equal(response.status, 200, spec.url);
    assert.match(response.headers.get('content-type'), type);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, spec.fileBytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), spec.sha256);
    return bytes;
  }
  for (let i = 2; i <= NAMES.length; i++) {
    const descriptor = resources.groups['handpainted-wizard-' + i];
    assert.equal(descriptor.inputBound, descriptor.fileBytes * 3 + 65536);
    assert.ok(descriptor.inputBound <= 2 * 1024 * 1024);
    const manifest = decode(JSON.parse(await loadDescriptor(descriptor, /application\/json/)));
    assert.equal(manifest.artStyle, 'handpainted');
    assert.equal(Object.keys(manifest.clips).length, 274);
    await loadDescriptor(manifest.pages[0], /image\/png/);
  }
  for (const id of guardians) {
    const { stages: phases } = stages.groups['handpainted-guardian-' + id];
    assert.deepEqual(Object.keys(phases).sort(), ['charge', 'end', 'exhaust', 'form', 'guard', 'hit', 'intercept']);
    for (const phase of ['hit', 'exhaust']) {
      const manifest = decode(JSON.parse(await loadDescriptor(phases[phase], /application\/json/)));
      assert.equal(manifest.artStyle, 'handpainted');
      assert.equal(manifest.audit.stage, phase);
    }
  }
  const previousDeer = require('../games/wizard/public/stage-index').groups['handpainted-guardian-deer'];
  assert.notEqual(previousDeer.stages.guard.url, stages.groups['handpainted-guardian-deer'].stages.guard.url);
  await loadDescriptor(previousDeer.stages.guard, /application\/json/);
});
