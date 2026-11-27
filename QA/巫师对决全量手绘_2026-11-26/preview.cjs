'use strict';

// 在本机临时数据库中存放规则引擎生成的样例，读回放时沿用普通游戏页面和接口。
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { NAMES } = require('../../games/wizard/public/pixelate');
const { book } = require('../../games/wizard/engine/spellbook');
const { makeScenes, liveProfiles, guardians } = require('./scenes.cjs');

const port = Number(process.argv.find(arg => arg.startsWith('--port='))?.slice(7) ?? 3005);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, '请指定 1024–65535 的本机端口');
const host = '127.0.0.1';
const authority = host + ':' + port;
const base = 'http://' + authority;
const previewPath = '/qa/wizard-full';

for (const name of Object.keys(process.env)) {
  if (/^(SMTP_|EMAIL_VERIFICATION)/.test(name)) delete process.env[name];
}
Object.assign(process.env, { DB_PATH: ':memory:', NODE_ENV: 'test', PORT: String(port),
  SESSION_SECRET: randomBytes(32).toString('hex') });

const auth = require('../../auth');
const db = require('../../db');
const { store } = require('../../games/wizard/server');
const insertSpells = db.db.prepare(`INSERT INTO wizard_spells
  (player_id, spells, guardian, rules_version, drawn_at, source) VALUES (?, ?, ?, 2, ?, 'local-preview')`);
const insertAppearance = db.db.prepare(`INSERT INTO wizard_appearance
  (player_id, kind, preset, sprite, updated_at) VALUES (?, 'preset', ?, NULL, ?)`);
const insertMatch = db.db.prepare(`
  INSERT INTO wizard_matches(match_url_id, challenger_player_id, challenged_player_id,
    ch_code_version, cd_code_version, ch_code_hash, cd_code_hash, rules_version, winner, reason,
    ticks, left_seat, ch_hp, cd_hp, ch_spells, cd_spells, end_hash, decision_log, rng_log, meta_json, seed, played_at, battle_id)
  VALUES (?, ?, ?, 1, 1, 'qa', 'qa', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 5, ?, ?)`);

function wizard(id, name, { spells, preset = 1, guardian = 'deer' } = {}) {
  const account = db.createAccount(name, id + '@example.invalid', 'local-preview-disabled');
  const player = store.create(account.id, name, 'preset:' + preset);
  insertAppearance.run(player.id, preset, db.now());
  if (spells) insertSpells.run(player.id, JSON.stringify(spells), guardian, db.now());
  return { account, player };
}

const opponent = wizard('opponent', '样例对手').player;
const owners = new Map();
const scenes = makeScenes().map(scene => {
  const { replay } = scene;
  if (!owners.has(scene.qaPlayerName)) {
    assert.match(scene.id, /^[a-z0-9-]+$/);
    owners.set(scene.qaPlayerName, wizard(scene.id, scene.qaPlayerName,
      { ...replay.appearances.a, spells: replay.spells.a }).player);
  }
  const player = owners.get(scene.qaPlayerName);
  const winner = { a: 'challenger', b: 'challenged', draw: 'draw' }[replay.winner];
  assert.ok(winner);
  const battleId = store.createBattle({ urlId: scene.matchId, challengerId: player.id, challengedId: opponent.id,
    result: winner, reason: replay.reason, scored: 0, chScore: replay.hp.a, cdScore: replay.hp.b });
  insertMatch.run(scene.matchId, player.id, opponent.id, replay.version, winner, replay.reason, replay.ticks, replay.leftSeat,
    replay.hp.a, replay.hp.b, JSON.stringify(replay.spells.a), JSON.stringify(replay.spells.b), replay.endHash,
    JSON.stringify(replay.decisionLog), JSON.stringify(replay.rngLog),
    JSON.stringify({ maxTicks: replay.maxTicks, seatDrawn: replay.seatDrawn, appearances: replay.appearances }),
    db.now(), battleId);
  return { id: scene.id, group: scene.group, material: scene.material, name: scene.name,
    watch: scene.watch, playerId: player.id, matchId: scene.matchId };
});
const forms = {
  spell: { title: '查看咒语', label: id => book(2)[id].name },
  actor: { title: '查看外观', label: id => NAMES[id - 1] },
  guardian: { title: '查看守护兽', label: id => guardians[id] },
  live: { title: '键盘试玩', label: () => '手绘试玩' },
  accepted: { title: '此前验收的手绘', label: id => id === '1' ? '基准外观' : '验收咒语' },
};
const live = liveProfiles.map(profile => {
  const { account } = wizard(profile.id, profile.wizard, profile);
  const keys = profile.spells.map((spell, index) => (index + 1) + ' ' + book(2)[spell].name).join('、');
  return { ...profile, group: 'live', material: 'live',
    watch: '点击「开始对局」。方向键移动，数字键施法。' + keys + '。',
    session: auth.sessionCookie(account.id).split(';')[0] };
});
const rows = [...scenes, ...live];

function escape(text) {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;',
    '"': '&quot;', "'": '&#39;' }[char]));
}

