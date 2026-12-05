'use strict';
// 巫师对决 · 服务端适配（仅主进程加载）：统一数据层、本命咒私有表、对局摘要表、
// 响应视图、单局挑战执行与游戏专属路由。
// 注意：本文件含 db 访问，绝不能被 games/registry（runner 子进程也会加载）引用。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../../db');
const execpool = require('../../platform/execpool');
const { settleChallenge } = require('../../platform/settle');
const { rankLabel, wldInc } = require('../../platform/scoring');
const manifest = require('./index');
const S = require('./engine/spellbook');
const { TRAINING } = require('./engine/training_bots');
const E = require('./engine/engine');
const { beginPractice, readPracticeInput, advancePractice } = require('./engine/server-presentation');
const { parsePng, encodePng } = require('./pixel_validate');
const AppearancePresets = require('./public/appearance-presets');
const { PLAYER_NAME_MAX, nameError } = require('../../platform/names');
const { createPlaySessions } = require('../../platform/play-sessions');

const GUARDIANS = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
const GUARDIAN_NAMES = { deer: '鹿', wolf: '狼', fox: '狐', owl: '猫头鹰', hare: '野兔', otter: '水獭' };
const practice = createPlaySessions({ idleMs: 5 * 60_000, maxAgeMs: 30 * 60_000, maxSessions: 24, maxPerOwner: 2 });

// ---- 统一数据层：平台通用读写全部来自 gameStore ----
const coreStore = db.gameStore(manifest.id, {});

// ---- 游戏私有表：本命咒（每名巫师一行）与对局摘要 ----
// 必须先建表再 prepare，否则 node:sqlite 在 prepare 阶段报 no such table（SOP 陷阱 #3）。
db.db.exec(`
CREATE TABLE IF NOT EXISTS wizard_spells (
  player_id INTEGER PRIMARY KEY,
  spells TEXT NOT NULL,
  guardian TEXT NOT NULL,
  rules_version INTEGER NOT NULL,
  drawn_at INTEGER NOT NULL,
  source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wizard_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_url_id TEXT UNIQUE NOT NULL,
  challenger_player_id INTEGER NOT NULL,
  challenged_player_id INTEGER NOT NULL,
  ch_code_version INTEGER NOT NULL,
  cd_code_version INTEGER NOT NULL,
  ch_code_hash TEXT NOT NULL,
  cd_code_hash TEXT NOT NULL,
  rules_version INTEGER NOT NULL,
  winner TEXT NOT NULL,
  reason TEXT NOT NULL,
  ticks INTEGER NOT NULL,
  left_seat TEXT NOT NULL,
  ch_hp INTEGER NOT NULL,
  cd_hp INTEGER NOT NULL,
  ch_spells TEXT NOT NULL,
  cd_spells TEXT NOT NULL,
  end_hash TEXT NOT NULL,
  decision_log TEXT,
  rng_log TEXT,
  seed INTEGER NOT NULL,
  played_at INTEGER NOT NULL,
  battle_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wizard_matches_challenger ON wizard_matches(challenger_player_id);
CREATE INDEX IF NOT EXISTS idx_wizard_matches_challenged ON wizard_matches(challenged_player_id);
CREATE INDEX IF NOT EXISTS idx_wizard_matches_battle ON wizard_matches(battle_id);
CREATE TABLE IF NOT EXISTS wizard_appearance (
  player_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('preset','upload')),
  preset INTEGER,
  sprite TEXT,
  updated_at INTEGER NOT NULL
);
`);
function ensureColumn(table, col, type) {
  const cols = db.db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) db.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
ensureColumn('wizard_matches', 'meta_json', 'TEXT');
ensureColumn('wizard_appearance', 'kind', "TEXT NOT NULL DEFAULT 'preset'");
ensureColumn('wizard_appearance', 'preset', 'INTEGER');
ensureColumn('wizard_appearance', 'sprite', 'TEXT');
ensureColumn('wizard_appearance', 'updated_at', 'INTEGER NOT NULL DEFAULT 0');

const stmtGetSpells = db.db.prepare('SELECT * FROM wizard_spells WHERE player_id=?');
const stmtInsertSpells = db.db.prepare(
  'INSERT OR IGNORE INTO wizard_spells(player_id,spells,guardian,rules_version,drawn_at,source) VALUES(?,?,?,?,?,?)');
