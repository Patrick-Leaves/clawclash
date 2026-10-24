'use strict';
// 试玩计时归因：超时/超点应判 runtime，普通异常才是 error。
// 这里用带 flag 的假 bot 直接测 play_session 的分类；真实沙箱 flag 由各游戏
// sandbox 的现有测试与后续 HTTP 验收覆盖。
const test = require('node:test');
const assert = require('node:assert/strict');
const clawPlay = require('../games/clawclash/engine/play_session');
const darkPlay = require('../games/darkchess/engine/play_session');
const { initMatchState, otherSeat } = require('../games/darkchess/engine/engine');

function throwingBot(makeError) {
  return {
    onTurn() { throw makeError(); },
  };
}

const depsFor = (makeError) => ({
  makeBot: () => ({ bot: throwingBot(makeError), error: null }),
  findBuiltin: () => null,
});

test('clawclash play: quota/timeout exception is runtime, not error', () => {
  const err = new Error('compute quota exceeded');
  err.quota = true;
  const r = clawPlay.runPlay(
    { mode: 'vs', humanSide: 'red', history: [], opponent: { kind: 'bot', code: 'x', name: 'probe' } },
    depsFor(() => err),
  );
  assert.equal(r.ok, true);
  assert.equal(r.payload.status.over, true);
  assert.equal(r.payload.status.reason, 'runtime');
  assert.equal(r.payload.status.winner, 'red');
});

test('clawclash play: ordinary exception stays error', () => {
  const r = clawPlay.runPlay(
    { mode: 'vs', humanSide: 'red', history: [], opponent: { kind: 'bot', code: 'x', name: 'probe' } },
    depsFor(() => new Error('boom')),
  );
  assert.equal(r.ok, true);
  assert.equal(r.payload.status.reason, 'error');
  assert.equal(r.payload.status.winner, 'red');
});

test('darkchess play: timeout exception is runtime, not error', () => {
  const seed = 12345;
  const firstSeat = initMatchState(seed).turnSeat;
  const humanSeat = otherSeat(firstSeat);
  const err = new Error('Script execution timed out');
  err.timeout = true;
  const r = darkPlay.runPlay(
    { mode: 'vs', humanSeat, seed, history: [], opponent: { kind: 'bot', code: 'x', name: 'probe' } },
    depsFor(() => err),
  );
  assert.equal(r.ok, true);
  assert.equal(r.payload.status.over, true);
  assert.equal(r.payload.status.reason, 'runtime');
  assert.equal(r.payload.status.winner, humanSeat);
});

test('darkchess play: ordinary exception stays error', () => {
  const seed = 12345;
  const firstSeat = initMatchState(seed).turnSeat;
  const humanSeat = otherSeat(firstSeat);
  const r = darkPlay.runPlay(
    { mode: 'vs', humanSeat, seed, history: [], opponent: { kind: 'bot', code: 'x', name: 'probe' } },
    depsFor(() => new Error('boom')),
  );
  assert.equal(r.ok, true);
  assert.equal(r.payload.status.reason, 'error');
  assert.equal(r.payload.status.winner, humanSeat);
});
