'use strict';
// 黑白棋规则核心 + 对局引擎的单元测试。
// 覆盖：标准开局、八个方向翻子、多方向翻子、非法落点、自动停一手、终局计子、
// 双局制引擎入口、非法/异常/超时判负、按座位独立随机流。
const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../games/reversi/engine/rules_core');
const engine = require('../games/reversi/engine/engine');

function emptyBoard() { return Array.from({ length: 8 }, () => Array(8).fill(null)); }
function boardWith(discs) {
  const b = emptyBoard();
  for (const [x, y, side] of discs) b[x][y] = side;
  return b;
}
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

test('初始布局：中央四子交叉摆放，黑先', () => {
  const b = core.initBoard();
  assert.equal(b[3][3], 'white', 'd4 白');
  assert.equal(b[4][3], 'black', 'e4 黑');
  assert.equal(b[3][4], 'black', 'd5 黑');
  assert.equal(b[4][4], 'white', 'e5 白');
  let count = 0;
  for (const col of b) for (const cell of col) if (cell) count++;
  assert.equal(count, 4);
  assert.deepEqual(core.discCounts(b), { black: 2, white: 2 });
});

test('黑方开局恰好四个合法落点，各翻一枚', () => {
  const moves = core.legalMoves(core.initBoard(), 'black');
  const ats = moves.map((m) => m.at.join(',')).sort();
  assert.deepEqual(ats, ['2,3', '3,2', '4,5', '5,4']);
  for (const m of moves) assert.equal(m.flips.length, 1);
});

test('八个方向都能夹住并翻子', () => {
  for (const [dx, dy] of DIRS) {
    const b = emptyBoard();
    b[3 + dx][3 + dy] = 'white';       // 被夹住的对方子
    b[3 + 2 * dx][3 + 2 * dy] = 'black'; // 己方收尾子
    const flips = core.flipsAt(b, 'black', 3, 3);
    assert.deepEqual(flips, [[3 + dx, 3 + dy]], `方向 ${dx},${dy}`);
  }
});

test('无法夹住任何棋子的落点是非法落点', () => {
  const b = boardWith([[0, 0, 'black']]);
  assert.equal(core.flipsAt(b, 'black', 1, 1), null);
  assert.throws(() => core.applyMove(b, 'black', [1, 1]), /非法/);
});

test('已占用的格子不能落子', () => {
  const b = boardWith([[0, 0, 'black']]);
  assert.throws(() => core.applyMove(b, 'black', [0, 0]), /非法/);
});

test('一次落子可同时在多个方向翻子', () => {
  const b = boardWith([
    [4, 4, 'black'], [2, 4, 'black'], [4, 2, 'black'],
    [3, 3, 'white'], [2, 3, 'white'], [3, 2, 'white'],
  ]);
  const r = core.applyMove(b, 'black', [2, 2]);
  assert.deepEqual(r.flipped.map((p) => p.join(',')).sort(), ['2,3', '3,2', '3,3']);
  assert.equal(r.board[2][2], 'black');
  for (const [x, y] of r.flipped) assert.equal(r.board[x][y], 'black');
});

test('applyMove 返回新棋盘，不修改原棋盘', () => {
  const b = core.initBoard();
  const before = JSON.stringify(b);
  const r = core.applyMove(b, 'black', [2, 3]);
  assert.equal(JSON.stringify(b), before);
  assert.notEqual(r.board, b);
  assert.equal(r.board[2][3], 'black');
  assert.equal(r.board[3][3], 'black');
  assert.deepEqual(r.flipped, [[3, 3]]);
});

test('legalMoves 只返回空格，且每项至少翻一枚', () => {
  const b = boardWith([
    [4, 4, 'black'], [2, 4, 'black'], [4, 2, 'black'],
    [3, 3, 'white'], [2, 3, 'white'], [3, 2, 'white'],
  ]);
  for (const m of core.legalMoves(b, 'black')) {
    assert.equal(b[m.at[0]][m.at[1]], null);
    assert.ok(m.flips.length > 0);
  }
});

test('终局：初始局面未结束，棋盘下满按子数判定', () => {
  assert.equal(core.gameOver(core.initBoard()), null);
  const full = emptyBoard();
  for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) full[x][y] = (x + y) % 2 ? 'black' : 'white';
  const r = core.gameOver(full);
  assert.equal(r.over, true);
  assert.equal(r.reason, 'boardFull');
  assert.equal(r.winner, 'draw');
  assert.deepEqual(r.finalDiscs, { black: 32, white: 32 });
});

test('停一手由引擎自动处理，不调用该方脚本', () => {
  // 黑子在 [0,3]、[1,3]、[4,3]，白子在 [3,3]、[5,3]。黑落 [2,3] 翻 [3,3] 后，
  // 白方在八个方向都夹不住黑子（西侧被 [0,3]/[1,3] 的黑子堵死），无任何合法落点；
  // 黑仍有 [6,3] 可翻 [5,3]，所以这一手应当是「白自动停一手」而不是终局。
  const b = boardWith([[3, 3, 'white'], [5, 3, 'white'], [4, 3, 'black'], [1, 3, 'black'], [0, 3, 'black']]);
  let whiteCalls = 0;
  const bots = {
    a: { onTurn: (_me, _opp, game) => game.legalActions.find((a) => a.at[0] === 2 && a.at[1] === 3) || game.legalActions[0] },
    b: { onTurn: () => { whiteCalls++; return { action: 'place', at: [0, 0] }; } },
  };
  const r = engine.playMatch(bots, 1, Infinity, { now: () => 0, board: b, blackSeat: 'a' });
  assert.equal(whiteCalls, 0, '白方没有合法落点，不应调用脚本');
  assert.ok(r.history.some((h) => h.pass && h.seat === 'b'), '应记录白方停一手');
  assert.equal(r.reason, 'noMoves');
  assert.equal(r.winner, 'a');
});

