#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { inspectRetirement, applyRetirement, recoverRetirement, createBackupProof } = require('./lib/prisoner-retirement');
async function main(argv = process.argv.slice(2)) {
  const args = {}, orphans = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--offline') args[key] = true;
    else if (['--db', '--avatars', '--out', '--apply', '--proof', '--backup-dir', '--approve-orphan', '--recover', '--verify-backup', '--proof-out'].includes(key) && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      if (key === '--approve-orphan') orphans.push(argv[++i]); else args[key] = argv[++i];
    } else throw new Error('参数不完整或未知；请参考移除说明中的工具用法');
  }
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  if (args['--apply'] || args['--recover']) {
    if (!args['--offline']) throw new Error('请先停服，再明确使用 --offline');
    const recovering = !!args['--recover'];
    const report = recovering ? read(args['--recover']).report : read(args['--apply']);
    console.log('本次' + (recovering ? '核验中断操作' : '将删除囚徒历史数据') + '：');
    console.log('记录计数：' + JSON.stringify(report.counts) + '；旧表 ' + report.legacyTables.length + ' 张；头像 ' + report.files.length + ' 个。');
    console.log('旧表逐表记录数：' + JSON.stringify(report.legacyCounts));
    console.log('账号和两款保留游戏须保持不变。恢复只使用本次私有备份；上线接流量后禁止直接覆盖整库。');
    console.log('备份目录：' + args['--backup-dir']);
    const phrase = recovering ? '恢复中断操作' : '删除囚徒历史数据';
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer; try { answer = await rl.question('确认主进程已停服后，输入“' + phrase + '”：'); } finally { rl.close(); }
    if (answer !== phrase) { console.log('已取消，数据未改动。'); return; }
    const common = { dbPath: args['--db'] || report.dbPath, avatarDir: args['--avatars'] || report.avatarDir, backupDir: args['--backup-dir'], offline: true };
    const result = recovering ? recoverRetirement({ ...common, journalPath: args['--recover'] }) : applyRetirement({ ...common, report, backupProof: read(args['--proof']), confirmedReportId: report.reportId });
    console.log('核验完成：' + result.status + '；恢复记录：' + result.journalPath); return;
  }
  if (!args['--db'] || !args['--avatars']) throw new Error('只读盘点需要 --db 数据库绝对路径 和 --avatars 头像目录绝对路径');
  if (args['--verify-backup']) {
    if (!args['--proof-out'] || !path.isAbsolute(args['--proof-out'])) throw new Error('备份证明须提供私有绝对路径 --proof-out');
    const proof = createBackupProof({ dbPath: args['--db'], avatarDir: args['--avatars'], dbBackupPath: args['--verify-backup'] });
    const output = path.resolve(args['--proof-out']), publicDir = path.dirname(path.resolve(args['--avatars']));
    if (output.startsWith(path.resolve(args['--avatars']) + path.sep) || (path.basename(publicDir) === 'public' && output.startsWith(publicDir + path.sep))) throw new Error('备份证明不能放在网页可访问目录');
    fs.writeFileSync(output, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('备份核验通过；私有证明已保存：' + output); return;
  }
  const report = inspectRetirement({ dbPath: args['--db'], avatarDir: args['--avatars'], approvedOrphans: orphans });
  console.log('只读盘点完成，尚未删除任何数据。');
  console.log('囚徒记录计数：' + JSON.stringify(report.counts) + '；旧表 ' + report.legacyTables.length + ' 张；头像 ' + report.files.length + ' 个。');
  console.log('旧表逐表记录数：' + JSON.stringify(report.legacyCounts));
  console.log('待核项：' + report.unknowns.length + '；报告编号：' + report.reportId);
  for (const unknown of report.unknowns) console.log('待处理：' + unknown);
  if (args['--out']) {
    if (!path.isAbsolute(args['--out'])) throw new Error('报告须保存到私有备份目录的绝对路径');
    // 防止覆盖已有报告，也不允许放到头像的公开目录里。
    const output = path.resolve(args['--out']), publicDir = path.dirname(report.avatarDir);
    if (output.startsWith(report.avatarDir + path.sep) || (path.basename(publicDir) === 'public' && output.startsWith(publicDir + path.sep))) throw new Error('报告不能放在网页可访问目录');
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('私有报告已保存：' + output);
  }
}
if (require.main === module) main().catch(() => { console.error('【中止】操作未完成，请保持当前状态，检查路径、待核项和备份；不要手工删除数据。'); process.exitCode = 1; });
module.exports = { main };
