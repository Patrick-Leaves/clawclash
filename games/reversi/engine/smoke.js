'use strict';
// 发布烟雾测试：三名训练棋手各与用户脚本对弈、用户分别执黑/执白各 1 局，共 6 局，固定种子。
// 任何一局以 illegal/runtime/error 终局（且输家是用户方）→ 发布失败；正常输棋/和棋不拦截。
const { playMatch } = require('./engine');
const { getTrainingBot } = require('./training_bots');
const { makeBot } = require('./sandbox');

const SMOKE_PLAN = [
  { trainerId: 'suishou', trainerName: '随手', userSide: 'black', seed: 10101 },
  { trainerId: 'suishou', trainerName: '随手', userSide: 'white', seed: 10102 },
  { trainerId: 'tanchi', trainerName: '贪吃', userSide: 'black', seed: 20201 },
  { trainerId: 'tanchi', trainerName: '贪吃', userSide: 'white', seed: 20202 },
  { trainerId: 'zhanjiao', trainerName: '占角', userSide: 'black', seed: 30301 },
  { trainerId: 'zhanjiao', trainerName: '占角', userSide: 'white', seed: 30302 },
];

const FAIL_REASONS = new Set(['illegal', 'runtime', 'error']);

// 返回 { passed, failures }；failures: [{ opponent, side, seed, reason, turn, detail }]
function runSmokeTests(code) {
  const { bot: userBot, error: compileError } = makeBot(code);
  if (compileError) {
    return {
      passed: false,
      failures: [{ opponent: '—', side: '—', seed: 0, reason: 'error', turn: 0, detail: `编译失败: ${compileError.message}` }],
    };
  }

  const failures = [];
  for (const plan of SMOKE_PLAN) {
    const trainer = getTrainingBot(plan.trainerId);
    // 用户固定坐 a 座，按计划决定本局执黑还是执白。
    const bots = { a: userBot, b: trainer };
    const blackSeat = plan.userSide === 'black' ? 'a' : 'b';
    const result = playMatch(bots, plan.seed, Infinity, { blackSeat });
    if (FAIL_REASONS.has(result.reason) && result.winner !== 'a') {
      failures.push({
        opponent: plan.trainerName, side: plan.userSide, seed: plan.seed,
        reason: result.reason, turn: result.turns,
        detail: `终局原因: ${result.reason}`,
      });
    }
  }
  return { passed: failures.length === 0, failures };
}

module.exports = { runSmokeTests, SMOKE_PLAN };
