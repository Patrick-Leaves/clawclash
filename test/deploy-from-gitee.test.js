'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const BASH = process.platform === 'win32'
  ? 'D:\\Git\\bin\\bash.exe'
  : 'bash';
const SCRIPT = path.resolve(__dirname, '../scripts/deploy-from-gitee.sh');
const REAL_DEPLOY = path.resolve(__dirname, '../deploy.js');
const REAL_MANIFEST = path.resolve(__dirname, '../deploy-retired-prisoner.json');

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function createFixture(t, { realDeploy = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-gitee-deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const work = path.join(dir, 'work');
  const remote = path.join(dir, 'remote.git');
  const source = path.join(dir, 'source mirror');
  const app = path.join(dir, 'app runtime');
  const backup = path.join(dir, 'backup data');
  const result = path.join(dir, 'deploy-result.jsonl');

  fs.mkdirSync(work);
  fs.mkdirSync(app);
  fs.mkdirSync(backup);

  git(work, ['init', '--initial-branch=main']);
  git(work, ['config', 'user.name', 'Deploy Test']);
  git(work, ['config', 'user.email', 'deploy-test@example.invalid']);

  if (realDeploy) {
    write(work, 'deploy.js', fs.readFileSync(REAL_DEPLOY, 'utf8'));
  } else {
    write(work, 'deploy.js', `'use strict';
const fs = require('node:fs');
const payload = {
  zip: process.argv[2],
  appDir: process.env.CC_APP_DIR,
  backupDir: process.env.CC_BACKUP_DIR,
  targetSha: process.env.CC_DEPLOY_TARGET_SHA,
};
fs.copyFileSync(payload.zip, require('node:path').join(payload.backupDir, require('node:path').basename(payload.zip)));
fs.appendFileSync(process.env.FAKE_DEPLOY_OUT, JSON.stringify(payload) + '\\n');
console.log('【成功】fake deploy');
if (process.env.FAKE_DEPLOY_EXIT) process.exit(Number(process.env.FAKE_DEPLOY_EXIT));
`);
  }
  write(work, 'server.js', 'server');
  write(work, 'platform/public_replay.js', 'replay');
  write(work, 'games/darkchess/server.js', 'darkchess');
  write(work, 'games/clawclash/server.js', 'clawclash');
  write(work, 'deploy-retired-prisoner.json', fs.readFileSync(REAL_MANIFEST, 'utf8'));
  git(work, ['add', '.']);
  git(work, ['commit', '-m', 'first']);
  const first = git(work, ['rev-parse', 'HEAD']);

  write(work, 'scripts/deploy-from-gitee.sh', '# checked-in placeholder for fixture\n');
  write(work, 'server.js', 'server second');
  git(work, ['add', '.']);
  git(work, ['commit', '-m', 'second']);
  const second = git(work, ['rev-parse', 'HEAD']);

  execFileSync('git', ['init', '--bare', '--initial-branch=main', remote], { encoding: 'utf8' });
  execFileSync('git', ['-C', work, 'remote', 'add', 'origin', remote], { encoding: 'utf8' });
  execFileSync('git', ['-C', work, 'push', 'origin', 'main'], { encoding: 'utf8' });

  write(app, 'server.js', 'runtime server');
  write(app, 'ecosystem.config.js', 'runtime secret');
  write(app, 'sixchess.db', 'runtime db');

  const shellPath = value => process.platform === 'win32' ? value.replaceAll('\\', '/') : value;
  const env = {
    ...process.env,
    PATH: process.platform === 'win32'
      ? `D:\\Git\\usr\\bin;D:\\Git\\bin;${process.env.PATH}`
      : process.env.PATH,
    CC_GITEE_REPO_URL: shellPath(remote),
    CC_GITEE_SOURCE_DIR: shellPath(source),
    CC_APP_DIR: shellPath(app),
    CC_BACKUP_DIR: shellPath(backup),
    FAKE_DEPLOY_OUT: result,
  };

  return {
    dir, work, remote, source, app: shellPath(app), backup: shellPath(backup),
    result, first, second, env,
  };
}

function run(f, args = []) {
  return spawnSync(BASH, [SCRIPT, ...args], {
    cwd: f.work,
    env: f.env,
    encoding: 'utf8',
    timeout: 30000,
  });
}

function deployCalls(f) {
  if (!fs.existsSync(f.result)) return [];
  return fs.readFileSync(f.result, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
}

test('默认部署 Gitee origin/main 的最新提交', t => {
  const f = createFixture(t);
  const result = run(f);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = deployCalls(f);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].targetSha, f.second);
  assert.equal(calls[0].appDir, f.app);
  assert.equal(calls[0].backupDir, f.backup);
  assert.equal(path.basename(calls[0].zip), `clawclash-deploy-${f.second.slice(0, 7)}.zip`);
  assert.equal(fs.existsSync(path.join(f.backup, path.basename(calls[0].zip))), true);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('--commit 可以部署指定的历史提交', t => {
  const f = createFixture(t);
  const result = run(f, ['--commit', f.first]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = deployCalls(f);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].targetSha, f.first);
  assert.match(path.basename(calls[0].zip), /^clawclash-deploy-[0-9a-f]{7}\.zip$/);
});

test('非法参数和未知提交在调用部署脚本前失败', t => {
  const f = createFixture(t);
  const badOption = run(f, ['--unknown']);
  assert.notEqual(badOption.status, 0);
  assert.match(badOption.stderr, /未知参数|用法/);
  assert.deepEqual(deployCalls(f), []);

  const badCommit = run(f, ['--commit', 'does-not-exist']);
  assert.notEqual(badCommit.status, 0);
  assert.match(badCommit.stderr, /提交|commit/i);
  assert.deepEqual(deployCalls(f), []);
});

test('镜像目录存在但不是 Git 仓库时拒绝部署', t => {
  const f = createFixture(t);
  fs.mkdirSync(f.source);
  fs.writeFileSync(path.join(f.source, 'not-a-repo.txt'), 'x');
  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Git|镜像/);
  assert.deepEqual(deployCalls(f), []);
});

