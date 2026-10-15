'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const MODULE = path.resolve(__dirname, '../deploy.js');
const FILES = ['index.js', 'server.js', 'guide.js', 'engine/engine.js', 'engine/rules.js', 'engine/sandbox.js', 'engine/smoke.js', 'engine/training_bots.js', 'public/app.js', 'public/panel.html'].map(p => 'games/prisoner/' + p);
function api() {
  const output = execFileSync(process.execPath, ['-e', 'const d=require('+JSON.stringify(MODULE)+');if(typeof d.createDeployment!=="function")process.exit(19)'], { encoding: 'utf8' });
  assert.equal(output, '', '导入部署模块不得运行主流程'); return require(MODULE);
}
function fixture(t, extras = {}) {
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
  execFileSync(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar', ['-a', '-cf', zipPath, '-C', pkg, ...files], { stdio: 'pipe' });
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
for (const kind of ['third-delete', 'health']) test('真实 tar 回退：' + kind, async t => {
  const d = api(), f = fixture(t); let deletes = 0;
  const options = { ...f.options, healthCheck: async requireNew => ({ ok: !requireNew || kind !== 'health', detail: '故障注入' }), onCheckpoint(name) { if (name === 'before-retired-delete' && ++deletes === 3 && kind === 'third-delete') throw new Error('第三文件故障注入'); } };
  const result = await d.createDeployment(options).main(f.zipPath);
  assert.equal(result.status, 'rolled-back', f.logs.join('\n')); oldRestored(f);
  const entries = execFileSync('D:\\Git\\usr\\bin\\tar.exe', ['--force-local', '-tzf', result.rollbackTar], { env: f.options.commandEnv, encoding: 'utf8' });
  assert.match(entries, /games\/prisoner\/index.js/); assert.doesNotMatch(entries, /sixchess.db|ecosystem.config.js|public\/avatars/);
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
test('新版健康检查精确两游戏与旧入口404，回退允许三游戏', async () => {
  const d = api(); let ids = ['clawclash', 'darkchess'], oldStatus = 404; const calls = [];
  const fetchText = async url => { calls.push(url); return url.endsWith('/api/games') ? { status: 200, body: JSON.stringify(ids.map(id => ({ id }))) } : url.includes('darkchess/agent-guide') ? { status: 200, body: 'marker' } : { status: oldStatus, body: '' }; };
  assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, true);
  assert.ok(calls.some(u => u.endsWith('/g/prisoner'))); assert.ok(calls.some(u => u.endsWith('/api/leaderboard/prisoner'))); assert.ok(calls.some(u => u.endsWith('/agent-guide-prisoner')));
  ids = ['clawclash', 'prisoner', 'darkchess']; assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, false);
  assert.equal((await d.checkHealth({ online: true, requireNew: false, fetchText, marker: 'marker' })).ok, true);
  ids = ['clawclash', 'darkchess']; oldStatus = 200; assert.equal((await d.checkHealth({ online: true, requireNew: true, fetchText, marker: 'marker' })).ok, false);
});
