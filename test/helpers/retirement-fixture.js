'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { startApp } = require('./app');

function open(file, options = {}) {
  const db = new DatabaseSync(file, options);
  db.function('canonical_email', { deterministic: true }, email => email.trim().toLowerCase());
  db.exec('PRAGMA foreign_keys=ON');
  return db;
}
async function fixture(t) {
  const app = await startApp(t); await app.stop();
  const avatarDir = path.join(app.dir, 'avatars'); fs.mkdirSync(avatarDir);
  const backupDir = path.join(app.dir, 'backups'); fs.mkdirSync(backupDir);
  const db = open(app.dbFile);
  db.prepare('INSERT INTO accounts(id,nickname,email,password_hash,email_verified,created_at) VALUES(1,?,?,?,?,1)').run('fixture', 'fixture@example.test', 'private-password-fixture', 1);
  for (const game of ['clawclash', 'darkchess', 'prisoner']) {
    db.prepare('INSERT INTO players(game_id,id,account_id,name,avatar,current_version,rp,created_at) VALUES(?,1,1,?,?,1,77,1)').run(game, game, game === 'prisoner' ? 'upload:p1.png?v=1' : 'preset:1');
    db.prepare('INSERT INTO player_api_keys(game_id,player_id,key_hash,key_prefix,key_plain,created_at) VALUES(?,1,?,?,?,1)').run(game, 'hash-' + game, 'prefix', 'private-key-' + game);
    db.prepare("INSERT INTO player_code_versions(game_id,player_id,version,code,code_hash,smoke_status,created_at) VALUES(?,1,1,?,?,'passed',1)").run(game, 'private-code-' + game, 'code-hash-' + game);
    db.prepare("INSERT INTO battles(game_id,url_id,challenger_id,challenged_id,result,ext,blob,played_at) VALUES(?,?,1,1,'draw',?,?,1)").run(game, game + '-battle', '{"private":"ext"}', Buffer.from('private-blob-' + game));
    db.prepare('INSERT INTO hash_pairs(game_id,player_id,my_hash,opp_hash,used_count) VALUES(?,1,?,?,3)').run(game, 'my-' + game, 'opp-' + game);
  }
  for (const table of ['matches', 'darkchess_matches']) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().filter(c => c.name !== 'id' && c.notnull && c.dflt_value === null);
    const names = columns.map(c => c.name);
    db.prepare('INSERT INTO ' + table + '(' + names.join(',') + ') VALUES(' + names.map(() => '?').join(',') + ')').run(...columns.map(c => /INT/.test(c.type) ? 1 : 'fixture-' + c.name));
  }
  for (const prefix of ['prisoner_', 'legacy_prisoner_']) {
    db.exec('CREATE TABLE ' + prefix + 'bots(id INTEGER PRIMARY KEY, avatar TEXT); INSERT INTO ' + prefix + "bots VALUES(1,'upload:p2.jpg')");
  }
  db.close();
  fs.writeFileSync(path.join(avatarDir, 'p1.png'), 'owned-first'); fs.writeFileSync(path.join(avatarDir, 'p2.jpg'), 'owned-old');
  fs.writeFileSync(path.join(avatarDir, 'd1.png'), 'keep-dark');
  async function makeBackup(file = path.join(backupDir, 'before.db')) {
    const source = open(app.dbFile); try { await backup(source, file); } finally { source.close(); }
    return file;
  }
  return { dbPath: app.dbFile, avatarDir, backupDir, makeBackup };
}
module.exports = { fixture, open };
