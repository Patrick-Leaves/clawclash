'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');

const output = path.join(__dirname, 'raw', 'performance');
const desktop = ['--native', '--layout=desktop', '--only=handpainted', '--second-spell-samples'];

async function run() {
  for (const [label, flags] of [
    ['live-long', ['--live-long']],
    ['replay-long', ['--long-only']],
  ]) {
    try { runHarness(label, [...desktop, ...flags], output); }
    catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }

  const repeatOutput = path.join(output, 'repeated-live');
  if (fs.existsSync(repeatOutput) && fs.readdirSync(repeatOutput).some(name => /^handpainted-\d+\.json\.gz$/.test(name))) {
    console.log('已有同页连续三局记录，保留原始采样');
    return;
  }
  console.log('开始同页连续三局', new Date().toISOString());
  process.argv.push('--native', '--live-long', '--art=handpainted', '--second-spell-samples');
  const { main } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
  await main(repeatOutput);
}

if (require.main === module) run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
