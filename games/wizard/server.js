'use strict';
// 巫师对决 · 服务端适配（仅主进程加载）：统一数据层、本命六咒私有表、对局摘要表、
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
const { validateWizardSpriteDataUrl, parsePng, encodePng, makeSquareAvatarBuffer } = require('./pixel_validate');
const { PLAYER_NAME_MAX, nameError } = require('../../platform/names');

const GUARDIANS = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
const GUARDIAN_NAMES = { deer: '鹿', wolf: '狼', fox: '狐', owl: '猫头鹰', hare: '野兔', otter: '水獭' };

// ---- 统一数据层：平台通用读写全部来自 gameStore ----
const coreStore = db.gameStore(manifest.id, {});

// ---- 游戏私有表：本命六咒（每名巫师一行）与对局摘要 ----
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
const stmtGetAppearance = db.db.prepare('SELECT * FROM wizard_appearance WHERE player_id=?');
const stmtSetAppearance = db.db.prepare(`INSERT INTO wizard_appearance(player_id,kind,preset,sprite,updated_at)
  VALUES(?,?,?,?,?) ON CONFLICT(player_id) DO UPDATE SET kind=excluded.kind,preset=excluded.preset,sprite=excluded.sprite,updated_at=excluded.updated_at`);

// 默认固定为星辉学徒（1）。上传快照只含已规范重编码的 PNG，不执行用户内容。
function appearanceFor(playerId, snapshot = false) {
  const row = stmtGetAppearance.get(playerId);
  if (!row || row.kind !== 'upload') return { kind: 'preset', preset: row && row.preset || 1 };
  return { kind: 'upload', preset: null, spriteUrl: snapshot ? row.sprite : `/api/games/wizard/players/${playerId}/sprite?v=${row.updated_at}` };
}
function appearanceSnapshot(playerId) {
  const p = store.getById(playerId);
  return { ...appearanceFor(playerId, true), guardian: ensureSpells(playerId).guardian, avatar: p ? p.avatar : null };
}
function presetSpriteBuffer(preset) {
  const atlas = parsePng(fs.readFileSync(path.join(__dirname, 'public', 'sprites', `wizard-${String(preset).padStart(2, '0')}.png`)));
  const rgba = Buffer.alloc(32 * 48 * 4);
  for (let y = 0; y < 48; y++) atlas.rgba.copy(rgba, y * 32 * 4, y * atlas.width * 4, (y * atlas.width + 32) * 4);
  return encodePng(32, 48, rgba);
}

