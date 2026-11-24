'use strict';

const path = require('node:path');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');

const out = path.join(__dirname, 'raw');
const desktop = ['--native', '--only=handpainted', '--layout=desktop'];
runHarness('live-long', [...desktop, '--live-long'], out);
runHarness('replay-long', [...desktop, '--matrix', '--long-only'], out);
