'use strict';
// API 端到端冒烟测试（P0 保护网）：起真实 server.js + 临时 SQLite 库，
// 走完「注册 → 建 Bot → 提交代码(烟雾) → 正式挑战 → 计分/窗口/并发」全链路。
// 所有 RP 断言都用 platform/scoring 的公式反算——公式与 API 行为绑死，重构后跑同一套测试即可验证行为不变。
//
// 注意：本测试会 fork 真实的 runner 子进程跑对局，整体约 1–3 分钟。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rpDelta } = require('../platform/scoring');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 服务器生命周期 ----
async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawclash-e2e-'));
  const port = 3400 + Math.floor(Math.random() * 400);
  const env = { ...process.env };
  for (const key of ['SMTP_HOST', 'SMTP_SECURE', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
    'SMTP_DAILY_MAX', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'EMAIL_VERIFICATION']) delete env[key];
  Object.assign(env, {
    PORT: String(port),
    DB_PATH: path.join(dir, 'e2e.db'),
    NODE_ENV: 'test',
    SESSION_SECRET: 'e2e-test-secret',
  });
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('server 提前退出：\n' + logs);
    try {
      const r = await fetch(base + '/api/templates');
      if (r.ok) break;
    } catch { /* 未就绪 */ }
    if (Date.now() > deadline) { child.kill(); throw new Error('server 20s 内未就绪：\n' + logs); }
    await sleep(150);
  }
  return {
    base, child, dir,
    getLogs: () => logs,
    async stop() {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([exited, sleep(3000)]);
      for (let i = 0; i < 5; i++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; }
        catch { await sleep(300); } // Windows 下文件句柄释放可能滞后
      }
    },
  };
}

