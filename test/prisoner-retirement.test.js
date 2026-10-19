'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { fixture, open } = require('./helpers/retirement-fixture');
const { startApp } = require('./helpers/app');
const MODULE = path.resolve(__dirname, '../scripts/lib/prisoner-retirement.js');
const CLI = path.resolve(__dirname, '../scripts/retire-prisoner.js');
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function api() { assert.equal(fs.existsSync(MODULE), true, '数据退场接口尚未实现'); return require(MODULE); }
async function prepared(t, options = {}) {
  const f = await fixture(t); const lib = api();
  const report = lib.inspectRetirement({ ...f, ...options });
  const dbBackupPath = await f.makeBackup();
  const saved = lib.inspectRetirement({ ...f, dbPath: dbBackupPath, ...options });
  const backupProof = { dbBackupPath, dbSha256: sha(dbBackupPath), integrity: 'ok', targetDigest: saved.targetDigest, keptDigest: saved.keptDigest };
  return { ...f, lib, report, args: { ...f, report, backupProof, confirmedReportId: report.reportId, offline: true } };
}

test('默认盘点只读且脱敏，识别统一表、两种旧表和确切头像', async t => {
  const f = await fixture(t); const before = sha(f.dbPath);
  const report = api().inspectRetirement(f);
  assert.deepEqual(report.counts, { players: 1, player_api_keys: 1, player_code_versions: 1, battles: 1, hash_pairs: 1 });
  assert.deepEqual(report.legacyTables, ['legacy_prisoner_bots', 'prisoner_bots']);
  assert.deepEqual(report.legacyCounts, { legacy_prisoner_bots: 1, prisoner_bots: 1 });
  assert.deepEqual(report.files.map(f => [f.relativePath, f.approved]), [['p1.png', true], ['p2.jpg', true]]);
  assert.deepEqual(report.unknowns, []); assert.equal(sha(f.dbPath), before);
  assert.doesNotMatch(JSON.stringify(report), /private-password|private-key|private-code|private-blob|fixture@example/);
  assert.throws(() => api().inspectRetirement({ ...f, dbPath: path.join(f.backupDir, 'missing.db') }));
  assert.equal(fs.existsSync(path.join(f.backupDir, 'missing.db')), false);
});

test('清理仅删除囚徒，备份可恢复，重复执行幂等，重启不会复活', async t => {
  const f = await prepared(t); const result = f.lib.applyRetirement(f.args);
  assert.equal(result.status, 'applied');
  const after = f.lib.inspectRetirement(f);
  for (const n of Object.values(after.counts)) assert.equal(n, 0);
  assert.deepEqual(after.legacyTables, []); assert.deepEqual(after.files, []);
  assert.equal(after.keptDigest, f.report.keptDigest);
  assert.equal(fs.existsSync(path.join(f.avatarDir, 'd1.png')), true);
  assert.equal(f.lib.applyRetirement(f.args).status, 'unchanged');
  const archived = path.join(path.dirname(result.journalPath), 'avatars', 'p1.png');
  assert.equal(fs.readFileSync(archived, 'utf8'), 'owned-first');
  const saved = f.lib.inspectRetirement({ ...f, dbPath: f.args.backupProof.dbBackupPath, avatarDir: path.dirname(archived) });
  assert.equal(saved.counts.players, 1); assert.equal(saved.keptDigest, after.keptDigest);
  const app = await startApp(t, { dbFile: f.dbPath }); await app.stop();
  assert.equal(f.lib.inspectRetirement(f).counts.players, 0);
});

test('拒绝未停服声明、错误确认和被改写报告，且不触碰数据', async t => {
  const f = await prepared(t);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, offline: false }), /停服/);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, confirmedReportId: 'wrong' }), /确认/);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, report: { ...f.report, files: [] } }), /报告/);
  assert.equal(f.lib.inspectRetirement(f).targetDigest, f.report.targetDigest);
});

test('拒绝盘点后变化与伪造备份证明', async t => {
  const f = await prepared(t);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, backupProof: { ...f.args.backupProof, dbSha256: '0'.repeat(64) } }), /备份/);
  const db = open(f.dbPath); db.exec("UPDATE players SET rp=88 WHERE game_id='prisoner'"); db.close();
  assert.throws(() => f.lib.applyRetirement(f.args), /盘点已变化/);
  assert.equal(fs.existsSync(path.join(f.avatarDir, 'p1.png')), true);
});

