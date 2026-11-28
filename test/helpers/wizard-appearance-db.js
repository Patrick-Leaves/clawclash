'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function isolateWizardAvatars(t, server, count) {
  const firstId = randomInt(100_000_000, 900_000_000);
  const directory = path.resolve(__dirname, '../../public/avatars');
  const avatarPath = id => path.join(directory, `w${id}.png`);
  const paths = Array.from({ length: count }, (_, index) => firstId + index)
    .flatMap(id => [avatarPath(id), path.join(directory, `w${id}.jpg`)]);
  if (paths.some(file => fs.existsSync(file))) throw new Error('测试头像文件名已被占用');
  const db = new DatabaseSync(server.dbFile);
  try {
    db.prepare('INSERT INTO accounts(id, nickname, email, password_hash, created_at) VALUES(-1, ?, ?, ?, 0)')
      .run('测试编号', 'wizard-id-reservation@test.dev', 'fixture');
    db.prepare('INSERT INTO players(game_id, id, account_id, name, created_at) VALUES(?, ?, -1, ?, 0)')
      .run('wizard', firstId - 1, '测试编号');
  } finally {
    db.close();
  }
  t.after(() => { for (const file of paths) if (fs.existsSync(file)) fs.unlinkSync(file); });
  return { avatarPath, releaseReservation() {
    const connection = new DatabaseSync(server.dbFile);
    try {
      connection.prepare("DELETE FROM players WHERE game_id='wizard' AND id=? AND account_id=-1").run(firstId - 1);
      connection.prepare('DELETE FROM accounts WHERE id=-1').run();
    } finally {
      connection.close();
    }
  } };
}

module.exports = { isolateWizardAvatars };