const stmtInsertMatch = db.db.prepare(`
  INSERT INTO wizard_matches(match_url_id,challenger_player_id,challenged_player_id,ch_code_version,cd_code_version,
    ch_code_hash,cd_code_hash,rules_version,winner,reason,ticks,left_seat,ch_hp,cd_hp,ch_spells,cd_spells,
    end_hash,decision_log,rng_log,meta_json,seed,played_at,battle_id)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const stmtMatchByUrl = db.db.prepare('SELECT * FROM wizard_matches WHERE match_url_id=?');
const stmtBattleMatch = db.db.prepare('SELECT * FROM wizard_matches WHERE battle_id=?');
const stmtGetAppearance = db.db.prepare('SELECT kind, preset FROM wizard_appearance WHERE player_id=?');
// 旧开发库保留原表结构，新记录只写手绘预设。
const stmtSetAppearance = db.db.prepare(`INSERT INTO wizard_appearance(player_id,kind,preset,sprite,updated_at)
  VALUES(?,'preset',?,NULL,?)`);

function presetAppearance(appearance) {
  const preset = appearance?.kind === 'preset' && AppearancePresets.isPreset(appearance.preset) ? appearance.preset : 1;
  return { kind: 'preset', preset };
}
function appearanceSnapshot(playerId) {
  const p = store.getById(playerId);
  return { ...presetAppearance(stmtGetAppearance.get(playerId)), guardian: ensureSpells(playerId).guardian, avatar: p?.avatar || null };
}
function presetAvatarBuffer(preset) {
  const file = path.join(__dirname, 'public', 'sprites', AppearancePresets.filename(preset));
  const portrait = parsePng(fs.readFileSync(file));
  const size = 48;
  // 方形头像取手绘立绘的面部与上身。透明边缘按覆盖率混色，缩小时保持清楚。
  const crop = Math.min(portrait.width, Math.max(1, Math.round(portrait.height * .58)));
  const xOffset = Math.floor((portrait.width - crop) / 2);
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const x0 = xOffset + Math.floor(x * crop / size);
      const x1 = xOffset + Math.ceil((x + 1) * crop / size);
      const y0 = Math.floor(y * crop / size);
      const y1 = Math.ceil((y + 1) * crop / size);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const source = (sy * portrait.width + sx) * 4;
          const opacity = portrait.rgba[source + 3];
          red += portrait.rgba[source] * opacity;
          green += portrait.rgba[source + 1] * opacity;
          blue += portrait.rgba[source + 2] * opacity;
          alpha += opacity;
        }
      }
      if (alpha === 0) continue;
      const target = (y * size + x) * 4;
      rgba[target] = Math.round(red / alpha);
      rgba[target + 1] = Math.round(green / alpha);
      rgba[target + 2] = Math.round(blue / alpha);
      rgba[target + 3] = Math.round(alpha / ((x1 - x0) * (y1 - y0)));
    }
  }
  return encodePng(size, size, rgba);
}

// ---- 建号时抽签；旧库中从未抽签的巫师可在首次查询时补抽 ----
function ensureSpells(playerId) {
  const row = stmtGetSpells.get(playerId);
  if (row) return parseSpellRow(row);
  const spells = S.drawThreeSpells(crypto.randomInt);
  const guardian = GUARDIANS[crypto.randomInt(GUARDIANS.length)];
  stmtInsertSpells.run(playerId, JSON.stringify(spells), guardian, manifest.rulesVersion, db.now(), 'create');
  return parseSpellRow(stmtGetSpells.get(playerId));
}
function parseSpellRow(row) {
  const book = S.book(row.rules_version || S.LATEST);
  const saved = JSON.parse(row.spells);
  // 旧抽签按随机顺序保存每级的两个咒语，首个结果等概率且可重复读取。
  const ids = saved.length === 6 ? [1, 2, 3].map((level) => saved.find((id) => book[id].level === level)) : saved;
  return {
    spells: ids,
    guardian: row.guardian,
    guardianName: GUARDIAN_NAMES[row.guardian] || row.guardian,
    drawnAt: row.drawn_at,
    source: row.source,
    view: ids.map((id) => ({ id, level: book[id].level, name: book[id].name })),
  };
}

// ---- 对局摘要 ----
// 旧表要求 seed 非空。新正式局独立取样，回放只使用记录的随机结果。
const LEGACY_MATCH_SEED_PLACEHOLDER = 0;

function saveMatch({ urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash, r,
                    winner, rulesVersion, battleId, appearances }) {
  stmtInsertMatch.run(urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash,
    rulesVersion, winner, r.reason, r.ticks, r.leftSeat, r.hp.a, r.hp.b,
    JSON.stringify(r.spells.a), JSON.stringify(r.spells.b), r.endHash,
    r.decisionLog ? JSON.stringify(r.decisionLog) : null,
    r.rngLog ? JSON.stringify(r.rngLog) : null,
    JSON.stringify({ maxTicks: r.maxTicks || 900, seatDrawn: r.seatDrawn !== false, appearances }),
    LEGACY_MATCH_SEED_PLACEHOLDER, db.now(), battleId ?? null);
}

const store = {
  ...coreStore,
  listBattles: (playerId, limit) => coreStore.listBattles(playerId, limit).map((b) => {
    const m = stmtBattleMatch.get(b.id);
    return { ...b, match: m || null };
  }),
};

// ---- 视图 ----
const resultFor = (winner, isCh) => (winner === 'draw' ? 'draw' : (winner === 'challenger') === isCh ? 'win' : 'loss');

function battleView(b, playerId) {
  const isCh = b.challenger_id === playerId;
  const m = b.match;
  return {
    matchUrlId: b.url_id,
    playedAt: b.played_at,
    opponentName: isCh ? b.challenged_name : b.challenger_name,
    opponentAvatar: isCh ? b.challenged_avatar : b.challenger_avatar,
    result: resultFor(b.result, isCh),
    reason: b.reason,
    ticks: m ? m.ticks : null,
    hp: m ? (isCh ? { mine: m.ch_hp, theirs: m.cd_hp } : { mine: m.cd_hp, theirs: m.ch_hp }) : null,
    rpDelta: isCh ? b.ch_rp_delta : b.cd_rp_delta,
    scored: b.scored == null ? 1 : b.scored,
  };
}
const battleListView = (rows, viewerId) => rows.map((b) => battleView(b, viewerId));

const leaderboardRow = (p, i) => ({
  rank: i + 1, wizardId: p.id, name: p.name, avatar: p.avatar,
  nickname: p.nickname, rp: p.rp, rankName: rankLabel(p.rp),
  wins: p.wins, losses: p.losses, draws: p.draws,
  currentVersion: p.current_version,
});

function buildPrompt(p, key, origin) {
  const sp = ensureSpells(p.id);
  return [
    '你是我的「巫师对决」Agent。请为我的巫师编写并提交战斗脚本。',
    '',
    `【巫师】${p.name}（wizardId: ${p.id}） · 段位：${rankLabel(p.rp)} · 当前版本：v${p.current_version}${p.current_version === 0 ? '（空脚本）' : ''}`,
    `【本命三咒（永久绑定，不可更换）】${sp.view.map((s) => `${s.level}级 ${s.name}(${s.id})`).join('、')}；守护兽形态：${sp.guardianName}`,
    `【巫师密钥】${key}     ← 鉴权用，请勿外泄`,
    `【Agent 指南】${origin}/games/wizard/agent-guide`,
    '',
    '请按以下步骤执行：',
    '1. 先读 Agent 指南：脚本入口是 onTurn(me, opponent, game)；18×6 舞台、脚本坐标已翻转成「自己在左半场」；每 0.3 秒询问一次。',
    '2. 从 me.spells 读取你的 3 个本命咒并据此制定策略（一级、二级、三级各 1 个）。',
    '3. 用以下接口提交（系统先用你的本命咒跑 6 局烟雾测试，通过才发布；失败不占版本号）：',
    `   POST ${origin}/api/games/wizard/agent/code/submit`,
    `   Header: Authorization: Bearer ${key}`,
    '   Body(JSON): { "code": "<你的脚本字符串>", "notes": "首版", "submittedBy": "<你的名字>" }',
    '4. 烟雾失败按返回的明细修复后直接重提；通过后即可侦察对手、发起正式挑战（每场一局定胜负）。',
  ].join('\n');
}

function agentMatches(p, url) {
  const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 20));
  return { ok: true, wizardId: p.id, battles: battleListView(store.listBattles(p.id, limit), p.id) };
}

const stmtListOpponentBattles = db.db.prepare(`
  SELECT bt.*, cb.name AS challenger_name, cd.name AS challenged_name
  FROM battles bt
  JOIN players cb ON cb.game_id='wizard' AND cb.id=bt.challenger_id
  JOIN players cd ON cd.game_id='wizard' AND cd.id=bt.challenged_id
  WHERE bt.game_id='wizard' AND (bt.challenger_id=? OR bt.challenged_id=?)
  ORDER BY bt.played_at DESC LIMIT ? OFFSET ?`);
const stmtCountOpponentBattles = db.db.prepare(
  "SELECT COUNT(*) AS cnt FROM battles WHERE game_id='wizard' AND (challenger_id=? OR challenged_id=?)",
);

function opponentMatches(target, url) {
  const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 10));
  const offset = Math.max(0, +url.searchParams.get('offset') || 0);
  const rows = stmtListOpponentBattles.all(target.id, target.id, limit, offset);
  const { cnt } = stmtCountOpponentBattles.get(target.id, target.id);
  return {
    ok: true, wizardId: target.id, wizardName: target.name,
    total: cnt, hasMore: offset + rows.length < cnt, limit, offset,
    matches: rows.map((b) => {
      const m = stmtBattleMatch.get(b.id);
      return {
        matchUrlId: b.url_id, playedAt: b.played_at,
        challenger: b.challenger_name, challenged: b.challenged_name,
        winner: b.result, reason: b.reason,
        ticks: m ? m.ticks : null,
        chCodeHash: b.ch_code_hash, cdCodeHash: b.cd_code_hash,
      };
    }),
  };
}

// 公开回放：白名单重建，不返回 seed、代码哈希、内部行（阶段 3 再加逐帧回放数据）
function matchDetail(urlId, { deferIntegrity = false } = {}) {
  const row = stmtMatchByUrl.get(urlId);
  if (!row) return null;
  // 回放：用记录的决定与引擎随机结果在主进程重算，校验码不一致就遮断（不把错的回放放出去）
  let replay = null;
  let integrityOk = null;
  if (row.decision_log && row.rng_log) {
    let rec;
    try {
      const meta = row.meta_json ? JSON.parse(row.meta_json) : {};
      rec = {
        version: row.rules_version, leftSeat: row.left_seat,
        spells: { a: JSON.parse(row.ch_spells), b: JSON.parse(row.cd_spells) },
        decisionLog: JSON.parse(row.decision_log), rngLog: JSON.parse(row.rng_log),
        maxTicks: meta.maxTicks || 900, seatDrawn: meta.seatDrawn !== false,
      };
      if (!deferIntegrity) integrityOk = E.replayFrom(rec).endHash === row.end_hash;
    } catch (e) {
      return { __replayError: { status: 422, body: { ok: false, error: '回放数据损坏：' + e.message } } };
    }
    if (integrityOk === false) {
      return { __replayError: { status: 422, body: { ok: false, error: '回放重算与记录不一致，已遮断（可能为数据损坏）' } } };
    }
    replay = { ...rec, endHash: row.end_hash };
  }
  const ch = store.getById(row.challenger_player_id);
  const cd = store.getById(row.challenged_player_id);
  let meta = {}; try { meta = JSON.parse(row.meta_json || '{}'); } catch {}
  const appearances = Object.fromEntries([['a', row.challenger_player_id], ['b', row.challenged_player_id]].map(([seat, id]) => {
    const saved = meta.appearances?.[seat];
    return [seat, saved ? { ...presetAppearance(saved), guardian: saved.guardian, avatar: saved.avatar } : appearanceSnapshot(id)];
  }));
  if (replay) replay.appearances = appearances;
  return {
    ok: true,
    matchUrlId: row.match_url_id,
    rulesVersion: row.rules_version,
    winner: row.winner,
    reason: row.reason,
    ticks: row.ticks,
    leftSeat: row.left_seat,
    hp: { challenger: row.ch_hp, challenged: row.cd_hp },
    spells: {
      challenger: JSON.parse(row.ch_spells),
      challenged: JSON.parse(row.cd_spells),
    },
    challengerName: ch ? ch.name : null,
    challengedName: cd ? cd.name : null,
    challengerAvatar: appearances.a.avatar || (ch ? ch.avatar : null),
    challengedAvatar: appearances.b.avatar || (cd ? cd.avatar : null),
    appearances,
    appearanceSnapshot: !!meta.appearances,
    replayAvailable: !!replay,
    integrityOk,
    replay,
  };
}

// ---- 正式挑战：单场制，一局定胜负 ----
const challenge = {
  bodyIdField: 'challengedWizardId',
  async execute({ challenger, challenged, chCode, cdCode, ownerKey }) {
    const matchUrlId = db.urlId();
    const chSp = ensureSpells(challenger.id);
    const cdSp = ensureSpells(challenged.id);
    const appearances = { a: appearanceSnapshot(challenger.id), b: appearanceSnapshot(challenged.id) };

    let result;
    try {
      result = await execpool.run('wizard', 'challenge', {
        chCode: chCode.code, cdCode: cdCode.code,
        chSpells: chSp.spells, cdSpells: cdSp.spells, version: manifest.rulesVersion,
      }, ownerKey);
      if (result && result.loadFailed) return { status: 500, json: { ok: false, error: '巫师代码加载失败' } };
    } catch (e) {
      return { status: e && e.busy ? 503 : 500, json: { ok: false, error: e && e.busy ? '对战执行繁忙，请稍后重试' : '对战执行失败，请重试' } };
    }

    // 引擎座位 a=挑战者、b=被挑战者；换算成挑战者视角
    const battleResult = result.winner === 'a' ? 'challenger' : result.winner === 'b' ? 'challenged' : 'draw';
    const chResult = battleResult === 'challenger' ? 'win' : battleResult === 'challenged' ? 'loss' : 'draw';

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
            urlId: matchUrlId, challengerId: chFresh.id, challengedId: cdFresh.id,
            result: battleResult, reason: result.reason,
            chScore: chResult === 'win' ? 1 : 0, cdScore: chResult === 'loss' ? 1 : 0,
            chRpDelta: newChRp - chFresh.rp, cdRpDelta: newCdRp - cdFresh.rp,
            scored: scored ? 1 : 0,
            chVer: chCode.version, cdVer: cdCode.version,
            chHash: chCode.code_hash, cdHash: cdCode.code_hash,
          });
          saveMatch({
            urlId: matchUrlId, challengerPlayerId: chFresh.id, challengedPlayerId: cdFresh.id,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash,
            r: result, winner: battleResult, rulesVersion: result.version, battleId, appearances,
          });
        },
      },
    });

    return { status: 200, json: {
      ok: true, matchUrlId,
      result: battleResult, reason: result.reason,
      ticks: result.ticks, leftSeat: result.leftSeat,
      hp: { challenger: result.hp.a, challenged: result.hp.b },
      damage: { challenger: result.damage.a, challenged: result.damage.b },
      hits: { challenger: result.hits.a, challenged: result.hits.b },
      clashes: result.stats.clashes,
      spells: { challenger: chSp.view, challenged: cdSp.view },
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

// ---- 游戏专属路由 ----
function extraRoutes({ route, sendJson, rl, rateLimited, clientIp, requireSession, saveAvatarFile }) {
  require('./resource-routes').mountResourceRoutes(route);

  // 巫师专属原子创建：需由 server.js 在通用平台 create 路由前挂载本 extraRoutes。
  // 这样昵称、外观、头像、密钥要么全部成功，要么数据库和头像文件都回滚。
  route('POST', '/api/games/wizard/create', (req, res, _m, body) => {
    if (req.headers.authorization) return sendJson(res, 401, { ok: false, error: '创建巫师只能由本人登录网页完成' });
    const { account, error } = requireSession(req);
    if (error) return sendJson(res, 401, { ok: false, error });
    if (store.getByAccount(account.id)) return sendJson(res, 409, { ok: false, error: '每账号在每款游戏仅 1 名巫师' });
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const nameErr = nameError(name, PLAYER_NAME_MAX, '巫师名称');
    if (nameErr) return sendJson(res, 400, { ok: false, error: nameErr });
    if (store.getByName(name)) return sendJson(res, 409, { ok: false, error: '该名称已被其他巫师占用，换一个吧' });

    const appearance = body?.appearance;
    if (appearance?.kind !== 'preset' || !AppearancePresets.isPreset(appearance.preset)) {
      return sendJson(res, 400, { ok: false, error: '请选择 1–12 中的一套手绘外观' });
    }
    const preset = appearance.preset;

    let player = null, avatarPath = null;
    db.db.exec('BEGIN');
    try {
      const avatarBuf = presetAvatarBuffer(preset);
      player = store.create(account.id, name, 'preset:1');
      ensureSpells(player.id);
      const key = store.createApiKey(player.id);
      void key; // 密钥仍通过已有 Prompt 接口读取，不在创建响应中返回
      const filename = saveAvatarFile('w', player.id, { ext: 'png', buf: avatarBuf });
      avatarPath = path.join(__dirname, '../../public/avatars', filename);
      stmtSetAppearance.run(player.id, preset, Date.now());
      store.updateAvatar(player.id, `upload:${filename}?v=${Date.now()}`);
      db.db.exec('COMMIT');
      return sendJson(res, 201, { ok: true, wizardId: player.id });
    } catch (e) {
      try { db.db.exec('ROLLBACK'); } catch {}
      if (avatarPath && fs.existsSync(avatarPath)) { try { fs.unlinkSync(avatarPath); } catch {} }
      return sendJson(res, 500, { ok: false, error: '巫师创建失败，请重试' });
    }
  });

  const owned = (req, res) => {
    // Bearer 不能代替人类会话；即使混用 Cookie，也拒绝 Agent 外观写请求。
    if (req.headers.authorization) { sendJson(res, 401, { ok: false, error: '外观只能由本人登录网页后修改' }); return null; }
    const { account, error } = requireSession(req);
    if (error) { sendJson(res, 401, { ok: false, error: '请先登录，再修改巫师外观' }); return null; }
    const p = store.getByAccount(account.id);
    if (!p) { sendJson(res, 422, { ok: false, error: '请先创建巫师' }); return null; }
    return p;
  };
  const saveLook = (player, preset) => {
    const stamp = Date.now();
    const avatarBuf = presetAvatarBuffer(preset);
    const paths = ['png', 'jpg'].map((ext) => path.join(__dirname, '../../public/avatars', `w${player.id}.${ext}`));
    const previous = paths.map((fp) => fs.existsSync(fp) ? fs.readFileSync(fp) : null);
    let avatar;
    db.db.exec('BEGIN');
    try {
      const filename = saveAvatarFile('w', player.id, { ext: 'png', buf: avatarBuf });
      avatar = `upload:${filename}?v=${stamp}`;
      stmtSetAppearance.run(player.id, preset, stamp);
      store.updateAvatar(player.id, avatar); db.db.exec('COMMIT');
    } catch (err) {
      db.db.exec('ROLLBACK');
      paths.forEach((fp, i) => { if (previous[i]) fs.writeFileSync(fp, previous[i]); else if (fs.existsSync(fp)) fs.unlinkSync(fp); });
      throw err;
    }
    return { ok: true, kind: 'preset', preset, avatar };
  };
  route('GET', /^\/api\/games\/wizard\/players\/(\d+)\/appearance$/, (_req, res, m) => {
    if (!store.getById(+m[1])) return sendJson(res, 404, { ok: false, error: '巫师不存在' });
    sendJson(res, 200, { ok: true, ...presetAppearance(stmtGetAppearance.get(+m[1])) }, { 'Cache-Control': 'no-cache' });
  });
  route('POST', '/api/games/wizard/me/appearance/preset', (req, res, _m, body) => {
    const player = owned(req, res); if (!player) return;
    if (stmtGetAppearance.get(player.id)) return sendJson(res, 409, { ok: false, error: '巫师创建后外观不能更换' });
    if (!AppearancePresets.isPreset(body?.preset)) return sendJson(res, 400, { ok: false, error: '请选择 1–12 中的一套手绘外观' });
    sendJson(res, 200, saveLook(player, body.preset));
  });
  // 某巫师的本命三咒（公开，可在挑战前侦察对手）
  route('GET', /^\/api\/games\/wizard\/players\/(\d+)\/spells$/, (req, res, m) => {
    const p = store.getById(+m[1]);
    if (!p) return sendJson(res, 404, { ok: false, error: '巫师不存在' });
    const sp = ensureSpells(p.id);
    sendJson(res, 200, { ok: true, wizardId: p.id, wizardName: p.name, spells: sp.view, guardian: sp.guardian, guardianName: sp.guardianName });
  });

  const privatePracticeResponse = { 'Cache-Control': 'no-store' };
  route('POST', '/api/games/wizard/practice/start', (req, res, _m, body) => {
    const owner = clientIp(req);
    if (rateLimited(res, rl.allow('wizard-practice-start:' + owner, 12, 60_000))) return;
    const training = typeof body?.training === 'string' ? body.training : '';
    const account = requireSession(req).account;
    const player = account ? store.getByAccount(account.id) : null;
    const loadout = player ? ensureSpells(player.id) : null;
    const prepared = beginPractice({ training, spells: loadout?.spells, seed: crypto.randomInt(0, 1 << 30), version: manifest.rulesVersion });
    if (!prepared) return sendJson(res, 400, { ok: false, error: '请选择训练对手' }, privatePracticeResponse);
    const session = practice.create(owner, prepared.state);
    if (!session.ok) return sendJson(res, session.status, session, privatePracticeResponse);
    sendJson(res, 200, { ...session, ...prepared.presentation,
      myName: player?.name || '演示巫师',
      appearances: { a: player ? appearanceSnapshot(player.id) : { kind: 'preset', preset: 1 }, b: { kind: 'preset', preset: 2 } },
    }, privatePracticeResponse);
  });

  route('POST', '/api/games/wizard/practice/step', async (req, res, _m, body) => {
    const owner = clientIp(req);
    if (rateLimited(res, rl.allow('wizard-practice-step:' + owner, 1500, 60_000))) return;
    const input = readPracticeInput(body);
    if (!input) return sendJson(res, 400, { ok: false, error: '试玩按键格式无效' }, privatePracticeResponse);
    const { sessionId, revision } = body;
    let result;
    try {
      result = await practice.step(owner, sessionId, revision, JSON.stringify(input), state => {
        const now = performance.now();
        // 容许少量网络抖动后补帧，服务端不按请求速度无限快进。
        const availableAt = state.availableAt ?? now - 200;
        const nextAt = Math.max(availableAt, now - 200) + input.count * 100;
        if (nextAt > now + 150) return { ok: false, status: 429, error: '等待下一步画面' };
        const value = advancePractice(state, input);
        state.availableAt = nextAt;
        return { ok: true, state, value };
      });
    } catch {
      practice.close(owner, sessionId);
      return sendJson(res, 500, { ok: false, error: '本局运行失败，请重新开始' }, privatePracticeResponse);
    }
    if (!result.ok) return sendJson(res, result.status, result, privatePracticeResponse);
    sendJson(res, 200, { ok: true, revision: result.revision, ...result.value }, privatePracticeResponse);
  });

  route('POST', '/api/games/wizard/practice/close', (req, res, _m, body) => {
    practice.close(clientIp(req), body?.sessionId);
    sendJson(res, 200, { ok: true }, privatePracticeResponse);
  });

  route('GET', /^\/api\/games\/wizard\/matches\/([a-z0-9]{1,40})\/presentation$/, async (req, res, m) => {
    const owner = clientIp(req);
    if (rateLimited(res, rl.allow('wizard-presentation:' + owner, 20, 60_000))) return;
    const match = matchDetail(m[1], { deferIntegrity: true });
    if (!match) return sendJson(res, 404, { ok: false, error: '对局不存在' });
    if (match.__replayError) return sendJson(res, match.__replayError.status, match.__replayError.body);
    if (!match.replayAvailable) return sendJson(res, 200, match);
    const { decisionLog, rngLog, ...display } = match.replay;
    let presentation;
    try {
      presentation = await execpool.run('wizard', 'presentation', { replay: match.replay }, 'presentation:' + owner);
    } catch (error) {
      if (error.busy || error.timeout) return sendJson(res, 503, { ok: false, error: '回放计算繁忙，请稍后重试' });
      return sendJson(res, 422, { ok: false, error: '回放数据损坏，无法重建画面' });
    }
    if (!presentation.integrityOk) return sendJson(res, 422, { ok: false, error: '回放重算与记录不一致，已遮断' });
    sendJson(res, 200, { ...match, integrityOk: true, replay: { ...display, presentation } });
  });

  // 观战：用自己已发布的脚本，在服务器执行池里打一名训练对手（30 秒短局），结果当回放看
  route('POST', '/api/games/wizard/play', async (req, res, _m, body) => {
    if (rateLimited(res, rl.allow('wizard-play:' + clientIp(req), 120, 60 * 1000))) return;
    const { account, error } = requireSession(req);
    if (error) return sendJson(res, 401, { ok: false, error });
    const player = store.getByAccount(account.id);
    if (!player) return sendJson(res, 422, { ok: false, error: '尚未创建巫师' });
    const code = store.latestPassed(player.id);
    if (!code) return sendJson(res, 422, { ok: false, error: '你还没有发布可用的脚本（需先通过烟雾测试）' });
    const training = String(body.training || '');
    if (!TRAINING.some((t) => t.id === training)) return sendJson(res, 400, { ok: false, error: '对手非法' });
    const sp = ensureSpells(player.id);
    const seed = crypto.randomInt(0, 1 << 30);
    let r;
    try {
      r = await execpool.run('wizard', 'play', {
        code: code.code, spells: sp.spells, training, seed, version: manifest.rulesVersion,
        presentation: body.presentation === true,
      }, 'wizard-play:' + player.id);
    } catch (e) {
      return sendJson(res, e && e.busy ? 503 : 500, { ok: false, error: e && e.busy ? '试玩执行繁忙，请稍后重试' : '试玩执行失败' });
    }
    if (!r || r.loadFailed) return sendJson(res, 500, { ok: false, error: '脚本加载失败' });
    if (body.presentation === true && !r.presentation?.integrityOk) {
      return sendJson(res, 422, { ok: false, error: '观战记录未通过校验，请重试或检查脚本' });
    }
    const t = TRAINING.find((x) => x.id === training);
    const battleResult = r.winner === 'a' ? 'win' : r.winner === 'b' ? 'loss' : 'draw';
    sendJson(res, 200, {
      ok: true, training: { id: t.id, name: t.name }, result: battleResult, reason: r.reason,
      ticks: r.ticks, hp: { mine: r.hp.a, theirs: r.hp.b }, endHash: r.endHash,
      replay: {
        version: r.version, leftSeat: r.leftSeat, spells: r.spells,
        ...(body.presentation === true ? { presentation: r.presentation } : { decisionLog: r.decisionLog, rngLog: r.rngLog }),
        maxTicks: r.maxTicks, seatDrawn: r.seatDrawn, endHash: r.endHash,
        appearances: { a: appearanceSnapshot(player.id), b: { kind: 'preset', preset: TRAINING.findIndex((x) => x.id === training) + 2, guardian: GUARDIANS[TRAINING.findIndex((x) => x.id === training)] } },
      },
    });
  });

  // 对手清单：训练对手 + 天梯前 20
  route('GET', '/api/games/wizard/opponents', (req, res) => {
    const training = TRAINING.map(({ id, name }) => ({ kind: 'training', id, name }));
    const players = store.leaderboardRows()
      .filter((p) => p.current_version > 0)
      .slice(0, 20)
      .map((p) => ({ kind: 'player', wizardId: p.id, name: p.name, avatar: p.avatar, ownerNickname: p.nickname, rp: p.rp, rank: rankLabel(p.rp) }));
    sendJson(res, 200, { ok: true, training, players });
  });

  // 搜索巫师
  route('GET', '/api/games/wizard/players/search', (req, res) => {
    const url = new URL(req.url, 'http://x');
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 200, { ok: true, players: [] });
    const rows = store.searchByName(q);
    sendJson(res, 200, { ok: true, players: rows.map((p) => ({
      wizardId: p.id, name: p.name, avatar: p.avatar,
      ownerNickname: p.nickname, rp: p.rp, rank: rankLabel(p.rp),
      playable: p.current_version > 0,
    })) });
  });

  void rl; void rateLimited; void clientIp; // 阶段 3 的试玩路由会用到
}

// 新游戏没有历史 legacy 路径；指南走规范路径 /games/wizard/agent-guide。
const aliases = {};

// 提交和回滚时把本命三咒与规则版本带进烟雾测试。
function smokeContext(player) {
  const sp = ensureSpells(player.id);
  return { spells: sp.spells, version: manifest.rulesVersion };
}

module.exports = {
  store, battleListView, leaderboardRow, buildPrompt,
  agentMatches, opponentMatches, matchDetail,
  challenge, aliases, extraRoutes, smokeContext,
};
