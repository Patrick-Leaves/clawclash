'use strict';
// 巫师对决 · 游戏描述（manifest）。
// 子进程安全：本文件会被 runner 子进程经 games/registry 加载，
// 绝不 require db/auth 等服务端资源（服务端适配见 ./server.js）。
const { playMatch } = require('./engine/engine');
const { makeBot } = require('./engine/sandbox');
const { runSmokeTests } = require('./engine/smoke');
const { buildGuide } = require('./guide');
const S = require('./engine/spellbook');

const SCORED_LIMIT = 10; // 反刷分：同一哈希对的计分场数上限（一场 = 一次挑战，即一局）

function pick(r) {
  return {
    winner: r.winner, reason: r.reason, failedSeat: r.failedSeat, ticks: r.ticks,
    leftSeat: r.leftSeat, version: r.version, spells: r.spells,
    hp: r.hp, damage: r.damage, hits: r.hits, stats: r.stats, endHash: r.endHash,
    decisionLog: r.log || null, rngLog: r.rngLog || null,
  };
}

module.exports = {
  id: 'wizard',
  name: '巫师对决',
  nameEn: 'Wizard Duel',
  tagline: '18×6 决斗台上自由走位，用永久绑定的本命六咒互相打断、躲闪、对撞。',
  noun: '巫师',
  keyParam: 'wizard_key',
  idField: 'wizardId',
  wrapKey: 'wizard',
  avatarPrefix: 'w', // 全游戏唯一；已占用 ''(钳王)/'d'(暗战)/'r'(黑白棋)，保留 'p'(囚徒历史)
  scoredLimit: SCORED_LIMIT,
  rulesVersion: S.LATEST, // 参数表版本：每场对局记录所用的版本，旧回放按当时版本重算
  leaderboardTtlMs: 15000,
  guidePath: '/games/wizard/agent-guide',
  guideMarkdown: buildGuide({ scoredLimit: SCORED_LIMIT }),
  client: {
    // /wizard-engine.js 须先于 app.js 加载（阶段 3 的动画回放会用到其全局对象）
    scripts: ['/wizard-engine.js', '/games/wizard/app.js'],
    nav: [
      { key: 'wzplay', hash: 'play', label: '试玩' },
      { key: 'wzleaderboard', hash: 'leaderboard', label: '天梯榜' },
      { key: 'wzmybot', hash: 'mybot', label: '我的巫师', auth: true },
      { key: 'wzguide', hash: 'guide', label: 'Agent 指南' },
    ],
  },

  // ---- runner 子进程任务（执行不可信代码；键 = execpool.run 的 kind）----
  // limits：各任务的父进程硬超时。烟雾 6 局 × 每方 5 秒预算 → 60 秒 + 余量；正式挑战一局 ≤ 30 秒 → 45 秒。
  limits: {
    smoke: 90000,
    challenge: 45000,
  },
  tasks: {
    smoke: (t) => runSmokeTests(t.code, t.spells, { version: t.version }),
    challenge(t) {
      const { bot: chBot } = makeBot(t.chCode);
      const { bot: cdBot } = makeBot(t.cdCode);
      if (!chBot || !cdBot) return { loadFailed: true };
      const r = playMatch({ a: chBot, b: cdBot }, t.seed, {
        spells: { a: t.chSpells, b: t.cdSpells }, version: t.version, log: true,
      });
      return pick(r);
    },
  },
};