test('镜像工作区不干净时拒绝部署', t => {
  const f = createFixture(t);
  assert.equal(run(f).status, 0);
  fs.writeFileSync(path.join(f.source, 'dirty.txt'), 'dirty');
  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /工作区|干净/);
  assert.equal(deployCalls(f).length, 1);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('Gitee 拉取失败时给出中止信息且不调用部署', t => {
  const f = createFixture(t);
  execFileSync('git', ['clone', f.remote, f.source], { encoding: 'utf8' });
  fs.rmSync(f.remote, { recursive: true, force: true });
  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /【中止】.*Gitee 拉取失败/s);
  assert.deepEqual(deployCalls(f), []);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('已有部署锁时拒绝第二个部署', t => {
  const f = createFixture(t);
  const lock = path.join(f.backup, '.deploy-from-gitee.lock');
  fs.mkdirSync(lock);
  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /正在部署|锁/);
  assert.deepEqual(deployCalls(f), []);
});

test('重复运行成功且不遗留临时锁', t => {
  const f = createFixture(t);
  assert.equal(run(f).status, 0);
  assert.equal(run(f).status, 0);
  assert.equal(deployCalls(f).length, 2);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('保留 deploy.js 失败退出码并清理锁', t => {
  const f = createFixture(t);
  f.env.FAKE_DEPLOY_EXIT = '2';
  const result = run(f);
  assert.equal(result.status, 2);
  assert.equal(deployCalls(f).length, 1);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('拒绝 origin 不是配置 Gitee 地址的镜像', t => {
  const f = createFixture(t);
  execFileSync('git', ['clone', f.remote, f.source], { encoding: 'utf8' });
  git(f.source, ['remote', 'set-url', 'origin', path.join(f.dir, 'other-remote.git')]);
  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /origin|Gitee/);
  assert.deepEqual(deployCalls(f), []);
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

test('--help 只显示用法，不访问仓库或部署', t => {
  const f = createFixture(t);
  const result = run(f, ['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /deploy-from-gitee\.sh/);
  assert.match(result.stdout, /--commit/);
  assert.deepEqual(deployCalls(f), []);
  assert.equal(fs.existsSync(f.source), false);
});

test('真实 deploy.js 在假目录完成完整演练', t => {
  const f = createFixture(t, { realDeploy: true });
  f.env.CC_DRY_RUN = '1';
  const result = run(f);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /【演练成功】/);
  assert.equal(fs.readFileSync(path.join(f.app, 'server.js'), 'utf8'), 'server second');
  assert.equal(fs.readFileSync(path.join(f.app, 'ecosystem.config.js'), 'utf8'), 'runtime secret');
  assert.equal(fs.readFileSync(path.join(f.app, 'sixchess.db'), 'utf8'), 'runtime db');
  assert.equal(fs.existsSync(path.join(f.backup, '.deploy-from-gitee.lock')), false);
});

for (const failure of [false, true]) test('真实一键免备份演练：' + (failure ? '失败退出4且未回退' : '成功且不归档大包'), t => {
  const f = createFixture(t, { realDeploy: true });
  f.env.CC_DRY_RUN = '1'; f.env.CC_SKIP_BACKUP = '1';
  write(f.backup, 'previous.tar.gz', 'historical backup');
  if (failure) write(f.app, 'games/prisoner/unknown.txt', 'keep unknown');
  const result = run(f);
  assert.equal(result.status, failure ? 4 : 0, result.stdout + result.stderr);
  assert.match(result.stdout, failure ? /【部署失败·免备份】未自动回退/ : /【演练成功】/);
  if (failure) assert.match(result.stderr, /免备份部署失败，未自动回退/);
  assert.deepEqual(fs.readdirSync(f.backup).sort(), ['last-deploy.txt', 'previous.tar.gz']);
  assert.equal(fs.readFileSync(path.join(f.backup, 'previous.tar.gz'), 'utf8'), 'historical backup');
  assert.equal(fs.readFileSync(path.join(f.app, 'server.js'), 'utf8'), 'server second');
  assert.equal(fs.readFileSync(path.join(f.app, 'ecosystem.config.js'), 'utf8'), 'runtime secret');
  assert.equal(fs.readFileSync(path.join(f.app, 'sixchess.db'), 'utf8'), 'runtime db');
});
