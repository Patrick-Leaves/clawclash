'use strict';

const path = require('node:path');
const { summarize: summarizeHandpainted } = require('../巫师对决三咒手绘小样_2026-11-24/performance-summary.cjs');
const baseIndex = require('../../games/wizard/public/resource-index');
const { resources: firstIndex } = require('../../games/wizard/public/handpainted-samples-index');
const { resources: secondIndex } = require('../../games/wizard/public/handpainted-expansion-index');
const { makeExpansionReplay } = require('./performance-workload.cjs');

const paintedSpells = new Set([baseIndex, firstIndex, secondIndex].flatMap(index => Object.keys(index.groups))
  .filter(name => name.startsWith('handpainted-spell-')).map(name => name.slice('handpainted-spell-'.length)));

function paintedLineup(row, mode) {
  const { spells, appearances } = mode === 'live'
    ? { spells: { a: row.workload?.spells, b: row.workload?.opponentSpells }, appearances: row.workload?.appearances }
    : row.fixture ?? {};
  const deckIsPainted = deck => Array.isArray(deck) && deck.length === 6 && deck.every(spell => paintedSpells.has(spell));
  const presetIsPainted = appearance => appearance?.kind === 'preset' && appearance.preset === 1;
  const metadata = row.afterLong?.debug?.residency?.metadata;
  const groups = metadata?.groups, stages = metadata?.stageCache?.keys;
  return ['a', 'b'].every(seat => deckIsPainted(spells?.[seat]) && presetIsPainted(appearances?.[seat])) &&
    Array.isArray(groups) && groups.includes('handpainted-wizard-1') && groups.every(group => group.startsWith('handpainted-')) &&
    Array.isArray(stages) && stages.length > 0 && stages.every(stage => stage.startsWith('handpainted-'));
}

const profile = {
  baseDir: __dirname,
  art: { index: secondIndex, phases: { cleave: 'flight', petrify: 'status', dispel: 'impact' } },
  overlap: { index: firstIndex, phases: { stun: 'flight', frost: 'flight', hellfire: 'status' } },
  makeReplay: makeExpansionReplay,
  paintedLineup,
};

function summarize(archive = 'performance', repeatedRecord) {
  if (!/^performance(?:-[a-z0-9]+)*$/.test(archive)) throw Error('无效的归档名');
  return summarizeHandpainted(path.join(__dirname, 'raw', archive), repeatedRecord, profile);
}

module.exports = { summarize };
if (require.main === module) {
  const args = process.argv.slice(2);
  const archiveArgument = args.find(arg => arg.startsWith('--archive='));
  const result = summarize(archiveArgument?.slice(10), args.find(arg => arg !== archiveArgument));
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
