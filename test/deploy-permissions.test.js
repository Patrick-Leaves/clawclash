'use strict';
// 部署后权限归一化 + 低权限执行池体检的单元测试。
// 背景（2026-10-24 事故）：一键部署脚本 umask 077 下 unzip 解包，新增/重写文件落成
// 0600、目录 0700；Web 主进程是 root 不受影响，但 execpool 的 runner 子进程降权成
// clawbot 后读不到 games/ 与 platform/，所有烟雾/挑战 500。deploy.js 现在解包后显式
// 归一化这两个目录的权限，并在体检里真的以 clawbot 跑一次执行池。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizedMode, normalizeCodePermissions, runnerCheckCommand } = require('../deploy.js');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-deploy-perm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (relative, content = 'x') => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  write('games/clawclash/index.js');
  write('games/reversi/engine/smoke.js');
  write('platform/runner.js');
  write('platform/public_replay.js');
  write('ecosystem.config.js', 'secret');
  write('sixchess.db', 'db');
  write('public/avatars/p1.png', 'avatar');
  return dir;
}

test('权限归一化等价于 chmod -R a+rX：文件补读、已有执行位才补执行、目录补读和进入', () => {
  // 文件：0600 → 0644；0700 → 0755；0644/0755 不变；含文件类型位也能正确掩码
  assert.equal(normalizedMode(0o600, false), 0o644);
  assert.equal(normalizedMode(0o700, false), 0o755);
  assert.equal(normalizedMode(0o640, false), 0o644);
  assert.equal(normalizedMode(0o644, false), 0o644);
  assert.equal(normalizedMode(0o755, false), 0o755);
  assert.equal(normalizedMode(0o100600, false), 0o644);
  // 目录：一律有读和进入权限；setgid/粘滞位保留
  assert.equal(normalizedMode(0o700, true), 0o755);
  assert.equal(normalizedMode(0o750, true), 0o755);
  assert.equal(normalizedMode(0o1777, true), 0o1777);
});

test('只递归归一化 games/ 与 platform/，不碰密钥、数据库和头像', t => {
  const dir = fixture(t);
  const calls = [];
  const result = normalizeCodePermissions(dir, (target, mode) => {
    calls.push([path.relative(dir, target).split(path.sep).join('/'), mode]);
  });
  assert.deepEqual(result, { dirs: 5, files: 4 });
  const touched = calls.map(([relative]) => relative).sort();
  assert.deepEqual(touched, [
    'games', 'games/clawclash', 'games/clawclash/index.js',
    'games/reversi', 'games/reversi/engine', 'games/reversi/engine/smoke.js',
    'platform', 'platform/public_replay.js', 'platform/runner.js',
  ].sort());
  assert.equal(calls.some(([relative]) => relative.startsWith('public/')), false);
  assert.equal(calls.some(([relative]) => relative === 'ecosystem.config.js' || relative === 'sixchess.db'), false);
});

test('遇到目录链接不跟随，避免把权限改到目录外', t => {
  const dir = fixture(t);
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  try {
    fs.symlinkSync(outside, path.join(dir, 'games', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('当前环境不允许创建目录链接'); return; }
    throw e;
  }
  const calls = [];
  normalizeCodePermissions(dir, (target) => calls.push(path.relative(dir, target).split(path.sep).join('/')));
  assert.equal(calls.some((relative) => relative.includes('linked') || relative.includes('outside')), false);
});

test('低权限执行池体检以 clawbot 身份跑一次黑白棋最小烟雾', () => {
  const c = runnerCheckCommand('/www/wwwroot/clawclash', 'clawbot', '/usr/local/bin/node');
  assert.equal(c.cmd, 'runuser');
  assert.deepEqual(c.args.slice(0, 4), ['-u', 'clawbot', '--', '/usr/local/bin/node']);
  const script = c.args[5];
  assert.ok(script.includes(JSON.stringify(path.join('/www/wwwroot/clawclash', 'platform', 'execpool'))));
  assert.match(script, /"reversi"/);
  assert.match(script, /legalActions\[0\]/);
  assert.match(script, /process\.exit\(0\)/);
});

test('执行池体检脚本在本仓库真跑一次最小烟雾并通过', () => {
  const root = path.resolve(__dirname, '..');
  const script = runnerCheckCommand(root, 'unused', process.execPath).args[5];
  const r = require('node:child_process').spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
  assert.match(r.stdout, /执行池体检通过/);
});