// ---- HTTP 帮手 ----
async function api(base, method, p, { cookie, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  let json = null;
  try { json = await r.json(); } catch { /* 非 JSON（如指南页） */ }
  return { status: r.status, json, cookie: setCookie.length ? setCookie[0].split(';')[0] : null };
}

// ---- 测试脚本素材（tag 使各 Bot 代码哈希互不相同，避免哈希对窗口互相污染）----
const chessCode = (tag) => `// ${tag}\nmodule.exports = function onTurn(me, opponent, game) { return game.legalMoves[0]; };`;
const darkCode = (tag) => '// ' + tag + '\nmodule.exports = function onTurn(me, opponent, game) { return game.legalActions[0]; };' ;
const reversiCode = (tag) => '// ' + tag + '\nmodule.exports = function onTurn(me, opponent, game) { return game.legalActions[0]; };' ;

// 钳王挑战响应的 RP 记账不变量：to 必须等于「锁内重读的 from + 公式增减（夹 0）」；练习赛必须不动分
function checkChessRp(r) {
  const chRes = r.battle.result === 'challenger' ? 'win' : r.battle.result === 'challenged' ? 'loss' : 'draw';
  const cdRes = chRes === 'win' ? 'loss' : chRes === 'loss' ? 'win' : 'draw';
  const ch = r.rpChange.challenger, cd = r.rpChange.challenged;
  if (r.scored) {
    assert.equal(ch.to, Math.max(0, ch.from + rpDelta(chRes, ch.from, cd.from)), 'challenger RP 记账不符公式');
    assert.equal(cd.to, Math.max(0, cd.from + rpDelta(cdRes, cd.from, ch.from)), 'challenged RP 记账不符公式');
  } else {
    assert.equal(ch.to, ch.from, '练习赛不得改 challenger RP');
    assert.equal(cd.to, cd.from, '练习赛不得改 challenged RP');
  }
}

test('API 端到端冒烟（真实 server + 临时库）', { timeout: 480000 }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const B = srv.base;
  let ccMatchUrlId = null;
  let dqMatchUrlId = null;
  let rvMatchUrlId = null;

  // 三个账号；每账号 1 名棋手（A/B/C），账号 1/2 另建暗棋选手
  const accts = [];
  const bots = [];   // { botId, key, cookie }

  await t.test('注册 ×3 + 登录态', async () => {
    for (const [nick, email] of [['艾丽丝', 'alice@test.dev'], ['鲍勃', 'bob@test.dev'], ['卡罗', 'carol@test.dev']]) {
      const sent = await api(B, 'POST', '/api/account/register', {
        body: { registrationProtocol: 'email-code-v1', nickname: nick, email, password: 'password123' },
      });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      assert.equal(sent.cookie, null, '发码阶段不得下发会话 Cookie');
      assert.match(sent.json.registrationId, /^[0-9a-f]{32}$/);
      assert.match(sent.json.devCode, /^\d{6}$/);
      assert.equal(Object.hasOwn(sent.json, 'accountId'), false, '发码阶段不得建号');
      const verified = await api(B, 'POST', '/api/account/verify-code', {
        body: { email, registrationId: sent.json.registrationId, code: sent.json.devCode },
      });
      assert.equal(verified.status, 201, JSON.stringify(verified.json));
      assert.equal(verified.json.emailVerified, true);
      assert.ok(verified.cookie, '核验建号后应下发会话 Cookie');
      accts.push({ nick, cookie: verified.cookie });
    }
    const me = await api(B, 'GET', '/api/me', { cookie: accts[0].cookie });
    assert.equal(me.json.account.nickname, '艾丽丝');
    // /api/me 的通用结构：players 覆盖注册表所有游戏，未建号一律 null（不硬编码具体游戏集合）
    const players = me.json.players;
    assert.ok(players && 'clawclash' in players, 'players 应含注册表游戏');
    assert.ok(Object.keys(players).join(',') === 'clawclash,darkchess,reversi,wizard', 'players 应遍历全部注册游戏');
    for (const gid of Object.keys(players)) assert.equal(players[gid], null, `未建号时 players.${gid} 应为 null`);
    // 选手详情仍由各游戏自己的 /me 端点判定（未建回 404）
    const botMe = await api(B, 'GET', '/api/bot/me', { cookie: accts[0].cookie });
    assert.equal(botMe.status, 404, '尚未建棋手时钳王 /me 应 404');
  });

  await t.test('建棋手 ×3 + 唯一性约束 + 取密钥', async () => {
    for (let i = 0; i < 3; i++) {
      const name = ['棋手甲', '棋手乙', '棋手丙'][i];
      const r = await api(B, 'POST', '/api/bot/create', { cookie: accts[i].cookie, body: { name, avatar: 'preset:2' } });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      const prompt = await api(B, 'GET', '/api/bot/me/prompt', { cookie: accts[i].cookie });
      const key = (prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/) || [])[0];
      assert.ok(key, 'prompt 中应含完整棋手密钥');
      bots.push({ botId: r.json.botId, key, cookie: accts[i].cookie });
    }
    // 建号后 /api/me 的 players 应出现该游戏概要（其余游戏仍 null）
    const me = await api(B, 'GET', '/api/me', { cookie: accts[0].cookie });
    assert.equal(me.json.players.clawclash.id, bots[0].botId, 'players.clawclash 应含新建棋手概要');
    assert.equal(me.json.players.darkchess, null, '未建号游戏仍应为 null');
    // 同账号第二名棋手 → 409；重名 → 409；name-check 反映占用
    assert.equal((await api(B, 'POST', '/api/bot/create', { cookie: accts[0].cookie, body: { name: '另一个' } })).status, 409);
    assert.equal((await api(B, 'POST', '/api/bot/create', { cookie: accts[1].cookie, body: { name: '棋手甲' } })).status, 409);
    const nc = await api(B, 'GET', '/api/bot/name-check?name=' + encodeURIComponent('棋手甲'));
    assert.equal(nc.json.available, false);
  });

  await t.test('提交代码：未过烟雾不占版本号、通过后发布 v1', async () => {
    // 必崩脚本：烟雾失败，不入库
    const bad = await api(B, 'POST', '/api/agent/bot/code/submit', {
      bearer: bots[0].key, body: { code: 'module.exports = function onTurn(){ throw new Error("x"); };', submittedBy: 'e2e' },
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.json.smokeStatus, 'failed');
    assert.ok(Array.isArray(bad.json.failures) && bad.json.failures.length > 0, '应返回失败明细');
    // 好脚本 ×3：各发布 v1
    for (let i = 0; i < 3; i++) {
      const r = await api(B, 'POST', '/api/agent/bot/code/submit', {
        bearer: bots[i].key, body: { code: chessCode('bot-' + i), notes: '首版', submittedBy: 'e2e' },
      });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.version, 1, '失败提交不得占用版本号');
      assert.equal(r.json.smokeStatus, 'passed');
    }
  });

  await t.test('正式挑战 甲→乙：记账不变量 + 战报落库', async () => {
    const inspect = new DatabaseSync(path.join(srv.dir, 'e2e.db'));
    inspect.prepare("UPDATE accounts SET email_verified=0 WHERE nickname='艾丽丝'").run();
    inspect.close();
    const me = await api(B, 'GET', '/api/me', { cookie: bots[0].cookie });
    assert.equal(me.json.emailVerified, false, '兼容字段仍反映历史值');
    const r = await api(B, 'POST', '/api/agent/challenge', { bearer: bots[0].key, body: { challengedBotId: bots[1].botId } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(['challenger', 'challenged', 'draw'].includes(r.json.battle.result));
    assert.equal(r.json.scored, true, '首场必然在计分窗口内');
    assert.equal(r.json.games.length, 2, '双局制');
    checkChessRp(r.json);
    ccMatchUrlId = r.json.games[0].matchUrlId;
    // 单局回放可取
    const m = await api(B, 'GET', '/api/match/' + r.json.games[0].matchUrlId);
    assert.equal(m.status, 200);
    assert.ok(Array.isArray(m.json.gameData.history), '回放应含逐手棋谱');
    for (const field of ['seed', 'battle_id', 'challenger_bot_id', 'challenged_bot_id', 'ch_code_hash', 'cd_code_hash', 'game_json']) {
      assert.equal(Object.prototype.hasOwnProperty.call(m.json, field), false, `公开回放不应暴露 ${field}`);
    }
    // 公开 rp 与响应一致
    const pubA = await api(B, 'GET', `/api/bots/${bots[0].botId}/public`);
    assert.equal(pubA.json.bot.rp, r.json.rpChange.challenger.to);
    // 我的对战记录含本场
    const list = await api(B, 'GET', '/api/bot/me/matches', { cookie: bots[0].cookie });
    assert.equal(list.json.battles[0].battleUrlId, r.json.battle.battleUrlId);
  });

  await t.test('并发结算回归：甲→丙 与 乙→丙 同时打，丙的分不丢不覆盖', async () => {
    const before = (await api(B, 'GET', `/api/bots/${bots[2].botId}/public`)).json.bot.rp;
    assert.equal(before, 0);
    const [r1, r2] = await Promise.all([
      api(B, 'POST', '/api/agent/challenge', { bearer: bots[0].key, body: { challengedBotId: bots[2].botId } }),
      api(B, 'POST', '/api/agent/challenge', { bearer: bots[1].key, body: { challengedBotId: bots[2].botId } }),
    ]);
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    checkChessRp(r1.json); checkChessRp(r2.json);
    const d1 = r1.json.rpChange.challenged.to - r1.json.rpChange.challenged.from;
    const d2 = r2.json.rpChange.challenged.to - r2.json.rpChange.challenged.from;
    // 两场的 from/to 必须串成链（后一场基于前一场的最新值），而非都从 0 出发互相覆盖
    const froms = [r1.json.rpChange.challenged.from, r2.json.rpChange.challenged.from].sort((a, b) => a - b);
    const tos = [r1.json.rpChange.challenged.to, r2.json.rpChange.challenged.to];
    assert.equal(froms[0], 0, '必有一场从初始 0 出发');
    assert.ok(tos.includes(froms[1]), '另一场的 from 必须等于前一场的 to（锁内重读）');
    const after = (await api(B, 'GET', `/api/bots/${bots[2].botId}/public`)).json.bot.rp;
    assert.equal(after, d1 + d2, '最终分必须等于两场增减之和（无覆盖丢失）');
    const pub = (await api(B, 'GET', `/api/bots/${bots[2].botId}/public`)).json.bot;
    assert.equal(pub.wins + pub.losses + pub.draws, 2, '两场战绩都要入账');
  });

  await t.test('哈希对计分窗口：同对代码前 10 场计分，第 11 场转练习赛', async () => {
    // 「甲→乙」已消耗 1 场；再打 10 场：第 2..10 场计分，第 11 场 scored=false
    for (let n = 2; n <= 11; n++) {
      const r = await api(B, 'POST', '/api/agent/challenge', { bearer: bots[0].key, body: { challengedBotId: bots[1].botId } });
      assert.equal(r.status, 200, `第 ${n} 场失败: ` + JSON.stringify(r.json));
      checkChessRp(r.json);
      assert.equal(r.json.scored, n <= 10, `第 ${n} 场 scored 应为 ${n <= 10}`);
    }
    // 练习赛在战报里标记 scored=0
    const list = await api(B, 'GET', '/api/bot/me/matches', { cookie: bots[0].cookie });
    assert.equal(list.json.battles[0].scored, 0, '最新一场（第 11 场）应为练习赛');
    assert.equal(list.json.battles[1].scored, 1);
  });

  await t.test('版本历史 + 回滚（新版本号、哈希不变）', async () => {
    const v2 = await api(B, 'POST', '/api/agent/bot/code/submit', {
      bearer: bots[0].key, body: { code: chessCode('bot-0-v2'), notes: '二版', submittedBy: 'e2e' },
    });
    assert.equal(v2.json.version, 2);
    const rv = await api(B, 'POST', '/api/agent/bot/code/revert', { bearer: bots[0].key, body: { toVersion: 1, submittedBy: 'e2e' } });
    assert.equal(rv.status, 200, JSON.stringify(rv.json));
    assert.equal(rv.json.version, 3);
    assert.equal(rv.json.revertedToVersion, 1);
    const vs = (await api(B, 'GET', '/api/agent/bot/code/versions', { bearer: bots[0].key })).json.versions;
    const hashOf = (v) => vs.find((x) => x.version === v).code_hash;
    assert.equal(hashOf(3), hashOf(1), '回滚版本哈希应与目标版本一致');
    // 回滚到与当前内容相同的版本 → 400
    assert.equal((await api(B, 'POST', '/api/agent/bot/code/revert', { bearer: bots[0].key, body: { toVersion: 1, submittedBy: 'e2e' } })).status, 400);
  });

  const darkPlayers = [];
  await t.test('暗棋：同账号独立建选手、提交脚本与跨游戏密钥隔离', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await api(B, 'POST', '/api/games/darkchess/create', {cookie: accts[i].cookie, body:{name:'暗棋' + i}});
      assert.equal(r.status, 201, JSON.stringify(r.json));
      const prompt = await api(B, 'GET', '/api/games/darkchess/me/prompt', {cookie:accts[i].cookie});
      const key = prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/)[0];
      darkPlayers.push({id:r.json.darkchessId,key});
      const submit = await api(B, 'POST', '/api/games/darkchess/agent/code/submit', {bearer:key,body:{code:darkCode('dark-'+i),submittedBy:'e2e'}});
      assert.equal(submit.status, 200, JSON.stringify(submit.json));
      assert.equal((await api(B, 'GET', '/api/games/clawclash/agent/info', {bearer:key})).status, 401);
      assert.equal((await api(B, 'GET', '/api/games/darkchess/agent/info', {bearer:bots[i].key})).status, 401);
    }
  });
  await t.test('暗棋挑战：真实对局、RP记账和公开回放', async () => {
    const r = await api(B,'POST','/api/games/darkchess/agent/challenge',{bearer:darkPlayers[0].key,body:{challengedDarkchessId:darkPlayers[1].id}});
    assert.equal(r.status,200,JSON.stringify(r.json)); const j=r.json;
    dqMatchUrlId = j.matchUrlId;
    const result=j.result==='challenger'?'win':j.result==='challenged'?'loss':'draw';
    assert.equal(j.rpChange.challenger.to,Math.max(0,rpDelta(result,0,0)));
    assert.equal(j.rpChange.challenged.to,Math.max(0,rpDelta(result==='win'?'loss':result==='loss'?'win':'draw',0,0)));
    const detail=await api(B,'GET','/api/games/darkchess/match/'+j.matchUrlId);
    assert.equal(detail.status,200); assert.ok(Array.isArray(detail.json.gameData.history));
    for(const k of ['seed','ch_code_hash','game_json'])assert.equal(Object.hasOwn(detail.json,k),false);
  });

  await t.test('展示名称长度上限：账号昵称 8、棋手名称 8', async () => {
    // 账号昵称超过 8 个字符 → 400，错误挂在 nickname 字段上（不进入发码流程）
    const tooLongNick = await api(B, 'POST', '/api/account/register', {
      body: { registrationProtocol: 'email-code-v1', nickname: '字'.repeat(9), email: 'long-name@test.dev', password: 'password123' },
    });
    assert.equal(tooLongNick.status, 400, JSON.stringify(tooLongNick.json));
    assert.equal(tooLongNick.json.field, 'nickname');
    assert.match(tooLongNick.json.error, /最多 8 个字符/);
    // 棋手名称超过 8 个字符 → 创建与查重都 400（用尚未建黑白棋棋手的第三个账号，避开 409）
    const tooLongPlayer = await api(B, 'POST', '/api/games/reversi/create', {
      cookie: accts[2].cookie, body: { name: '字'.repeat(9) },
    });
    assert.equal(tooLongPlayer.status, 400, JSON.stringify(tooLongPlayer.json));
    assert.match(tooLongPlayer.json.error, /最多 8 个字符/);
    const tooLongCheck = await api(B, 'GET', '/api/games/reversi/name-check?name=' + encodeURIComponent('字'.repeat(9)));
    assert.equal(tooLongCheck.status, 400, JSON.stringify(tooLongCheck.json));
    assert.match(tooLongCheck.json.error, /最多 8 个字符/);
    // 边界值 8 个字符可用（不实际建号，避免占用该账号的 Reversi 名额）
    const maxCheck = await api(B, 'GET', '/api/games/reversi/name-check?name=' + encodeURIComponent('字'.repeat(8)));
    assert.equal(maxCheck.status, 200, JSON.stringify(maxCheck.json));
    assert.equal(maxCheck.json.available, true);
  });

  const reversiPlayers = [];
  await t.test('黑白棋：建棋手、提交脚本与双局挑战', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await api(B, 'POST', '/api/games/reversi/create', { cookie: accts[i].cookie, body: { name: '黑白' + i } });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      const prompt = await api(B, 'GET', '/api/games/reversi/me/prompt', { cookie: accts[i].cookie });
      const key = prompt.json.prompt.match(/sk_[A-Za-z0-9_-]+/)[0];
      reversiPlayers.push({ id: r.json.reversiId, key });
      const submit = await api(B, 'POST', '/api/games/reversi/agent/code/submit', { bearer: key, body: { code: reversiCode('rv-' + i), submittedBy: 'e2e' } });
      assert.equal(submit.status, 200, JSON.stringify(submit.json));
      // 跨游戏密钥隔离：黑白棋 key 不能读钳王/暗棋
      assert.equal((await api(B, 'GET', '/api/games/clawclash/agent/info', { bearer: key })).status, 401);
      assert.equal((await api(B, 'GET', '/api/games/darkchess/agent/info', { bearer: key })).status, 401);
    }

    const r = await api(B, 'POST', '/api/games/reversi/agent/challenge', {
      bearer: reversiPlayers[0].key, body: { challengedReversiId: reversiPlayers[1].id },
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const j = r.json;
    assert.equal(j.reason, 'aggregate');
    assert.equal(j.games.length, 2, '双局制应返回两局摘要');
    assert.equal(j.games[0].challengerSide, 'black', '第 1 局挑战者执黑');
    assert.equal(j.games[1].challengerSide, 'white', '第 2 局挑战者执白');
    rvMatchUrlId = j.games[0].matchUrlId;
    assert.equal(j.chScore + j.cdScore, 4, '双局合计满分 4 分');
    assert.equal(j.scored, true, '首次双局挑战应计入段位和战绩');
    const chResult = j.chScore > j.cdScore ? 'win' : j.chScore < j.cdScore ? 'loss' : 'draw';
    const cdResult = chResult === 'win' ? 'loss' : chResult === 'loss' ? 'win' : 'draw';
    const ladder = await api(B, 'GET', '/api/games/reversi/leaderboard');
    assert.equal(ladder.status, 200);
    for (const [index, { change, result }] of [
      { change: j.rpChange.challenger, result: chResult },
      { change: j.rpChange.challenged, result: cdResult },
    ].entries()) {
      assert.equal(change.from, 0);
      assert.equal(change.to, Math.max(0, rpDelta(result, 0, 0)));
      const row = ladder.json.leaderboard.find((p) => p.reversiId === reversiPlayers[index].id);
      assert.ok(row);
      assert.deepEqual([row.rp, row.rankName], [change.to, change.rank]);
      const expectedRecord = ['win', 'loss', 'draw'].map((outcome) => Number(result === outcome));
      assert.deepEqual([row.wins, row.losses, row.draws], expectedRecord, '天梯应记录整场挑战结果');
    }
    for (const g of j.games) {
      const detail = await api(B, 'GET', '/api/games/reversi/match/' + g.matchUrlId);
      assert.equal(detail.status, 200, JSON.stringify(detail.json));
      assert.ok(Array.isArray(detail.json.history));
      assert.ok(Array.isArray(detail.json.initialBoard));
      assert.ok(detail.json.finalDiscs && Number.isInteger(detail.json.finalDiscs.black));
      for (const k of ['seed', 'ch_code_hash', 'game_json']) assert.equal(Object.hasOwn(detail.json, k), false);
    }
  });

  await t.test('黑白棋：试玩与对手清单', async () => {
    const opp = await api(B, 'GET', '/api/games/reversi/opponents');
    assert.equal(opp.status, 200);
    assert.deepEqual(opp.json.training, [
      { kind: 'training', id: 'suishou', name: '随手' },
      { kind: 'training', id: 'tanchi', name: '贪吃' },
      { kind: 'training', id: 'zhanjiao', name: '占角' },
    ]);
    const local = await api(B, 'POST', '/api/games/reversi/play', { body: { mode: 'local', blackSeat: 'a', history: [] } });
    assert.equal(local.status, 200, JSON.stringify(local.json));
    assert.equal(local.json.blackSeat, 'a');
    assert.ok(local.json.legalActions.length > 0);
    // 内置对手应手：人类执白（座位 a、黑方为座位 b 的训练棋手）→ 机器人先落一子
    const vs = await api(B, 'POST', '/api/games/reversi/play', {
      body: { mode: 'vs', humanSeat: 'a', blackSeat: 'b', training: 'suishou', history: [] },
    });
    assert.equal(vs.status, 200, JSON.stringify(vs.json));
    assert.equal(vs.json.toMoveSeat, 'a');
    assert.ok(vs.json.history.length >= 1, '训练棋手应已应手');
    // 人类执白，已发布的玩家棋手在隔离子进程里先落子。
    const vsBot = await api(B, 'POST', '/api/games/reversi/play', {
      body: { mode: 'vs', humanSeat: 'a', blackSeat: 'b', reversiId: reversiPlayers[1].id, history: [] },
    });
    assert.equal(vsBot.status, 200, JSON.stringify(vsBot.json));
    assert.equal(vsBot.json.toMoveSeat, 'a');
    assert.equal(vsBot.json.history.length, 1);
    assert.equal(vsBot.json.history[0].seat, 'b');
    assert.equal(vsBot.json.history[0].action.action, 'place');
  });
  await t.test('旧囚徒路径全部退出，旧密钥不能越权', async () => {
    const inspect=new DatabaseSync(path.join(srv.dir,'e2e.db'));
    const oldKey='retired-local-fixture';
    const hash=require('node:crypto').createHash('sha256').update(oldKey).digest('hex');
    inspect.prepare("INSERT INTO players(game_id,id,account_id,name,created_at) VALUES('prisoner',1,1,'退出夹具',1)").run();
    inspect.prepare("INSERT INTO player_api_keys(game_id,player_id,key_hash,key_prefix,key_plain,created_at) VALUES('prisoner',1,?,?,?,1)").run(hash,'retired',oldKey); inspect.close();
    for(const item of require('./fixtures/prisoner-retired-routes.json')){
      for(const auth of [{},{cookie:accts[0].cookie},{bearer:oldKey}]){
        const r=await api(B,item.method,item.path+(item.method==='GET'?'?retired=1':''),{...auth,...(item.method==='POST'?{body:{}}:{})});
        assert.equal(r.status,404,item.method+' '+item.path);
      }
    }
    for(const gid of ['clawclash','darkchess','reversi','wizard'])assert.equal((await api(B,'GET','/api/games/'+gid+'/agent/info',{bearer:oldKey})).status,401);
    assert.equal((await fetch(B+'/api/prisoner/play',{method:'OPTIONS'})).status,204);
  });

  await t.test('试玩与公共接口（游戏专属路由特征）', async () => {
    // 钳王：对手清单（4 流派 + 3 训练棋手）
    const tpl = await api(B, 'GET', '/api/templates');
    assert.equal(tpl.json.templates.length, 7);
    // 钳王：双人同屏重放（空历史 → 返回黑方合法着法）
    const local = await api(B, 'POST', '/api/play', { body: { mode: 'local', history: [] } });
    assert.equal(local.status, 200, JSON.stringify(local.json));
    assert.equal(local.json.toMove, 'black');
    assert.ok(local.json.legalMoves.length > 0);
    // 钳王：内置对手应手（人类黑方走一手 → 红方训练棋手回一手）
    const play = await api(B, 'POST', '/api/play', {
      body: { template: '牧童', humanSide: 'black', history: [{ side: 'black', from: [0, 2], to: [1, 2] }] },
    });
    assert.equal(play.status, 200, JSON.stringify(play.json));
    assert.ok(play.json.history.length >= 2, '机器人应已应手');
    // 钳王：搜索棋手
    const sr = await api(B, 'GET', '/api/bots/search?q=' + encodeURIComponent('棋手'));
    assert.equal(sr.json.bots.length, 3);
    // 钳王：试玩挑战玩家棋手（不可信脚本 → 隔离子进程执行）
    const playBot = await api(B, 'POST', '/api/play', {
      body: { botId: bots[1].botId, humanSide: 'black', history: [{ side: 'black', from: [0, 2], to: [1, 2] }] },
    });
    assert.equal(playBot.status, 200, JSON.stringify(playBot.json));
    assert.ok(playBot.json.history.length >= 2, '玩家棋手应已在子进程内应手');
    const opp=await api(B,'GET','/api/games/darkchess/opponents');
    assert.ok(opp.json.training.length>=3);
    const playDark=await api(B,'POST','/api/games/darkchess/play',{body:{mode:'local',history:[],seed:1}});
    assert.equal(playDark.status,200,JSON.stringify(playDark.json));

  });

  await t.test('P2 规范路径（/api/games/<id>/…）与 legacy 别名等价', async () => {
    // 天梯：规范路径与 legacy 路径共用同一份微缓存 body
    const lb1 = await api(B, 'GET', '/api/games/clawclash/leaderboard');
    const lb2 = await api(B, 'GET', '/api/leaderboard');
    assert.equal(lb1.status, 200);
    assert.deepEqual(lb1.json, lb2.json);
    // Agent 接口规范路径（同一 Bearer Key）
    const info = await api(B, 'GET', '/api/games/clawclash/agent/info', { bearer: bots[0].key });
    assert.equal(info.status, 200, JSON.stringify(info.json));
    assert.equal(info.json.bot.id, bots[0].botId);
    // 人类接口规范路径（同一 Cookie）
    const pme = await api(B, 'GET', '/api/games/darkchess/me', { cookie: accts[0].cookie });
    assert.equal(pme.status, 200, JSON.stringify(pme.json));
    assert.equal(pme.json.darkchess.id, darkPlayers[0].id);
    // 公开详情：规范 = legacy
    const pub1 = await api(B, 'GET', `/api/games/clawclash/players/${bots[0].botId}/public`);
    const pub2 = await api(B, 'GET', `/api/bots/${bots[0].botId}/public`);
    assert.deepEqual(pub1.json, pub2.json);
    // 规范指南路径
    const g = await fetch(B + '/games/darkchess/agent-guide');
    assert.equal(g.status, 200);
    assert.ok((await g.text()).includes('Agent 指南'));
  });

  await t.test('频控按真实客户端分桶：回环直连信任 X-Forwarded-For 最后一跳', async () => {
    // 登录频控 10 次/5 分钟（server.js）。用不存在的邮箱：不触发 scrypt，稳定 401。
    // e2e 直连 127.0.0.1（回环）→ clientIp() 应采信 XFF 最后一跳作为频控 key。
    const hit = async (xff) => {
      const r = await fetch(B + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
        body: JSON.stringify({ email: 'nobody@test.dev', password: 'password' }),
      });
      return r.status;
    };
    for (let i = 0; i < 10; i++) assert.equal(await hit('203.0.113.7'), 401, `第 ${i + 1} 次应在限额内`);
    assert.equal(await hit('203.0.113.7'), 429, '同一 XFF 客户端超限应 429');
    assert.equal(await hit('9.9.9.9, 203.0.113.7'), 429, '多跳 XFF 只认最后一跳（伪造前缀不换桶）');
    assert.equal(await hit('198.51.100.9'), 401, '不同 XFF 客户端应有独立频控桶');
  });

  await t.test('天梯榜与指南', async () => {
    const lb = await api(B, 'GET', '/api/leaderboard');
    assert.equal(lb.json.leaderboard.length, 3);
    // 榜单 rp 与公开详情一致（榜单此刻首次构建，微缓存内容即最新）
    for (const row of lb.json.leaderboard) {
      const pub = await api(B, 'GET', `/api/bots/${row.botId}/public`);
      assert.equal(row.rp, pub.json.bot.rp, `榜单 ${row.name} 的 rp 与详情不一致`);
    }
    // 榜单按 rp 降序
    for (let i = 1; i < lb.json.leaderboard.length; i++) {
      assert.ok(lb.json.leaderboard[i - 1].rp >= lb.json.leaderboard[i].rp);
    }
    const plb = await api(B, 'GET', '/api/games/darkchess/leaderboard');
    assert.equal(plb.json.leaderboard.length, 2);
    // 指南可抓取
    const g1 = await fetch(B + '/agent-guide');
    assert.ok((await g1.text()).includes('Agent 指南'));
    const g2 = await fetch(B + '/agent-guide-darkchess');
    assert.ok((await g2.text()).includes('Agent 指南'));
  });

  await t.test('畸形回放：API 受控报错且不返回半截棋谱', async () => {
    assert.ok(ccMatchUrlId && dqMatchUrlId, '前置挑战必须已经产生两游戏回放记录');
    const inspect = new DatabaseSync(path.join(srv.dir, 'e2e.db'));
    const ccRow = inspect.prepare('SELECT game_json FROM matches WHERE match_url_id=?').get(ccMatchUrlId);
    const dqRow = inspect.prepare('SELECT game_json FROM darkchess_matches WHERE match_url_id=?').get(dqMatchUrlId);
    const ccGame = JSON.parse(ccRow.game_json);
    assert.ok(ccGame.history.length > 0, '钳王回放应至少有一手');
    ccGame.history[0].from = [-1, 0];
    inspect.prepare('UPDATE matches SET game_json=? WHERE match_url_id=?')
      .run(JSON.stringify(ccGame), ccMatchUrlId);
    const ccBad = await api(B, 'GET', '/api/match/' + ccMatchUrlId);
    assert.equal(ccBad.status, 422, JSON.stringify(ccBad.json));
    assert.equal(ccBad.json.ok, false);
    assert.match(ccBad.json.error, /回放/);

    inspect.prepare('UPDATE darkchess_matches SET game_json=? WHERE match_url_id=?')
      .run('{', dqMatchUrlId);
    const dqBad = await api(B, 'GET', '/api/games/darkchess/match/' + dqMatchUrlId);
    assert.equal(dqBad.status, 422, JSON.stringify(dqBad.json));
    assert.equal(dqBad.json.ok, false);
    assert.match(dqBad.json.error, /回放/);

    inspect.prepare('UPDATE reversi_matches SET game_json=? WHERE match_url_id=?')
      .run('{', rvMatchUrlId);
    const rvBad = await api(B, 'GET', '/api/games/reversi/match/' + rvMatchUrlId);
    assert.equal(rvBad.status, 422, JSON.stringify(rvBad.json));
    assert.equal(rvBad.json.ok, false);
    assert.match(rvBad.json.error, /回放/);
    inspect.close();
  });
});
