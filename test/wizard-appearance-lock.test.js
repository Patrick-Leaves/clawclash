'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { isolateWizardAvatars } = require('./helpers/wizard-appearance-db');
const { dataUrl } = require('./helpers/wizard-png');

async function api(base, method, url, { cookie, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch {}
  const setCookie = r.headers.get('set-cookie') || '';
  return { status: r.status, json, cookie: setCookie.split(';')[0] };
}

async function register(base, suffix) {
  const email = `wz-lock-${Date.now()}-${suffix}@test.dev`;
  const sent = await api(base, 'POST', '/api/account/register', { body: { registrationProtocol: 'email-code-v1', nickname: '锁测', email, password: 'password123' } });
  const verified = await api(base, 'POST', '/api/account/verify-code', { body: { email, registrationId: sent.json.registrationId, code: sent.json.devCode } });
  assert.equal(verified.status, 201);
  return verified.cookie;
}

test('巫师创建必须携带外观且创建后外观永久锁定', { timeout: 60000 }, async (t) => {
  const srv = await startApp(t);
  isolateWizardAvatars(t, srv, 1);
  const cookie = await register(srv.base, 'a');
  const missing = await api(srv.base, 'POST', '/api/games/wizard/create', { cookie, body: { name: '锁定巫师' } });
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /外观/);

  const custom = await api(srv.base, 'POST', '/api/games/wizard/create', {
    cookie, body: { name: '锁定巫师', appearance: { kind: 'upload', spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } },
  });
  assert.equal(custom.status, 400, '只允许选择手绘预设');

  const created = await api(srv.base, 'POST', '/api/games/wizard/create', {
    cookie, body: { name: '锁定巫师', appearance: { kind: 'preset', preset: 12 } },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.deepEqual(Object.keys(created.json).sort(), ['ok', 'wizardId']);
  const id = created.json.wizardId;
  const appearance = await api(srv.base, 'GET', `/api/games/wizard/players/${id}/appearance`);
  assert.equal(appearance.status, 200);
  assert.equal(appearance.json.kind, 'preset');
  assert.equal(appearance.json.preset, 12);

  const change = await api(srv.base, 'POST', '/api/games/wizard/me/appearance/preset', { cookie, body: { preset: 1 } });
  assert.equal(change.status, 409);
  assert.match(change.json.error, /不能更换/);
  const upload = await api(srv.base, 'POST', '/api/games/wizard/me/appearance/upload', { cookie, body: { spriteDataUrl: dataUrl(), avatarDataUrl: dataUrl(48, 48) } });
  assert.equal(upload.status, 404);
  assert.equal((await api(srv.base, 'GET', `/api/games/wizard/players/${id}/sprite`)).status, 404);

  const prompt = await api(srv.base, 'GET', '/api/games/wizard/me/prompt', { cookie });
  const key = prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/)[0];
  const agent = await api(srv.base, 'POST', '/api/games/wizard/me/appearance/preset', { bearer: key, body: { preset: 2 } });
  assert.equal(agent.status, 401);
});

