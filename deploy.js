#!/usr/bin/env node
/**
 * Claw Clash 服务器端部署脚本 v1.3
 *
 * 用法（在服务器上、宝塔终端里执行）:
 *   cd /www/wwwroot/clawclash
 *   unzip -o <代码包.zip> deploy.js      # 先只解出本脚本
 *   node deploy.js <代码包.zip>          # 全自动部署
 *
 * 流程: 预检 → 备份数据库 → 备份密钥配置 → 制作回退包 → 停服 → 覆盖代码
 *       → 归一化代码目录权限 → 启动 → 体检（进程在线 + 接口 200 + 新指南标记命中
 *       + 以低权限 runner 用户真实跑一次执行池）
 *       → 通过: 收尾归档; 失败: 自动回退到部署前版本
 *
 * 本地演练（不会碰任何线上服务）:
 *   CC_DRY_RUN=1 CC_APP_DIR=<假目录> CC_BACKUP_DIR=<假备份目录> node deploy.js <包.zip>
 *   CC_SKIP_BACKUP=1：仅本次跳过所有新备份和部署 ZIP 归档；失败不能自动回退。
 *
 * 安全约束:
 * - 本脚本绝不修改 ecosystem.config.js / sixchess.db / public/avatars（它们不在代码包里，也不会被覆盖）。
 * - 回退包在停服之前生成并自检；自检不过则中止且不动服务。
 * - 体检不通过会自动回退，回退后仍不通过则打印人工处理指引。
 */
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// 内置清单使预检不依赖尚未从 ZIP 解出的文件。
const RETIRED = ['index.js', 'server.js', 'guide.js', 'engine/engine.js', 'engine/rules.js', 'engine/sandbox.js', 'engine/smoke.js', 'engine/training_bots.js', 'public/app.js', 'public/panel.html'].map(p => 'games/prisoner/' + p);
function verifyPath(root, relative, file = true) {
  if (!path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) throw new Error('应用目录必须是明确的绝对目录');
  if (!relative || relative.includes('\\') || relative.includes(':') || relative.startsWith('/') || relative.split('/').some(s => !s || s === '..' || s === '.')) throw new Error('拒绝越界路径');
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(path.resolve(root) + path.sep)) throw new Error('拒绝越界路径');
  let cursor = path.resolve(root);
  // 包括应用根目录及其父级，拒绝 junction/symlink。
  for (;;) {
    if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('路径包含目录链接');
    const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent;
  }
  cursor = path.resolve(root);
  const parts = relative.split('/');
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]);
    if (!fs.existsSync(cursor)) { try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('路径包含链接'); } catch (e) { if (e.code !== 'ENOENT') throw e; } continue; }
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error('路径包含链接');
    if (i < parts.length - 1 ? !stat.isDirectory() : file && !stat.isFile()) throw new Error('目标不是普通文件或父目录');
  }
  return absolute;
}
function validateRetiredFiles(appDir, files) {
  if (!Array.isArray(files) || new Set(files).size !== files.length) throw new Error('删除清单格式错误');
  return files.map(file => {
    if (!RETIRED.includes(file)) throw new Error('删除清单超出十个确切旧文件');
    return verifyPath(appDir, file);
  });
}
function removeRetiredFiles(appDir, files, onCheckpoint = () => {}) {
  const targets = validateRetiredFiles(appDir, files);
  for (let i = 0; i < targets.length; i++) {
    // 删除前再校验；从不递归删除或使用通配符。
    if (!fs.existsSync(targets[i])) continue;
    onCheckpoint('before-retired-delete', files[i]);
    validateRetiredFiles(appDir, [files[i]]); fs.unlinkSync(targets[i]);
  }
  for (const relative of ['games/prisoner/public', 'games/prisoner/engine', 'games/prisoner']) {
    const dir = verifyPath(appDir, relative, false);
    if (!fs.existsSync(dir)) continue;
    if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length) throw new Error('囚徒旧目录仍有未知文件，停止清理并回退');
    fs.rmdirSync(dir);
  }
}
async function checkHealth({ online, requireNew, fetchText, marker }) {
  const h = await fetchText('http://127.0.0.1:3000/api/games', 5000);
  let gamesOk = false;
  try {
    const data = JSON.parse(h.body);
    const games = data.ok === true && Array.isArray(data.games) ? data.games.map(g => g.id) : [];
    gamesOk = requireNew ? JSON.stringify(games) === JSON.stringify(['clawclash', 'darkchess', 'reversi', 'wizard']) : games.includes('clawclash') && games.includes('darkchess') && games.includes('reversi');
  } catch {}
  let markerOk = !requireNew, retiredOk = !requireNew;
  if (requireNew && h.status === 200) {
    const g = await fetchText('http://127.0.0.1:3000/games/darkchess/agent-guide', 5000);
    markerOk = g.status === 200 && g.body.includes(marker);
    retiredOk = true;
    for (const old of ['/g/prisoner', '/api/leaderboard/prisoner', '/agent-guide-prisoner']) {
      if ((await fetchText('http://127.0.0.1:3000' + old, 5000)).status !== 404) retiredOk = false;
    }
  }
  return { ok: !!(online && h.status === 200 && gamesOk && markerOk && retiredOk), detail: `进程在线=${online}，接口=${h.status}，游戏清单=${gamesOk}，指南检查=${markerOk}，旧入口404=${retiredOk}` };
}

