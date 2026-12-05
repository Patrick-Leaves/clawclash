'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaySessions } = require('../platform/play-sessions');

function setup() {
  let time = 0;
  const sessions = createPlaySessions({
    idleMs: 100, maxAgeMs: 250, maxSessions: 2, maxPerOwner: 1,
    now: () => time,
  });
  return { sessions, at(value) { time = value; } };
}

const advance = (value) => ({ ok: true, state: value + 1, value: value + 1 });

test('试玩会话只接受下一步，重试上一步不会重复推进', async () => {
  const { sessions } = setup();
  const game = sessions.create('甲', 0);
  assert.match(game.sessionId, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(game.revision, 0);
  const send = (owner, n, action) => sessions.step(owner, game.sessionId, n, action, advance);
  assert.equal((await send('乙', 0, 'move')).status, 404);
  assert.equal((await send('甲', 2, 'move')).status, 409);
  const step = await send('甲', 0, 'move');
  assert.deepEqual(step, { ok: true, revision: 1, value: 1 });
  assert.deepEqual(await send('甲', 0, 'move'), step);
  assert.equal((await send('甲', 0, 'wait')).status, 409);
  assert.deepEqual(await send('甲', 1, 'wait'), { ok: true, revision: 2, value: 2 });
  assert.equal((await send('甲', 0, 'move')).status, 409);
});

test('试玩会话约束每位访客、总容量、闲置过期和绝对时长', async () => {
  const { sessions, at } = setup();
  const a = sessions.create('甲', 0).sessionId;
  assert.equal(sessions.create('甲', 0).status, 429);
  const b = sessions.create('乙', 0).sessionId;
  assert.equal(sessions.create('丙', 0).status, 503);
  at(90); assert.equal((await sessions.step('甲', a, 0, 'a', advance)).ok, true);
  at(110); assert.equal((await sessions.step('乙', b, 0, 'a', advance)).status, 404);
  assert.equal(sessions.create('丙', 0).ok, true);
  at(179); assert.equal((await sessions.step('甲', a, 1, 'a', advance)).ok, true);
  at(249); assert.equal((await sessions.step('甲', a, 2, 'a', advance)).ok, true);
  at(250); assert.equal((await sessions.step('甲', a, 3, 'a', advance)).status, 404);
});

test('等待中的试玩不会串行吃掉新输入，关闭后不再返回迟到画面', async () => {
  const { sessions } = setup();
  const game = sessions.create('甲', 0);
  let release;
  const pending = sessions.step('甲', game.sessionId, 0, 'move', (state) => new Promise((resolve) => {
    release = () => resolve(advance(state));
  }));
  assert.equal((await sessions.step('甲', game.sessionId, 0, 'move', advance)).status, 409);
  assert.equal(sessions.close('乙', game.sessionId), false);
  assert.equal(sessions.close('甲', game.sessionId), true);
  assert.equal(sessions.create('甲', 0).status, 429);
  release();
  assert.equal((await pending).status, 404);
  assert.equal(sessions.create('甲', 0).ok, true);
});

test('正常的失败保留版本，意外中断会释放试玩会话', async () => {
  const { sessions } = setup();
  const { sessionId } = sessions.create('甲', 0);
  const rejected = { ok: false, status: 400, error: '非法落点' };
  assert.deepEqual(await sessions.step('甲', sessionId, 0, 'move', () => rejected), rejected);
  assert.deepEqual(await sessions.step('甲', sessionId, 0, 'new', advance), { ok: true, revision: 1, value: 1 });
  await assert.rejects(sessions.step('甲', sessionId, 1, 'move', () => { throw new Error('test failure'); }), /test failure/);
  assert.equal((await sessions.step('甲', sessionId, 1, 'move', advance)).status, 404);
  assert.equal(sessions.create('甲', 0).ok, true);
});
