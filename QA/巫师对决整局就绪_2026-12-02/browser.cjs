'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { fork } = require('node:child_process');
const path = require('node:path');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');

const stage = '127.0.0.1';
const root = path.join(__dirname, '../..');
const spells = { a: ['fireball', 'shield', 'guardian'], b: ['frost', 'silence', 'blast'] };
const appearances = { a: { kind: 'preset', preset: 1, guardian: 'wolf' },
  b: { kind: 'preset', preset: 2, guardian: 'owl' } };

function makeReplay(ticks, version) {
  const deck = version === 3 ? spells : {
    a: ['fireball', 'disarm', 'shield', 'impede', 'guardian', 'shatter'],
    b: ['frost', 'cleave', 'petrify', 'silence', 'blast', 'hellfire'],
  };
  function strategy(seat) {
    return { onTurn(me, _opponent, game) {
      if (me.casting || game.clash) return {};
      const index = game.tick >= ticks * 0.6 ? 2 : game.tick >= ticks * 0.3 ? 1 : 0;
      const spell = deck[seat][version === 3 ? index : index * 2];
      if (game.tick % 9 !== 0 || me.spells.find(item => item.id === spell)?.cooldown) return {};
      return { cast: { spell, aim: seat === 'a' ? [5, 0] : [13, 0] } };
    } };
  }
  const replay = Engine.playMatch({ a: strategy('a'), b: strategy('b') }, 20261202, {
    version, maxTicks: ticks, leftSeat: 'a', spells: deck, log: true, timing: false,
  });
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
  return { ...replay, appearances };
}

function serveFixtures(ticks, version, guest) {
  assert.equal(process.env.DB_PATH, ':memory:');
  const replay = makeReplay(ticks, version);
  const match = { ok: true, replayAvailable: true, replay, challengerName: '本机巫师甲', challengedName: '本机巫师乙' };
  const me = { id: 1, name: '本机巫师甲', rp: 100, wins: 1, losses: 0, draws: 0, currentVersion: 1, status: 'published' };
  const stats = { id: 2, wizardId: 2, name: '本机巫师乙', rp: 102, wins: 1, losses: 0, draws: 0, rank: '青铜' };
  const battles = [{ matchUrlId: 'local-ready', opponentName: stats.name, result: 'win', reason: 'time' }];
  const book = Book.book(3);
  const fixtures = new Map([
    ['GET /api/me', { ok: true, account: { id: 1, nickname: '本机验收' }, players: { wizard: me } }],
    ['GET /api/games/wizard/me', { ok: true, wizard: me }],
    ['GET /api/games/wizard/players/1/spells', { ok: true, guardian: appearances.a.guardian,
      spells: spells.a.map(id => ({ id, ...book[id] })) }],
    ['GET /api/games/wizard/players/2/spells', { ok: true, guardian: appearances.b.guardian,
      spells: spells.b.map(id => ({ id, ...book[id] })) }],
    ['GET /api/games/wizard/players/1/appearance', { ok: true, ...appearances.a }],
    ['GET /api/games/wizard/players/2/appearance', { ok: true, ...appearances.b }],
    ['GET /api/games/wizard/players/2/public', { ok: true, wizard: stats }],
    ['GET /api/games/wizard/players/2/matches/public', { ok: true, battles }],
    ['GET /api/games/wizard/leaderboard', { ok: true, leaderboard: [stats] }],
    ['GET /api/games/wizard/me/versions', { ok: true, versions: [] }],
    ['GET /api/games/wizard/me/matches', { ok: true, battles }],
    ['GET /api/games/wizard/match/local-ready', match],
    ['POST /api/games/wizard/play', { ok: true, result: 'draw', training: { name: stats.name }, replay }],
  ]);
  if (guest) fixtures.delete('GET /api/me');
  const create = http.createServer;
  http.createServer = function createServer(listener) {
    http.createServer = create;
    const server = create.call(http, (req, res) => {
      const fixture = fixtures.get(req.method + ' ' + req.url.split('?')[0]);
      if (!fixture) return listener(req, res);
      req.resume();
      const body = Buffer.from(JSON.stringify(fixture));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(body);
    });
    const listen = server.listen;
    server.listen = function localOnly(_port, ready) {
      return listen.call(server, 0, stage, () => {
        ready();
        process.send({ port: server.address().port, endHash: replay.endHash, ticks: replay.ticks });
      });
    };
    return server;
  };
  require('../../server');
}