function form(group, current) {
  const { title, label } = forms[group];
  const choices = Object.groupBy(rows.filter(row => row.group === group),
    row => group === 'accepted' && typeof row.material === 'string' ? 'spell' : row.material);
  const options = Object.entries(choices).map(([id, list]) => '<optgroup label="' + escape(label(id)) + '">' +
    list.map(row => '<option value="' + row.id + '"' + (current?.id === row.id ? ' selected' : '') + '>' +
      escape(row.name) + '</option>').join('') + '</optgroup>').join('');
  return `<form action="${previewPath}"><label for="filter-${group}">${title}</label>
    <div><select id="filter-${group}" name="scene" required><option value="">选择场景</option>${options}</select>
    <button type="submit">打开</button></div></form>`;
}

function landing(current) {
  const source = current?.group === 'live' ? '/g/wizard?qaLive=' + current.id + '#play' : '/g/wizard#leaderboard';
  const instructions = current?.watch ?? '按咒语、外观或守护兽选一段回放。也可以按外观和阵容选择键盘试玩。';
  const run = current?.playerId
    ? `(await element('#wzRpArtStyle')).value = 'handpainted';
      (await element('[data-lb-detail="${current.playerId}"]')).click();
      (await element('[data-wz-public-replay="${current.matchId}"]')).click();
      await element('#wzRpMarks [data-wz-event]');
      (await element('[data-wz-speed="1"]')).click();`
    : `const style = await element('#wzPlayArtStyle');
      style.value = 'handpainted';
      style.dispatchEvent(new Event('change'));`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>巫师对决全量手绘动作预览</title><link rel="icon" href="/favicon.svg">
  <style>
    *{box-sizing:border-box} body{margin:0;background:#13141c;color:#eee7d7;font:16px/1.5 system-ui,sans-serif}
    header{padding:1rem clamp(.75rem,3vw,2rem);background:#1c2130;border-bottom:1px solid #574a3b}
    h1{font-size:1.28rem;margin:0 0 .75rem} p{margin:.65rem 0 0} strong{color:#f3d397}
    nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.85rem;max-width:85rem}
    form label{display:block;color:#f3d397;font-size:.875rem;margin-bottom:.24rem}
    form div{display:flex;gap:.4rem} select{width:100%;min-width:0} select,button{font:inherit;padding:.35rem .48rem;
      color:#f5e8d1;background:#282c39;border:1px solid #8d7c60;border-radius:.35rem}
    button{white-space:nowrap;cursor:pointer} button:hover{background:#534732}
    button:focus-visible,select:focus-visible{outline:2px solid #f3d397;outline-offset:2px}
    iframe{display:block;width:100%;height:max(760px,calc(100dvh - 175px));border:0;background:#1b2030}
    #load-note{padding:0 1rem;color:#ffc8b3} [hidden]{display:none}
  </style>
</head>
<body>
  <header>
    <h1>巫师对决全量手绘动作预览</h1>
    <nav aria-label="场景选择">${Object.keys(forms).map(group => form(group, current)).join('')}</nav>
    <p>${current ? '<strong>' + escape(current.name) + '</strong>　' : ''}${escape(instructions)}
      ${current?.playerId ? '回放可选 1 倍、0.25 倍、暂停和逐帧。' : ''}</p>
  </header>
  ${current ? `<p id="load-note" role="status" hidden></p>
  <iframe id="game" title="${escape(current.name)}" src="${source}" allowfullscreen></iframe>
  <script>
    (async () => {
      const frame = document.querySelector('#game');
      const limit = Date.now() + 12000;
      async function element(selector) {
        while (Date.now() < limit) {
          const found = frame.contentDocument?.querySelector(selector);
          if (found) return found;
          await new Promise(resolve => setTimeout(resolve, 35));
        }
        throw new Error('场景打开超时。刷新页面可重新打开。');
      }
      try { ${run} } catch (error) {
        const note = document.querySelector('#load-note');
        note.textContent = error.message;
        note.hidden = false;
      }
    })();
  </script>` : ''}
</body>
</html>`;
}

function sessionFor(req, url) {
  const page = url.pathname === '/g/wizard' ? url : URL.parse(req.headers.referer || base, base);
  const selected = page?.origin === base && page.pathname === '/g/wizard' && page.searchParams.get('qaLive');
  return (live.find(profile => profile.id === selected) || live[0]).session;
}

const createServer = http.createServer;
http.createServer = function createPreviewServer(handleGameRequest) {
  http.createServer = createServer;
  const server = createServer.call(http, (req, res) => {
    if (req.headers.host !== authority || !['GET', 'HEAD'].includes(req.method) || !req.url?.startsWith('/')) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, base);
    if (url.origin !== base) {
      res.writeHead(403).end();
      return;
    }
    if (url.pathname === previewPath || url.pathname === '/') {
      const current = rows.find(scene => scene.id === url.searchParams.get('scene'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : landing(current));
      return;
    }
    req.headers.cookie = sessionFor(req, url);
    return handleGameRequest(req, res);
  });
  const listen = server.listen;
  server.listen = function listenForPreview(_port, ready) {
    return listen.call(server, port, host, () => {
      ready();
      console.log('打开巫师对决全量手绘动作预览 ' + base + previewPath);
    });
  };
  server.on('error', error => {
    console.error('本机预览启动失败。' + error.message);
    process.exitCode = 1;
  });
  return server;
};
require('../../server');
