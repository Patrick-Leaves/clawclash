'use strict';

// 本机阅片器使用正式页面、接口和引擎。只有隔离样例数据库与导览页由本脚本提供。
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { liveSpells, makeScenes } = require('./scenes.cjs');

const port = Number(process.argv.find(arg => arg.startsWith('--port='))?.slice(7) ?? 3004);
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535, '请指定 1024–65535 的本机端口');
const host = '127.0.0.1';
const authority = host + ':' + port;
const base = 'http://' + authority;
const previewPath = '/qa/wizard-expansion';

for (const name of Object.keys(process.env)) {
  if (/^(SMTP_|EMAIL_VERIFICATION)/.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  DB_PATH: ':memory:', NODE_ENV: 'test', PORT: String(port),
  SESSION_SECRET: randomBytes(32).toString('hex'),
});

const auth = require('../../auth');
const db = require('../../db');
const { store } = require('../../games/wizard/server');
const insertSpells = db.db.prepare(`INSERT INTO wizard_spells
  (player_id, spells, guardian, rules_version, drawn_at, source) VALUES (?, ?, 'deer', 2, ?, 'local-preview')`);
const insertMatch = db.db.prepare(`
  INSERT INTO wizard_matches(match_url_id, challenger_player_id, challenged_player_id,
    ch_code_version, cd_code_version, ch_code_hash, cd_code_hash, rules_version, winner, reason,
    ticks, left_seat, ch_hp, cd_hp, ch_spells, cd_spells, end_hash, decision_log, rng_log, meta_json, seed, played_at, battle_id)
  VALUES (?, ?, ?, 1, 1, 'qa', 'qa', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 5, ?, ?)`);

function wizard(id, name, spells, preset = 1) {
  const account = db.createAccount(name, id + '@example.invalid', 'local-preview-disabled');
  const player = store.create(account.id, name, 'preset:' + preset);
  insertSpells.run(player.id, JSON.stringify(spells), db.now());
  return { account, player };
}

const scenes = makeScenes().map(scene => {
  const { replay } = scene;
  const { player: a } = wizard(scene.id, scene.name, replay.spells.a);
  const { player: b } = wizard(scene.id + 'b', '对练' + a.id + '号', replay.spells.b, 2);
  const winner = { a: 'challenger', b: 'challenged', draw: 'draw' }[replay.winner];
  assert.ok(winner);
  const battleId = store.createBattle({ urlId: scene.id, challengerId: a.id, challengedId: b.id,
    result: winner, reason: replay.reason, scored: 0, chScore: replay.hp.a, cdScore: replay.hp.b });
  insertMatch.run(scene.id, a.id, b.id, replay.version, winner, replay.reason, replay.ticks, replay.leftSeat,
    replay.hp.a, replay.hp.b, JSON.stringify(replay.spells.a), JSON.stringify(replay.spells.b), replay.endHash,
    JSON.stringify(replay.decisionLog), JSON.stringify(replay.rngLog), JSON.stringify({
      maxTicks: replay.maxTicks, seatDrawn: replay.seatDrawn, appearances: replay.appearances,
    }), db.now(), battleId);
  return { id: scene.id, name: scene.name, watch: scene.watch, playerId: a.id };
});
const previewWizard = wizard('trainee', '风石学徒', liveSpells);
// 试玩能读取隔离账号的本命咒，签名只由本进程持有，不往浏览器写跨端口共享的 Cookie。
const session = auth.sessionCookie(previewWizard.account.id).split(';')[0];

