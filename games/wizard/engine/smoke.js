'use strict';
// 巫师对决烟雾测试（规则 §16.1）：用玩家自己的本命咒，对 3 名训练对手、左右座位各 1 局，共 6 局。
// 固定种子（同代码重复提交结果一致）；每局 30 秒短局、每方 5 秒思考；只拦用户自己的
// error / runtime / illegal，输赢不拦。第 1 步先编译，编译失败 6 局全部记「编译失败」。
const E = require('./engine');
const { makeBot } = require('./sandbox');
const B = require('./training_bots');

const DEFAULTS = { maxTicks: 300, perSideBudgetMs: 5000, seeds: [101, 202, 303] };

function runSmokeTests(code, spells, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const failures = [];
  const games = [];
  const probe = makeBot(code);
  if (!probe.bot) {
    const message = String((probe.error && probe.error.message) || probe.error);
    for (const t of B.TRAINING) for (const seat of ['a', 'b']) {
      failures.push({ opponent: t.id, seat, seed: opt.seeds[0], reason: 'compile', time: 0, message });
    }
    return { passed: false, failures, games };
  }
  for (let i = 0; i < B.TRAINING.length; i++) {
    const t = B.TRAINING[i];
    const seed = opt.seeds[i % opt.seeds.length];
    const opponentSpells = B.spellsForTraining(t, opt.version, seed);
    for (const seat of ['a', 'b']) {
      const user = makeBot(code);
      if (!user.bot) {
        failures.push({ opponent: t.id, seat, seed, reason: 'compile', time: 0, message: String(user.error && user.error.message) });
        continue;
      }
      const opp = t.make();
      const bots = seat === 'a' ? { a: user.bot, b: opp } : { a: opp, b: user.bot };
      const sp = seat === 'a' ? { a: spells, b: opponentSpells } : { a: opponentSpells, b: spells };
      const r = E.playMatch(bots, seed, {
        spells: sp, leftSeat: 'a', maxTicks: opt.maxTicks, perSideBudgetMs: opt.perSideBudgetMs, version: opt.version,
      });
      games.push({ opponent: t.id, seat, seed, winner: r.winner, reason: r.reason, ticks: r.ticks });
      if (r.failedSeat === seat || r.failedSeat === 'both') {
        failures.push({ opponent: t.id, seat, seed, reason: r.reason, time: r.ticks / 10 });
      }
    }
  }
  return { passed: failures.length === 0, failures, games };
}

module.exports = { runSmokeTests };
