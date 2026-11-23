'use strict';

// 归档成功结果，便于中断后续跑。每次失败单独保存，不覆盖已有证据。
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const harness = path.join(root, 'QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

function runHarness(name, args, outDir) {
  const target = path.join(outDir, name + '.json.gz');
  if (fs.existsSync(target)) {
    console.log('已有结果，跳过', name);
    return target;
  }
  fs.mkdirSync(outDir, { recursive: true });
  console.log('开始', name, new Date().toISOString());
  const run = spawnSync(process.execPath, [harness, '--staged', '--history', ...args],
    { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  let summary, report;
  try {
    summary = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
    report = fs.readFileSync(path.join(summary.output, 'result.json'));
    if (run.status !== 0 || summary.completed !== true || summary.errors.length) {
      throw Error(summary.errors.join('\n') || '诊断未完成');
    }
    if (args.includes('--native')) {
      for (const filename of fs.readdirSync(summary.output).filter(filename => filename.endsWith('.png'))) {
        const screenshot = path.join(outDir, filename);
        if (!fs.existsSync(screenshot)) fs.copyFileSync(path.join(summary.output, filename), screenshot, fs.constants.COPYFILE_EXCL);
      }
    }
  } catch (error) {
    const evidence = path.join(outDir, name + '-' + randomUUID() + '.FAILED.json.gz');
    fs.writeFileSync(evidence, gzipSync(report ?? JSON.stringify({
      recordedAt: new Date().toISOString(),
      error: run.error?.message ?? error.message, status: run.status, signal: run.signal,
      stdout: run.stdout, stderr: run.stderr,
    })), { flag: 'wx' });
    throw Error(name + ' 失败，证据：' + evidence + '\n' + (run.error?.message ?? error.message), { cause: error });
  }
  fs.writeFileSync(target, gzipSync(report), { flag: 'wx' });
  console.log('完成', name, new Date().toISOString());
  return target;
}

module.exports = { runHarness };
