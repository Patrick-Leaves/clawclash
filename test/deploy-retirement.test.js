'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');
const { startApp } = require('./helpers/app');
const MODULE = path.resolve(__dirname, '../deploy.js');
const FILES = ['index.js', 'server.js', 'guide.js', 'engine/engine.js', 'engine/rules.js', 'engine/sandbox.js', 'engine/smoke.js', 'engine/training_bots.js', 'public/app.js', 'public/panel.html'].map(p => 'games/prisoner/' + p);
// 测试包采用无压缩 ZIP；无需 Windows 路径或 Linux zip 命令。
function writeZip(destination, directory, files) {
  const local = [], central = []; let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.replaceAll('\\', '/')), data = fs.readFileSync(path.join(directory, file));
    let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, name); offset += header.length + name.length + data.length;
  }
  const index = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(index.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(destination, Buffer.concat([...local, index, end]));
}
function api() {
  const output = execFileSync(process.execPath, ['-e', 'const d=require('+JSON.stringify(MODULE)+');if(typeof d.createDeployment!=="function")process.exit(19)'], { encoding: 'utf8' });
  assert.equal(output, '', '导入部署模块不得运行主流程'); return require(MODULE);
}
function fixture(t, extras = {}, lastFile = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-deploy-retire-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appDir = path.join(dir, 'app'), backupDir = path.join(dir, 'backup'), pkg = path.join(dir, 'package');
  fs.mkdirSync(backupDir); fs.mkdirSync(pkg); fs.mkdirSync(appDir);
  const write = (base, name, value) => { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const protectedFiles = { 'sixchess.db': 'DB untouched', 'sixchess.db-wal': 'WAL untouched', 'ecosystem.config.js': 'secret untouched', 'public/avatars/p1.png': 'avatar untouched' };
  for (const [name, content] of Object.entries(protectedFiles)) write(appDir, name, content);
  for (const name of FILES) write(appDir, name, 'old-' + name);
  const required = ['server.js', 'deploy.js', 'platform/public_replay.js', 'games/darkchess/server.js', 'games/clawclash/server.js'];
  for (const name of required) { write(appDir, name, 'old-' + name); write(pkg, name, 'new-' + name); }
  write(pkg, 'deploy-retired-prisoner.json', JSON.stringify({ format: 1, gameId: 'prisoner', files: FILES }));
  for (const [name, value] of Object.entries(extras)) write(pkg, name, value);
  const zipPath = path.join(dir, 'new.zip');
  const files = fs.readdirSync(pkg, { recursive: true }).filter(f => fs.statSync(path.join(pkg, f)).isFile());
  if (lastFile) { const index = files.findIndex(f => f.replaceAll('\\', '/') === lastFile); assert.ok(index >= 0); files.push(...files.splice(index, 1)); }
  writeZip(zipPath, pkg, files);
  const commandEnv = { ...process.env };
  if (process.platform === 'win32') commandEnv.PATH = 'D:\\Git\\usr\\bin;' + process.env.PATH;
  const logs = []; const options = { appDir, backupDir, dryRun: true, commandEnv, log(...args) { logs.push(args.join(' ')); } };
  return { appDir, backupDir, zipPath, options, protectedFiles, logs };
}
function untouched(f) { for (const [file, bytes] of Object.entries(f.protectedFiles)) assert.equal(fs.readFileSync(path.join(f.appDir, file), 'utf8'), bytes); }
function oldRestored(f) { for (const file of FILES) assert.equal(fs.readFileSync(path.join(f.appDir, file), 'utf8'), 'old-' + file); assert.equal(fs.readFileSync(path.join(f.appDir, 'server.js'), 'utf8'), 'old-server.js'); untouched(f); }

test('部署模块导入无副作用，清单精确十文件，预检只读', async t => {
  const d = api(), f = fixture(t);
  assert.deepEqual(require('../deploy-retired-prisoner.json'), { format: 1, gameId: 'prisoner', files: FILES });
  await d.createDeployment(f.options).preflight(f.zipPath);
  oldRestored(f); assert.deepEqual(fs.readdirSync(f.backupDir), []);
});
test('演练实际解压并精确删除，保留库/密钥/头像，删除可重放', async t => {
  const d = api(), f = fixture(t);
  const result = await d.createDeployment(f.options).main(f.zipPath);
  assert.equal(result.status, 'applied'); assert.equal(fs.existsSync(result.rollbackTar), true);
  assert.equal(fs.existsSync(path.join(f.appDir, 'games/prisoner')), false);
  assert.equal(fs.readFileSync(path.join(f.appDir, 'games/darkchess/server.js'), 'utf8'), 'new-games/darkchess/server.js'); untouched(f);
  assert.doesNotThrow(() => d.removeRetiredFiles(f.appDir, FILES));
});
test('超过 1 MiB 的真实 ZIP 清单可完整预检，末尾禁止文件仍拒绝', async t => {
  const extras = {};
  for (let i = 0; i < 5300; i++) extras['games/wizard/resources/' + String(i).padStart(5, '0') + '-' + 'a'.repeat(180) + '.png'] = '';
  const f = fixture(t, extras), d = api();
  const names = execFileSync('unzip', ['-Z1', f.zipPath.replaceAll('\\', '/')], { env: f.options.commandEnv, maxBuffer: 16 * 1024 * 1024 });
  assert.ok(names.length > 1024 * 1024, '测试必须超过 Node 默认输出缓冲');
  await d.createDeployment(f.options).preflight(f.zipPath);
  oldRestored(f);
  const bad = fixture(t, { ...extras, 'sixchess.db': 'forbidden' }, 'sixchess.db');
  const badNames = execFileSync('unzip', ['-Z1', bad.zipPath.replaceAll('\\', '/')], { env: bad.options.commandEnv, maxBuffer: 16 * 1024 * 1024 }).toString();
  assert.ok(badNames.lastIndexOf('sixchess.db') > 1024 * 1024, '禁止项必须位于清单 1 MiB 之后');
  assert.equal(badNames.trimEnd().split(/\r?\n/).at(-1), 'sixchess.db');
  await assert.rejects(d.createDeployment(bad.options).preflight(bad.zipPath), /意外包含 sixchess.db/);
  oldRestored(bad);
});
test('显式免备份演练不生成回退包，历史备份与受保护文件不变', async t => {
  const d = api(), f = fixture(t);
  const previous = path.join(f.backupDir, 'previous.tar.gz'); fs.writeFileSync(previous, 'historical backup');
  const result = await d.createDeployment({ ...f.options, skipBackup: true }).main(f.zipPath);
  assert.equal(result.status, 'applied', f.logs.join('\n'));
  assert.equal(result.rollbackTar, '');
  assert.deepEqual(fs.readdirSync(f.backupDir).sort(), ['last-deploy.txt', 'previous.tar.gz']);
  assert.equal(fs.readFileSync(previous, 'utf8'), 'historical backup');
  assert.match(f.logs.join('\n'), /免备份/);
  untouched(f);
});
for (const kind of ['third-delete', 'health', 'runner']) test('免备份的 ' + kind + ' 故障明确报告未回退', async t => {
  const d = api(), f = fixture(t); let oldHealthCalls = 0, deletes = 0;
  fs.writeFileSync(path.join(f.backupDir, 'previous.tar.gz'), 'historical backup');
  const result = await d.createDeployment({ ...f.options, skipBackup: true,
    healthCheck: async requireNew => { if (!requireNew) oldHealthCalls++; return { ok: kind !== 'health', detail: '注入失败' }; },
    runnerCheck: async () => ({ ok: kind !== 'runner', detail: '注入失败' }),
    onCheckpoint(name) { if (kind === 'third-delete' && name === 'before-retired-delete' && ++deletes === 3) throw new Error('注入清理失败'); },
  }).main(f.zipPath);
  assert.equal(result.status, 'failed-without-backup', f.logs.join('\n'));
  assert.equal(result.rollbackTar, '');
  assert.equal(oldHealthCalls, 0, '不能执行旧版回退体检');
  assert.equal(fs.readFileSync(path.join(f.appDir, 'server.js'), 'utf8'), 'new-server.js');
  assert.equal(fs.readFileSync(path.join(f.backupDir, 'previous.tar.gz'), 'utf8'), 'historical backup');
  assert.deepEqual(fs.readdirSync(f.backupDir).sort(), ['last-deploy.txt', 'previous.tar.gz']);
  assert.match(f.logs.join('\n'), /未自动回退/);
  assert.doesNotMatch(f.logs.join('\n'), /【回退成功】|tar -xzf/);
  untouched(f);
});
test('CLI 的 CC_SKIP_BACKUP=1 在真实假目录演练中生效', t => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, [MODULE, f.zipPath], { encoding: 'utf8', env: {
    ...f.options.commandEnv, CC_DRY_RUN: '1', CC_APP_DIR: f.appDir, CC_BACKUP_DIR: f.backupDir, CC_SKIP_BACKUP: '1',
  } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(fs.readdirSync(f.backupDir), ['last-deploy.txt']);
  assert.match(result.stdout, /免备份/);
  untouched(f);
});
test('免备份生产分支不归档 ZIP，且 PM2 更新和保存不携带单次开关', async t => {
  const f = fixture(t), calls = [], localRequire = createRequire(MODULE), isolatedModule = { exports: {} };
  const commandEnv = { ...f.options.commandEnv, CC_SKIP_BACKUP: '1' };
  // 仅模拟 Linux/PM2；ZIP 预检、解压、权限和收尾仍处理真实的独立临时目录。
  const context = { module: isolatedModule, exports: isolatedModule.exports, __dirname: path.dirname(MODULE),
    process: { ...process, platform: 'linux', getuid: () => 0, env: commandEnv }, console, Buffer, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ status: 200, text: async () => '各有约 10 秒' }),
    require(id) {
      if (id !== 'node:child_process') return localRequire(id);
      return { ...localRequire(id), spawnSync(cmd, args, options) {
        if (cmd === 'pm2') {
          calls.push({ args: [...args], env: { ...options.env } });
          return { status: 0, stdout: args[0] === 'jlist' ? JSON.stringify([{ name: 'clawclash', pm2_env: { status: 'online' } }]) : '', stderr: '' };
        }
        const paths = process.platform === 'win32' ? args.map(arg => path.win32.isAbsolute(arg) ? arg.replaceAll('\\', '/') : arg) : args;
        return spawnSync(cmd, paths, options);
      } };
    },
  };
  vm.runInNewContext(fs.readFileSync(MODULE, 'utf8'), context, { filename: MODULE });
  const result = await isolatedModule.exports.createDeployment({ ...f.options, dryRun: false, commandEnv,
    healthCheck: async () => ({ ok: true, detail: '模拟 HTTP 正常' }), runnerCheck: async () => ({ ok: true, detail: '模拟执行池正常' }),
  }).main(f.zipPath);
  assert.equal(result.status, 'applied', f.logs.join('\n'));
  assert.ok(calls.some(call => call.args[0] === 'startOrRestart' && call.args.includes('--update-env')));
  assert.ok(calls.some(call => call.args[0] === 'save'));
  assert.ok(calls.every(call => !Object.hasOwn(call.env, 'CC_SKIP_BACKUP')), '不能把单次开关交给 PM2 持久保存');
  assert.equal(commandEnv.CC_SKIP_BACKUP, '1', '不改写部署命令自己的环境');
  assert.deepEqual(fs.readdirSync(f.backupDir), ['last-deploy.txt']);
  assert.ok(fs.existsSync(f.zipPath), '源临时包由 Gitee 包装脚本清理，收尾不复制或删除它');
  assert.doesNotMatch(f.logs.join('\n'), /tar -xzf/);
  untouched(f);
});
for (const kind of ['third-delete', 'health']) test('真实 tar 回退：' + kind, async t => {
  const d = api(), f = fixture(t); let deletes = 0;
  const options = { ...f.options, healthCheck: async requireNew => ({ ok: !requireNew || kind !== 'health', detail: '故障注入' }), onCheckpoint(name) { if (name === 'before-retired-delete' && ++deletes === 3 && kind === 'third-delete') throw new Error('第三文件故障注入'); } };
  const result = await d.createDeployment(options).main(f.zipPath);
  assert.equal(result.status, 'rolled-back', f.logs.join('\n')); oldRestored(f);
  const entries = execFileSync('tar', ['--force-local', '-tzf', result.rollbackTar.replaceAll('\\','/')], { env: f.options.commandEnv, encoding: 'utf8' });
  assert.match(entries, /games\/prisoner\/index.js/); assert.doesNotMatch(entries, /sixchess.db|ecosystem.config.js|public\/avatars/);
});
test('低权限执行池体检失败会真实回退，受保护文件保持不变', async t => {
  const d = api(), f = fixture(t);
  const options = { ...f.options, runnerCheck: async () => ({ ok: false, detail: '注入：clawbot 读不到 games/reversi' }) };
  const result = await d.createDeployment(options).main(f.zipPath);
  assert.equal(result.status, 'rolled-back', f.logs.join('\n'));
  assert.match(f.logs.join('\n'), /执行池体检未通过/);
  oldRestored(f);
});
test('越界路径、保留文件、目录和父级链接全部拒绝', t => {
  const d = api(), f = fixture(t);
  for (const bad of ['../private', '/etc/passwd', 'C:\\private', 'games\\prisoner\\index.js', 'sixchess.db', 'public/avatars/p1.png', 'games/darkchess/server.js', 'games/prisoner/extra.js']) assert.throws(() => d.validateRetiredFiles(f.appDir, [bad]));
  fs.unlinkSync(path.join(f.appDir, FILES[0])); fs.mkdirSync(path.join(f.appDir, FILES[0])); assert.throws(() => d.validateRetiredFiles(f.appDir, FILES));
  fs.rmdirSync(path.join(f.appDir, FILES[0]));
  const engine = path.join(f.appDir, 'games/prisoner/engine'); fs.renameSync(engine, path.join(f.appDir, 'old-engine'));
  fs.symlinkSync(path.join(f.appDir, 'old-engine'), engine, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => d.validateRetiredFiles(f.appDir, FILES), /链接/); untouched(f);
});
test('未知额外旧文件中止并回退，新包夹带旧文件在预检拒绝', async t => {
  const d = api(), f = fixture(t); fs.writeFileSync(path.join(f.appDir, 'games/prisoner/unknown.txt'), 'keep unknown');
  const result = await d.createDeployment(f.options).main(f.zipPath);
  assert.equal(result.status, 'rolled-back'); oldRestored(f); assert.equal(fs.readFileSync(path.join(f.appDir, 'games/prisoner/unknown.txt'), 'utf8'), 'keep unknown');
  const bad = fixture(t, { [FILES[0]]: 'old file' });
  await assert.rejects(d.createDeployment(bad.options).preflight(bad.zipPath), /旧文件/); oldRestored(bad);
});
test('新版健康检查精确三游戏与旧入口404，回退允许旧版额外游戏', async () => {
  const d = api(); let ids = ['clawclash', 'darkchess', 'reversi', 'wizard'], oldStatus = 404; const calls = [];
  const fetchText = async url => { calls.push(url); return url.endsWith('/api/games') ? { status: 200, body: JSON.stringify({ ok: true, games: ids.map(id => ({ id })) }) } : url.includes('darkchess/agent-guide') ? { status: 200, body: 'marker' } : { status: oldStatus, body: '' }; };
  assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, true);
  assert.ok(calls.some(u => u.endsWith('/g/prisoner'))); assert.ok(calls.some(u => u.endsWith('/api/leaderboard/prisoner'))); assert.ok(calls.some(u => u.endsWith('/agent-guide-prisoner')));
  // 新版体检要求严格等于当前三款（多一个旧游戏或顺序不对都不行）
  ids = ['clawclash', 'prisoner', 'darkchess', 'reversi']; assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, false);
  // 回退体检只要求当前三款都在，允许旧版多出已退出的 prisoner（历史回退场景）
  ids = ['clawclash', 'prisoner', 'darkchess', 'reversi']; assert.equal((await d.checkHealth({ online: true, requireNew: false, fetchText, marker: 'marker' })).ok, true);
  ids = ['clawclash', 'darkchess', 'reversi', 'wizard']; oldStatus = 200; assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, false);
});

test('健康检查读取真实临时服务的 API 契约', async t => {
  const d = api(), app = await startApp(t);
  const fetchText = async url => { const r = await fetch(app.base + new URL(url).pathname); return { status: r.status, body: await r.text() }; };
  assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: '各有约 10 秒' })).ok, true);
  assert.equal((await d.checkHealth({ online: true, requireNew: false, fetchText, marker: 'unused' })).ok, true);
});
