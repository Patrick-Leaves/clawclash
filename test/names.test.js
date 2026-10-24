'use strict';
// 展示名称统一规则（platform/names.js）的边界测试。
const test = require('node:test');
const assert = require('node:assert/strict');
const { ACCOUNT_NICKNAME_MAX, PLAYER_NAME_MAX, nameError, normalizeName } = require('../platform/names');

test('账号昵称上限 16 个字符（中文/英文/emoji 按码点计）', () => {
  assert.equal(ACCOUNT_NICKNAME_MAX, 16);
  assert.equal(nameError('字'.repeat(16), ACCOUNT_NICKNAME_MAX, '昵称'), null);
  assert.equal(nameError('x'.repeat(16), ACCOUNT_NICKNAME_MAX, '昵称'), null);
  assert.equal(nameError('😀'.repeat(16), ACCOUNT_NICKNAME_MAX, '昵称'), null);
  assert.match(nameError('字'.repeat(17), ACCOUNT_NICKNAME_MAX, '昵称'), /最多 16 个字符/);
  assert.match(nameError('x'.repeat(17), ACCOUNT_NICKNAME_MAX, '昵称'), /最多 16 个字符/);
  assert.match(nameError('😀'.repeat(17), ACCOUNT_NICKNAME_MAX, '昵称'), /最多 16 个字符/);
});

test('棋手/Bot 名称上限 12 个字符', () => {
  assert.equal(PLAYER_NAME_MAX, 12);
  assert.equal(nameError('黑白棋手', PLAYER_NAME_MAX, '棋手名称'), null);
  assert.equal(nameError('字'.repeat(12), PLAYER_NAME_MAX, '棋手名称'), null);
  assert.match(nameError('字'.repeat(13), PLAYER_NAME_MAX, '棋手名称'), /棋手名称最多 12 个字符/);
  assert.match(nameError('黑白棋手1792843108296-0', PLAYER_NAME_MAX, '棋手名称'), /最多 12 个字符/);
});

test('名称去首尾空格后计数；空名称、控制/格式字符被拒绝', () => {
  assert.deepEqual(normalizeName('  棋手甲  ', PLAYER_NAME_MAX, '棋手名称'), { name: '棋手甲' });
  assert.match(nameError('   ', PLAYER_NAME_MAX, '棋手名称'), /不能为空/);
  assert.match(nameError('x​y', PLAYER_NAME_MAX, '棋手名称'), /控制字符/);
  assert.match(nameError('x\ny', PLAYER_NAME_MAX, '棋手名称'), /控制字符/);
  assert.match(nameError(null, PLAYER_NAME_MAX, '棋手名称'), /格式不正确/);
  assert.match(nameError(123, PLAYER_NAME_MAX, '棋手名称'), /格式不正确/);
});

test('名称中的普通空格、标点、中文标点允许', () => {
  for (const name of ['黑 白 棋', 'Claw Master', '棋手·甲', 'A-1_2']) {
    assert.equal(nameError(name, PLAYER_NAME_MAX, '棋手名称'), null, name);
  }
});
