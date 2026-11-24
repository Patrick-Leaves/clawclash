'use strict';

const path = require('node:path');

// One context, one ordinary desktop game page, three real matches in sequence.
process.argv.push('--native', '--live-long', '--art=handpainted');
const { main } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
main(path.join(__dirname, 'raw', 'repeated-live')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
