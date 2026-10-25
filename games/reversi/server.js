'use strict';
// 黑白棋 · 服务端适配（仅主进程加载）：统一数据层 store、游戏私有表（reversi_matches 逐局棋谱）、
// 响应视图、挑战执行（双局制）、试玩等游戏专属路由。
// 注意：本文件含 db 访问，绝不能被 games/registry（runner 子进程也会加载）引用。
const crypto = require('crypto');
const db = require('../../db');
const execpool = require('../../platform/execpool');
const { settleChallenge } = require('../../platform/settle');
const { rankLabel, wldInc } = require('../../platform/scoring');
const manifest = require('./index');
const core = require('./engine/rules_core');
const { runPlay: runPlaySession } = require('./engine/play_session');
const { findBuiltin } = require('./engine/builtins');
const { TRAINING_BOTS } = require('./engine/training_bots');
const { makeBot } = require('./engine/sandbox');
const { publicBoard, publicHistory } = require('./public_view');
const { validateReversiReplay } = require('./engine/replay_validate');

// ---- 统一数据层（P3）：平台通用读写全部来自 gameStore；同 RP 次级排序按创建先后（默认） ----
const coreStore = db.gameStore(manifest.id, {});

// ---- 游戏私有表：reversi_matches（逐局棋谱；一场 battle = 两局 match）----
// 平台层不感知本表；无外键（同其余游戏私有表一致），完整性由本模块在应用层保证。
// 必须先建表再 prepare 引用该表的语句，否则 node:sqlite 会在 prepare 阶段报「no such table」。
db.db.exec(`
CREATE TABLE IF NOT EXISTS reversi_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_url_id TEXT UNIQUE NOT NULL,
  challenger_player_id INTEGER NOT NULL,
  challenged_player_id INTEGER NOT NULL,
  ch_code_version INTEGER NOT NULL,
  cd_code_version INTEGER NOT NULL,
  ch_code_hash TEXT NOT NULL,
  cd_code_hash TEXT NOT NULL,
  winner TEXT NOT NULL,
  reason TEXT NOT NULL,
  turns INTEGER NOT NULL,
  final_black INTEGER NOT NULL,
  final_white INTEGER NOT NULL,
  challenger_side TEXT NOT NULL,
  game_json TEXT NOT NULL,
  seed INTEGER NOT NULL,
  played_at INTEGER NOT NULL,
  battle_id INTEGER,
  game_no INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reversi_matches_challenger ON reversi_matches(challenger_player_id);
CREATE INDEX IF NOT EXISTS idx_reversi_matches_challenged ON reversi_matches(challenged_player_id);
CREATE INDEX IF NOT EXISTS idx_reversi_matches_battle ON reversi_matches(battle_id);
`);
const stmtInsertMatch = db.db.prepare(`
  INSERT INTO reversi_matches(match_url_id,challenger_player_id,challenged_player_id,ch_code_version,cd_code_version,
    ch_code_hash,cd_code_hash,winner,reason,turns,final_black,final_white,challenger_side,game_json,seed,played_at,battle_id,game_no)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const stmtGetMatch = db.db.prepare('SELECT * FROM reversi_matches WHERE match_url_id=?');
const stmtBattleGames = db.db.prepare(`
  SELECT match_url_id, game_no, challenger_side, winner, reason, turns, final_black, final_white
  FROM reversi_matches WHERE battle_id=? ORDER BY game_no`);
const store = {
  ...coreStore,
  listBattles: (playerId, limit) => coreStore.listBattles(playerId, limit).map((b) => ({
    ...b, games: stmtBattleGames.all(b.id),
  })),
};

function saveMatch({ urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash,
                     winner, reason, turns, finalDiscs, challengerSide, history, seed, battleId, gameNo }) {
  stmtInsertMatch.run(urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash,
    winner, reason, turns, finalDiscs.black, finalDiscs.white, challengerSide,
    JSON.stringify({ history }), seed, db.now(), battleId ?? null, gameNo);
}

// ---- 视图 ----
function gameSummary(g, isCh) {
  // mySide：从「这份战报所属玩家」的视角看，本局自己执什么颜色；用于列表摘要与回放 tab。
  const mySide = isCh ? g.challenger_side : (g.challenger_side === 'black' ? 'white' : 'black');
  return {
    matchUrlId: g.match_url_id,
    gameNo: g.game_no,
    challengerSide: g.challenger_side,
    mySide,
    winner: g.winner,
    reason: g.reason,
    turns: g.turns,
    finalDiscs: { black: g.final_black, white: g.final_white },
    result: g.winner === 'draw' ? 'draw' : ((g.winner === 'challenger') === isCh ? 'win' : 'loss'),
  };
}
function battleView(b, playerId) {
  const isCh = b.challenger_id === playerId;
  const games = (b.games || []).map((g) => gameSummary(g, isCh));
  return {
    matchUrlId: b.url_id,
    playedAt: b.played_at,
    opponentName: isCh ? b.challenged_name : b.challenger_name,
    opponentAvatar: isCh ? b.challenged_avatar : b.challenger_avatar,
    result: b.result === 'draw' ? 'draw' : ((b.result === 'challenger') === isCh ? 'win' : 'loss'),
    reason: b.reason,
    turns: games.reduce((s, g) => s + (g.turns || 0), 0),
    rpDelta: isCh ? b.ch_rp_delta : b.cd_rp_delta,
    scored: b.scored == null ? 1 : b.scored,
    games,
  };
}
const battleListView = (rows, viewerId) => rows.map((b) => battleView(b, viewerId));

const leaderboardRow = (p, i) => ({
  rank: i + 1, reversiId: p.id, name: p.name, avatar: p.avatar,
  nickname: p.nickname, rp: p.rp, rankName: rankLabel(p.rp),
  wins: p.wins, losses: p.losses, draws: p.draws,
  currentVersion: p.current_version,
});

function buildPrompt(p, key, origin) {
  return [
    '你是我的「黑白棋」Agent。请为我的棋手编写并提交对局脚本。',
    '',
    `【棋手】${p.name}（reversiId: ${p.id}） · 段位：${rankLabel(p.rp)} · 当前版本：v${p.current_version}${p.current_version === 0 ? '（空脚本）' : ''}`,
    `【棋手密钥】${key}     ← 鉴权用，请勿外泄`,
    `【Agent 指南】${origin}/games/reversi/agent-guide`,
    '',
    '请按以下步骤执行：',
    '1. 先读 Agent 指南，了解 onTurn(me, opponent, game) 签名、8×8 黑白棋的夹子翻面规则（八个方向）、自动停一手与终局计子。',
    '2. 编写策略脚本（module.exports = function onTurn(me, opponent, game) {...}）。',
    '3. 用以下接口提交（系统先跑 6 局烟雾测试，通过才发布；失败不占用版本号）：',
    `   POST ${origin}/api/games/reversi/agent/code/submit`,
    `   Header: Authorization: Bearer ${key}`,
    '   Body(JSON): { "code": "<你的脚本字符串>", "notes": "首版", "submittedBy": "<你的名字>" }',
    '4. 若烟雾失败，按返回的失败明细修复后直接重提即可。',
    '5. 通过后，可读天梯榜、侦察对手、发起正式挑战来提升段位。正式挑战是双局制：你第 1 局执黑、第 2 局执白。',
  ].join('\n');
}

function agentMatches(p, url) {
  const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 20));
  return { ok: true, matches: battleListView(store.listBattles(p.id, limit), p.id) };
}

const stmtListOpponentBattles = db.db.prepare(`
  SELECT bt.*, cb.name AS challenger_name, cd.name AS challenged_name
  FROM battles bt
  JOIN players cb ON cb.game_id='reversi' AND cb.id=bt.challenger_id
  JOIN players cd ON cd.game_id='reversi' AND cd.id=bt.challenged_id
  WHERE bt.game_id='reversi' AND (bt.challenger_id=? OR bt.challenged_id=?)
  ORDER BY bt.played_at DESC LIMIT ? OFFSET ?`);
const stmtCountOpponentBattles = db.db.prepare(
  "SELECT COUNT(*) AS cnt FROM battles WHERE game_id='reversi' AND (challenger_id=? OR challenged_id=?)",
);

function opponentMatches(target, url) {
  const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 10));
  const offset = Math.max(0, +url.searchParams.get('offset') || 0);
  const rows = stmtListOpponentBattles.all(target.id, target.id, limit, offset);
  const { cnt } = stmtCountOpponentBattles.get(target.id, target.id);
  return {
    ok: true, reversiId: target.id, reversiName: target.name,
    total: cnt, hasMore: offset + rows.length < cnt, limit, offset,
    matches: rows.map((b) => {
      const games = stmtBattleGames.all(b.id).map((g) => ({
        matchUrlId: g.match_url_id, gameNo: g.game_no, challengerSide: g.challenger_side,
        winner: g.winner, reason: g.reason, turns: g.turns,
        finalDiscs: { black: g.final_black, white: g.final_white },
      }));
      return {
        matchUrlId: b.url_id, playedAt: b.played_at,
        challenger: b.challenger_name, challenged: b.challenged_name,
        winner: b.result, reason: b.reason,
        turns: games.reduce((s, g) => s + (g.turns || 0), 0),
        chCodeHash: b.ch_hash, cdCodeHash: b.cd_hash,
        games,
      };
    }),
  };
}

function matchDetail(urlId) {
  const row = stmtGetMatch.get(urlId);
  if (!row) return null;
  let gameData;
  try {
    gameData = JSON.parse(row.game_json);
  } catch {
    return { __replayError: { status: 422, body: { ok: false, error: '回放数据损坏：棋谱 JSON 解析失败' } } };
  }
  const replay = validateReversiReplay(row.seed, row.challenger_side, gameData && gameData.history);
  if (!replay.ok) {
    return { __replayError: { status: 422, body: { ok: false, error: `回放数据损坏：${replay.error}` } } };
  }
  const ch = store.getById(row.challenger_player_id);
  const cd = store.getById(row.challenged_player_id);
  return {
    ok: true,
    matchUrlId: row.match_url_id,
    gameNo: row.game_no,
    winner: row.winner,
    reason: row.reason,
    turns: row.turns,
    challengerSide: row.challenger_side,
    finalDiscs: { black: row.final_black, white: row.final_white },
    initialBoard: publicBoard(core.initBoard()),
    history: publicHistory(Array.isArray(gameData.history) ? gameData.history : []),
    challengerName: ch ? ch.name : null,
    challengedName: cd ? cd.name : null,
    challengerAvatar: ch ? ch.avatar : null,
    challengedAvatar: cd ? cd.avatar : null,
  };
}

// ---- 正式挑战：双局制（挑战者第 1 局执黑、第 2 局执白），双局 4 分制合计定胜负 ----
const challenge = {
  bodyIdField: 'challengedReversiId',
  async execute({ challenger, challenged, chCode, cdCode, ownerKey }) {
    const baseUrlId = db.urlId();
    // 规则本身无随机性；种子只用于初始化每座位独立的 game.random 随机流。
    const seed = crypto.randomInt(0, 1 << 30);

    let game1, game2;
    try {
      const out = await execpool.run('reversi', 'challenge', {
        chCode: chCode.code, cdCode: cdCode.code, seed,
      }, ownerKey);
      if (out && out.loadFailed) return { status: 500, json: { ok: false, error: '棋手代码加载失败' } };
      ({ game1, game2 } = out);
    } catch (e) {
      return { status: e && e.busy ? 503 : 500, json: { ok: false, error: e && e.busy ? '对战执行繁忙，请稍后重试' : '对战执行失败，请重试' } };
    }

    // 引擎视角：座位 a=挑战者，b=被挑战者；每局 winner 为座位或 draw。
    const chWinner = (g) => (g.winner === 'draw' ? 'draw' : (g.winner === 'a' ? 'challenger' : 'challenged'));
    const w1 = chWinner(game1);
    const w2 = chWinner(game2);

    // 双局 4 分制：每局胜 2 / 平 1 / 负 0，合计多者赢得本场，相等判和。
    let chScore = 0, cdScore = 0;
    for (const w of [w1, w2]) {
      if (w === 'challenger') chScore += 2;
      else if (w === 'challenged') cdScore += 2;
      else { chScore += 1; cdScore += 1; }
    }
    const chResult = chScore > cdScore ? 'win' : chScore < cdScore ? 'loss' : 'draw';
    const battleResult = chResult === 'win' ? 'challenger' : chResult === 'loss' ? 'challenged' : 'draw';

    const settlement = await settleChallenge({
      ns: manifest.id, challenger, challenged,
      chHash: chCode.code_hash, cdHash: cdCode.code_hash,
      chResult, scoredLimit: manifest.scoredLimit,
      store: {
        getFresh: (id) => store.getById(id),
        getHashPair: (id, my, opp) => store.getHashPair(id, my, opp),
        recordHashPair: (id, my, opp) => store.recordHashPair(id, my, opp),
        applyScored({ chFresh, cdFresh, newChRp, newCdRp, chResult: cr, cdResult }) {
          store.updateStats(chFresh.id, null, newChRp, ...wldInc(cr));
          store.updateStats(cdFresh.id, null, newCdRp, ...wldInc(cdResult));
        },
        persist({ chFresh, cdFresh, newChRp, newCdRp, scored }) {
          const battleId = store.createBattle({
            urlId: baseUrlId, challengerId: chFresh.id, challengedId: cdFresh.id,
            result: battleResult, reason: 'aggregate', chScore, cdScore,
            chRpDelta: newChRp - chFresh.rp, cdRpDelta: newCdRp - cdFresh.rp,
            scored: scored ? 1 : 0, seed,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash,
          });
          saveMatch({
            urlId: baseUrlId + 'a', challengerPlayerId: chFresh.id, challengedPlayerId: cdFresh.id,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash,
            winner: w1, reason: game1.reason, turns: game1.turns, finalDiscs: game1.finalDiscs,
            challengerSide: 'black', history: game1.history, seed, battleId, gameNo: 1,
          });
          saveMatch({
            urlId: baseUrlId + 'b', challengerPlayerId: chFresh.id, challengedPlayerId: cdFresh.id,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash,
            winner: w2, reason: game2.reason, turns: game2.turns, finalDiscs: game2.finalDiscs,
            challengerSide: 'white', history: game2.history, seed: seed + 1, battleId, gameNo: 2,
          });
        },
      },
    });

    return { status: 200, json: {
      ok: true, matchUrlId: baseUrlId,
      result: battleResult, reason: 'aggregate', chScore, cdScore,
      games: [
        {
          matchUrlId: baseUrlId + 'a', gameNo: 1, challengerSide: 'black', winner: w1,
          reason: game1.reason, turns: game1.turns, finalDiscs: game1.finalDiscs,
        },
        {
          matchUrlId: baseUrlId + 'b', gameNo: 2, challengerSide: 'white', winner: w2,
          reason: game2.reason, turns: game2.turns, finalDiscs: game2.finalDiscs,
        },
      ],
      rpChange: {
        challenger: { from: settlement.fromChRp, to: settlement.newChRp, rank: rankLabel(settlement.newChRp) },
        challenged: { from: settlement.fromCdRp, to: settlement.newCdRp, rank: rankLabel(settlement.newCdRp) },
      },
      scored: settlement.scored,
      scoringNote: settlement.scored
        ? `本场计入段位/战绩。该哈希对（双方当前版本）还可计分 ${Math.max(0, manifest.scoredLimit - (settlement.priorCount + 1))} 场（共 ${manifest.scoredLimit} 场）；之后为练习赛不计分。`
        : `本场为练习赛不计分：该哈希对已用满 ${manifest.scoredLimit} 场计分资格。`,
    } };
  },
};

// ---- 游戏专属附加路由：对手清单 / 试玩 / 棋手搜索 ----
function extraRoutes({ route, sendJson, rl, rateLimited, clientIp }) {
  // 对手清单：训练棋手 + 公开榜单前 20
  route('GET', '/api/games/reversi/opponents', (req, res) => {
    const training = TRAINING_BOTS.map(({ id, name }) => ({ kind: 'training', id, name }));
    const players = store.leaderboardRows()
      .filter((p) => p.current_version > 0)
      .slice(0, 20)
      .map((p) => ({ kind: 'player', reversiId: p.id, name: p.name, avatar: p.avatar, ownerNickname: p.nickname, rp: p.rp, rank: rankLabel(p.rp) }));
    sendJson(res, 200, { ok: true, training, players });
  });

  // 人机试玩（无状态：每次重放完整历史）。不入库、不计分。
  // body: { mode, humanSeat, blackSeat, seed, history: [{seat,action}], training? | reversiId? }
  route('POST', '/api/games/reversi/play', async (req, res, _m, body) => {
    if (rateLimited(res, rl.allow('reversi-play:' + clientIp(req), 120, 60 * 1000))) return;
    const local = body.mode === 'local';
    let opponent = null;
    if (!local) {
      if (body.humanSeat !== 'a' && body.humanSeat !== 'b')
        return sendJson(res, 400, { ok: false, error: 'humanSeat 须为 a/b' });
      if (body.reversiId != null) {
        const target = store.getById(+body.reversiId);
        if (!target) return sendJson(res, 404, { ok: false, error: '棋手不存在' });
        const code = store.latestPassed(target.id);
        if (!code) return sendJson(res, 422, { ok: false, error: `「${target.name}」尚未发布可用脚本，暂不能对战` });
        opponent = { kind: 'bot', code: code.code, name: target.name };
      } else {
        const def = TRAINING_BOTS.find((t) => t.id === body.training);
        if (!def) return sendJson(res, 400, { ok: false, error: '对手非法' });
        opponent = { kind: 'builtin', id: def.id };
      }
    }
    const spec = {
      mode: body.mode, humanSeat: body.humanSeat,
      blackSeat: body.blackSeat === 'b' ? 'b' : 'a',
      seed: body.seed, history: body.history, opponent,
    };
    // 信任分流：仅「玩家上传脚本」是不可信代码，须 fork 隔离子进程；内置训练棋手/双人同屏为可信代码，主进程内直接推进。
    const untrusted = !!opponent && opponent.kind === 'bot';
    let r;
    try {
      if (untrusted) {
        r = await execpool.run('reversi', 'play', { spec }, 'ip:' + clientIp(req));
      } else {
        r = runPlaySession(spec, { findBuiltin, makeBot() { throw new Error('in-process play path must not load user scripts'); } });
      }
    } catch (e) {
      return sendJson(res, e && e.busy ? 503 : 500, { ok: false, error: e && e.busy ? '试玩执行繁忙，请稍后重试' : '试玩执行失败' });
    }
    if (!r.ok) return sendJson(res, r.status || 400, { ok: false, error: r.error });
    sendJson(res, 200, r.payload);
  });

  // 搜索玩家棋手（试玩挑战用，公开）
  route('GET', '/api/games/reversi/players/search', (req, res) => {
    const url = new URL(req.url, 'http://x');
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 200, { ok: true, players: [] });
    const rows = store.searchByName(q);
    sendJson(res, 200, { ok: true, players: rows.map((p) => ({
      reversiId: p.id, name: p.name, avatar: p.avatar,
      ownerNickname: p.nickname, rp: p.rp, rank: rankLabel(p.rp),
      playable: p.current_version > 0,
    })) });
  });
}

// 新游戏没有历史 legacy 路径；指南走规范路径 /games/reversi/agent-guide。
const aliases = {};

module.exports = {
  store, battleListView, leaderboardRow, buildPrompt,
  agentMatches, opponentMatches, matchDetail,
  challenge, aliases, extraRoutes,
};
