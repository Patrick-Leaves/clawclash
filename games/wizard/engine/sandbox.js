'use strict';
// 用 vm 执行玩家脚本：每次 onTurn 强制挂钟超时（阻断死循环/长耗时）。
//
// 安全声明：vm 不是安全边界；本模块只做两件事——①挂钟超时阻断死循环；②不向沙箱注入宿主内置对象。
// 生产必须叠加 OS 级隔离（降权进程、只读 FS、禁网、密钥与 DB 不可达），详见 SECURITY.md。
// 返回值不在此处校验：引擎按规则 §14.4 统一判定 illegal / 忽略。
const vm = require('vm');

const COMPILE_TIMEOUT_MS = 2000; // 顶层代码（定义 onTurn）最长运行时间
const MOVE_TIMEOUT_MS = 3000;    // 单次 onTurn 调用最长挂钟时间

function compile(code) {
  try {
    const wrapped = `(function(module,exports){${code}\n})(module,exports)`;
    const mod = { exports: {} };
    const ctx = vm.createContext({
      module: mod, exports: mod.exports,
      console: { log() {}, warn() {}, error() {} },
    });
    new vm.Script(wrapped, { filename: 'bot.js' }).runInContext(ctx, { timeout: COMPILE_TIMEOUT_MS });
    let onTurn = mod.exports;
    if (typeof onTurn !== 'function' && mod.exports && typeof mod.exports.onTurn === 'function') onTurn = mod.exports.onTurn;
    if (typeof onTurn !== 'function') throw new Error('代码必须 export 一个函数，或 exports.onTurn = function...');
    return { onTurn, ctx, error: null };
  } catch (e) {
    return { onTurn: null, ctx: null, error: e };
  }
}

function makeBot(code) {
  const { onTurn, ctx, error } = compile(code);
  if (error) return { bot: null, error };
  ctx.__onTurn = onTurn;
  const invoker = new vm.Script('__onTurn(__me, __opp, __game)', { filename: 'invoke.js' });
  const bot = {
    name: 'user',
    onTurn(me, opponent, game, timeoutMs = MOVE_TIMEOUT_MS) {
      ctx.__me = me; ctx.__opp = opponent; ctx.__game = game;
      try {
        const timeout = Math.max(1, Math.floor(Math.min(MOVE_TIMEOUT_MS, timeoutMs)));
        return invoker.runInContext(ctx, { timeout });
      } catch (e) {
        const msg = (e && e.message) ? e.message : String(e);
        const timedOut = /timed out|Script execution timed out/i.test(msg);
        const err = new Error(timedOut ? '挂钟超时（onTurn 超过单次时限）' : msg);
        err.timeout = timedOut;
        throw err;
      } finally {
        ctx.__me = ctx.__opp = ctx.__game = null;
      }
    },
  };
  return { bot, error: null };
}

module.exports = { compile, makeBot, COMPILE_TIMEOUT_MS, MOVE_TIMEOUT_MS };
