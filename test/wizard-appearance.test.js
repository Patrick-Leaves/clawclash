'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startApp } = require('./helpers/app');
const { dataUrl, png } = require('./helpers/wizard-png');

async function api(base, method, url, { cookie, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json; try { json = await r.json(); } catch {}
  return { status: r.status, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
async function owner(base) {
  const email = `look-${Date.now()}@test.dev`;
  const sent = await api(base, 'POST', '/api/account/register', { body: { registrationProtocol: 'email-code-v1', nickname: '外观测试', email, password: 'password123' } });
  const verified = await api(base, 'POST', '/api/account/verify-code', { body: { email, registrationId: sent.json.registrationId, code: sent.json.devCode } });
  assert.equal(verified.status, 201);
  const cookie = verified.cookie;
  const created = await api(base, 'POST', '/api/games/wizard/create', { cookie, body: { name: '像素巫师' } });
  assert.equal(created.status, 201);
  const prompt = await api(base, 'GET', '/api/games/wizard/me/prompt', { cookie });
  return { cookie, id: created.json.wizardId, key: prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/)[0] };
}

test('巫师外观：公开默认、预设、PNG 上传、人类权限与方形头像', { timeout: 60000 }, async (t) => {
  const srv = await startApp(t), user = await owner(srv.base), base = srv.base;
  const endpoint = `/api/games/wizard/players/${user.id}/appearance`;
  const avatarPaths = ['png', 'jpg'].map((ext) => path.join(__dirname, '../public/avatars', `w${user.id}.${ext}`));
  const backups = avatarPaths.map((p) => fs.existsSync(p) ? fs.readFileSync(p) : null);
  t.after(() => avatarPaths.forEach((p, i) => { if (backups[i]) fs.writeFileSync(p, backups[i]); else if (fs.existsSync(p)) fs.unlinkSync(p); }));
  const before = await api(base, 'GET', `/api/games/wizard/players/${user.id}/spells`);
  const appearance = await api(base, 'GET', endpoint);
  assert.equal(appearance.status, 200);
  assert.equal(appearance.json.kind, 'preset'); assert.equal(appearance.json.preset, 1);
  assert.equal((await api(base, 'GET', '/api/games/wizard/players/99999/appearance')).status, 404);

  await t.test('预设 1..12 可设置，并同步方形榜单头像', async () => {
    const changed = await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: user.cookie, body: { preset: 12 } });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    assert.equal((await api(base, 'GET', endpoint)).json.preset, 12);
    for (const preset of [0, 13, 1.2, '2']) assert.equal((await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: user.cookie, body: { preset } })).status, 400);
    const me = await api(base, 'GET', '/api/games/wizard/me', { cookie: user.cookie });
    assert.match(me.json.wizard.avatar, new RegExp(`^upload:w${user.id}\\.png\\?v=`));
    const b = fs.readFileSync(avatarPaths[0]); assert.equal(b.readUInt32BE(16), 48); assert.equal(b.readUInt32BE(20), 48);
  });
  await t.test('Agent 与未登录写请求一律 401', async () => {
    for (const suffix of ['preset', 'upload']) for (const auth of [{ bearer: user.key }, {}]) {
      assert.equal((await api(base, 'POST', '/api/games/wizard/me/appearance/' + suffix, { ...auth, body: { preset: 2, spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } })).status, 401);
    }
  });
  await t.test('合法上传生效，公开立绘有 ETag 且不可缓存旧图', async () => {
    const uploaded = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: user.cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
    const a = (await api(base, 'GET', endpoint)).json;
    assert.equal(a.kind, 'upload'); assert.equal(a.preset, null); assert.match(a.spriteUrl, /\/sprite/);
    assert.equal(Object.hasOwn(a, 'sprite'), false, '公开外观不返回数据库字段');
    const r = await fetch(base + a.spriteUrl); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(r.headers.get('cache-control'), 'no-cache'); assert.ok(r.headers.get('etag'));
    const buf = Buffer.from(await r.arrayBuffer()); assert.equal(buf.readUInt32BE(16), 32); assert.equal(buf.readUInt32BE(20), 48);
    const cached = await fetch(base + a.spriteUrl, { headers: { 'If-None-Match': r.headers.get('etag') } }); assert.equal(cached.status, 304);
    const inspect = new DatabaseSync(srv.dbFile); const row = inspect.prepare('SELECT * FROM wizard_appearance WHERE player_id=?').get(user.id); inspect.close();
    assert.equal(row.kind, 'upload'); assert.match(row.sprite, /^data:image\/png;base64,/);
  });
  await t.test('错格式、方图、31×48、17 色与不合格方形头像被拒，原外观保留', async () => {
    for (const spriteDataUrl of ['data:image/svg+xml;base64,PHN2Zz4=', dataUrl(48, 48), dataUrl(31, 48), dataUrl(32, 48, 17)]) {
      const bad = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: user.cookie, body: { spriteDataUrl, avatarDataUrl: dataUrl(48, 48) } });
      assert.equal(bad.status, 400); assert.ok(bad.json.error.length > 2);
    }
    const badAvatar = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: user.cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(32, 48) } });
    assert.equal(badAvatar.status, 400);
    assert.equal((await api(base, 'GET', endpoint)).json.kind, 'upload');
  });
  await t.test('存储失败时保留旧头像和旧外观', async () => {
    const oldAvatar = fs.readFileSync(avatarPaths[0]);
    const inspect = new DatabaseSync(srv.dbFile);
    inspect.exec("CREATE TRIGGER fail_wizard_appearance BEFORE INSERT ON wizard_appearance BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    const failed = await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: user.cookie, body: { preset: 5 } });
    inspect.exec('DROP TRIGGER fail_wizard_appearance'); inspect.close();
    assert.equal(failed.status, 500);
    assert.deepEqual(fs.readFileSync(avatarPaths[0]), oldAvatar, '数据库保存失败也要恢复图片文件');
    assert.equal((await api(base, 'GET', endpoint)).json.kind, 'upload');
  });
  assert.deepEqual((await api(base, 'GET', `/api/games/wizard/players/${user.id}/spells`)).json, before.json, '外观不能改变本命六咒');
});

test('游戏 PNG 静态路由：固定 sprites 目录、单层文件名及路径穿越保护', async (t) => {
  const { base } = await startApp(t);
  const r = await fetch(base + '/games/wizard/sprites/wizard-01.png');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()).subarray(0, 8), png().subarray(0, 8));
  for (const p of ['/games/missing/sprites/wizard-01.png', '/games/wizard/sprites/sub/wizard-01.png', '/games/wizard/%2e%2e%2fserver.js', '/games/wizard/sprites/%2e%2e%2fserver.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
