'use strict';
// 巫师对决沙箱：vm 编译 + 挂钟超时；返回值交给引擎规范化（§14.4）。
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../games/wizard/engine/sandbox');

test('编译并调用 module.exports 与 exports.onTurn 两种写法', () => {
  const a = S.makeBot('module.exports = function (me) { return { move: [1, 0] }; };');
  assert.equal(a.error, null);
  assert.deepEqual(JSON.parse(JSON.stringify(a.bot.onTurn({}, {}, {}))), { move: [1, 0] }, '跨 realm 对象用 JSON 往返比较');
  const b = S.makeBot('exports.onTurn = function () { return null; };');
  assert.equal(b.bot.onTurn({}, {}, {}), null);
});

test('编译错误返回 error 而不是抛出', () => {
  const r = S.makeBot('module.exports = function ( {');
  assert.ok(r.error);
  assert.equal(r.bot, null);
  const r2 = S.makeBot('module.exports = 42;');
  assert.ok(r2.error);
});

test('超时被标记为 timeout，异常原样抛出', () => {
  const r = S.makeBot('module.exports = function () { for (;;) {} };');
  assert.throws(() => r.bot.onTurn({}, {}, {}, 30), (e) => e.timeout === true);
  const r2 = S.makeBot('module.exports = function () { throw new Error("boom"); };');
  assert.throws(() => r2.bot.onTurn({}, {}, {}), /boom/);
});

test('返回值原样交给引擎：数字、字符串都返回，由引擎判 illegal', () => {
  const r = S.makeBot('module.exports = function () { return 7; };');
  assert.equal(r.bot.onTurn({}, {}, {}), 7);
});