// ---------- 代码目录权限归一化 + 低权限执行池体检 ----------
// 事故背景（2026-10-24）：一键部署脚本里 `umask 077`，unzip 解包时新增/重写的文件落成
// 0600、目录 0700。Web 主进程是 root 不受影响，但 execpool 会降权成 clawbot 跑 runner
// 子进程，读不到 games/ 与 platform/ → 所有游戏的烟雾/挑战 500。部署时必须显式归一并复验。

// 等价于 chmod 的 a+rX：所有用户可读；目录可进入；文件仅在原本已有执行位时保留执行。
function normalizedMode(mode, isDir) {
  const perm = mode & 0o7777;
  if (isDir) return perm | 0o444 | 0o111;
  return perm | 0o444 | ((perm & 0o111) ? 0o111 : 0);
}

// 只归一化 runner 子进程需要读取的代码目录。绝不触碰应用根目录的 ecosystem.config.js /
// sixchess.db / public/avatars；不跟随符号链接。
const RUNNER_CODE_DIRS = ['games', 'platform'];
function normalizeCodePermissions(appDir, chmodSync = fs.chmodSync) {
  const counts = { dirs: 0, files: 0 };
  function walk(dir) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    chmodSync(dir, normalizedMode(stat.mode, true));
    counts.dirs++;
    for (const name of fs.readdirSync(dir)) {
      const target = path.join(dir, name);
      const s = fs.lstatSync(target);
      if (s.isSymbolicLink()) continue;
      if (s.isDirectory()) walk(target);
      else if (s.isFile()) { chmodSync(target, normalizedMode(s.mode, false)); counts.files++; }
    }
  }
  for (const name of RUNNER_CODE_DIRS) {
    const dir = path.join(appDir, name);
    if (fs.existsSync(dir)) walk(dir);
  }
  return counts;
}

// 与线上完全相同的执行路径：execpool → fork runner 子进程（文件权限 + Node 权限模型 +
// 降权用户 + 引擎加载都会被覆盖）。HTTP 体检由 root 发起，覆盖不到这一层。
const RUNNER_MINIMAL_CODE = 'module.exports = function onTurn(me, opp, game) { return game.legalActions[0]; };';
function runnerCheckScript(appDir) {
  return [
    `const ep = require(${JSON.stringify(path.join(appDir, 'platform', 'execpool'))});`,
    `ep.run("reversi", "smoke", { code: ${JSON.stringify(RUNNER_MINIMAL_CODE)} }, "deploy-check")`,
    '  .then((r) => { if (r && r.passed) { console.log("执行池体检通过"); process.exit(0); }',
    '    console.error(JSON.stringify((r && r.failures) || r)); process.exit(1); })',
    '  .catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });',
  ].join('\n');
}
function runnerCheckCommand(appDir, user = process.env.CC_RUNNER_USER || 'clawbot', nodeBin = process.execPath) {
  return { cmd: 'runuser', args: ['-u', user, '--', nodeBin, '-e', runnerCheckScript(appDir)] };
}