test('双方都无落点立即终局，不产生多余停一手', () => {
  // 黑落 [2,3] 翻掉唯一的白子后，白 0 子、黑也没有可翻的白子 → 双方都无落点。
  const b = boardWith([[3, 3, 'white'], [4, 3, 'black']]);
  const bot = { onTurn: (_me, _opp, game) => game.legalActions.find((a) => a.at[0] === 2 && a.at[1] === 3) || game.legalActions[0] };
  const r = engine.playMatch({ a: bot, b: bot }, 1, Infinity, { now: () => 0, board: b, blackSeat: 'a' });
  assert.equal(r.reason, 'noMoves');
  assert.equal(r.history.filter((h) => h.pass).length, 0);
  assert.deepEqual(r.finalDiscs, { black: 3, white: 0 });
});

test('playMatch 正常跑完：落子数 = 终局总子数 − 4', () => {
  const bot = { onTurn: (_me, _opp, game) => game.legalActions[0] };
  const r = engine.playMatch({ a: bot, b: bot }, 123, Infinity, { now: () => 0 });
  assert.ok(['boardFull', 'noMoves'].includes(r.reason));
  assert.ok(['a', 'b', 'draw'].includes(r.winner));
  const total = r.finalDiscs.black + r.finalDiscs.white;
  assert.ok(total >= 4 && total <= 64);
  assert.equal(r.history.filter((h) => !h.pass).length, total - 4);
  assert.ok(r.history.every((h) => h.seat === 'a' || h.seat === 'b'));
});

test('playMatch 返回非法动作判负', () => {
  const bad = { onTurn: () => ({ action: 'place', at: [0, 0] }) }; // 开局 [0,0] 不是合法落点
  const good = { onTurn: (_me, _opp, game) => game.legalActions[0] };
  const r = engine.playMatch({ a: bad, b: good }, 1, Infinity, { now: () => 0 });
  assert.equal(r.winner, 'b');
  assert.equal(r.reason, 'illegal');
});

test('playMatch 抛异常判负', () => {
  const bad = { onTurn() { throw new Error('boom'); } };
  const good = { onTurn: (_me, _opp, game) => game.legalActions[0] };
  const r = engine.playMatch({ a: good, b: bad }, 1, Infinity, { now: () => 0 });
  assert.equal(r.winner, 'a');
  assert.equal(r.reason, 'error');
});

test('playMatch 把用时记到实际运行的一方', () => {
  let now = 0;
  const slow = { onTurn: (_me, _opp, game) => { now += 2600; return game.legalActions[0]; } };
  const fast = { onTurn: (_me, _opp, game) => { now += 5; return game.legalActions[0]; } };
  const r = engine.playMatch({ a: slow, b: fast }, 1, Infinity, { now: () => now, perSideBudgetMs: 10000 });
  assert.equal(r.winner, 'b');
  assert.equal(r.reason, 'runtime');
});

test('playMatch 显式整场上限只中止任务，不判任何一方负', () => {
  let now = 0;
  const bot = { onTurn: (_me, _opp, game) => { now += 2; return game.legalActions[0]; } };
  assert.throws(
    () => engine.playMatch({ a: bot, b: bot }, 1, 100, { now: () => now }),
    { code: 'MATCH_TIMEOUT' },
  );
});

test('每座位独立随机流：消耗一方不影响另一方', () => {
  const a1 = engine.initMatchState(42);
  const seqB = [a1.rngOf.b(), a1.rngOf.b(), a1.rngOf.b()];
  const a2 = engine.initMatchState(42);
  a2.rngOf.a(); a2.rngOf.a(); a2.rngOf.a();
  assert.deepEqual([a2.rngOf.b(), a2.rngOf.b(), a2.rngOf.b()], seqB);
  assert.notDeepEqual([a1.rngOf.a(), a1.rngOf.a()], [a1.rngOf.b(), a1.rngOf.b()]);
});

test('buildView 的 history 是深拷贝，脚本改不到引擎状态', () => {
  const bot = {
    onTurn(_me, _opp, game) {
      const before = game.history.length;
      game.history.push({ injected: true });
      if (game.history[0] && game.history[0].action) game.history[0].action.at[0] = 99;
      return game.legalActions[0];
    },
  };
  const b = boardWith([[3, 3, 'white'], [5, 3, 'white'], [4, 3, 'black']]);
  const r = engine.playMatch({ a: bot, b: bot }, 1, Infinity, { now: () => 0, board: b, blackSeat: 'a' });
  assert.ok(r.history.every((h) => !h.injected));
  assert.ok(r.history.every((h) => !h.action || h.action.at[0] !== 99));
});
