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

async function owner(base, { name = '像素巫师', appearance = { kind: 'preset', preset: 1 } } = {}) {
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

test('巫师外观：创建锁定、合法上传、PNG 复核、人类权限与方形头像', { timeout: 60000 }, async (t) => {
  const srv = await startApp(t), base = srv.base;
  const user = await owner(base, { name: '像素巫师', appearance: { kind: 'preset', preset: 1 } });
  const endpoint = `/api/games/wizard/players/${user.id}/appearance`;
  const avatarPaths = [];
  const trackAvatar = (id) => avatarPaths.push(...['png', 'jpg'].map((ext) => path.join(__dirname, '../public/avatars', `w${id}.${ext}`)));
  trackAvatar(user.id);
  const backups = avatarPaths.map((p) => fs.existsSync(p) ? fs.readFileSync(p) : null);
  t.after(() => avatarPaths.forEach((p, i) => { if (backups[i]) fs.writeFileSync(p, backups[i]); else if (fs.existsSync(p)) fs.unlinkSync(p); }));
  const before = await api(base, 'GET', `/api/games/wizard/players/${user.id}/spells`);
  const appearance = await api(base, 'GET', endpoint);
  assert.equal(appearance.status, 200);
  assert.equal(appearance.json.kind, 'preset'); assert.equal(appearance.json.preset, 1);
  assert.equal((await api(base, 'GET', '/api/games/wizard/players/99999/appearance')).status, 404);

  await t.test('创建后外观锁定，并同步方形榜单头像', async () => {
    const changed = await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: user.cookie, body: { preset: 12 } });
    assert.equal(changed.status, 409); assert.match(changed.json.error, /不能更换/);
    const uploaded = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: user.cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } });
    assert.equal(uploaded.status, 409);
    const me = await api(base, 'GET', '/api/games/wizard/me', { cookie: user.cookie });
    assert.match(me.json.wizard.avatar, new RegExp(`^upload:w${user.id}\\.png\\?v=`));
    const b = fs.readFileSync(avatarPaths[0]); assert.equal(b.readUInt32BE(16), 48); assert.equal(b.readUInt32BE(20), 48);
  });
  await t.test('Agent 与未登录写请求一律 401', async () => {
    for (const suffix of ['preset', 'upload']) for (const auth of [{ bearer: user.key }, {}]) {
      assert.equal((await api(base, 'POST', '/api/games/wizard/me/appearance/' + suffix, { ...auth, body: { preset: 2, spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } })).status, 401);
    }
  });

  const uploader = await owner(base, { name: '上传巫师', appearance: { kind: 'upload', spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } });
  trackAvatar(uploader.id);
  await t.test('合法上传创建生效，公开立绘有 ETag 且不可缓存旧图', async () => {
    const a = (await api(base, 'GET', `/api/games/wizard/players/${uploader.id}/appearance`)).json;
    assert.equal(a.kind, 'upload'); assert.equal(a.preset, null); assert.match(a.spriteUrl, /\/sprite/);
    assert.equal(Object.hasOwn(a, 'sprite'), false, '公开外观不返回数据库字段');
    const r = await fetch(base + a.spriteUrl); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(r.headers.get('cache-control'), 'no-cache'); assert.ok(r.headers.get('etag'));
    const buf = Buffer.from(await r.arrayBuffer()); assert.equal(buf.readUInt32BE(16), 32); assert.equal(buf.readUInt32BE(20), 48);
    const cached = await fetch(base + a.spriteUrl, { headers: { 'If-None-Match': r.headers.get('etag') } }); assert.equal(cached.status, 304);
    const inspect = new DatabaseSync(srv.dbFile); const row = inspect.prepare('SELECT * FROM wizard_appearance WHERE player_id=?').get(uploader.id); inspect.close();
    assert.equal(row.kind, 'upload'); assert.match(row.sprite, /^data:image\/png;base64,/);
  });

  const legacy = await owner(base, { name: '旧巫师', appearance: { kind: 'preset', preset: 2 } });
  trackAvatar(legacy.id);
  let inspect = new DatabaseSync(srv.dbFile);
  inspect.prepare('DELETE FROM wizard_appearance WHERE player_id=?').run(legacy.id);
  inspect.close();
  const legacyEndpoint = `/api/games/wizard/players/${legacy.id}/appearance`;
  await t.test('旧巫师可一次性补选，错图被拒且外观保持', async () => {
    for (const spriteDataUrl of ['data:image/svg+xml;base64,PHN2Zz4=', dataUrl(48, 48), dataUrl(31, 48), dataUrl(32, 48, 17)]) {
      const bad = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: legacy.cookie, body: { spriteDataUrl, avatarDataUrl: dataUrl(48, 48) } });
      assert.equal(bad.status, 400); assert.ok(bad.json.error.length > 2);
    }
    const badAvatar = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: legacy.cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(32, 48) } });
    assert.equal(badAvatar.status, 400);
    const good = await api(base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie: legacy.cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } });
    assert.equal(good.status, 200, JSON.stringify(good.json));
    assert.equal((await api(base, 'GET', legacyEndpoint)).json.kind, 'upload');
    assert.equal((await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: legacy.cookie, body: { preset: 5 } })).status, 409);
  });
  await t.test('存储失败时保留旧头像和旧外观', async () => {
    const legacyAvatar = avatarPaths.find((p) => p.endsWith(`w${legacy.id}.png`));
    const oldAvatar = fs.readFileSync(legacyAvatar);
    inspect = new DatabaseSync(srv.dbFile);
    inspect.prepare('DELETE FROM wizard_appearance WHERE player_id=?').run(legacy.id);
    inspect.exec("CREATE TRIGGER fail_wizard_appearance BEFORE INSERT ON wizard_appearance BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    const failed = await api(base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: legacy.cookie, body: { preset: 5 } });
    inspect.exec('DROP TRIGGER fail_wizard_appearance'); inspect.close();
    assert.equal(failed.status, 500);
    assert.deepEqual(fs.readFileSync(legacyAvatar), oldAvatar, '数据库保存失败也要恢复图片文件');
    assert.equal((await api(base, 'GET', legacyEndpoint)).json.kind, 'preset');
  });
  assert.deepEqual((await api(base, 'GET', `/api/games/wizard/players/${user.id}/spells`)).json, before.json, '外观不能改变本命六咒');
});

test('游戏 PNG 静态路由：固定 sprites 目录、单层文件名及路径穿越保护', async (t) => {
  const { base } = await startApp(t);
  const favicon = await fetch(base + '/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers.get('content-type'), 'image/svg+xml');
  const r = await fetch(base + '/games/wizard/sprites/wizard-01.png');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()).subarray(0, 8), png().subarray(0, 8));
  for (const p of ['/games/missing/sprites/wizard-01.png', '/games/wizard/sprites/sub/wizard-01.png', '/games/wizard/%2e%2e%2fserver.js', '/games/wizard/sprites/%2e%2e%2fserver.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
