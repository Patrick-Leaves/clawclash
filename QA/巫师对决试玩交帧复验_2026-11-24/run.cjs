'use strict';

const path = require('node:path');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');

const out = path.join(__dirname, 'raw');
const desktop = ['--native', '--layout=desktop'];
if (process.argv.includes('--pixel-live')) {
  runHarness('pixel-live-long', [...desktop, '--only=pixel', '--live-long'], out);
} else {
  const handpainted = [...desktop, '--only=handpainted'];
  runHarness('live-long', [...handpainted, '--live-long'], out);
  runHarness('replay-long', [...handpainted, '--matrix', '--long-only'], out);
}
