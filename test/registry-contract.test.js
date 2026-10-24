'use strict';
// 注册表契约测试：遍历 games/registry 里的全部 manifest，自动校验新增游戏时最容易漏的两条平台约定。
// 新游戏登记后会自动被覆盖，不必在游戏自己的测试里重复写（见 GameDesign/平台工程/新增游戏SOP_v1.0.md 步骤 3、9）。
//   1) avatarPrefix：头像文件名是 <前缀><选手id>.<png|jpg>（server.js 的 saveAvatarFile）。前缀重复、或一方等于
//      另一方加数字，会让不同游戏的同 id 选手头像互相覆盖，而路由层不会报错。
//   2) limits：execpool.run 按 limits[kind] 取硬超时，漏配会直接 reject「未注册的执行任务」。
const test = require('node:test');
const assert = require('node:assert/strict');
const { manifests } = require('../games/registry');

// 钳王争霸沿用空前缀（头像文件名 = <选手id>.png，历史公开契约），是唯一允许为空的游戏。
const LEGACY_EMPTY_PREFIX_GAME = 'clawclash';
// 已退出的囚徒游戏曾用 'p'：旧头像与历史备份未处理完前不得复用（见囚徒困境移除说明）。
const RESERVED_AVATAR_PREFIXES = ['p'];

// 返回违规描述数组，空数组 = 合规。entries: [[gameId, avatarPrefix], ...]
function avatarPrefixProblems(entries) {
  const problems = [];
  for (const [id, prefix] of entries) {
    if (typeof prefix !== 'string') { problems.push(`${id}: avatarPrefix 必须是字符串`); continue; }
    if (!/^[a-z]*$/.test(prefix)) problems.push(`${id}: avatarPrefix '${prefix}' 只能由小写字母组成`);
    if (prefix === '' && id !== LEGACY_EMPTY_PREFIX_GAME) problems.push(`${id}: 只有 ${LEGACY_EMPTY_PREFIX_GAME} 可以使用空前缀`);
    if (RESERVED_AVATAR_PREFIXES.includes(prefix)) problems.push(`${id}: avatarPrefix '${prefix}' 是保留前缀（已退出游戏的历史资产）`);
  }
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [idA, a] = entries[i];
      const [idB, b] = entries[j];
      if (typeof a !== 'string' || typeof b !== 'string') continue;
      if (a === b) {
        problems.push(`${idA} 与 ${idB}: avatarPrefix 重复 '${a}'`);
      } else if ((b.startsWith(a) && /^\d+$/.test(b.slice(a.length))) || (a.startsWith(b) && /^\d+$/.test(a.slice(b.length)))) {
        // 选手 id 是纯数字：一方前缀 = 另一方前缀 + 若干数字时，会生成同名文件（如 'd'+12 与 'd1'+2 都是 d12）
        problems.push(`${idA} 与 ${idB}: avatarPrefix '${a}' 与 '${b}' 会生成同名头像文件`);
      }
    }
  }
  return problems;
}

// manifest.tasks 里的每个 kind 都必须有 limits[kind]（毫秒，正数）
function limitProblems(id, manifest) {
  const problems = [];
  for (const kind of Object.keys(manifest.tasks || {})) {
    const ms = manifest.limits && manifest.limits[kind];
    if (!(Number.isFinite(ms) && ms > 0)) problems.push(`${id}: tasks.${kind} 缺少有效的 limits.${kind}（毫秒，正数）`);
  }
  return problems;
}

test('avatarPrefix：已登记游戏的前缀合规且互不撞名', () => {
  const entries = Object.entries(manifests).map(([id, m]) => [id, m.avatarPrefix]);
  assert.ok(entries.length > 0, '注册表不应为空');
  assert.deepEqual(avatarPrefixProblems(entries), []);
});

test('avatarPrefix 校验器能识别各类违规，且不误伤合规组合', () => {
  const bad = {
    '前缀重复': [['a', 'x'], ['b', 'x']],
    '含大写': [['a', 'D']],
    '含数字': [['a', 'd1']],
    '非钳王使用空前缀': [['newgame', '']],
    '保留前缀 p': [['newgame', 'p']],
    '旧前缀加数字会撞名': [['a', 'd'], ['b', 'd1']],
    '数字开头会与钳王空前缀撞名': [['clawclash', ''], ['b', '1']],
    '不是字符串': [['a', undefined]],
  };
  for (const [name, entries] of Object.entries(bad)) {
    assert.ok(avatarPrefixProblems(entries).length > 0, `应识别违规：${name}`);
  }
  assert.deepEqual(avatarPrefixProblems([['clawclash', ''], ['darkchess', 'd'], ['xq', 'xq']]), []);
});

test('limits：已登记游戏的 tasks 里每个 kind 都有硬超时', () => {
  const problems = Object.entries(manifests).flatMap(([id, m]) => limitProblems(id, m));
  assert.deepEqual(problems, []);
});

test('limits 校验器能识别缺失与非法数值，且不误伤合规组合', () => {
  const task = () => {};
  assert.equal(limitProblems('g', { tasks: { smoke: task }, limits: {} }).length, 1, '缺失');
  assert.equal(limitProblems('g', { tasks: { smoke: task }, limits: { smoke: 0 } }).length, 1, '为 0');
  assert.equal(limitProblems('g', { tasks: { smoke: task }, limits: { smoke: '30000' } }).length, 1, '不是数字');
  assert.equal(limitProblems('g', { tasks: { smoke: task, play: task }, limits: { smoke: 1000 } }).length, 1, '漏一个 kind');
  assert.deepEqual(limitProblems('g', { tasks: { smoke: task }, limits: { smoke: 1000, play: 5000 } }), []);
});
