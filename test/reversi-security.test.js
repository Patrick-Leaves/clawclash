'use strict';
// 黑白棋沙箱 / 试玩重放的安全与契约测试。
const test = require('node:test');
const assert = require('node:assert/strict');

const sandbox = require('../games/reversi/engine/sandbox');
const engine = require('../games/reversi/engine/engine');
const { runPlay } = require('../games/reversi/engine/play_session');
const { findBuiltin } = require('../games/reversi/engine/builtins');

test('sandbox 规范化合法落点', () => {
  const { bot, error } = sandbox.makeBot(`module.exports = () => ({ action: 'place', at: [2, 3] });`);
  assert.equal(error, null);
  assert.deepEqual(bot.onTurn({}, {}, {}), { action: 'place', at: [2, 3] });
});

test('sandbox 对非法形状/越界/非整数坐标返回 null', () => {
  const cases = [
    `module.exports = () => null;`,
    `module.exports = () => ({ at: [2, 3] });`,
    `module.exports = () => ({ action: 'move', at: [2, 3] });`,
    `module.exports = () => ({ action: 'place', at: [8, 0] });`,
    `module.exports = () => ({ action: 'place', at: [-1, 0] });`,
    `module.exports = () => ({ action: 'place', at: [1.5, 2] });`,
    `module.exports = () => ({ action: 'place', at: [0] });`,
  ];
  for (const code of cases) {
    const { bot, error } = sandbox.makeBot(code);
    assert.equal(error, null);
    assert.equal(bot.onTurn({}, {}, {}), null, code);
  }
});

test('sandbox 的 getter 死循环被挂钟超时拦住', () => {
  const { bot, error } = sandbox.makeBot(`
    module.exports = function () {
      const result = { action: 'place' };
      Object.defineProperty(result, 'at', { get() { while (true) {} } });
      return result;
    };
  `);
  assert.equal(error, null);
  assert.throws(() => bot.onTurn({}, {}, {}), /挂钟超时|timed out/i);
});

test('sandbox 把剩余预算作为动作提取的时限', () => {
  const { bot, error } = sandbox.makeBot(`
    module.exports = function () {
      const result = { action: 'place' };
      Object.defineProperty(result, 'at', { get() { while (true) {} } });
      return result;
    };
  `);
  assert.equal(error, null);
  const startedAt = Date.now();
  assert.throws(() => bot.onTurn({}, {}, {}, 20), (e) => e.timeout === true);
  assert.ok(Date.now() - startedAt < 1500, 'VM 忽略了剩余 20ms 预算');
});

test('试玩重放拒绝历史里的 pass 记录', () => {
  const r = runPlay(
    { mode: 'vs', humanSeat: 'a', blackSeat: 'a', history: [{ seat: 'a', pass: true }], opponent: { kind: 'builtin', id: 'suishou' } },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
  assert.match(r.error, /自动处理/);
});

test('试玩重放拒绝行动方不符与非法落点', () => {
  const wrongSeat = runPlay(
    { mode: 'vs', humanSeat: 'a', blackSeat: 'a', history: [{ seat: 'b', action: { action: 'place', at: [2, 3] } }], opponent: { kind: 'builtin', id: 'suishou' } },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(wrongSeat.ok, false);
  assert.match(wrongSeat.error, /行动方不符/);

  const illegal = runPlay(
    { mode: 'vs', humanSeat: 'a', blackSeat: 'a', history: [{ seat: 'a', action: { action: 'place', at: [0, 0] } }], opponent: { kind: 'builtin', id: 'suishou' } },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(illegal.ok, false);
  assert.match(illegal.error, /落点非法/);
});

test('试玩重放：机器人应手后回到人类回合', () => {
  // 人类执白（座位 a）、机器人执黑（座位 b）先手，服务器应跑到人类可走为止。
  const r = runPlay(
    { mode: 'vs', humanSeat: 'a', blackSeat: 'b', history: [], opponent: { kind: 'builtin', id: 'suishou' } },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(r.ok, true);
  assert.equal(r.payload.blackSeat, 'b');
  assert.equal(r.payload.toMoveSeat, 'a');
  assert.equal(r.payload.history.length, 1, '机器人应已落一子');
  assert.ok(r.payload.legalActions.length > 0);
  assert.ok(r.payload.board.flat().some((c) => c === 'black'));
});

test('试玩重放：随手棋手继续使用本局的下一次随机值', () => {
  const spec = {
    mode: 'vs', humanSeat: 'a', blackSeat: 'b', seed: 123,
    opponent: { kind: 'builtin', id: 'suishou' },
  };
  const opening = runPlay(spec, { findBuiltin }).payload;
  const resumed = runPlay({
    ...spec,
    history: [
      { seat: 'b', action: opening.history[0].action },
      { seat: 'a', action: opening.legalActions[0] },
    ],
  }, { findBuiltin }).payload;

  // 同样的开局和人类落点在连续对局中得到 c6；重用第一次随机值会走到 c7。
  assert.equal(resumed.history[2].seat, 'b');
  assert.deepEqual(resumed.history[2].action.at, [2, 5]);
});

test('试玩重放：历史只接受真实落子，重算后的棋盘与历史一致', () => {
  const first = runPlay(
    { mode: 'local', blackSeat: 'a', history: [] },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(first.ok, true);
  const action = first.payload.legalActions[0];
  const second = runPlay(
    { mode: 'local', blackSeat: 'a', history: [{ seat: 'a', action }] },
    { makeBot: sandbox.makeBot, findBuiltin },
  );
  assert.equal(second.ok, true);
  assert.equal(second.payload.history.filter((h) => !h.pass).length, 1);
  assert.equal(second.payload.toMoveSeat, 'b');
});

test('试玩重放返回的 history 是深拷贝，调用方修改不影响内部状态', () => {
  const r = runPlay({ mode: 'local', blackSeat: 'a', history: [] }, { makeBot: sandbox.makeBot, findBuiltin });
  r.payload.history.push({ injected: true });
  r.payload.board[0][0] = 'black';
  const r2 = runPlay({ mode: 'local', blackSeat: 'a', history: [] }, { makeBot: sandbox.makeBot, findBuiltin });
  assert.equal(r2.payload.history.length, 0);
  assert.equal(r2.payload.board[0][0], null);
});

test('烟雾测试可加载并跑完 6 局', () => {
  const { runSmokeTests } = require('../games/reversi/engine/smoke');
  const r = runSmokeTests('module.exports = (me, opp, game) => game.legalActions[0];');
  assert.equal(r.passed, true, JSON.stringify(r.failures));
  const bad = runSmokeTests('module.exports = () => ({ action: "place", at: [0, 0] });');
  assert.equal(bad.passed, false);
  assert.ok(bad.failures.length > 0);
});

test('引擎对座位/颜色的映射：blackSeat=b 时座位 b 先手', () => {
  const state = engine.initMatchState(1, { blackSeat: 'b' });
  assert.equal(state.turnSeat, 'b');
  assert.equal(engine.seatSide(state, 'b'), 'black');
  assert.equal(engine.seatSide(state, 'a'), 'white');
});
