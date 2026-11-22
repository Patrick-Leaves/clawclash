'use strict';

// 桌面 900 步长回放，串行运行 16 组，也可复核其中一组两种美术。
const path = require('node:path');
const { runHarness } = require('./harness-run.cjs');

const out = path.join(__dirname, 'raw', 'experiment');
const pools = [8, 16, 24, 32];
const stages = [512, 2048];
const styles = ['pixel', 'handpainted'];
const [confirm, ...extra] = process.argv.slice(2);
const selection = confirm?.match(/^--confirm=(8|16|24|32):(512|2048)$/);
if (extra.length || (confirm !== undefined && !selection)) throw Error('用法：--confirm=<8|16|24|32>:<512|2048>');
const selectedPools = selection ? [Number(selection[1])] : pools;
const selectedStages = selection ? [Number(selection[2])] : stages;
const suffix = selection ? '-confirm' : '';

for (const stageKiB of selectedStages) {
  for (const poolMiB of selectedPools) {
    for (const style of styles) {
      runHarness(`${style}-desktop-pool${poolMiB}-stage${stageKiB}${suffix}`,
        ['--matrix', '--long-only', `--only=${style}`, '--layout=desktop', `--pool-mib=${poolMiB}`, `--stage-kib=${stageKiB}`], out);
    }
  }
}
console.log('全部完成。下一步：node "QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs"');