async function startFixtures(ticks, version, guest) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(SMTP_|SESSION_SECRET$|EMAIL_VERIFICATION)/.test(key)) delete env[key];
  Object.assign(env, { PORT: '0', DB_PATH: ':memory:', NODE_ENV: 'test', SESSION_SECRET: 'wizard-ready-qa-local-only' });
  const args = ['--serve', String(ticks), String(version), ...(guest ? ['--guest'] : [])];
  const child = fork(__filename, args, { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  };
  try {
    const { port, ...fixture } = await new Promise((resolve, reject) => {
      const limit = setTimeout(() => reject(Error('本机验收服务启动超时')), 15_000);
      function done(callback, value) { clearTimeout(limit); callback(value); }
      child.once('message', value => done(resolve, value));
      child.once('exit', code => done(reject, Error('本机验收服务退出：' + code)));
      child.once('error', error => done(reject, error));
    });
    return { origin: 'http://' + stage + ':' + port, fixture, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function installProbe({ speed, seed, liveEnd, baseline }) {
  const probe = window.__battleProbe = {
    progress: [], frameCount: 0, frameGaps: [], pauses: [], heapTimeline: [], events: [], waits: [], errors: [], networkAfterReady: [],
    beforeNetwork: new Set(), firstMoved: null, firstInput: null, drawAt: null, profile: [],
  };
  probe.beforeHeap = performance.memory?.usedJSHeapSize || 0;
  const sampleHeap = () => {
    if (probe.clicked && !probe.end) probe.heapTimeline.push([performance.now(), performance.memory.usedJSHeapSize]);
  };
  const heapTimer = setInterval(sampleHeap, 250);
  const click = event => {
    if (event.target.closest('#wzStartBtn,#wzWatchBtn,[data-wz-replay],[data-wz-public-replay]')) probe.clicked = performance.now();
  };
  const keydown = event => {
    if (probe.ready && event.key === 'ArrowRight') probe.firstInput ??= performance.now();
  };
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', keydown, true);
  const fetch = window.fetch;
  window.fetch = function(input, options) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.pathname.includes('/games/wizard/resources/') || url.pathname.includes('/games/wizard/sprites/hall-handpainted-')) {
      if (probe.ready) probe.networkAfterReady.push(url.pathname + url.search);
      else if (probe.clicked) probe.beforeNetwork.add(url.pathname + url.search);
    }
    return fetch.call(this, input, options);
  };
  const wrap = (hooks, mode) => ({
    ...hooks,
    battlePreparation: !baseline && hooks.battlePreparation,
    onPrepareProgress(progress) {
      if (probe.progress.length === 0 || probe.progress.at(-1).phase !== progress.phase) {
        probe.progress.push({ at: performance.now(), ...progress });
      }
      hooks.onPrepareProgress?.(progress);
    },
    onReady(player) {
      probe.ready = performance.now();
      probe.opening = player._debug();
      hooks.onReady?.(player);
      const prefix = mode === 'live' ? 'wzPlay' : 'wzRp';
      probe.readyCopy = document.getElementById(prefix + 'PrepareText')?.textContent;
      probe.progressAtReady = document.getElementById(prefix + 'PrepareProgress')?.value;
    },
    onFrame(frame) {
      const { sceneMs, mediaMs } = frame.position;
      const time = performance.now();
      probe.drawAt ??= time;
      if (probe.ready) {
        const pos = frame.actors.a.pos.join(',');
        probe.firstPos ??= pos;
        if (pos !== probe.firstPos && probe.firstInput) probe.firstMoved ??= time;
        if (probe.lastFrame) probe.frameGaps.push(time - probe.lastFrame.time);
        probe.lastFrame = { time, sceneMs, mediaMs, status: frame.status, pauseReason: frame.pauseReason };
        probe.frameCount++;
        if (frame.status === 'paused' && frame.pauseReason && probe.pauses.length < 15) probe.pauses.push(probe.lastFrame);
        probe.lastPainted = frame;
        if (mode === 'live' && frame.tick >= liveEnd) probe.ruleEnd ??= time;
        if (mode === 'live' && liveEnd < 900 && frame.tick >= liveEnd) probe.end ??= time;
      }
      hooks.onFrame?.(frame);
    },
    onFrameMetrics(metrics) {
      if (probe.ready) {
        probe.profile.push(metrics.cpuMs);
        if (metrics.cold && (metrics.advancing !== false || baseline)) {
          const frame = probe.lastPainted;
          probe.waits.push({ ...metrics,
            actors: Object.values(frame?.actors ?? {}).map(actor => actor.action?.clip),
            actions: [...(frame?.fx ?? []), ...(frame?.view.game.projectiles ?? []),
              ...(frame?.view.game.zones ?? []), ...(frame?.view.game.guardians ?? [])]
              .map(item => [item.spell ?? item.guardianId, item.stage ?? item.state]).filter(item => item[0]),
          });
        }
      }
      hooks.onFrameMetrics?.(metrics);
    },
    onTick(args) {
      for (const event of args.events || []) probe.events.push([event.type, event.spell, event.stepTick]);
      hooks.onTick?.(args);
    },
    onEnd(args) {
      probe.integrity = args.integrityOk;
      probe.end ??= performance.now();
      hooks.onEnd?.(args);
    },
    onError(error) {
      probe.errors.push(String(error));
      hooks.onError?.(error);
    },
  });
  const render = window.WizardRender;
  window.WizardRender = { ...render,
    createLive(canvas, options, hooks) {
      const deck = ['frost', 'shield', 'guardian'];
      const bot = { ...options.bot, spells: deck, make: () => ({
        onTurn(me, _opponent, game) {
          if (!me.casting && game.tick % 90 === 0) {
            return { cast: { spell: deck[(game.tick / 90) % deck.length], aim: [16, 0] } };
          }
          return {};
        },
      }) };
      probe.player = render.createLive(canvas, { ...options, seed, bot }, wrap(hooks, 'live'));
      return probe.player;
    },
    createReplay(canvas, payload, hooks) {
      const measured = wrap(hooks, 'replay');
      probe.player = render.createReplay(canvas, payload, { ...measured,
        initialPlayback: { ...measured.initialPlayback, speed } });
      return probe.player;
    },
  };
  window.__removeBattleProbe = () => {
    clearInterval(heapTimer);
    document.removeEventListener('click', click, true);
    document.removeEventListener('keydown', keydown, true);
    window.fetch = fetch;
    window.WizardRender = render;
    delete window.__battleProbe;
    delete window.__removeBattleProbe;
  };
}

function percentile(values) {
  return values.length ? values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null;
}

function memoryBudget(result) {
  const mib = 1024 * 1024;
  const { heapTimeline, beforeHeap, ready, end } = result;
  const lows = Array.from({ length: Math.floor((end - ready) / 10_000) }, () => Infinity);
  for (const [time, bytes] of heapTimeline) {
    const index = Math.floor((time - ready) / 10_000);
    if (index >= 0 && index < lows.length) lows[index] = Math.min(lows[index], bytes);
  }
  const heapPeakDeltaBytes = Math.max(0, ...heapTimeline.map(([, bytes]) => bytes - beforeHeap));
  return {
    lows, heapPeakDeltaBytes, growthBytes: lows.length >= 2 ? lows.at(-1) - lows[0] : null,
    modeledTotalBytes: 2 * (24 * mib + 3840 * 2160 * 4 + 2 * mib) + 2 * mib + heapPeakDeltaBytes,
  };
}

async function run(browser, service, options) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (options.slow) {
      const session = await context.newCDPSession(page);
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 45, downloadThroughput: 2_500_000, uploadThroughput: 750_000,
      });
    }
    await page.goto(service.origin + '/g/wizard#play');
    await page.waitForFunction(() => window.WizardRender && document.querySelector('#wzOppSel option'));
    const records = [];
    for (let round = 0; round < options.repeat; round++) {
      records.push(await runRound(page, context, options, errors));
    }
    return records;
  } finally { await context.close(); }
}

