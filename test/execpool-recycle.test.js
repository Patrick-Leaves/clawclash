'use strict';
// 执行池的「长期运行」路径：RECYCLE_AFTER=200 换新、MAX_QUEUE=16 背压。
// 独立测试进程，先设 RUNNER_POOL_SIZE=1：RECYCLE_AFTER 按 worker 计数，队列上限也需要单 worker 才可构造。
process.env.RUNNER_POOL_SIZE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const execpool = require('../platform/execpool');

const FAST = 'exports.onTurn = function (me, opp, game) { return game.legalActions[0]; };';
const SLOW = 'exports.onTurn = function (me, opp, game) { var t = Date.now(); while (Date.now() - t < 2900) {} return game.legalActions[0]; };';
// 通过 vm 逃逸在 runner 宿主进程上留标记；只有同一 worker 的后续任务能看到它。
const SET_PROBE = "exports.onTurn = function (me, opp, game) { var p = game.constructor.constructor('return process')(); p.__ccRecycleProbe = 1; return game.legalActions[0]; };";
const CHECK_PROBE = "exports.onTurn = function (me, opp, game) { var p = game.constructor.constructor('return process')(); if (p.__ccRecycleProbe) return { action: 'place', at: [-1, -1] }; return game.legalActions[0]; };";

function spec(code) {
  return { mode: 'vs', humanSeat: 'b', blackSeat: 'a', seed: 1, history: [], opponent: { kind: 'bot', code } };
}

test('RECYCLE_AFTER=200：第 200 个任务后换新 worker，旧进程标记消失', { timeout: 60000 }, async () => {
  const set = await execpool.run('reversi', 'play', { spec: spec(SET_PROBE) });
  assert.ok(set && set.payload, '标记任务应成功');

  for (let i = 0; i < 199; i++) {
    const r = await execpool.run('reversi', 'play', { spec: spec(FAST) });
    assert.ok(r && r.payload, `第 ${i + 2} 个任务应成功`);
  }

  const check = await execpool.run('reversi', 'play', { spec: spec(CHECK_PROBE) });
  assert.ok(check && check.payload, '检查任务应成功');
  assert.notEqual(check.payload.status.reason, 'illegal',
    '第 201 个任务应落在新 worker 上；旧 worker 的宿主标记不应残留');
});

test('MAX_QUEUE=16：队列满后新任务立即 busy，排空后恢复', { timeout: 30000 }, async () => {
  const slow = execpool.run('reversi', 'play', { spec: spec(SLOW) });
  await new Promise((r) => setTimeout(r, 100)); // 确保慢任务已占住唯一 worker

  const queued = [];
  for (let i = 0; i < 16; i++) queued.push(execpool.run('reversi', 'play', { spec: spec(FAST) }));

  await assert.rejects(
    execpool.run('reversi', 'play', { spec: spec(FAST) }),
    (e) => e.busy === true,
    '队列达到 16 后新任务应 busy',
  );

  const results = await Promise.all([slow, ...queued]);
  for (const r of results) assert.ok(r && r.payload, '已入队的任务应全部完成');

  const after = await execpool.run('reversi', 'play', { spec: spec(FAST) });
  assert.ok(after && after.payload, '排空后应恢复正常接单');
});
