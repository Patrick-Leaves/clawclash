'use strict';

const fs = require('node:fs');
const path = require('node:path');
const publicRoot = path.resolve(__dirname, '../../games/wizard/public');
const resourceIndex = require('../../games/wizard/public/resource-index');
const stageIndex = require('../../games/wizard/public/stage-index');
const extensions = [
  'handpainted-samples-index',
  'handpainted-expansion-index',
  'handpainted-completion-spells-index',
  'handpainted-completion-guardians-index',
  'handpainted-completion-presets-index',
];
const bundles = extensions.map(name => require(path.join(publicRoot, name)));
const packs = new Map([[resourceIndex.version, stageIndex.pack],
  ...bundles.map(({resources, stages}) => [resources.version, stages.pack])]);
const openPacks = new Map();

function merge(base, kind) {
  return {
    ...base,
    groups: Object.assign({}, base.groups, ...bundles.map(bundle => bundle[kind].groups)),
    metadataBounds: {
      ...base.metadataBounds,
      indexBytes: base.metadataBounds.indexBytes +
        bundles.reduce((sum, bundle) => sum + bundle[kind].metadataBounds.indexBytes, 0),
    },
  };
}

function readStage(url) {
  const match = /^\/games\/wizard\/resources\/([^/]+)\/stages\/([^/]+)\/([^/]+)\.json$/.exec(url);
  if (!match) throw Error('Expected a stage URL: ' + url);
  const [, version, group, stage] = match;
  const descriptor = mergedStage.groups[group]?.stages[stage];
  if (descriptor?.url !== url) throw Error('Unregistered stage: ' + url);
  let pack = openPacks.get(version);
  if (!pack) {
    pack = fs.readFileSync(path.join(publicRoot, 'resources', packs.get(version)));
    openPacks.set(version, pack);
  }
  return pack.subarray(descriptor.offset, descriptor.offset + descriptor.fileBytes);
}

function readResource(url) {
  const batch = /^(\/games\/wizard\/resources\/runtime-v1-[a-f0-9]{64})\/frames-batch\?frames=([^&]+)$/.exec(url);
  if (batch) return Buffer.concat(batch[2].split(',').map(id => readResource(batch[1] + '/frames/' + id + '.png')));
  if (url.includes('/stages/')) return readStage(url);
  const prefix = '/games/wizard/';
  if (!url.startsWith(prefix)) throw Error('Expected a public resource URL: ' + url);
  return fs.readFileSync(path.join(publicRoot, url.slice(prefix.length)));
}

const mergedStage = merge(stageIndex, 'stages');
module.exports = {
  resourceIndex: merge(resourceIndex, 'resources'),
  stageIndex: mergedStage,
  indexScripts: ['resource-index', 'stage-index', ...extensions],
  readResource,
};
