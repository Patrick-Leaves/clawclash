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
      assert.ok(html.includes('<script src="' + src + '?v='));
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

test('首页和四款游戏只执行经签名的脚本，协商缓存保留安全响应头', async (t) => {
  const { base } = await startApp(t);
  const { createHash } = require('node:crypto');
  const { games } = await (await fetch(base + '/api/games')).json();
  const home = { url: '/', scripts: [] };
  const pages = [home, { ...home, url: '/index.html' },
    ...games.map(game => ({ url: '/g/' + game.id, scripts: game.scripts }))];

  for (const page of pages) {
    const r = await fetch(base + page.url);
    assert.equal(r.status, 200, page.url);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    const permissions = r.headers.get('permissions-policy') || '';
    for (const permission of ['camera=()', 'microphone=()', 'geolocation=()', 'fullscreen=(self)']) {
      assert.ok(permissions.includes(permission), page.url + ' ' + permission);
    }
    const csp = r.headers.get('content-security-policy');
    assert.ok(csp, page.url + ' 须下发强制策略');
    assert.equal(r.headers.get('content-security-policy-report-only'), null);
    assert.match(csp, /(?:^|; )script-src-attr 'none'(?:;|$)/);
    assert.match(csp, /(?:^|; )object-src 'none'(?:;|$)/);
    assert.match(csp, /(?:^|; )base-uri 'none'(?:;|$)/);
    const scriptSrc = csp.match(/(?:^|; )script-src ([^;]+)/)?.[1];
    assert.ok(scriptSrc, page.url);
    const hash = (bytes) => 'sha384-' + createHash('sha384').update(bytes).digest('base64');
    const html = await r.text();
    const signed = [...html.matchAll(/<script src="([^"]+)" integrity="([^"]+)"><\/script>/g)];
    assert.deepEqual(signed.map((entry) => new URL(entry[1], base).pathname), ['/platform.js', ...page.scripts]);
    const expected = [hash(html.match(/<script>(window\.__PAGE__=[^<]+)<\/script>/)?.[1])];
    for (const [, src, sri] of signed) {
      const url = new URL(src, base);
      assert.equal(url.searchParams.get('v'), sri.slice('sha384-'.length));
      const script = await fetch(url);
      assert.equal(script.status, 200, src);
      assert.equal(sri, hash(Buffer.from(await script.arrayBuffer())), src);
      expected.push(sri);
    }
    assert.deepEqual(scriptSrc.split(' ').sort(), expected.map((value) => "'" + value + "'").sort());
    const etag = r.headers.get('etag');
    assert.ok(etag, page.url);
    const cached = await fetch(base + page.url, { headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304, page.url);
    assert.equal(cached.headers.get('content-security-policy'), csp);
    assert.equal(cached.headers.get('permissions-policy'), permissions);
    assert.equal(cached.headers.get('cache-control'), 'no-cache');
  }

  for (const url of ['/game.html', '/fragments/shared_modals.html', '/games/wizard/panel.html']) {
    const r = await fetch(base + url);
    assert.equal(r.status, 200, url);
    assert.match(r.headers.get('content-security-policy') || '', /(?:^|; )script-src 'none'(?:;|$)/, url);
  }

  const leaderboard = await fetch(base + '/api/games/wizard/leaderboard');
  assert.match(leaderboard.headers.get('cache-control') || '', /^public, max-age=\d+, stale-while-revalidate=60$/);
  assert.equal(leaderboard.headers.get('content-security-policy'), null);
});
