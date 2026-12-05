'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');

const prefix = '/api/games/darkchess/play/';

async function post(base, path, body, headers) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json(),
    ...(response.headers.get('set-cookie') ? { cookie: response.headers.get('set-cookie').split(';')[0] } : {}) };
}

function assertVisible(board) {
  assert.equal(board.length, 8);
  assert.equal(board.flat().length, 32);
  for (const cell of board.flat()) {
    if (cell?.hidden) assert.deepEqual(cell, { hidden: true });
  }
}

test('游客双人暗棋使用同一局服务器棋盘，初始身份不可见，重复提交只落一次', async (t) => {
  const { base } = await startApp(t);
  const start = await post(base, prefix + 'start', { mode: 'local' });
  assert.equal(start.status, 200);
  const opening = start.body;
  assert.equal(opening.ok, true);
  assert.equal(opening.revision, 0);
  assert.equal(opening.seed, undefined);
  assert.equal(opening.board.flat().filter(cell => cell?.hidden).length, 32);
  assertVisible(opening.board);
  assert.equal(opening.legalActions.length, 32);

  const action = opening.legalActions[0];
  const submission = { sessionId: opening.sessionId, revision: 0, action };
  const accepted = await post(base, prefix + 'step', submission);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.revision, 1);
  assertVisible(accepted.body.board);
  assert.equal(accepted.body.history.length, 1);
  assert.equal(accepted.body.frames.length, 1);
  assert.equal(accepted.body.board[action.at[0]][action.at[1]].hidden, false);
  assert.deepEqual(await post(base, prefix + 'step', submission), accepted);
  assert.equal((await post(base, prefix + 'step', { ...submission, action: opening.legalActions[1] })).status, 409);

  const invalid = await post(base, prefix + 'step', { ...submission, revision: 1 });
  assert.equal(invalid.status, 400);
  const second = await post(base, prefix + 'step', { ...submission, revision: 1, action: accepted.body.legalActions[0] });
  assert.equal(second.status, 200);
  assert.equal(second.body.revision, 2);
  assert.equal(second.body.history.length, 2);
  assertVisible(second.body.board);

  assert.equal((await post(base, prefix + 'close', { sessionId: opening.sessionId })).status, 200);
  assert.equal((await post(base, prefix + 'step', { ...submission, revision: 2 })).status, 404);
});

test('游客训练对手从服务器推进并维持未知棋子遮罩', async (t) => {
  const { base } = await startApp(t);
  const start = await post(base, prefix + 'start', { mode: 'vs', humanSeat: 'a', training: 'suishou' });
  assert.equal(start.status, 200);
  const opening = start.body;
  assert.equal(opening.opponent, '随手');
  assert.equal(opening.toMoveSeat, 'a');
  const moved = await post(base, prefix + 'step', { sessionId: opening.sessionId, revision: 0, action: opening.legalActions[0] });
  assert.equal(moved.status, 200);
  assert.ok(moved.body.history.some(step => step.seat === 'b'));
  assertVisible(moved.body.board);
});

async function publishPlayer(base, number) {
  const nickname = '暗棋测试' + number;
  const email = 'dark-room-' + number + '@test.dev';
  const sent = await post(base, '/api/account/register', {
    nickname, email, password: 'fixture-pass-123', registrationProtocol: 'email-code-v1',
  });
  assert.equal(sent.status, 200);
  const verified = await post(base, '/api/account/verify-code', {
    email, registrationId: sent.body.registrationId, code: sent.body.devCode,
  });
  assert.equal(verified.status, 201);
  const headers = { cookie: verified.cookie };
  const player = await post(base, '/api/games/darkchess/create', { name: nickname }, headers);
  assert.equal(player.status, 201);
  const prompt = await (await fetch(base + '/api/games/darkchess/me/prompt', { headers })).json();
  const bearer = { authorization: 'Bearer ' + prompt.prompt.match(/sk_[A-Za-z0-9_-]+/)[0] };
  const code = 'exports.onTurn = (_, __, game) => game.legalActions[0];';
  const published = await post(base, '/api/games/darkchess/agent/code/submit', { code, submittedBy: 'e2e' }, bearer);
  assert.equal(published.status, 200);
  return { id: player.body.darkchessId, bearer };
}

test('游客挑战已发布棋手，已完成的正式棋谱仍可按服务器画面逐步播放', async (t) => {
  const { base } = await startApp(t);
  const first = await publishPlayer(base, 1);
  const second = await publishPlayer(base, 2);
  const start = await post(base, prefix + 'start', { mode: 'vs', humanSeat: 'a', darkchessId: second.id });
  assert.equal(start.status, 200);
  assertVisible(start.body.board);
  const move = await post(base, prefix + 'step', {
    sessionId: start.body.sessionId, revision: 0, action: start.body.legalActions[0],
  });
  assert.equal(move.status, 200);
  assert.equal(move.body.revision, 1);
  assertVisible(move.body.board);

  const game = await post(base, '/api/games/darkchess/agent/challenge', { challengedDarkchessId: second.id }, first.bearer);
  assert.equal(game.status, 200);
  const url = base + '/api/games/darkchess/match/' + game.body.matchUrlId;
  const replay = await fetch(url);
  assert.equal(replay.status, 200);
  const legacy = await replay.json();
  assert.equal(legacy.presentation, undefined);
  const visual = await fetch(url + '/presentation');
  assert.equal(visual.status, 200);
  const { presentation, ...compat } = await visual.json();
  assert.deepEqual(compat, legacy);
  assert.equal(presentation.frames.length, legacy.gameData.history.length);
  assertVisible(legacy.initialBoard);
  assert.deepEqual(presentation.initial.counts, { black: 16, red: 16 });
});
