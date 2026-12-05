'use strict';
// 巫师对决 · 游戏描述（manifest）。
// 子进程安全：本文件会被 runner 子进程经 games/registry 加载，
// 绝不 require db/auth 等服务端资源（服务端适配见 ./server.js）。
const crypto = require('node:crypto');
const { playMatch } = require('./engine/engine');
const { makeBot } = require('./engine/sandbox');
const { runSmokeTests } = require('./engine/smoke');
const { buildGuide } = require('./guide');
const S = require('./engine/spellbook');
const { TRAINING, spellsForTraining } = require('./engine/training_bots');
const { buildReplayPresentation } = require('./engine/server-presentation');

const SCORED_LIMIT = 10; // 反刷分：同一哈希对的计分场数上限（一场 = 一次挑战，即一局）

function pick(r) {
  return {
    winner: r.winner, reason: r.reason, failedSeat: r.failedSeat, ticks: r.ticks,
    leftSeat: r.leftSeat, version: r.version, spells: r.spells,
    hp: r.hp, damage: r.damage, hits: r.hits, stats: r.stats, endHash: r.endHash,
    decisionLog: r.decisionLog || null, rngLog: r.rngLog || null,
    maxTicks: r.maxTicks || 900, seatDrawn: r.seatDrawn !== false,
  };
}

module.exports = {
  id: 'wizard',
  name: '巫师对决',
  nameEn: 'Wizard Duel',
  tagline: '18×6 决斗台上自由走位，用永久绑定的本命三咒互相打断、躲闪、对撞。',
  noun: '巫师',
  keyParam: 'wizard_key',
  idField: 'wizardId',
  wrapKey: 'wizard',
  avatarPrefix: 'w', // 全游戏唯一；已占用 ''(钳王)/'d'(暗战)/'r'(黑白棋)，保留 'p'(囚徒历史)
  scoredLimit: SCORED_LIMIT,
  rulesVersion: S.THREE_SPELL_RULES_VERSION, // 每场对局记录规则版本，旧回放按当时版本重算
  leaderboardTtlMs: 15000,
  guidePath: '/games/wizard/agent-guide',
  guideMarkdown: buildGuide({ scoredLimit: SCORED_LIMIT }),
  client: {
    // 加载顺序：资源准备 → 表现与导播层 → 渲染器 → 外观预设 → 页面插件。
    // director.js 必须早于 render.js：两个播放器创建时都会读全局 WizardDirector。
    scripts: [
      '/games/wizard/visual.js',
      '/games/wizard/resource-codec.js',
      '/games/wizard/frame-residency.js',
      '/games/wizard/battle-store.js',
      '/games/wizard/bounded-transport.js',
      '/games/wizard/resource-index.js',
      '/games/wizard/stage-index.js',
      '/games/wizard/handpainted-samples-index.js',
      '/games/wizard/handpainted-expansion-index.js',
      '/games/wizard/handpainted-completion-spells-index.js',
      '/games/wizard/handpainted-completion-guardians-index.js',
      '/games/wizard/handpainted-completion-presets-index.js',
      '/games/wizard/streamed-assets.js',
      '/games/wizard/assets.js',
      '/games/wizard/snapshot-history.js',
      '/games/wizard/presentation.js',
      '/games/wizard/director.js',
      '/games/wizard/render.js',
      '/games/wizard/appearance-presets.js',
      '/games/wizard/audio.js',
      '/games/wizard/app.js',
    ],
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
    play: 45000,   // 「看我的脚本打训练对手」：30 秒短局 + 余量
    presentation: 5000,
  },
  tasks: {
    smoke: (t) => runSmokeTests(t.code, t.spells, { version: t.version }),
    // 观战：用玩家已发布的脚本打一名训练对手（30 秒短局），返回整场记录供浏览器回放
    play(t) {
      const def = TRAINING.find((x) => x.id === t.training);
      if (!def) return { badTraining: true };
      const { bot } = makeBot(t.code);
      if (!bot) return { loadFailed: true };
      const trainingSpells = spellsForTraining(def, t.version, t.seed);
      const r = playMatch({ a: bot, b: def.make() }, t.seed, {
        spells: { a: t.spells, b: trainingSpells }, version: t.version, leftSeat: 'a',
        maxTicks: 300, perSideBudgetMs: 5000, log: true,
      });
      const result = pick(r);
      return t.presentation ? { ...result, presentation: buildReplayPresentation(result) } : result;
    },
    presentation: (t) => buildReplayPresentation(t.replay),
    challenge(t) {
      const { bot: chBot } = makeBot(t.chCode);
      const { bot: cdBot } = makeBot(t.cdCode);
      if (!chBot || !cdBot) return { loadFailed: true };
      // 正式局直接从系统取样。三路随机调用没有共同的对局种子。
      const randomUnit = () => crypto.randomInt(2 ** 32) / 2 ** 32;
      const r = playMatch({ a: chBot, b: cdBot }, undefined, {
        spells: { a: t.chSpells, b: t.cdSpells }, version: t.version, log: true,
        randomSources: { engine: crypto.randomInt, a: randomUnit, b: randomUnit },
      });
      return pick(r);
    },
  },
};