test('硬链接同一数据库不能冒充独立备份，核验和执行均拒绝', async t => {
  const f = await prepared(t), dbBackupPath = path.join(f.backupDir, 'same-file.db');
  fs.linkSync(f.dbPath, dbBackupPath);
  assert.throws(() => f.lib.createBackupProof({ ...f, dbBackupPath }), /备份/);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, backupProof: { ...f.args.backupProof, dbBackupPath, dbSha256: sha(dbBackupPath) } }), /备份/);
  assert.equal(f.lib.inspectRetirement(f).targetDigest, f.report.targetDigest);
  assert.equal(fs.existsSync(path.join(f.avatarDir, 'p1.png')), true);
});

test('孤立头像须明确纳入盘点，被保留游戏引用的头像不得清理', async t => {
  const f = await prepared(t); fs.writeFileSync(path.join(f.avatarDir, 'p123.jpg'), 'orphan');
  const report = f.lib.inspectRetirement(f); assert.ok(report.unknowns.some(s => /待核/.test(s)));
  const approved = f.lib.inspectRetirement({ ...f, approvedOrphans: ['p123.jpg'] });
  assert.deepEqual(approved.unknowns, []); assert.equal(approved.files.find(f => f.relativePath === 'p123.jpg').approved, true);
  const db = open(f.dbPath); db.exec("UPDATE players SET avatar='upload:p1.png' WHERE game_id='clawclash'"); db.close();
  assert.ok(f.lib.inspectRetirement(f).unknowns.some(s => /保留/.test(s)));
  assert.throws(() => f.lib.applyRetirement({ ...f.args, report: f.lib.inspectRetirement(f) }), /待核|确认/);
});

test('未知囚徒表或保留表外键引用阻止清理', async t => {
  const f = await prepared(t); const db = open(f.dbPath);
  db.exec('CREATE TABLE prisoner_unknown(value TEXT); CREATE TABLE keep_reference(owner INTEGER REFERENCES prisoner_bots(id))'); db.close();
  const report = f.lib.inspectRetirement(f);
  assert.ok(report.unknowns.some(s => /未知/.test(s))); assert.ok(report.unknowns.some(s => /外键/.test(s)));
  assert.equal(f.lib.inspectRetirement(f).counts.players, 1);
});

test('头像目录越界和目录链接不得被清理', async t => {
  const f = await prepared(t); const db = open(f.dbPath);
  db.exec("UPDATE players SET avatar='upload:../private.png' WHERE game_id='prisoner'"); db.close();
  assert.ok(f.lib.inspectRetirement(f).unknowns.some(s => /路径/.test(s)));
  const link = path.join(path.dirname(f.avatarDir), 'linked-avatars');
  fs.symlinkSync(f.avatarDir, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.lib.inspectRetirement({ ...f, avatarDir: link }), /链接/);
});

for (const checkpoint of ['before-avatar-copy', 'before-commit']) {
  test('故障回滚数据库和头像：' + checkpoint, async t => {
    const f = await prepared(t);
    assert.throws(() => f.lib.applyRetirement({ ...f.args, onCheckpoint(p) { if (p === checkpoint) throw new Error('故障注入'); } }), /故障注入/);
    const after = f.lib.inspectRetirement(f);
    assert.equal(after.targetDigest, f.report.targetDigest); assert.equal(after.keptDigest, f.report.keptDigest);
    assert.equal(fs.readFileSync(path.join(f.avatarDir, 'p1.png'), 'utf8'), 'owned-first');
  });
}

for (const checkpoint of ['before-commit', 'after-commit']) {
  test('真实进程中断可恢复：' + checkpoint, async t => {
    const f = await prepared(t);
    const code = 'require(' + JSON.stringify(MODULE) + ').applyRetirement({...'+JSON.stringify(f.args)+',onCheckpoint(p){if(p==='+JSON.stringify(checkpoint)+')process.exit(86)}})';
    assert.throws(() => execFileSync(process.execPath, ['-e', code], { stdio: 'pipe' }), e => e.status === 86);
    const journalPath = path.join(f.backupDir, 'retire-' + f.report.reportId, 'journal.json');
    f.lib.recoverRetirement({ ...f, journalPath, offline: true });
    const after = f.lib.inspectRetirement(f);
    assert.equal(after.counts.players, checkpoint === 'after-commit' ? 0 : 1);
    assert.equal(after.keptDigest, f.report.keptDigest);
    assert.equal(fs.existsSync(path.join(f.avatarDir, 'p1.png')), checkpoint !== 'after-commit');
  });
}

