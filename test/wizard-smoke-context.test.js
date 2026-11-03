'use strict';
// 平台改动：提交/回滚时允许游戏补充烟雾测试上下文（巫师对决需要自己的本命六咒）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { smokePayload } = require('../platform/routes_game');

test('没有 smokeContext 的游戏：payload 与改动前完全一致', () => {
  assert.deepEqual(smokePayload({}, { id: 1 }, 'CODE'), { code: 'CODE' });
  assert.deepEqual(smokePayload({ smokeContext: null }, { id: 1 }, 'CODE'), { code: 'CODE' });
});

test('提供 smokeContext 的游戏：合并进 payload，且 code 不被覆盖', () => {
  const web = { smokeContext: (p) => ({ spells: ['a', 'b'], playerId: p.id }) };
  assert.deepEqual(smokePayload(web, { id: 7 }, 'CODE'), { code: 'CODE', spells: ['a', 'b'], playerId: 7 });
  const evil = { smokeContext: () => ({ code: 'EVIL' }) };
  assert.equal(smokePayload(evil, { id: 1 }, 'CODE').code, 'CODE');
});

test('smokeContext 抛错时退回只有 code（平台不受影响；烟雾测试会因缺少上下文失败）', () => {
  const web = { smokeContext: () => { throw new Error('db down'); } };
  assert.deepEqual(smokePayload(web, { id: 1 }, 'CODE'), { code: 'CODE' });
});
