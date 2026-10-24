'use strict';
// 黑白棋 · 游戏描述（manifest）。
// 子进程安全：本文件会被 runner 子进程经 games/registry 加载，
// 绝不 require db/auth 等服务端资源（服务端适配见 ./server.js）。
const { playMatch } = require('./engine/engine');
const { makeBot } = require('./engine/sandbox');
const { runSmokeTests } = require('./engine/smoke');
const { runPlay } = require('./engine/play_session');
const { findBuiltin } = require('./engine/builtins');
const { buildGuide } = require('./guide');

const SCORED_LIMIT = 10; // 反刷分：同一哈希对的计分场数上限（一场 = 一次挑战，含 2 局）

function pick(g) {
  return {
    winner: g.winner, winnerSide: g.winnerSide, reason: g.reason, turns: g.turns,
    history: g.history, finalDiscs: g.finalDiscs, blackSeat: g.blackSeat,
  };
}

module.exports = {
  id: 'reversi',
  name: '黑白棋',
  nameEn: 'Reversi',
  tagline: '8×8 棋盘上的翻转攻防，占角、控边、以子数定胜负。',
  noun: '棋手',
  keyParam: 'reversi_key',
  idField: 'reversiId',
  wrapKey: 'reversi',
  avatarPrefix: 'r', // 头像文件名前缀（全游戏唯一；保留 ''(钳王)/'d'(暗战)/'p'(囚徒历史) 不得复用）
  scoredLimit: SCORED_LIMIT,
  leaderboardTtlMs: 15000,
  guidePath: '/games/reversi/agent-guide',
  guideMarkdown: buildGuide({ scoredLimit: SCORED_LIMIT }),
  client: {
    // /reversi-bots.js 须先于 app.js 加载（app.js 引用其暴露的 window.Reversi* 全局）
    scripts: ['/reversi-bots.js', '/games/reversi/app.js'],
    nav: [
      { key: 'rvplay', hash: 'play', label: '试玩' },
      { key: 'rvleaderboard', hash: 'leaderboard', label: '天梯榜' },
      { key: 'rvmybot', hash: 'mybot', label: '我的棋手', auth: true },
      { key: 'rvguide', hash: 'guide', label: 'Agent 指南' },
    ],
  },

  // ---- runner 子进程任务（执行不可信代码；键 = execpool.run 的 kind）----
  // limits: 各任务的父进程硬超时（超时 SIGKILL 子进程）
  limits: {
    smoke: 150000,    // 烟雾 6 局（每局双方各 10s）+ 编译/进程余量
    challenge: 60000, // 正式挑战 2 局（每局双方各 10s）+ 编译/进程余量
    play: 30000,      // 试玩单请求推进若干手
  },
  tasks: {
    smoke: (t) => runSmokeTests(t.code),
    challenge(t) {
      const { bot: chBot } = makeBot(t.chCode);
      const { bot: cdBot } = makeBot(t.cdCode);
      if (!chBot || !cdBot) return { loadFailed: true };
      // 双局制：第 1 局挑战者执黑，第 2 局被挑战者执黑（双方各执黑一局）。
      const g1 = playMatch({ a: chBot, b: cdBot }, t.seed, Infinity, { blackSeat: 'a' });
      const g2 = playMatch({ a: chBot, b: cdBot }, t.seed + 1, Infinity, { blackSeat: 'b' });
      return { game1: pick(g1), game2: pick(g2) };
    },
    play: (t) => runPlay(t.spec, { makeBot, findBuiltin }),
  },
};