function landing(current) {
  const choices = [...scenes, { id: 'live', name: '键盘试玩' }];
  const instructions = current?.id === 'live'
    ? '选「手绘样例」后点击「开始对局」。推荐选莽撞决斗者。方向键靠近对手。数字键 1 裂风、3 石缚、4 止咒令。想看真实清除的瞬间，可以先看对应回放。'
    : current?.watch ?? '任选一段短回放，或亲自用键盘施放三咒。';
  const frameSource = current?.id === 'live' ? '/g/wizard#play' : '/g/wizard#leaderboard';
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>巫师对决第二组三咒手绘预览</title><link rel="icon" href="/favicon.svg">
<style>
  *{box-sizing:border-box} body{margin:0;background:#121521;color:#eee7d7;font:16px/1.5 system-ui,sans-serif}
  header{padding:.8rem clamp(.8rem,3vw,2rem);background:#1b2130} h1,p{margin:.2rem 0 .65rem} h1{font-size:1.2rem}
  nav{display:flex;flex-wrap:wrap;gap:.45rem;margin:.35rem 0}.choice{padding:.3rem .65rem;border:1px solid #766a56;border-radius:.4rem;color:#fff1d2;text-decoration:none}
  .choice:hover,.choice[aria-current]{background:#ffe6ae;color:#161927} iframe{display:block;width:100%;height:max(720px,calc(100dvh - 160px));border:0;background:#161a22}
  aside{padding:.8rem clamp(.8rem,3vw,2rem)} [hidden]{display:none}
</style>
<header>
  <h1>巫师对决第二组三咒手绘预览</h1>
  <nav aria-label="预览场景">${choices.map(row => `<a class="choice" href="${previewPath}?scene=${row.id}"${current?.id === row.id ? ' aria-current="page"' : ''}>${row.name}</a>`).join('')}</nav>
  <p>${instructions}${current?.playerId ? ' 下方回放可选 1×、0.25×、暂停、逐帧，也可点击时间轴。' : ''}</p>
</header>
${current ? `<p id="load-note" role="status" hidden></p>
<iframe id="game" title="${current.name}" src="${frameSource}" allowfullscreen></iframe>
<script>
  (async () => {
    const frame = document.querySelector('#game');
    const seconds = Date.now() + 12000;
    async function element(selector) {
      while (Date.now() < seconds) {
        const found = frame.contentDocument?.querySelector(selector);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 35));
      }
      throw Error('场景打开超时。刷新页面可重新打开。');
    }
    try {
      ${current.playerId ? `(await element('#wzRpArtStyle')).value = 'handpainted';
      (await element('[data-lb-detail="${current.playerId}"]')).click();
      (await element('[data-wz-public-replay="${current.id}"]')).click();
      await element('#wzRpMarks [data-wz-event]');
      (await element('[data-wz-speed="1"]')).click();
      const progress = await element('#wzRpProgress');
      progress.value = '0';
      progress.dispatchEvent(new Event('input'));` : `const style = await element('#wzPlayArtStyle');
      style.value = 'handpainted';
      style.dispatchEvent(new Event('change'));`}
    } catch (error) {
      const note = document.querySelector('#load-note');
      note.textContent = error.message;
      note.hidden = false;
    }
  })();
</script>` : `<aside><a class="choice" href="/g/wizard#play">打开普通游戏页面</a></aside>`}
</html>`;
}

const createServer = http.createServer;
http.createServer = function createPreviewServer(handleGameRequest) {
  // 恢复原方法，只有下方加载的普通游戏服务器拿到这个导览入口。
  http.createServer = createServer;
  const server = createServer.call(http, (req, res) => {
    if (req.headers.host !== authority || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, base);
    if (url.pathname === previewPath || url.pathname === '/') {
      const key = url.searchParams.get('scene');
      const current = key === 'live' ? { id: 'live', name: '键盘试玩' } : scenes.find(scene => scene.id === key);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(landing(current));
      return;
    }
    req.headers.cookie = session;
    return handleGameRequest(req, res);
  });
  const listen = server.listen;
  server.listen = function listenForPreview(_port, ready) {
    return listen.call(server, port, host, () => {
      ready();
      console.log('打开第二组三咒手绘预览：' + base + previewPath);
    });
  };
  server.on('error', error => {
    console.error('本机预览启动失败：' + error.message);
    process.exitCode = 1;
  });
  return server;
};
require('../../server');