async function runRound(page, context, options, errors) {
  await page.evaluate(installProbe, { speed: options.speed, seed: 20261202, liveEnd: options.ticks, baseline: options.baseline });
  if (options.mode === 'live') await page.locator('#wzStartBtn').click();
  else if (options.mode === 'watch') await page.locator('#wzWatchBtn').click();
  else {
    await page.locator('[data-navkey="wzleaderboard"]').click();
    await page.locator('[data-lb-detail="2"]').click();
    await page.locator('[data-wz-public-replay="local-ready"]').click();
  }
  try {
    await page.waitForFunction(() => __battleProbe.ready || __battleProbe.errors.length, null, { timeout: 90_000 });
  } catch (error) {
    error.message += '\n' + JSON.stringify(await page.evaluate(() => ({
      progress: __battleProbe.progress, error: __battleProbe.errors, created: !!__battleProbe.player,
      play: document.querySelector('#wzPlayStatus')?.textContent,
      replay: document.querySelector('#wzRpResult')?.textContent,
      active: [...document.querySelectorAll('.wz-panel.active')].map(panel => panel.id),
    }))) + '\n' + errors.join('\n');
    throw error;
  }
  const began = await page.evaluate(() => !!__battleProbe.ready);
  if (began && !options.online) await context.setOffline(true);
  if (began && options.interact) {
    await page.locator('#wzRpPlay').click();
    const end = await page.evaluate(() => __battleProbe.player.endTick());
    const target = Math.floor(end / 2);
    await page.locator('#wzRpProgress').evaluate((control, tick) => {
      for (const value of [tick + 12, tick]) {
        control.value = String(value);
        control.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, target);
    await page.waitForFunction(tick => __battleProbe.player.state().tick === tick, target);
    await page.locator('#wzRpStep').click();
    await page.waitForFunction(tick => __battleProbe.player.state().tick === tick + 1, target);
    await page.locator('[data-wz-speed="2"]').click();
    await page.locator('#wzRpPlay').click();
  }
  if (began && options.mode === 'live') {
    await page.keyboard.down('ArrowRight');
    try {
      await page.waitForFunction(() => __battleProbe.firstMoved || __battleProbe.errors.length, null, { timeout: 3_000 });
    } finally { await page.keyboard.up('ArrowRight'); }
    for (const [tick, key] of [[2, '1'], [15, '2'], [Math.floor(options.ticks * 0.6), '3']]) {
      await page.waitForFunction(value => __battleProbe.player.state().simulationTick >= value
        || __battleProbe.errors.length || __battleProbe.end, tick, { timeout: 130_000 });
      await page.keyboard.press(key);
    }
  }
  await page.waitForFunction(() => __battleProbe.end || __battleProbe.errors.length, null, { timeout: 130_000 });
  const result = await page.evaluate(() => {
    const { ready, clicked, drawAt, firstInput, firstMoved, end, ruleEnd, waits, errors, readyCopy, progressAtReady, beforeHeap,
      frameCount, lastFrame, pauses, frameGaps, heapTimeline, profile, player, beforeNetwork, networkAfterReady, progress, events,
      integrity, opening } = __battleProbe;
    return {
      ready, end, beforeHeap, clickToFirst: drawAt - clicked, clickToReady: ready - clicked, wallMs: end - ready,
      ruleWallMs: ruleEnd && ruleEnd - ready,
      inputToMove: firstMoved && firstInput ? firstMoved - firstInput : null, integrity, readyCopy, progressAtReady,
      errors, readiness: progress, finalFrame: lastFrame, frameCount,
      finalState: player?.state(), opening, resources: player?._debug().residency,
      pauses, frameGaps, heapTimeline,
      profile, waits, events, beforeNetwork: beforeNetwork.size, networkAfterReady,
    };
  });
  result.frameGapP95 = percentile(result.frameGaps);
  result.frameCpuP95 = percentile(result.profile);
  result.memory = memoryBudget(result);
  result.pageErrors = errors.splice(0);
  await context.setOffline(false);
  await page.locator('[data-navkey="wzguide"]').click();
  if (!options.baseline && began) {
    await page.waitForFunction(async () => !((await caches.keys()).some(key => key.startsWith('wizard-battle-')))
      && __battleProbe.player._debug().residency.pool.imageBytes === 0);
    result.cleanup = await page.evaluate(() => {
      const { canvas, residency } = __battleProbe.player._debug();
      return { canvasBytes: canvas.bytes, disk: residency.battle?.storedBytes, imageBytes: residency.pool.imageBytes,
        inputBytes: residency.transport.inputBytes, active: residency.transport.activeLoads };
    });
  }
  await page.evaluate(() => __removeBattleProbe());
  if (options.repeat > 1) {
    const idle = [];
    for (let second = 0; second < 15; second++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (second >= 9) idle.push(await page.evaluate(() => performance.memory.usedJSHeapSize));
    }
    result.exitFloorBytes = Math.min(...idle);
  }
  await page.locator('[data-navkey="wzplay"]').click();
  return result;
}

async function main() {
  const options = { mode: process.argv[2] || 'live', ticks: +(process.argv[3] || 100),
    version: +(process.argv[4] || 3), speed: process.argv[5] === 'smart' || !process.argv[5] ? 'smart' : +process.argv[5],
    online: process.argv.includes('--online'), slow: process.argv.includes('--slow'),
    baseline: process.argv.includes('--baseline'), interact: process.argv.includes('--interact'),
    guest: process.argv.includes('--guest'),
    repeat: Number(process.argv.find(arg => arg.startsWith('--repeat='))?.slice('--repeat='.length) || 1) };
  const raw = process.argv.find(arg => arg.startsWith('--output='))?.slice('--output='.length);
  assert.ok(['live', 'replay', 'watch'].includes(options.mode));
  assert.ok(Number.isInteger(options.ticks) && options.ticks >= 30 && options.ticks <= 900);
  assert.ok([1, 2, 3].includes(options.version));
  assert.ok(Number.isInteger(options.repeat) && options.repeat >= 1 && options.repeat <= 3);
  assert.ok(!options.interact || options.mode !== 'live');
  assert.ok(!options.guest || options.mode === 'live');
  const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
    'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
  const service = await startFixtures(options.ticks, options.version, options.guest);
  try {
    const browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      args: ['--no-proxy-server', '--enable-precise-memory-info'],
    });
    try {
      const results = await run(browser, service, options);
      if (raw) fs.writeFileSync(raw, JSON.stringify({ options, fixture: service.fixture, rounds: results }, null, 2), { flag: 'wx' });
      for (const result of results) {
        const missedRefreshes = result.waits.reduce((count, item) => count + (item.missedRefreshes || 0), 0);
        const clockWaitMs = result.waits.reduce((time, item) => time + (item.clockWaitMs || 0), 0);
        const info = { ...result, frameGaps: undefined, profile: undefined, heapTimeline: undefined, opening: result.opening?.residency?.battle,
          resources: result.resources?.battle, networkAfterReady: result.networkAfterReady.length,
          events: result.events.length, waits: result.waits.length, missedRefreshes, clockWaitMs,
          maxWaitMs: Math.max(0, ...result.waits.map(item => item.waitMs)) };
        console.log(JSON.stringify(info));
        assert.deepEqual(result.pageErrors, []);
        if (options.baseline) continue;
        assert.deepEqual(result.errors, []);
        assert.equal(result.readyCopy, '这局已准备好');
        assert.equal(result.progressAtReady, 100);
        assert.deepEqual(result.networkAfterReady, []);
        assert.deepEqual(result.pauses, []);
        assert.equal(missedRefreshes, 0, '局内素材未赶上刷新，详见原档');
        assert.equal(clockWaitMs, 0, '局内曾因素材延迟停表，详见原档');
        assert.ok(result.frameGapP95 <= 33.4 && result.frameCpuP95 <= 8.3);
        assert.deepEqual(result.cleanup, { canvasBytes: 0, disk: 0, imageBytes: 0, inputBytes: 0, active: 0 });
        assert.ok(result.resources.pool.peakImageBytes <= 24 * 1048576);
        assert.ok(result.resources.metadata.stageCache.peakBytes <= 2 * 1048576);
        assert.ok(result.resources.transport.peakInputBytes <= 2 * 1048576);
        assert.ok(result.resources.transport.peakActive <= 2);
        assert.ok(result.memory.heapPeakDeltaBytes <= 48 * 1048576);
        assert.ok(result.memory.modeledTotalBytes <= 192 * 1048576);
        if (options.ticks === 900) {
          const pace = options.speed === 'smart' ? 1 : options.speed;
          const expected = options.mode === 'live' ? 90_000 : result.finalFrame.mediaMs / pace;
          const elapsed = options.mode === 'live' ? result.ruleWallMs : result.wallMs;
          assert.ok(expected / elapsed >= 0.95);
          assert.ok(result.memory.lows.length >= 9 && result.memory.lows.every(Number.isFinite));
          assert.ok(result.memory.growthBytes <= (options.mode === 'live' ? 5 : 2) * 1048576,
            '脚本内存低点增长未达到门槛');
        }
        if (options.mode === 'live') {
          assert.ok(result.inputToMove !== null);
          assert.ok(result.finalState.simulationTick >= options.ticks);
        } else {
          assert.equal(result.integrity, true);
          assert.equal(result.finalState.tick, service.fixture.ticks);
        }
      }
    } finally { await browser.close(); }
  } finally { await service.stop(); }
}

if (process.argv[2] === '--serve') serveFixtures(+process.argv[3], +process.argv[4], process.argv.includes('--guest'));
else if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
