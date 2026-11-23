'use strict';

const path = require('node:path');
const { runHarness } = require('./harness-run.cjs');

const groups = {
  'replay-long': ['--matrix', '--long-only'],
  'live-long': ['--live-long'],
  'event-frames': ['--event-frames', '--both-viewports'],
  reopens: ['--matrix', '--extended', '--only=pixel', '--layout=desktop', '--reopens=20'],
  historical: ['--matrix', '--only=historical', '--layout=desktop'],
};

if (require.main === module) {
  const selected = process.argv.slice(2);
  const names = selected.length ? selected : Object.keys(groups);
  if (!names.every(name => Object.hasOwn(groups, name))) throw Error('Unknown acceptance group');
  const out = path.join(__dirname, 'raw', 'acceptance');
  for (const name of names) {
    try { runHarness(name, ['--native', ...groups[name]], out); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { groups };
