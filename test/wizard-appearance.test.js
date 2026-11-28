'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { startApp } = require('./helpers/app');
const { isolateWizardAvatars } = require('./helpers/wizard-appearance-db');
const { parsePng } = require('../games/wizard/pixel_validate');
const { dataUrl, png } = require('./helpers/wizard-png');

async function api(base, method, url, { cookie, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json; try { json = await r.json(); } catch {}
  return { status: r.status, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}

async function owner(base, { name = '手绘巫师', appearance = { kind: 'preset', preset: 1 } } = {}) {
  const email = `look-${Date.now()}-${Math.random().toString(16).slice(2)}@test.dev`;
  const nickname = `外观${Math.random().toString(36).slice(2, 7)}`;
  const sent = await api(base, 'POST', '/api/account/register', { body: { registrationProtocol: 'email-code-v1', nickname, email, password: 'password123' } });
  const verified = await api(base, 'POST', '/api/account/verify-code', { body: { email, registrationId: sent.json.registrationId, code: sent.json.devCode } });
  assert.equal(verified.status, 201);
  const cookie = verified.cookie;
  const created = await api(base, 'POST', '/api/games/wizard/create', { cookie, body: { name, appearance } });
  if (created.status !== 201) throw new Error(`创建失败 ${created.status}: ${JSON.stringify(created.json)}`);
  const prompt = await api(base, 'GET', '/api/games/wizard/me/prompt', { cookie });
  return { cookie, id: created.json.wizardId, key: prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/)[0] };
}

test('手绘外观创建和一次性补选生成不同肖像，保留锁定与回滚', { timeout: 60000 }, async t => {
  const srv = await startApp(t);
  const { base } = srv;
  const { avatarPath } = isolateWizardAvatars(t, srv, 1);
  const user = await owner(base, { appearance: { kind: 'preset', preset: 1 } });
  const endpoint = '/api/games/wizard/players/' + user.id + '/appearance';
  const choose = '/api/games/wizard/me/appearance/preset';
  const expected = preset => ({ ok: true, kind: 'preset', preset });
  const before = await api(base, 'GET', '/api/games/wizard/players/' + user.id + '/spells');
  assert.deepEqual((await api(base, 'GET', endpoint)).json, expected(1));
  assert.equal((await api(base, 'GET', '/api/games/wizard/players/99999/appearance')).status, 404);
  assert.equal((await api(base, 'POST', choose, { cookie: user.cookie, body: { preset: 12 } })).status, 409);

  const me = await api(base, 'GET', '/api/games/wizard/me', { cookie: user.cookie });
  assert.ok(me.json.wizard.avatar.startsWith('upload:w' + user.id + '.png?v='));
  const originalBytes = fs.readFileSync(avatarPath(user.id));
  const avatar = parsePng(originalBytes);
  assert.deepEqual([avatar.width, avatar.height], [48, 48]);
  assert.ok(avatar.colors > 16, '头像来自手绘肖像，保留颜色');

  const inspect = new DatabaseSync(srv.dbFile);
  try {
    // 仅测试数据库。模拟旧开发记录中遗留的上传字段，公开读取应只给默认手绘。
    inspect.prepare("UPDATE wizard_appearance SET kind='upload', preset=NULL, sprite=? WHERE player_id=?").run(dataUrl(), user.id);
    assert.deepEqual((await api(base, 'GET', endpoint)).json, expected(1));
    assert.equal((await api(base, 'GET', '/api/games/wizard/players/' + user.id + '/sprite')).status, 404);
    inspect.prepare('DELETE FROM wizard_appearance WHERE player_id=?').run(user.id);
    for (const preset of [0, 13, 2.5, '3']) {
      const invalid = await api(base, 'POST', choose, { cookie: user.cookie, body: { preset } });
      assert.equal(invalid.status, 400);
    }
    for (const auth of [{ bearer: user.key }, {}]) {
      assert.equal((await api(base, 'POST', choose, { ...auth, body: { preset: 12 } })).status, 401);
    }

    inspect.exec("CREATE TRIGGER fail_wizard_appearance BEFORE INSERT ON wizard_appearance BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    const failed = await api(base, 'POST', choose, { cookie: user.cookie, body: { preset: 12 } });
    inspect.exec('DROP TRIGGER fail_wizard_appearance');
    assert.equal(failed.status, 500);
    assert.deepEqual(fs.readFileSync(avatarPath(user.id)), originalBytes, '数据库保存失败后保留旧头像');
    assert.deepEqual((await api(base, 'GET', endpoint)).json, expected(1));

    const good = await api(base, 'POST', choose, { cookie: user.cookie, body: { preset: 12 } });
    assert.equal(good.status, 200);
    assert.deepEqual((await api(base, 'GET', endpoint)).json, expected(12));
    assert.notDeepEqual(fs.readFileSync(avatarPath(user.id)), originalBytes);
    const row = inspect.prepare('SELECT kind, preset, sprite FROM wizard_appearance WHERE player_id=?').get(user.id);
    assert.deepEqual({ ...row }, { kind: 'preset', preset: 12, sprite: null });
    assert.equal((await api(base, 'POST', choose, { cookie: user.cookie, body: { preset: 5 } })).status, 409);
  } finally {
    inspect.close();
  }
  assert.deepEqual((await api(base, 'GET', '/api/games/wizard/players/' + user.id + '/spells')).json, before.json);
});

test('游戏 PNG 静态路由：固定 sprites 目录、单层文件名及路径穿越保护', async (t) => {
  const { base } = await startApp(t);
  const favicon = await fetch(base + '/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers.get('content-type'), 'image/svg+xml');
  const r = await fetch(base + '/games/wizard/sprites/wizard-handpainted-01.png');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()).subarray(0, 8), png().subarray(0, 8));
  for (const p of ['/games/missing/sprites/wizard-handpainted-01.png', '/games/wizard/sprites/sub/wizard-handpainted-01.png', '/games/wizard/%2e%2e%2fserver.js', '/games/wizard/sprites/%2e%2e%2fserver.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
