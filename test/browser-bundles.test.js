'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startApp } = require('./helpers/app');

const gameIds = ['clawclash', 'darkchess', 'reversi', 'wizard'];
const retired = ['/game-rules.js', '/builtin-bots.js', '/darkchess-bots.js', '/reversi-bots.js', '/wizard-engine.js'];
const serverModules = {
  clawclash: ['rules_core.js', 'engine_quota.js', 'training_bots.js', 'builtins.js'],
  darkchess: ['rules_core.js', 'engine.js', 'training_bots.js', 'builtins.js'],
  reversi: ['rules_core.js', 'engine.js', 'training_bots.js', 'builtins.js'],
  wizard: ['fixed.js', 'engine.js', 'spellbook.js', 'training_bots.js', 'replay_validate.js'],
};

test('四款游戏的公开页面和游戏清单只加载本游戏界面脚本', async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(base + '/api/games');
  assert.equal(response.status, 200);
  const { games } = await response.json();
  assert.deepEqual(games.map((game) => game.id), gameIds);
  for (const { id, scripts } of games) {
    assert.ok(scripts.includes('/games/' + id + '/app.js'));
    assert.ok(scripts.every((script) => script.startsWith('/games/' + id + '/')));
    const page = await fetch(base + '/g/' + id);
    assert.equal(page.status, 200);
    const html = await page.text();
    for (const path of retired) assert.ok(!html.includes(path), id + ' should no longer request ' + path);
    for (const src of scripts) {
      assert.ok(html.includes('<script src="' + src + '"></script>'));
      const file = await fetch(base + src);
      assert.equal(file.status, 200, src);
      assert.match(file.headers.get('content-type'), /^text\/javascript/);
      new vm.Script(await file.text(), { filename: src });
    }
  }
});

test('未登录不能直接下载任何一款的规则引擎和训练棋手', async (t) => {
  const { base } = await startApp(t);
  for (const path of retired) {
    const response = await fetch(base + path + '?old-cache=1', { headers: { 'If-None-Match': '"old-bundle"' } });
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('etag'), null);
  }
  for (const [gameId, files] of Object.entries(serverModules)) {
    for (const name of files) {
      const path = '/games/' + gameId + '/engine/' + name;
      assert.equal((await fetch(base + path)).status, 404, path);
    }
  }
});
