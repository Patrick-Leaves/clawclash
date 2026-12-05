'use strict';
// 巫师对决 · 阶段 2 端到端：真实 server + 临时库，走完
// 注册 → 建巫师 → 抽本命三咒 → 提交（烟雾用到本命咒）→ 挑战 → 天梯与公开回放。
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { startApp } = require('./helpers/app');
const { isolateWizardAvatars } = require('./helpers/wizard-appearance-db');
const { playMatch, replayFrom } = require('../games/wizard/engine/engine');

async function api(base, method, p, { cookie, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  let json = null;
  try { json = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, json, cookie: setCookie.length ? setCookie[0].split(';')[0] : null };
}

async function register(base, nick, email) {
  const sent = await api(base, 'POST', '/api/account/register', {
    body: { registrationProtocol: 'email-code-v1', nickname: nick, email, password: 'password123' },
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  const verified = await api(base, 'POST', '/api/account/verify-code', {
    body: { email, registrationId: sent.json.registrationId, code: sent.json.devCode },
  });
  assert.equal(verified.status, 201, JSON.stringify(verified.json));
  return verified.cookie;
}

const botCode = (tag) => `// ${tag}
module.exports = function onTurn(me, opponent, game) {
  if (game.clash) return { focus: 1 };
  const s = me.spells.find((x) => x.level === 1 && x.cooldown === 0);
  if (s && !me.casting) return { cast: { spell: s.id, aim: opponent.pos } };
  return { move: null };
};`;

test('巫师对决：建号 → 本命三咒 → 提交 → 训练观战 → 挑战与新旧公开回放', { timeout: 240000 }, async (t) => {
  const srv = await startApp(t);
  const { releaseReservation } = isolateWizardAvatars(t, srv, 2);
  const B = srv.base;
  const stamp = Date.now();

  const cookieA = await register(B, '巫甲', `wz-a-${stamp}@test.dev`);
  const cookieB = await register(B, '巫乙', `wz-b-${stamp}@test.dev`);

  // 建两名巫师
  const ca = await api(B, 'POST', '/api/games/wizard/create', { cookie: cookieA, body: { name: '巫甲', appearance: { kind: 'preset', preset: 3 } } });
  assert.equal(ca.status, 201, JSON.stringify(ca.json));
  const idA = ca.json.wizardId;
  const cb = await api(B, 'POST', '/api/games/wizard/create', { cookie: cookieB, body: { name: '巫乙', appearance: { kind: 'preset', preset: 1 } } });
  assert.equal(cb.status, 201, JSON.stringify(cb.json));
  const idB = cb.json.wizardId;
  releaseReservation();

  // 本命三咒在建号时保存，公开、每级 1 个、重复读取不变。
  const initialDb = new DatabaseSync(srv.dbFile);
  const initialSpells = initialDb.prepare('SELECT spells FROM wizard_spells WHERE player_id=?').get(idA);
  initialDb.close();
  const sp1 = await api(B, 'GET', `/api/games/wizard/players/${idA}/spells`);
  assert.equal(sp1.status, 200);
  assert.deepEqual(sp1.json.spells.map((s) => s.level), [1, 2, 3]);
  assert.ok(initialSpells, '创建成功时已保存抽签结果');
  assert.deepEqual(JSON.parse(initialSpells.spells), sp1.json.spells.map((s) => s.id));
  assert.ok(sp1.json.guardian && sp1.json.guardianName);
  const sp2 = await api(B, 'GET', `/api/games/wizard/players/${idA}/spells`);
  assert.deepEqual(sp2.json.spells, sp1.json.spells, '本命咒必须永久固定');

  // 模拟升级前已抽签的巫师和使用六咒的公开对局。
  const legacySpells = ['fireball', 'stun', 'petrify', 'shield', 'guardian', 'blast'];
  const idle = { onTurn: () => ({}) };
  const legacy = playMatch({ a: idle, b: idle }, 101, {
    spells: { a: legacySpells, b: legacySpells }, version: 2, maxTicks: 12, log: true,
  });
  const oldDb = new DatabaseSync(srv.dbFile);
  oldDb.prepare('UPDATE wizard_spells SET spells=?, guardian=?, rules_version=2 WHERE player_id=?')
    .run(JSON.stringify(legacySpells), 'owl', idB);
  const oldAssignment = oldDb.prepare('SELECT * FROM wizard_spells WHERE player_id=?').get(idB);
  oldDb.prepare(`INSERT INTO wizard_matches (
    match_url_id, challenger_player_id, challenged_player_id, ch_code_version, cd_code_version,
    ch_code_hash, cd_code_hash, rules_version, winner, reason, ticks, left_seat, ch_hp, cd_hp,
    ch_spells, cd_spells, end_hash, decision_log, rng_log, meta_json, seed, played_at
  ) VALUES ('1e6ac10000000001', ?, ?, 1, 1, 'old-a', 'old-b', 2, 'draw', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 101, 1)`)
    .run(idA, idB, legacy.reason, legacy.ticks, legacy.leftSeat, legacy.hp.a, legacy.hp.b,
      JSON.stringify(legacySpells), JSON.stringify(legacySpells), legacy.endHash,
      JSON.stringify(legacy.decisionLog), JSON.stringify(legacy.rngLog), JSON.stringify({ maxTicks: legacy.maxTicks }));
  oldDb.close();

  const upgraded = await api(B, 'GET', `/api/games/wizard/players/${idB}/spells`);
  assert.equal(upgraded.status, 200);
  assert.deepEqual(upgraded.json.spells.map((s) => s.id), ['fireball', 'petrify', 'guardian']);
  assert.equal(upgraded.json.guardian, 'owl');
  const oldReplay = await api(B, 'GET', '/api/games/wizard/match/1e6ac10000000001');
  assert.equal(oldReplay.status, 200, JSON.stringify(oldReplay.json));
  assert.equal(oldReplay.json.rulesVersion, 2);
  assert.equal(oldReplay.json.integrityOk, true);
  assert.deepEqual(oldReplay.json.replay.spells.b, legacySpells);

  // 取密钥
  const prompt = await api(B, 'GET', '/api/games/wizard/me/prompt', { cookie: cookieA });
  const keyA = (prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];
  assert.ok(keyA, 'prompt 中应含完整巫师密钥');
  const promptB = await api(B, 'GET', '/api/games/wizard/me/prompt', { cookie: cookieB });
  const keyB = (promptB.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];

  // 新游戏密钥只能访问自己的游戏；反向也必须拒绝。
  const claw = await api(B, 'POST', '/api/games/clawclash/create', { cookie: cookieA, body: { name: '钳甲' } });
  assert.equal(claw.status, 201, JSON.stringify(claw.json));
  const clawPrompt = await api(B, 'GET', '/api/games/clawclash/me/prompt', { cookie: cookieA });
  const clawKey = (clawPrompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];
  assert.ok(clawKey);
  const dark = await api(B, 'POST', '/api/games/darkchess/create', { cookie: cookieA, body: { name: '暗甲' } });
  assert.equal(dark.status, 201, JSON.stringify(dark.json));
  const darkPrompt = await api(B, 'GET', '/api/games/darkchess/me/prompt', { cookie: cookieA });
  const darkKey = (darkPrompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];
  const reversi = await api(B, 'POST', '/api/games/reversi/create', { cookie: cookieA, body: { name: '黑甲' } });
  assert.equal(reversi.status, 201, JSON.stringify(reversi.json));
  const reversiPrompt = await api(B, 'GET', '/api/games/reversi/me/prompt', { cookie: cookieA });
  const reversiKey = (reversiPrompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];
  for (const [gid, key] of [['clawclash', clawKey], ['darkchess', darkKey], ['reversi', reversiKey]]) {
    assert.ok(key, gid + ' 密钥');
    assert.equal((await api(B, 'GET', `/api/games/${gid}/agent/info`, { bearer: keyA })).status, 401);
    assert.equal((await api(B, 'GET', '/api/games/wizard/agent/info', { bearer: key })).status, 401);
  }

  // 失败的脚本：6 局都被拦、带明细、不占版本号
  const bad = await api(B, 'POST', '/api/games/wizard/agent/code/submit', {
    bearer: keyA, body: { code: 'module.exports = function () { throw new Error("boom"); };', submittedBy: 'e2e' },
  });
  assert.equal(bad.status, 422);
  assert.equal(bad.json.failures.length, 6);
  assert.ok(bad.json.failures.every((f) => f.reason === 'error'));

  // 烟雾测试拿到了这名巫师自己的本命三咒，训练对手也只有三咒。
  const ids = sp1.json.spells.map((s) => s.id).sort().join(',');
  const prove = `module.exports = function (me, opponent, game) {
    const got = me.spells.map((s) => s.id).sort().join(',');
    if (got !== ${JSON.stringify(ids)}) throw new Error('smoke spells mismatch: ' + got);
    if (opponent.spells.map((s) => s.level).join(',') !== '1,2,3') throw new Error('training spells mismatch');
    return { move: null };
  };`;
  const okA = await api(B, 'POST', '/api/games/wizard/agent/code/submit', {
    bearer: keyA, body: { code: prove, notes: '证明烟雾用到本命咒', submittedBy: 'e2e' },
  });
  assert.equal(okA.status, 200, JSON.stringify(okA.json));
  assert.equal(okA.json.version, 1);

  // 双方发布能打的脚本
  assert.equal((await api(B, 'POST', '/api/games/wizard/agent/code/submit', {
    bearer: keyA, body: { code: botCode('a'), notes: '实战', submittedBy: 'e2e' },
  })).status, 200);
  assert.equal((await api(B, 'POST', '/api/games/wizard/agent/code/submit', {
    bearer: keyB,
    body: { code: `module.exports = (_, opponent) => ({ move: [0, 1], cast: { spell: 'stun', aim: opponent.pos } });`,
      notes: '旧脚本尝试施放未保留的昏雷咒', submittedBy: 'e2e' },
  })).status, 200);

  // 观战：用已发布脚本在服务器执行池打训练对手，返回可回放的整场记录
  const watch = await api(B, 'POST', '/api/games/wizard/play', { cookie: cookieA, body: { training: 'apprentice' } });
  assert.equal(watch.status, 200, JSON.stringify(watch.json));
  assert.ok(['win', 'loss', 'draw'].includes(watch.json.result));
  assert.ok(watch.json.replay.decisionLog.length > 0);
  assert.equal(watch.json.replay.leftSeat, 'a');
  assert.deepEqual(watch.json.replay.spells.a, sp1.json.spells.map((s) => s.id));
  assert.equal(watch.json.replay.spells.b.length, 3);
  assert.equal(replayFrom(watch.json.replay).endHash, watch.json.endHash);
  assert.equal((await api(B, 'POST', '/api/games/wizard/play', { body: { training: 'apprentice' } })).status, 401);
  assert.equal((await api(B, 'POST', '/api/games/wizard/play', { cookie: cookieA, body: { training: 'nope' } })).status, 400);

  // 挑战：一局定胜负
  assert.equal((await api(B, 'GET', `/api/games/wizard/players/${idA}/appearance`)).json.preset, 3);
  // 模拟没有外观记录的历史巫师，回放应降级到固定的 1 号预设。
  const legacyAppearance = new DatabaseSync(srv.dbFile);
  legacyAppearance.prepare('DELETE FROM wizard_appearance WHERE player_id=?').run(idB);
  legacyAppearance.close();
  const ch = await api(B, 'POST', '/api/games/wizard/agent/challenge', {
    bearer: keyA, body: { challengedWizardId: idB },
  });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.ok(['challenger', 'challenged', 'draw'].includes(ch.json.result));
  assert.ok(ch.json.ticks > 0 && ch.json.ticks <= 900);
  assert.deepEqual(Object.keys(ch.json.hp).sort(), ['challenged', 'challenger']);
  assert.deepEqual(ch.json.spells.challenger, sp1.json.spells);
  assert.deepEqual(ch.json.spells.challenged, upgraded.json.spells);
  assert.equal(ch.json.scored, true);
  assert.ok(ch.json.rpChange.challenger && ch.json.rpChange.challenged);
  const locked = await api(B, 'POST', '/api/games/wizard/me/appearance/preset', { cookie: cookieA, body: { preset: 8 } });
  assert.equal(locked.status, 409);

  // 公开回放：白名单字段；不泄露 seed / 代码哈希 / 内部列
  const md = await api(B, 'GET', '/api/games/wizard/match/' + ch.json.matchUrlId);
  assert.equal(md.status, 200);
  assert.equal(md.json.rulesVersion, 3);
  assert.deepEqual(md.json.spells.challenger, sp1.json.spells.map((s) => s.id));
  assert.deepEqual(md.json.spells.challenged, upgraded.json.spells.map((s) => s.id));
  assert.equal(md.json.replayAvailable, true);
  assert.equal(md.json.integrityOk, true, '服务端重算必须与记录一致');
  assert.ok(md.json.replay.decisionLog.length > 0, '回放应带逐帧决定');
  assert.deepEqual(md.json.replay.decisionLog.find((d) => d[1] === 'b'), [0, 'b', [0, 1000], null],
    '旧脚本施放未保留的咒语时，回放保留走位但没有施法');
  assert.ok(md.json.replay.rngLog.length > 0, '回放应带引擎随机结果');
  assert.ok(md.json.replay.endHash, '回放应带终局校验码供浏览器复核');
  assert.equal(md.json.appearanceSnapshot, true);
  assert.equal(md.json.replay.appearances.a.preset, 3, '历史回放保留创建时预设');
  assert.equal(md.json.replay.appearances.b.preset, 1, '没有外观记录的旧玩家默认外观可降级');
  assert.equal(Object.hasOwn(md.json.replay, 'seed'), false);
  const presentation = await api(B, 'GET', '/api/games/wizard/matches/' + ch.json.matchUrlId + '/presentation');
  assert.equal(presentation.status, 200, JSON.stringify(presentation.json));
  assert.equal(presentation.json.integrityOk, true);
  assert.equal(presentation.json.replay.endHash, md.json.replay.endHash);
  assert.equal(presentation.json.replay.presentation.records.length, ch.json.ticks);
  for (const key of ['seed', 'decisionLog', 'rngLog']) {
    assert.equal(Object.hasOwn(presentation.json.replay, key), false);
  }
  const publicInfo = await api(B, 'GET', `/api/games/wizard/players/${idB}/public`);
  assert.equal(publicInfo.status, 200);
  assert.equal(publicInfo.json.wizard.id, idB);
  const publicMatches = await api(B, 'GET', `/api/games/wizard/players/${idB}/matches/public`);
  assert.equal(publicMatches.status, 200);
  assert.ok(publicMatches.json.battles.some((b) => b.matchUrlId === ch.json.matchUrlId));
  for (const k of ['seed', 'ch_code_hash', 'cd_code_hash', 'game_json', 'decision_log']) {
    assert.equal(Object.hasOwn(md.json, k), false, '公开回放不得包含 ' + k);
  }

  // 回放日志被篡改时，接口应给出人话错误，不返回半截回放。
  const inspect = new DatabaseSync(srv.dbFile);
  const stored = inspect.prepare('SELECT decision_log, seed FROM wizard_matches WHERE match_url_id=?').get(ch.json.matchUrlId);
  assert.equal(stored.seed, 0, '旧巫师战报表将种子列用作兼容占位');
  assert.equal(inspect.prepare("SELECT seed FROM battles WHERE game_id='wizard' AND url_id=?").get(ch.json.matchUrlId).seed, null);
  inspect.prepare('UPDATE wizard_matches SET decision_log=? WHERE match_url_id=?')
    .run(JSON.stringify([[9999, 'a', null, null]]), ch.json.matchUrlId);
  const malformed = await api(B, 'GET', '/api/games/wizard/match/' + ch.json.matchUrlId);
  assert.equal(malformed.status, 422, JSON.stringify(malformed.json));
  assert.equal(malformed.json.ok, false);
  assert.match(malformed.json.error, /回放/);
  inspect.prepare('UPDATE wizard_matches SET decision_log=? WHERE match_url_id=?')
    .run(stored.decision_log, ch.json.matchUrlId);
  assert.deepEqual(inspect.prepare('SELECT * FROM wizard_spells WHERE player_id=?').get(idB), oldAssignment);
  inspect.close();

  // 我的战绩 / 侦察对手战绩
  const mine = await api(B, 'GET', '/api/games/wizard/agent/matches', { bearer: keyA });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.battles.length, 1);
  const scout = await api(B, 'GET', `/api/games/wizard/agent/opponents/${idB}/matches`, { bearer: keyA });
  assert.equal(scout.status, 200);
  assert.equal(scout.json.total, 1);
  assert.ok(scout.json.matches[0].chCodeHash, '侦察接口按白名单返回代码哈希（原有契约）');

  // 天梯与列表
  const lb = await api(B, 'GET', '/api/games/wizard/leaderboard');
  assert.equal(lb.status, 200);
  assert.deepEqual(lb.json.leaderboard.map((r) => r.wizardId).sort(), [idA, idB].sort());
  const games = await api(B, 'GET', '/api/games');
  assert.ok(games.json.games.some((g) => g.id === 'wizard'));
  const guide = await fetch(B + '/games/wizard/agent-guide');
  assert.equal(guide.status, 200);
  assert.ok((await guide.text()).includes('巫师对决 Agent 指南'));

  // 本命咒公开但不能被不同游戏密钥越权访问
  assert.equal((await api(B, 'GET', `/api/games/wizard/players/${idA}/spells`, { bearer: 'sk_wrong' })).status, 200, '本命咒是公开信息');
  assert.equal((await api(B, 'GET', '/api/games/wizard/agent/info', { bearer: 'sk_wrong' })).status, 401);
});