// ---- 本命六咒：首次读取时抽取（并发首读由主键 INSERT OR IGNORE 兜底，只会有一份结果）----
function pickTwo(level) {
  const ids = S.idsOfLevel(S.LATEST, level).slice();
  const out = [];
  for (let k = 0; k < 2; k++) out.push(ids.splice(crypto.randomInt(ids.length), 1)[0]);
  return out;
}
function drawSpells() {
  return {
    spells: [1, 2, 3].flatMap((lv) => pickTwo(lv)),
    guardian: GUARDIANS[crypto.randomInt(GUARDIANS.length)],
  };
}
function ensureSpells(playerId) {
  const row = stmtGetSpells.get(playerId);
  if (row) return parseSpellRow(row);
  const d = drawSpells();
  stmtInsertSpells.run(playerId, JSON.stringify(d.spells), d.guardian, manifest.rulesVersion, db.now(), 'create');
  return parseSpellRow(stmtGetSpells.get(playerId));
}
function parseSpellRow(row) {
  const ids = JSON.parse(row.spells);
  const book = S.book(row.rules_version || S.LATEST);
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
function saveMatch({ urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash, r,
                    winner, rulesVersion, seed, battleId, appearances }) {
  stmtInsertMatch.run(urlId, challengerPlayerId, challengedPlayerId, chVer, cdVer, chHash, cdHash,
    rulesVersion, winner, r.reason, r.ticks, r.leftSeat, r.hp.a, r.hp.b,
    JSON.stringify(r.spells.a), JSON.stringify(r.spells.b), r.endHash,
    r.decisionLog ? JSON.stringify(r.decisionLog) : null,
    r.rngLog ? JSON.stringify(r.rngLog) : null,
    JSON.stringify({ maxTicks: r.maxTicks || 900, seatDrawn: r.seatDrawn !== false, appearances }),
    seed, db.now(), battleId ?? null);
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
    `【本命六咒（永久绑定，不可更换）】${sp.view.map((s) => `${s.level}级 ${s.name}(${s.id})`).join('、')}；守护兽形态：${sp.guardianName}`,
    `【巫师密钥】${key}     ← 鉴权用，请勿外泄`,
    `【Agent 指南】${origin}/games/wizard/agent-guide`,
    '',
    '请按以下步骤执行：',
    '1. 先读 Agent 指南：脚本入口是 onTurn(me, opponent, game)；18×6 舞台、脚本坐标已翻转成「自己在左半场」；每 0.3 秒询问一次。',
    '2. 围绕你的 6 个本命咒写策略（念咒要吟唱、对手看得见、可被打断；光束会对撞角力）。',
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
function matchDetail(urlId) {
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
      const rp = E.replayFrom(rec);
      integrityOk = rp.endHash === row.end_hash;
    } catch (e) {
      return { __replayError: { status: 422, body: { ok: false, error: '回放数据损坏：' + e.message } } };
    }
    if (!integrityOk) {
      return { __replayError: { status: 422, body: { ok: false, error: '回放重算与记录不一致，已遮断（可能为数据损坏）' } } };
    }
    replay = { ...rec, endHash: row.end_hash };
  }
  const ch = store.getById(row.challenger_player_id);
  const cd = store.getById(row.challenged_player_id);
  let meta = {}; try { meta = JSON.parse(row.meta_json || '{}'); } catch {}
  const appearances = meta.appearances || { a: appearanceSnapshot(row.challenger_player_id), b: appearanceSnapshot(row.challenged_player_id) };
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
    const seed = crypto.randomInt(0, 1 << 30);
    const chSp = ensureSpells(challenger.id);
    const cdSp = ensureSpells(challenged.id);
    const appearances = { a: appearanceSnapshot(challenger.id), b: appearanceSnapshot(challenged.id) };

    let result;
    try {
      result = await execpool.run('wizard', 'challenge', {
        chCode: chCode.code, cdCode: cdCode.code, seed,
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
            scored: scored ? 1 : 0, seed,
            chVer: chCode.version, cdVer: cdCode.version,
            chHash: chCode.code_hash, cdHash: cdCode.code_hash,
          });
          saveMatch({
            urlId: matchUrlId, challengerPlayerId: chFresh.id, challengedPlayerId: cdFresh.id,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash,
            r: result, winner: battleResult, rulesVersion: result.version, seed, battleId, appearances,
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
  const parseAvatarDataUrl = (dataUrl) => {
    try {
      if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) throw Error('格式');
      if (dataUrl.length > 136568) throw Error('大小');
      const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
      if (buf.length > 100 * 1024) throw Error('大小');
      const a = parsePng(buf);
      if (a.width !== 48 || a.height !== 48 || a.colors > 16) throw Error('尺寸或颜色');
      return buf;
    } catch { return null; }
  };

  // 巫师专属原子创建：需由 server.js 在通用平台 create 路由前挂载本 extraRoutes。
  // 这样昵称、外观、头像、密钥要么全部成功，要么数据库和头像文件都回滚。
  route('POST', '/api/games/wizard/create', (req, res, _m, body) => {
    if (req.headers.authorization) return sendJson(res, 401, { ok: false, error: '创建巫师只能由本人登录网页完成' });
    const { account, error } = requireSession(req);
    if (error) return sendJson(res, 401, { ok: false, error });
    if (store.getByAccount(account.id)) return sendJson(res, 409, { ok: false, error: '每账号在每款游戏仅 1 名巫师' });
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const nameErr = nameError(name, PLAYER_NAME_MAX, '巫师名称');
    if (nameErr) return sendJson(res, 400, { ok: false, error: nameErr });
    if (store.getByName(name)) return sendJson(res, 409, { ok: false, error: '该名称已被其他巫师占用，换一个吧' });

    const appearance = body && body.appearance;
    let kind, preset = null, spriteBuf, avatarBuf;
    if (appearance && appearance.kind === 'preset') {
      preset = +appearance.preset;
      if (!Number.isInteger(preset) || preset < 1 || preset > 12)
        return sendJson(res, 400, { ok: false, error: '请选择 1–12 中的一名巫师' });
      kind = 'preset';
      spriteBuf = presetSpriteBuffer(preset);
    } else if (appearance && appearance.kind === 'upload') {
      const v = validateWizardSpriteDataUrl(appearance.spriteDataUrl);
      if (v.error) return sendJson(res, 400, { ok: false, error: v.error });
      avatarBuf = parseAvatarDataUrl(appearance.avatarDataUrl);
      if (!avatarBuf) return sendJson(res, 400, { ok: false, error: '方形头像需为 48×48、最多 16 色且不超过 100KB 的 PNG，请重新生成预览' });
      kind = 'upload'; spriteBuf = v.buf;
    } else {
      return sendJson(res, 400, { ok: false, error: '创建巫师必须同时选择一个预设或确认上传外观' });
    }
    if (!avatarBuf) avatarBuf = makeSquareAvatarBuffer(spriteBuf);

    let player = null, avatarPath = null;
    db.db.exec('BEGIN');
    try {
      player = store.create(account.id, name, 'preset:1');
      const key = store.createApiKey(player.id);
      void key; // 密钥仍通过已有 Prompt 接口读取，不在创建响应中返回
      const filename = saveAvatarFile('w', player.id, { ext: 'png', buf: avatarBuf });
      avatarPath = path.join(__dirname, '../../public/avatars', filename);
      stmtSetAppearance.run(player.id, kind, preset, kind === 'upload' ? 'data:image/png;base64,' + spriteBuf.toString('base64') : null, Date.now());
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
  const saveLook = (player, kind, preset, spriteBuf) => {
    const stamp = Date.now();
    const avatarBuf = makeSquareAvatarBuffer(spriteBuf);
    const paths = ['png', 'jpg'].map((ext) => path.join(__dirname, '../../public/avatars', `w${player.id}.${ext}`));
    const previous = paths.map((fp) => fs.existsSync(fp) ? fs.readFileSync(fp) : null);
    let avatar;
    db.db.exec('BEGIN');
    try {
      const filename = saveAvatarFile('w', player.id, { ext: 'png', buf: avatarBuf });
      avatar = `upload:${filename}?v=${stamp}`;
      stmtSetAppearance.run(player.id, kind, preset, kind === 'upload' ? 'data:image/png;base64,' + spriteBuf.toString('base64') : null, stamp);
      store.updateAvatar(player.id, avatar); db.db.exec('COMMIT');
    } catch (err) {
      db.db.exec('ROLLBACK');
      paths.forEach((fp, i) => { if (previous[i]) fs.writeFileSync(fp, previous[i]); else if (fs.existsSync(fp)) fs.unlinkSync(fp); });
      throw err;
    }
    return { ok: true, ...appearanceFor(player.id), avatar };
  };
  route('GET', /^\/api\/games\/wizard\/players\/(\d+)\/appearance$/, (_req, res, m) => {
    if (!store.getById(+m[1])) return sendJson(res, 404, { ok: false, error: '巫师不存在' });
    sendJson(res, 200, { ok: true, ...appearanceFor(+m[1]) }, { 'Cache-Control': 'no-cache' });
  });
  route('GET', /^\/api\/games\/wizard\/players\/(\d+)\/sprite$/, (req, res, m) => {
    const row = stmtGetAppearance.get(+m[1]);
    if (!store.getById(+m[1]) || !row || row.kind !== 'upload') { res.writeHead(404); return res.end('Not Found'); }
    const buf = Buffer.from(row.sprite.split(',')[1], 'base64');
    const etag = '"' + crypto.createHash('sha256').update(buf).digest('base64') + '"';
    const headers = { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, headers); res.end(buf);
  });
  route('POST', '/api/games/wizard/me/appearance/preset', (req, res, _m, body) => {
    const player = owned(req, res); if (!player) return;
    if (stmtGetAppearance.get(player.id)) return sendJson(res, 409, { ok: false, error: '巫师创建后外观不能更换' });
    if (!Number.isInteger(body.preset) || body.preset < 1 || body.preset > 12) return sendJson(res, 400, { ok: false, error: '请选择 1–12 中的一名巫师' });
    sendJson(res, 200, saveLook(player, 'preset', body.preset, presetSpriteBuffer(body.preset)));
  });
  route('POST', '/api/games/wizard/me/appearance/upload', (req, res, _m, body) => {
    const player = owned(req, res); if (!player) return;
    if (stmtGetAppearance.get(player.id)) return sendJson(res, 409, { ok: false, error: '巫师创建后外观不能更换' });
    const v = validateWizardSpriteDataUrl(body.spriteDataUrl);
    if (v.error) return sendJson(res, 400, { ok: false, error: v.error });
    // 方图也必须复核；保存时始终从立绘重建，确保榜单与舞台是同一形象。
    try {
      if (!parseAvatarDataUrl(body.avatarDataUrl)) throw Error('尺寸');
    } catch { return sendJson(res, 400, { ok: false, error: '方形头像需为 48×48、最多 16 色且不超过 100KB 的 PNG，请重新生成预览' }); }
    sendJson(res, 200, saveLook(player, 'upload', null, v.buf));
  });
  // 某巫师的本命六咒（公开：侦察对手是本游戏的核心乐趣）
  route('GET', /^\/api\/games\/wizard\/players\/(\d+)\/spells$/, (req, res, m) => {
    const p = store.getById(+m[1]);
    if (!p) return sendJson(res, 404, { ok: false, error: '巫师不存在' });
    const sp = ensureSpells(p.id);
    sendJson(res, 200, { ok: true, wizardId: p.id, wizardName: p.name, spells: sp.view, guardian: sp.guardian, guardianName: sp.guardianName });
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
      }, 'wizard-play:' + player.id);
    } catch (e) {
      return sendJson(res, e && e.busy ? 503 : 500, { ok: false, error: e && e.busy ? '试玩执行繁忙，请稍后重试' : '试玩执行失败' });
    }
    if (!r || r.loadFailed) return sendJson(res, 500, { ok: false, error: '脚本加载失败' });
    const t = TRAINING.find((x) => x.id === training);
    const battleResult = r.winner === 'a' ? 'win' : r.winner === 'b' ? 'loss' : 'draw';
    sendJson(res, 200, {
      ok: true, training: { id: t.id, name: t.name }, result: battleResult, reason: r.reason,
      ticks: r.ticks, hp: { mine: r.hp.a, theirs: r.hp.b }, endHash: r.endHash,
      replay: {
        version: r.version, leftSeat: r.leftSeat, spells: r.spells,
        decisionLog: r.decisionLog, rngLog: r.rngLog,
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

// 平台改动：提交/回滚时把本命六咒与规则版本带进烟雾测试（见《技术评估》§三）
function smokeContext(player) {
  const sp = ensureSpells(player.id);
  return { spells: sp.spells, version: manifest.rulesVersion };
}

module.exports = {
  store, battleListView, leaderboardRow, buildPrompt,
  agentMatches, opponentMatches, matchDetail,
  challenge, aliases, extraRoutes, smokeContext,
};
