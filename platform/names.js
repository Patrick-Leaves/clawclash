'use strict';
// 展示名称的统一规则（平台级）：账号昵称与各游戏的棋手/Bot 名称。
//
// 为什么要限长：昵称会出现在顶栏、天梯榜「玩家」列、对战卡片、侧栏色卡等窄位置。
// 账号昵称上限 16、棋手/Bot 名称上限 12（中文/英文/数字都按 1 个字符计），
// 既能容纳正常昵称，又不会再出现「黑白棋手1792843108296-0」这类 20 字符长名撑坏版式。
//
// 计数按 Unicode 码点（[...name].length）；拒绝控制字符与格式字符（换行、零宽字符等），
// 与注册模块原有的昵称规则一致。HTML 输入框的 maxlength 由前端另行设置（按 UTF-16 单元计数，
// 对中文/英文与码点计数一致；emoji 等少见场景浏览器侧会更严格，服务端仍按码点兜底）。
const ACCOUNT_NICKNAME_MAX = 16;
const PLAYER_NAME_MAX = 12;

// 返回错误文案；合规返回 null。label 用于拼出「昵称」「棋手名称」等具体提示。
function nameError(raw, max, label = '名称') {
  if (typeof raw !== 'string') return `${label}格式不正确`;
  const name = raw.trim();
  if (!name) return `${label}不能为空`;
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return `${label}不能包含换行、零宽字符等控制字符`;
  if ([...name].length > max) return `${label}最多 ${max} 个字符`;
  return null;
}

function normalizeName(raw, max, label = '名称') {
  const error = nameError(raw, max, label);
  return error ? { error } : { name: raw.trim() };
}

module.exports = { ACCOUNT_NICKNAME_MAX, PLAYER_NAME_MAX, nameError, normalizeName };
