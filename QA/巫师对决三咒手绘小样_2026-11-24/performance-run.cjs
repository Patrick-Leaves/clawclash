'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');
const archive = process.argv.find(argument => argument.startsWith('--archive='))?.slice(10) ?? 'performance';
assert.match(archive, /^performance(?:-[a-z0-9]+)*$/);
const output = path.join(__dirname, 'raw', archive);
const desktop = ['--native', '--layout=desktop', '--only=handpainted', '--three-spell-samples'];

async function run() {
  if (!process.argv.includes('--repeat-only')) {
    for (const [name, args] of [
      ['live-long', [...desktop, '--live-long']],
      ['replay-long', [...desktop, '--long-only']],
    ]) {
      try { runHarness(name, args, output); }
      catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  }
  if (!process.argv.includes('--pair-only')) {
    const repeatOutput = path.join(output, 'repeated-live');
    if (fs.existsSync(repeatOutput) && fs.readdirSync(repeatOutput).some(name => /^handpainted-\d+\.json\.gz$/.test(name))) {
      console.log('已有同页连续三局记录，保留原始采样');
      return;
    }
    console.log('开始同页连续三局', new Date().toISOString());
    process.argv.push('--native', '--live-long', '--art=handpainted', '--three-spell-samples');
    const { main } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
    await main(repeatOutput);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