test('中文CLI默认只读；取消写入确认不改变数据', async t => {
  const f = await prepared(t); const reportPath = path.join(f.backupDir, 'report.json');
  const output = execFileSync(process.execPath, [CLI, '--db', f.dbPath, '--avatars', f.avatarDir, '--out', reportPath], { encoding: 'utf8' });
  assert.match(output, /只读盘点/); assert.doesNotMatch(output, /private-key|private-code|fixture@example/);
  const proof = path.join(f.backupDir, 'proof.json'); fs.writeFileSync(proof, JSON.stringify(f.args.backupProof));
  const cancelled = execFileSync(process.execPath, [CLI, '--apply', reportPath, '--proof', proof, '--backup-dir', f.backupDir, '--offline'], { input: '取消\n', encoding: 'utf8' });
  assert.match(cancelled, /取消/); assert.equal(f.lib.inspectRetirement(f).targetDigest, f.report.targetDigest);
});

test('恢复后的同份报告可重试，备份头像不被覆盖', async t => {
  const f = await prepared(t);
  assert.throws(() => f.lib.applyRetirement({ ...f.args, onCheckpoint(p) { if (p === 'before-commit') throw new Error('故障注入'); } }), /故障注入/);
  const journalPath = path.join(f.backupDir, 'retire-' + f.report.reportId, 'journal.json');
  assert.equal(f.lib.recoverRetirement({ ...f, journalPath, offline: true }).status, 'restored');
  assert.equal(f.lib.applyRetirement(f.args).status, 'applied');
  assert.equal(fs.readFileSync(path.join(path.dirname(journalPath), 'avatars/p1.png'), 'utf8'), 'owned-first');
});

test('SQL 外键错误回滚，并保全已转移的头像', async t => {
  const f = await fixture(t); const lib = api(); const db = open(f.dbPath);
  db.exec("CREATE TABLE keep_extra(game_id TEXT, player_id INTEGER, FOREIGN KEY(game_id,player_id) REFERENCES players(game_id,id)); INSERT INTO keep_extra VALUES('prisoner',1)"); db.close();
  const report = lib.inspectRetirement(f), dbBackupPath = await f.makeBackup();
  const args = { ...f, report, backupProof: { dbBackupPath, dbSha256: sha(dbBackupPath), integrity: 'ok', targetDigest: report.targetDigest, keptDigest: report.keptDigest }, confirmedReportId: report.reportId, offline: true };
  assert.throws(() => lib.applyRetirement(args));
  assert.equal(lib.inspectRetirement(f).targetDigest, report.targetDigest);
  assert.equal(fs.readFileSync(path.join(f.avatarDir, 'p1.png'), 'utf8'), 'owned-first');
});

test('数据库忽略删除时不得提交成功凭据，须回滚并恢复头像', async t => {
  const f = await fixture(t), lib = api(), db = open(f.dbPath);
  db.exec("CREATE TRIGGER keep_prisoner BEFORE DELETE ON players WHEN OLD.game_id='prisoner' BEGIN SELECT RAISE(IGNORE); END"); db.close();
  const report = lib.inspectRetirement(f), dbBackupPath = await f.makeBackup();
  const args = { ...f, report, backupProof: { dbBackupPath, dbSha256: sha(dbBackupPath), integrity: 'ok', targetDigest: report.targetDigest, keptDigest: report.keptDigest }, confirmedReportId: report.reportId, offline: true };
  assert.throws(() => lib.applyRetirement(args), /目标.*归零/);
  assert.equal(lib.inspectRetirement(f).targetDigest, report.targetDigest);
  assert.equal(fs.readFileSync(path.join(f.avatarDir, 'p1.png'), 'utf8'), 'owned-first');
  const checked = open(f.dbPath); assert.equal(checked.prepare("SELECT count(*) AS n FROM schema_migrations WHERE name LIKE 'retire_prisoner_v1:%'").get().n, 0); checked.close();
});

test('旧自增表可退出且保留游戏的序号、内容不变；中文工具可生成备份证明', async t => {
  const f = await fixture(t), lib = api(); const db = open(f.dbPath);
  db.exec('CREATE TABLE prisoner_api_keys(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT); INSERT INTO prisoner_api_keys(value) VALUES(\'private-key\')'); db.close();
  const report = lib.inspectRetirement(f), dbBackupPath = await f.makeBackup();
  const proofPath = path.join(f.backupDir, 'checked-proof.json');
  const output = execFileSync(process.execPath, [CLI, '--db', f.dbPath, '--avatars', f.avatarDir, '--verify-backup', dbBackupPath, '--proof-out', proofPath], { encoding: 'utf8' });
  assert.match(output, /备份核验通过/);
  assert.equal(lib.applyRetirement({ ...f, report, backupProof: JSON.parse(fs.readFileSync(proofPath)), confirmedReportId: report.reportId, offline: true }).status, 'applied');
  assert.equal(lib.inspectRetirement(f).keptDigest, report.keptDigest);
});