function createDeployment(options = {}) {
const SCRIPT_VERSION = '1.3';
const DRY = options.dryRun ?? (process.env.CC_DRY_RUN === '1');
const SKIP_BACKUP = options.skipBackup ?? (process.env.CC_SKIP_BACKUP === '1');
const APP_DIR = path.resolve(options.appDir || process.env.CC_APP_DIR || __dirname);
const BACKUP_DIR = path.resolve(options.backupDir || process.env.CC_BACKUP_DIR || '/root/backup');
const PM2_NAME = 'clawclash';
const HEALTH_URL = 'http://127.0.0.1:3000/api/games';
const GUIDE_URL = 'http://127.0.0.1:3000/games/darkchess/agent-guide';
// 只有新版本指南含这句话，用于确认新代码真的在跑。
// 以后若指南措辞变化：不改代码也可用环境变量覆盖（CC_GUIDE_MARKER='新的句子' node deploy.js 包.zip），
// 或直接把下面的默认值更新为当次新增的稳定短语。
const GUIDE_MARKER = process.env.CC_GUIDE_MARKER || '各有约 10 秒';

let stopped = false; // 是否已进入停服窗口（决定失败时是否自动回退）
let rollbackTar = '';
let zipPath = '';
let retiredFiles = [];

// ---------- 小工具 ----------

function log(...a) { (options.log || console.log)(...a); }
function section(t) { log('\n===== ' + t + ' ====='); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${d.getMilliseconds()}-${process.pid}`;
}
function nowText() { return new Date().toLocaleString('zh-CN', { hour12: false }); }

function run(cmd, args, opts = {}) {
  // Git for Windows 的 tar 解包不接受 -C 后的反斜杠绝对路径；Linux 原样传递。
  if (process.platform === 'win32') args = args.map(arg => path.win32.isAbsolute(arg) ? arg.replaceAll('\\', '/') : arg);
  // 大量长名称素材会使 ZIP 校验/清单/解压输出超过 Node 默认 1 MiB。
  const commandOptions = { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024, env: options.commandEnv || process.env, ...opts };
  if (cmd === 'pm2') {
    commandOptions.env = { ...commandOptions.env };
    delete commandOptions.env.CC_SKIP_BACKUP;
  }
  const r = spawnSync(cmd, args, commandOptions);
  if (r.error) return { ok: false, code: -1, stdout: '', stderr: String(r.error.message || r.error) };
  return { ok: r.status === 0, code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function abort(msg) {
  throw new Error(msg);
}

// ---------- 预检 ----------

async function preflight(zipArg) {
  section('预检（此阶段不做任何改动）');

  if (DRY) {
    log('[演练模式] 只在明确的假目录实际解压、清理与回退；跳过 PM2 和网络体检。');
    if ((!options.appDir && !process.env.CC_APP_DIR) || (!options.backupDir && !process.env.CC_BACKUP_DIR) || APP_DIR === path.resolve(__dirname)) abort('演练必须明确指定独立假应用和假备份目录');
  } else {
    if (process.platform !== 'linux') abort('本脚本需要在服务器（Linux）上运行。');
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      abort('当前不是 root 用户。请在宝塔「终端」里以 root 身份运行。');
    }
  }
  if (BACKUP_DIR === APP_DIR || BACKUP_DIR.startsWith(APP_DIR + path.sep)) abort('备份目录必须位于应用目录之外');

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  log(`Node 版本: ${process.versions.node}`);
  if (nodeMajor < 22) {
    const m = `Node 版本过低（需要 22 及以上，当前 ${process.versions.node}）。`;
    if (DRY) log('[演练] 忽略: ' + m); else abort(m);
  }

  if (!DRY) {
    const v = run('pm2', ['-v']);
    if (!v.ok) abort('找不到 pm2 命令。');
    log(`PM2 版本: ${v.stdout.trim()}`);
  }

  for (const f of ['server.js', 'ecosystem.config.js', 'sixchess.db']) {
    if (!fs.existsSync(path.join(APP_DIR, f))) {
      abort(`应用目录里找不到 ${f}（${path.join(APP_DIR, f)}）。目录是不是不对？`);
    }
  }
  log(`应用目录: ${APP_DIR}（server.js / ecosystem.config.js / sixchess.db 均存在）`);

  if (!zipArg) abort('用法: node deploy.js <代码包.zip>');
  zipPath = zipArg;
  if (!path.isAbsolute(zipPath)) {
    if (!fs.existsSync(zipPath) && fs.existsSync(path.join(APP_DIR, zipPath))) {
      zipPath = path.join(APP_DIR, zipPath);
    }
  }
  if (!fs.existsSync(zipPath)) abort(`找不到代码包: ${zipArg}`);
  log(`代码包: ${zipPath}（${(fs.statSync(zipPath).size / 1024).toFixed(0)} KB）`);

  const t = run('unzip', ['-t', zipPath]);
  if (!t.ok || !/No errors detected/i.test(t.stdout + t.stderr)) {
    abort('代码包完整性校验失败（可能上传不完整），请重新上传后再试。\n' + t.stdout + t.stderr);
  }
  log('代码包完整性: 通过');

  const zl = run('unzip', ['-Z1', zipPath]);
  if (!zl.ok) abort('无法读取代码包清单');
  const names = zl.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const need = ['server.js', 'deploy.js', 'platform/public_replay.js', 'games/darkchess/server.js', 'games/clawclash/server.js'];
  for (const n of need) {
    if (!names.includes(n)) abort(`代码包里缺少 ${n}，这不是一个完整的部署包。`);
  }
  for (const name of names) verifyPath(APP_DIR, name.endsWith('/') ? name.slice(0, -1) : name, !name.endsWith('/'));
  const zipDetails = run('unzip', ['-Z', '-l', zipPath]);
  if (!zipDetails.ok || /^l[rwx-]{9}/m.test(zipDetails.stdout)) abort('代码包包含链接或无法核验文件类型');
  const forbidden = names.find((n) => /^sixchess\.db(?:-|$)/.test(n) || n === 'ecosystem.config.js' || n === 'public/avatars' || n.startsWith('public/avatars/'));
  if (forbidden) abort(`代码包里意外包含 ${forbidden}（不该出现），请把输出发回给 Claude。`);
  log(`代码包内容: ${names.length} 个文件，关键文件齐全，且不含数据库/密钥/头像`);
  const manifest = run('unzip', ['-p', zipPath, 'deploy-retired-prisoner.json']);
  let parsed;
  try { parsed = JSON.parse(manifest.stdout); } catch { abort('代码包缺少有效的囚徒退出清单'); }
  if (!manifest.ok || parsed.format !== 1 || parsed.gameId !== 'prisoner' || JSON.stringify(parsed.files) !== JSON.stringify(RETIRED)) abort('囚徒退出清单必须精确匹配十个已审阅文件');
  if (names.some(n => n.startsWith('games/prisoner/'))) abort('新包仍含囚徒旧文件，拒绝覆盖');
  retiredFiles = parsed.files;
  validateRetiredFiles(APP_DIR, retiredFiles);
  log('退出清单: 十个确切旧文件，缺失文件允许跳过；不会删除数据或头像。');

  if (!DRY) {
    // 部署前指南标记（只提示，不拦截）
    const g = await fetchText(GUIDE_URL, 5000);
    if (g.status === 200) {
      const has = g.body.includes(GUIDE_MARKER);
      log(`部署前检查: 指南接口可访问，新版本标记=${has ? '已存在(注意：可能已经部署过)' : '不存在(符合预期)'}`);
    } else {
      log(`部署前检查: 指南接口暂时不可访问（${g.status || g.error}），继续。`);
    }
  }
}

// ---------- 备份 ----------

function backupDatabase() {
  section('[1/5] 备份数据库');
  if (DRY) {
    log('[演练] 跳过 node /root/backup.js；演练不宣称生成一致数据库备份。');
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    return '(演练用假备份)';
  }
  if (!fs.existsSync('/root/backup.js')) abort('找不到 /root/backup.js（数据库备份脚本）。');
  const r = run('node', ['/root/backup.js']);
  const out = (r.stdout + '\n' + r.stderr).trim();
  log(out);
  if (!r.ok || !/"integrity_check"\s*:\s*"ok"/.test(out)) {
    abort('数据库备份未成功或完整性校验未通过，已停止（服务未停）。');
  }
  const m = out.match(/\/root\/backup\/clawclash-[\w.-]+\.db/);
  return m ? m[0] : '(备份成功)';
}

function backupEcosystem() {
  section('[2/5] 备份密钥配置');
  const dest = path.join(BACKUP_DIR, `ecosystem-${stamp()}.txt`);
  fs.copyFileSync(path.join(APP_DIR, 'ecosystem.config.js'), dest);
  log(`已备份: ${dest}`);
  return dest;
}

function makeRollbackTar() {
  section('[3/5] 制作回退代码包（当前版本，出问题用来自动还原）');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  rollbackTar = path.join(BACKUP_DIR, `code-rollback-${stamp()}.tar.gz`);

  const args = [
    '--force-local', // 防御：路径含冒号时（仅测试环境）不要误判为远程主机
    '-czf', rollbackTar, '-C', APP_DIR,
    '--exclude=./sixchess.db',
    '--exclude=./sixchess.db-wal',
    '--exclude=./sixchess.db-shm',
    '--exclude=./ecosystem.config.js',
    '--exclude=./public/avatars',
    '--exclude=./.git',
    '--exclude=./node_modules',
    '--exclude=./.backup',
    '--exclude=*.log',
    '.',
  ];
  const r = run('tar', args);
  if (!r.ok) abort('打包回退包失败: ' + r.stderr);

  // 自检：回退包必须含 server.js，且绝不含数据库/密钥/头像
  const l = run('tar', ['--force-local', '-tzf', rollbackTar]);
  if (!l.ok) abort('回退包无法读取，已停止。');
  const names = l.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const problems = [];
  if (!names.some((n) => n === './server.js' || n === 'server.js')) problems.push('缺少 server.js');
  if (names.some((n) => n.includes('sixchess.db'))) problems.push('意外包含 sixchess.db');
  if (names.some((n) => /(^|\/)public\/avatars\//.test(n))) problems.push('意外包含 public/avatars');
  if (names.some((n) => n.endsWith('ecosystem.config.js'))) problems.push('意外包含 ecosystem.config.js');
  if (problems.length) abort('回退包自检失败: ' + problems.join('；') + '（服务未停）');

  const kb = (fs.statSync(rollbackTar).size / 1024).toFixed(0);
  log(`回退包: ${rollbackTar}（${kb} KB，${names.length} 个条目，自检通过）`);
  return rollbackTar;
}

// ---------- 部署 ----------

function pm2Online() {
  if (DRY) return true;
  const r = run('pm2', ['jlist']);
  try {
    const s = r.stdout;
    const arr = JSON.parse(s.slice(s.indexOf('[')));
    const p = arr.find((x) => x && x.name === PM2_NAME);
    return !!(p && p.pm2_env && p.pm2_env.status === 'online');
  } catch {
    return false;
  }
}

function stopService() {
  section('[4/5] 停服（停机窗口开始，网站将短暂无法访问）');
  if (DRY) { log('[演练] 跳过 pm2 stop'); stopped = true; return; }
  if (!pm2Online()) { log(`提示: ${PM2_NAME} 当前不在线，跳过停止步骤。`); stopped = true; return; }
  const r = run('pm2', ['stop', PM2_NAME]);
  if (!r.ok) abort('pm2 stop 失败: ' + (r.stderr || r.stdout));
  stopped = true;
  log('已停服。');
}

function extractPackage() {
  log('覆盖代码文件…');
  const r = run('unzip', ['-q', '-o', zipPath, '-d', APP_DIR]);
  if (!r.ok) throw new Error('unzip 失败: ' + (r.stderr || r.stdout));
  for (const f of ['server.js', 'platform/public_replay.js', 'games/darkchess/server.js']) {
    if (!fs.existsSync(path.join(APP_DIR, f))) throw new Error('覆盖后缺少 ' + f);
  }
  log('覆盖完成。');
}

function startService() {
  section('[5/5] 启动服务');
  if (DRY) { log('[演练] 跳过 pm2 startOrRestart'); return; }
  const r = run('pm2', ['startOrRestart', 'ecosystem.config.js', '--update-env'], { cwd: APP_DIR });
  if (!r.ok) throw new Error('pm2 启动失败: ' + (r.stderr || r.stdout));
  log(r.stdout.trim());
  const s = run('pm2', ['save']);
  if (!s.ok) log('提示: pm2 save 未成功（不影响本次运行，但建议稍后手动执行一次）。');
}

// ---------- 体检 ----------

async function fetchText(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    return { status: 0, body: '', error: String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

async function waitHealthy(timeoutMs, requireMarker) {
  if (options.healthCheck) return options.healthCheck(requireMarker);
  if (DRY) return { ok: true, detail: '假目录演练：PM2/网络健康检查未执行' };
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < timeoutMs) {
    const h = await checkHealth({ online: pm2Online(), requireNew: requireMarker, fetchText, marker: GUIDE_MARKER });
    last = h.detail;
    if (h.ok) return h;
    await sleep(3000);
  }
  return { ok: false, detail: last };
}

// 以生产 runner 的低权限用户跑一次真实执行池；覆盖 HTTP 体检（root）看不到的文件权限/降权问题。
async function runnerSelfCheck() {
  if (options.runnerCheck) return options.runnerCheck();
  if (DRY) return { ok: true, detail: '假目录演练：低权限执行池体检未执行' };
  if (process.platform !== 'linux') return { ok: true, detail: '非 Linux 环境：跳过' };
  const { cmd, args } = runnerCheckCommand(APP_DIR);
  const r = run(cmd, args, { cwd: APP_DIR, timeout: 30000 });
  const output = ((r.stdout || '') + (r.stderr || '')).trim();
  return { ok: r.ok, detail: output ? output.slice(-400) : `退出码 ${r.code}` };
}

// ---------- 回退 ----------

async function rollback(reason) {
  section('体检未通过，自动回退到部署前版本');
  log('原因: ' + reason);
  try {
    if (!DRY) run('pm2', ['stop', PM2_NAME]);
    const r = run('tar', ['--force-local', '-xzf', rollbackTar, '-C', APP_DIR]);
    if (!r.ok) throw new Error('解包回退包失败: ' + r.stderr);
    if (!DRY) {
      const s = run('pm2', ['startOrRestart', 'ecosystem.config.js'], { cwd: APP_DIR });
      if (!s.ok) throw new Error('回退后启动失败: ' + (s.stderr || s.stdout));
      run('pm2', ['save']);
    }
    const h = await waitHealthy(45000, false); // 老版本没有新指南标记，只查进程与接口
    if (h.ok) {
      log(DRY ? '【演练回退成功】假目录已从真实 tar 还原旧代码。' : '【回退成功】网站已恢复为部署前版本。');
      writeLastDeploy('失败-已自动回退', reason);
      return true;
    }
    log('【回退后仍异常】' + h.detail);
    log('请立刻把以上全部输出复制发回给 Claude。');
    log('人工恢复参考（按顺序）:');
    log('  1) pm2 logs clawclash --lines 100 --nostream');
    log('  2) pm2 startOrRestart ecosystem.config.js && pm2 save');
    return false;
  } catch (e) {
    log('【自动回退也失败了】' + e.message);
    log('请立刻把以上全部输出复制发回给 Claude，不要在服务器上做其他操作。');
    return false;
  }
}

// ---------- 收尾 ----------

function writeLastDeploy(result, extra) {
  try {
    const lines = [
      `时间: ${nowText()}`,
      `代码包: ${path.basename(zipPath)}`,
      `结果: ${result}`,
      `备份模式: ${SKIP_BACKUP ? '本次免备份，失败不能自动回退' : '完整备份与自动回退'}`,
      extra ? `备注: ${extra}` : '',
      `回退包: ${rollbackTar || '本次未生成'}`,
    ].filter(Boolean);
    fs.writeFileSync(path.join(BACKUP_DIR, 'last-deploy.txt'), lines.join('\n') + '\n');
  } catch (e) { log('提示: 写 last-deploy.txt 失败: ' + e.message); }
}

function summarizeAndArchive(dbBackup, ecoBackup) {
  let archived = '';
  if (!SKIP_BACKUP) {
    try {
      const dest = path.join(BACKUP_DIR, path.basename(zipPath));
      fs.copyFileSync(zipPath, dest);
      if (path.resolve(zipPath) !== path.resolve(dest)) fs.unlinkSync(zipPath);
      archived = dest;
    } catch (e) { log('提示: 归档代码包失败（不影响运行）: ' + e.message); }
  }

  writeLastDeploy('成功');

  section('部署结果');
  log('结果: 【成功】网站已运行新版本。');
  log(`时间: ${nowText()}`);
  log(`数据库备份: ${dbBackup}`);
  log(`密钥备份:   ${ecoBackup}`);
  log(`回退包:     ${rollbackTar || '本次免备份，未生成'}`);
  if (archived) log(`代码包已归档: ${archived}`);
  log('');
  if (rollbackTar) {
    log('如以后需要手动回退，在宝塔终端执行:');
    log(`  tar -xzf ${rollbackTar} -C ${APP_DIR} && cd ${APP_DIR} && pm2 startOrRestart ecosystem.config.js && pm2 save`);
  } else {
    log('本次免备份：未归档部署 ZIP，不能使用本次回退包自动或手动还原。历史备份未删除。');
  }
  log('');
  log('请把以上全部输出（含前面各步骤）复制发回给 Claude，以便核对线上状态。');
  log('==========');
}

// ---------- 主流程 ----------

async function main(zipArg = process.argv[2]) {
  log(`Claw Clash 部署脚本 v${SCRIPT_VERSION}    ${nowText()}`);
  log(`应用目录: ${APP_DIR}`);
  log(`备份目录: ${BACKUP_DIR}`);
  log(`备份模式: ${SKIP_BACKUP ? '本次免备份，失败不能自动回退；历史备份保留' : '完整备份与自动回退'}`);

  await preflight(zipArg);

  let dbBackup = '本次免备份，未创建';
  let ecoBackup = '本次免备份，未创建';
  if (SKIP_BACKUP) {
    section('本次免备份');
    log('跳过数据库、密钥配置和代码回退包备份；成功后不归档部署 ZIP。失败未自动回退，网站可能需要人工恢复。');
  } else {
    dbBackup = backupDatabase();
    ecoBackup = backupEcosystem();
    makeRollbackTar();
  }

  let failReason = '';
  try {
    stopService();
    extractPackage();
    const perm = normalizeCodePermissions(APP_DIR);
    log(`代码目录权限归一化: ${perm.dirs} 个目录、${perm.files} 个文件（games/、platform/）。`);
    log('按精确清单清理囚徒旧代码…');
    removeRetiredFiles(APP_DIR, retiredFiles, options.onCheckpoint);
    startService();

    section('体检（最多等 45 秒）');
    const h = await waitHealthy(45000, true);
    if (!h.ok) throw new Error('体检未通过（' + h.detail + '）');
    log('体检通过: ' + h.detail);

    section('体检：低权限执行池（以 ' + (process.env.CC_RUNNER_USER || 'clawbot') + ' 身份真实运行一次烟雾）');
    const runner = await runnerSelfCheck();
    if (!runner.ok) throw new Error('执行池体检未通过（' + runner.detail + '）');
    log('执行池体检通过: ' + runner.detail);

    if (DRY) { writeLastDeploy('演练成功'); log('【演练成功】实际解压与十文件清理完成；未执行 PM2/网络验收。'); }
    else summarizeAndArchive(dbBackup, ecoBackup);
    return { status: 'applied', rollbackTar };
  } catch (e) {
    failReason = String((e && e.message) || e);
    log('\n【部署过程中出现问题】' + failReason);
    if (stopped) {
      if (SKIP_BACKUP) {
        log('【部署失败·免备份】未自动回退。网站可能不可用，请保留现场并把全部输出交给 Agent，不要重复部署或自行重启。');
        writeLastDeploy('失败-免备份未回退', failReason);
        return { status: 'failed-without-backup', rollbackTar: '' };
      }
      const ok = await rollback(failReason);
      return { status: ok ? 'rolled-back' : 'rollback-failed', rollbackTar };
    } else {
      log('服务尚未被停止，未做任何改动。');
      throw e;
    }
  }
}

return { preflight, main };
}
module.exports = { createDeployment, validateRetiredFiles, removeRetiredFiles, checkHealth, normalizedMode, normalizeCodePermissions, runnerCheckCommand };
if (require.main === module) {
process.on('SIGINT', () => {
  console.log(process.env.CC_SKIP_BACKUP === '1'
    ? '\n\n【已中断·免备份】本次没有回退包，未自动回退。请保留现场并把全部输出交给 Agent。'
    : '\n\n【已中断】如果此时网站打不开，请把输出发回 Agent，按本次回退包恢复。');
  process.exit(130);
});

createDeployment().main().then(result => {
  if (result.status === 'rollback-failed') process.exitCode = 3;
  else if (result.status === 'rolled-back') process.exitCode = 1;
  else if (result.status === 'failed-without-backup') process.exitCode = 4;
}).catch((e) => {
  console.log('\n【中止】' + e.message);
  console.log('请把以上全部输出复制发回给 Agent；不要改动服务器其他配置。');
  process.exitCode = 2;
});
}
