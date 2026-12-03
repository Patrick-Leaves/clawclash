'use strict';

const path = require('node:path');
const {build, indexScript} = require('./build-runtime-resources');
const {buildStages, writeNew} = require('./build-stage-resources');
const {buildBatch, spellBatches} = require('./build-repair-samples');
const {build: buildGuardians} = require('./build-handpainted-guardians');
const {buildAll: buildPresets} = require('./build-handpainted-presets');

const PUBLIC = path.resolve(__dirname, '../../games/wizard/public');

async function buildBattleResources(output, hall) {
  const outputRoot = path.resolve(output);
  if (outputRoot === PUBLIC || outputRoot.startsWith(PUBLIC + path.sep)) {
    throw Error('Resource staging must be outside the production public directory');
  }
  const resources = path.join(outputRoot, 'resources');
  const base = await build({outputRoot: resources, hallRoot: hall && path.resolve(hall)});
  buildStages({outputRoot, resources: base.index, versionRoot: path.join(resources, base.index.version)});
  writeNew(path.join(outputRoot, 'resource-index.js'), indexScript(base.index), {allowExclusiveCopy: true});

  const versions = [base.index.version];
  for (const batch of spellBatches) versions.push((await buildBatch(batch, outputRoot)).version);
  versions.push((await buildGuardians(outputRoot)).version);
  versions.push((await buildPresets(outputRoot)).version);
  return versions;
}

if (require.main === module) {
  const [output, hall, ...extra] = process.argv.slice(2);
  if (!output || extra.length) throw Error('Usage: node tools/wizard-art/build-battle-resources.js <staging directory> [WebP input directory]');
  buildBattleResources(output, hall).then(versions => console.log(JSON.stringify({versions}))).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {buildBattleResources};
