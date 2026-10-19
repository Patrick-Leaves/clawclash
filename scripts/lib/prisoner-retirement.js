'use strict';
// 独立离线工具：绝不加载 db.js，不自动建库或迁移。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const TABLES = ['players', 'player_api_keys', 'player_code_versions', 'battles', 'hash_pairs'];
const LEGACY = ['prisoner_', 'legacy_prisoner_'].flatMap(p => ['bots', 'api_keys', 'code_versions', 'battles', 'hash_pair_scores'].map(n => p + n));
const RECEIPT = 'retire_prisoner_v1:';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = file => hash(fs.readFileSync(file));
function canonical(value) {
  if (typeof value === 'bigint') return JSON.stringify({ integer: value.toString() });
  if (value instanceof Uint8Array) return JSON.stringify({ bytes: Buffer.from(value).toString('base64') });
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
const identifier = name => '"' + name.replaceAll('"', '""') + '"';
function checkedPath(input, kind) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('必须使用绝对路径');
  const full = path.resolve(input);
  let cursor = full;
  while (true) {
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error('路径包含目录链接，已拒绝');
    const parent = path.dirname(cursor); if (cursor === parent) break; cursor = parent;
  }
  const stat = fs.lstatSync(full);
  if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) throw new Error('路径对象类型不符');
  if (fs.realpathSync(full).toLowerCase() !== full.toLowerCase()) throw new Error('路径包含链接或别名，已拒绝');
  return full;
}
function open(dbPath, readOnly = true) {
  checkedPath(dbPath, 'file');
  const db = new DatabaseSync(dbPath, { readOnly });
  db.function('canonical_email', { deterministic: true }, email => email.trim().toLowerCase());
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000');
  return db;
}
function rows(db, sql, args = []) {
  const statement = db.prepare(sql); statement.setReadBigInts(true); return statement.all(...args);
}
function tableNames(db) { return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name); }
function snapshot(db) {
  const names = tableNames(db), target = [], kept = [];
  for (const name of names) {
    let all = rows(db, 'SELECT * FROM ' + identifier(name));
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name=? AND type='table'").get(name).sql;
    if (name === 'schema_migrations') all = all.filter(r => !String(r.name).startsWith(RECEIPT));
    // DROP 自增旧表会由 SQLite 删除对应序号行；保留表序号完整纳入摘要，不手动重置。
    if (name === 'sqlite_sequence') all = all.filter(r => !LEGACY.includes(r.name));
    const sorted = items => items.map(canonical).sort();
    if (LEGACY.includes(name)) target.push([name, schema, sorted(all)]);
    else if (TABLES.includes(name) && all.every(r => Object.hasOwn(r, 'game_id'))) {
      target.push([name, sorted(all.filter(r => r.game_id === 'prisoner'))]);
      kept.push([name, schema, sorted(all.filter(r => r.game_id !== 'prisoner'))]);
    } else kept.push([name, schema, sorted(all)]);
  }
  return { targetDigest: hash(canonical(target)), keptDigest: hash(canonical(kept)) };
}
function reportId(report) { const { reportId: ignored, ...body } = report; return hash(canonical(body)); }
function inspectWith(db, { dbPath, avatarDir, approvedOrphans = [] }) {
  const names = tableNames(db), unknowns = [], counts = {}, owned = new Set(), retained = new Set();
  const legacyTables = names.filter(n => LEGACY.includes(n));
  const legacyCounts = Object.fromEntries(legacyTables.map(name => [name, db.prepare('SELECT count(*) AS n FROM ' + identifier(name)).get().n]));
  const columns = table => db.prepare('PRAGMA table_info(' + identifier(table) + ')').all().map(c => c.name);
  for (const table of TABLES) {
    if (!names.includes(table) || !columns(table).includes('game_id')) { counts[table] = 0; unknowns.push('统一数据结构待核：' + table); }
    else counts[table] = db.prepare('SELECT count(*) AS n FROM ' + identifier(table) + " WHERE game_id='prisoner'").get().n;
  }
  if (!names.includes('schema_migrations')) unknowns.push('旧版数据库待核，须先在副本演练升级');
  for (const name of names) {
    if (/^(legacy_)?prisoner_/i.test(name) && !LEGACY.includes(name)) unknowns.push('未知囚徒表待核：' + name);
    for (const fk of db.prepare('PRAGMA foreign_key_list(' + identifier(name) + ')').all()) {
      if (!legacyTables.includes(name) && legacyTables.includes(fk.table)) unknowns.push('保留表存在外键引用，待核：' + name);
    }
    if (!columns(name).includes('avatar')) continue;
    for (const row of db.prepare('SELECT * FROM ' + identifier(name)).all()) {
      if (typeof row.avatar !== 'string' || !row.avatar.startsWith('upload:')) continue;
      const file = row.avatar.slice(7).split('?')[0];
      const target = legacyTables.includes(name) || (name === 'players' && row.game_id === 'prisoner');
      if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/.test(file)) { unknowns.push('头像引用路径异常，待核'); continue; }
      (target ? owned : retained).add(file);
    }
  }
  const approved = new Set(approvedOrphans);
  for (const file of approved) if (!/^p[0-9]+\.(png|jpg)$/.test(file)) unknowns.push('孤立头像批准路径异常，待核');
  const files = [];
  for (const entry of fs.readdirSync(avatarDir, { withFileTypes: true })) {
    const file = entry.name;
    if (!owned.has(file) && !/^p[0-9]+\.(png|jpg)$/.test(file)) continue;
    if (!entry.isFile() || entry.isSymbolicLink()) { unknowns.push('头像不是普通文件或为链接，待核：' + file); continue; }
    if (retained.has(file)) { unknowns.push('头像仍被保留游戏引用，待核：' + file); continue; }
    const ok = owned.has(file) || approved.has(file);
    if (!ok) unknowns.push('孤立头像归属待核：' + file);
    files.push({ relativePath: file, sha256: fileHash(path.join(avatarDir, file)), approved: ok });
  }
  for (const file of owned) if (!fs.existsSync(path.join(avatarDir, file))) unknowns.push('引用头像缺失，待核：' + file);
  for (const file of approved) if (!fs.existsSync(path.join(avatarDir, file))) unknowns.push('批准头像缺失，待核：' + file);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const report = { format: 1, target: 'prisoner', dbPath, avatarDir, counts, legacyTables, legacyCounts, files, ...snapshot(db), approvedOrphans: [...approved].sort(), unknowns: [...new Set(unknowns)].sort() };
  report.reportId = reportId(report); return report;
}
function inspectRetirement(options) {
  const dbPath = checkedPath(options.dbPath, 'file'), avatarDir = checkedPath(options.avatarDir, 'dir');
  const db = open(dbPath);
  try { db.exec('BEGIN'); return inspectWith(db, { ...options, dbPath, avatarDir }); }
  finally { db.close(); }
}
function integrity(db) {
  const result = db.prepare('PRAGMA integrity_check').all();
  if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') throw new Error('数据库完整性检查未通过');
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('数据库存在外键异常，待核');
}
function backupCheck(proof, report) {
  if (!proof || proof.integrity !== 'ok') throw new Error('备份证明缺失');
  let backup;
  try {
    const file = checkedPath(proof.dbBackupPath, 'file');
    const sourceStat = fs.statSync(report.dbPath, { bigint: true }), backupStat = fs.statSync(file, { bigint: true });
    if (file === report.dbPath || (sourceStat.dev === backupStat.dev && sourceStat.ino === backupStat.ino) || fileHash(file) !== proof.dbSha256) throw new Error();
    backup = open(file); integrity(backup);
    const state = snapshot(backup);
    if (state.targetDigest !== report.targetDigest || state.keptDigest !== report.keptDigest || state.targetDigest !== proof.targetDigest || state.keptDigest !== proof.keptDigest) throw new Error();
  } catch { throw new Error('备份校验失败：须提供停服后的一致备份'); }
  finally { if (backup) backup.close(); }
}
function createBackupProof({ dbPath, avatarDir, dbBackupPath }) {
  const report = inspectRetirement({ dbPath, avatarDir });
  const proof = { dbBackupPath: checkedPath(dbBackupPath, 'file'), dbSha256: fileHash(dbBackupPath), integrity: 'ok', targetDigest: report.targetDigest, keptDigest: report.keptDigest };
  backupCheck(proof, report); return proof;
}
function privateBackupDir(backupDir, avatarDir) {
  const full = checkedPath(backupDir, 'dir');
  const publicRoot = path.basename(avatarDir) === 'avatars' && path.basename(path.dirname(avatarDir)) === 'public' ? path.dirname(avatarDir) : avatarDir;
  if (full === publicRoot || full.startsWith(publicRoot + path.sep)) throw new Error('备份必须放在网页访问范围之外');
  return full;
}
function writeJournal(file, data) {
  const temporary = file + '.tmp';
  if (fs.existsSync(temporary)) checkedPath(temporary, 'file');
  const fd = fs.openSync(temporary, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}
function hasReceipt(db, id) { return !!db.prepare('SELECT 1 FROM schema_migrations WHERE name=?').get(RECEIPT + id); }
function emptyTarget(report) { return Object.values(report.counts).every(n => n === 0) && !report.legacyTables.length; }
function restoreFiles(journal) {
  for (const file of journal.report.files) {
    const source = path.join(journal.avatarDir, file.relativePath), saved = path.join(path.dirname(journal.journalPath), 'avatars', file.relativePath);
    if (fs.existsSync(source)) { checkedPath(source, 'file'); if (fileHash(source) !== file.sha256) throw new Error('原头像发生变化，恢复已中止'); continue; }
    checkedPath(saved, 'file');
    if (fileHash(saved) !== file.sha256) throw new Error('头像备份校验失败');
    fs.copyFileSync(saved, source, fs.constants.COPYFILE_EXCL);
  }
}
function applyRetirement(options) {
  const { report, backupProof, confirmedReportId, offline, onCheckpoint = () => {} } = options;
  if (offline !== true) throw new Error('必须先停服并提供明确停服声明');
  if (!report || report.format !== 1 || report.target !== 'prisoner' || reportId(report) !== report.reportId) throw new Error('报告内容校验失败');
  if (confirmedReportId !== report.reportId) throw new Error('确认编号不匹配');
  if (report.unknowns.length || report.files.some(f => !f.approved)) throw new Error('存在待核资产，拒绝清理');
  const dbPath = checkedPath(options.dbPath, 'file'), avatarDir = checkedPath(options.avatarDir, 'dir');
  if (dbPath !== report.dbPath || avatarDir !== report.avatarDir) throw new Error('报告路径不匹配');
  const backupDir = privateBackupDir(options.backupDir, avatarDir);
  const runDir = path.join(backupDir, 'retire-' + report.reportId), journalPath = path.join(runDir, 'journal.json');
  const db = open(dbPath, false); let transaction = false, committed = false, journal;
  try {
    const current = () => inspectWith(db, { dbPath, avatarDir, approvedOrphans: report.approvedOrphans });
    if (hasReceipt(db, report.reportId)) {
      const after = current();
      if (!emptyTarget(after) || report.files.some(f => fs.existsSync(path.join(avatarDir, f.relativePath))) || after.keptDigest !== report.keptDigest) throw new Error('已提交结果不一致，须恢复核验');
      return { status: 'unchanged', journalPath };
    }
    if (current().reportId !== report.reportId) throw new Error('盘点已变化，须重新盘点和确认');
    backupCheck(backupProof, report);
    integrity(db);
    db.exec('BEGIN IMMEDIATE'); transaction = true;
    if (current().reportId !== report.reportId) throw new Error('盘点已变化，须重新盘点和确认');
    if (fs.existsSync(runDir)) {
      checkedPath(runDir, 'dir');
      if (fs.existsSync(journalPath)) {
        checkedPath(journalPath, 'file');
        const previous = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
        if (previous.phase !== 'restored' || !previous.report || previous.report.reportId !== report.reportId || reportId(previous.report) !== report.reportId) throw new Error('存在中断记录，须先执行恢复核验');
      }
    } else fs.mkdirSync(runDir, { mode: 0o700 });
    const savedDir = path.join(runDir, 'avatars');
    if (!fs.existsSync(savedDir)) fs.mkdirSync(savedDir, { mode: 0o700 });
    checkedPath(savedDir, 'dir');
    journal = { format: 1, dbPath, avatarDir, backupDir, journalPath, report, backupProof, phase: 'prepared' };
    writeJournal(journalPath, journal);
    onCheckpoint('before-avatar-copy');
    for (const file of report.files) {
      const source = checkedPath(path.join(avatarDir, file.relativePath), 'file'), saved = path.join(savedDir, file.relativePath);
      if (fileHash(source) !== file.sha256) throw new Error('盘点已变化：头像内容变化');
      journal.phase = 'copy:' + file.relativePath; writeJournal(journalPath, journal);
      if (fs.existsSync(saved)) { checkedPath(saved, 'file'); if (fileHash(saved) !== file.sha256) throw new Error('已有头像备份校验失败'); }
      else fs.copyFileSync(source, saved, fs.constants.COPYFILE_EXCL);
      if (fileHash(saved) !== file.sha256) throw new Error('头像备份校验失败');
      journal.phase = 'remove:' + file.relativePath; writeJournal(journalPath, journal);
      fs.unlinkSync(source);
    }
    for (const table of ['hash_pairs', 'battles', 'player_code_versions', 'player_api_keys', 'players']) db.prepare('DELETE FROM ' + table + " WHERE game_id='prisoner'").run();
    // 仅删清单旧表，外键子表优先；循环依赖不禁约束，直接拒绝。
    const remaining = new Set(report.legacyTables);
    while (remaining.size) {
      const ready = [...remaining].filter(parent => ![...remaining].some(child => child !== parent && db.prepare('PRAGMA foreign_key_list(' + identifier(child) + ')').all().some(fk => fk.table === parent)));
      if (!ready.length) throw new Error('旧表外键循环，待核');
      for (const table of ready) { db.exec('DROP TABLE ' + identifier(table)); remaining.delete(table); }
    }
    const after = inspectWith(db, { dbPath, avatarDir });
    if (!emptyTarget(after) || after.files.length || after.unknowns.length || report.files.some(f => fs.existsSync(path.join(avatarDir, f.relativePath)))) throw new Error('清理目标未全部归零，已中止并回滚');
    db.prepare('INSERT INTO schema_migrations(name,applied_at) VALUES(?,?)').run(RECEIPT + report.reportId, Date.now());
    if (snapshot(db).keptDigest !== report.keptDigest) throw new Error('保留资产摘要变化，清理已中止');
    integrity(db);
    journal.phase = 'ready-to-commit'; writeJournal(journalPath, journal);
    onCheckpoint('before-commit');
    db.exec('COMMIT'); transaction = false; committed = true;
    onCheckpoint('after-commit');
    journal.phase = 'committed'; writeJournal(journalPath, journal);
    return { status: 'applied', journalPath };
  } catch (error) {
    if (transaction) db.exec('ROLLBACK');
    if (journal && !committed) {
      try { restoreFiles(journal); journal.phase = 'restored'; writeJournal(journalPath, journal); }
      catch { throw new Error('清理失败且头像恢复未完成：请保持停服，按中断记录恢复'); }
    }
    throw error;
  } finally { db.close(); }
}
function recoverRetirement(options) {
  if (options.offline !== true) throw new Error('恢复前必须停服');
  const dbPath = checkedPath(options.dbPath, 'file'), avatarDir = checkedPath(options.avatarDir, 'dir');
  const backupDir = privateBackupDir(options.backupDir, avatarDir), journalPath = checkedPath(options.journalPath, 'file');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  const report = journal.report;
  if (!report || !/^[a-f0-9]{64}$/.test(report.reportId) || reportId(report) !== report.reportId || report.files.some(f => !/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/.test(f.relativePath)) || journalPath !== path.join(backupDir, 'retire-' + report.reportId, 'journal.json') || journal.dbPath !== dbPath || journal.avatarDir !== avatarDir || journal.backupDir !== backupDir || journal.journalPath !== journalPath || report.dbPath !== dbPath || report.avatarDir !== avatarDir) throw new Error('中断记录路径或报告校验失败');
  const db = open(dbPath);
  try {
    const committed = hasReceipt(db, report.reportId), state = snapshot(db);
    if (state.keptDigest !== report.keptDigest) throw new Error('保留数据已变化，请保持停服并人工核验');
    if (committed) {
      const after = inspectWith(db, { dbPath, avatarDir });
      if (!emptyTarget(after) || report.files.some(f => fs.existsSync(path.join(avatarDir, f.relativePath)))) throw new Error('已提交结果异常，请保持停服');
      journal.phase = 'committed';
    } else {
      if (state.targetDigest !== report.targetDigest) throw new Error('未提交数据库状态异常，请保持停服');
      restoreFiles(journal); journal.phase = 'restored';
    }
    integrity(db); writeJournal(journalPath, journal);
    return { status: committed ? 'applied' : 'restored', journalPath };
  } finally { db.close(); }
}
module.exports = { inspectRetirement, applyRetirement, recoverRetirement, createBackupProof };
