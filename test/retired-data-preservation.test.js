'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, open } = require('./helpers/retirement-fixture');
const { startApp } = require('./helpers/app');

test('两游戏版本启动和重启保留所有账号、棋谱及尚未批准清理的囚徒历史数据', async t => {
  const f = await fixture(t);
  function snapshot() {
    const db = open(f.dbPath, { readOnly: true });
    try {
      return Object.fromEntries(['accounts', 'players', 'player_api_keys', 'player_code_versions', 'battles', 'hash_pairs', 'matches', 'darkchess_matches', 'prisoner_bots', 'legacy_prisoner_bots'].map(table => [table, db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()]));
    } finally { db.close(); }
  }
  const before = snapshot();
  for (let i = 0; i < 2; i++) {
    const app = await startApp(t, { dbFile: f.dbPath });
    const json = await (await fetch(app.base + '/api/games')).json();
    assert.deepEqual(json.games.map(g => g.id), ['clawclash', 'darkchess', 'reversi', 'wizard']);
    await app.stop(); assert.deepEqual(snapshot(), before);
  }
});
