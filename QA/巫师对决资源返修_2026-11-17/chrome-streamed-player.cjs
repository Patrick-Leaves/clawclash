'use strict';

// Isolated browser diagnostic for the current streamed player candidate.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root = path.resolve(__dirname, '../..');
const { startApp } = require('../../test/helpers/app');
const { makeDenseScenario, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const index = require('../../games/wizard/public/resource-index');

const modules = ['resource-codec', 'frame-residency', 'bounded-transport', 'resource-index', 'streamed-assets'];
const sourceNames = ['visual', ...modules, 'assets', 'presentation', 'director', 'render', 'app'];
const replaced = ['motion', 'effects', 'handpainted'];
const script = name => `<script src="/games/wizard/${name}.js"></script>`;
const replay = makeVisualReplay(makeDenseScenario({ maxTicks: 900, leftSeat: 'b', seed: 5 }).replay, { presetA: 1, presetB: 2 });
assert.equal(replay.ticks, 900);
assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
for (const ids of Object.values(replay.spells)) {
  assert.equal(new Set(ids).size, 6);
  for (const level of [1, 2, 3]) assert.equal(ids.filter(id => Book.book(2)[id].level === level).length, 2);
}

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sourceDigests = () => Object.fromEntries(sourceNames.map(name => [name, digest(path.join(root, `games/wizard/public/${name}.js`))]));
const report = {
  diagnosticOnly: true, resourcesAccepted: false, artAccepted: false,
  started: new Date().toISOString(), resourceVersion: index.version,
  sourceDigests: sourceDigests(), replay: { ticks: replay.ticks, leftSeat: replay.leftSeat, endHash: replay.endHash, spells: replay.spells },
  cases: [], errors: [], cleanup: {},
};

const rawReopens = process.argv.find(arg => arg.startsWith('--reopens='));
const reopens = rawReopens == null ? 1 : Number(rawReopens.slice('--reopens='.length));
assert.ok(Number.isInteger(reopens) && reopens >= 1 && reopens <= 20);
const output = fs.mkdtempSync(path.join(root, '.superpowers/sdd/2026-11-17-wizard-handpainted-resource-repair-plan/chrome-player-'));
const summary = { id: 1, name: '本机巫师甲', currentVersion: 1, status: 'published', rp: 100, wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };

async function install(context, service) {
  await context.route(`${service.base}/g/wizard`, async route => {
    const response = await route.fetch();
    let html = await response.text();
    if (html.includes(script('resource-index'))) {
      assert.ok(replaced.every(name => !html.includes(script(name))), 'source page expanded a legacy library');
    } else {
      for (const name of replaced) {
        assert.ok(html.includes(script(name)), `missing expected script ${name}`);
        html = html.replace(script(name), '');
      }
      assert.ok(html.includes(script('assets')));
      html = html.replace(script('assets'), [...modules, 'assets'].map(script).join('\n'));
      report.localCandidateScriptOverride = true;
    }
    await route.fulfill({ response, body: html });
  });
  await context.route(`${service.base}/api/**`, async route => {
    const routePath = new URL(route.request().url()).pathname;
    let body;
    if (routePath === '/api/me') body = { ok: true, account: { id: 1, nickname: '本机验收' }, players: { wizard: summary } };
    else if (routePath === '/api/games/wizard/me') body = { ok: true, wizard: summary };
    else if (routePath.endsWith('/players/1/spells')) body = { ok: true, guardian: 'deer', spells: replay.spells.a.map(id => ({ id, ...Engine.publicBook(Book.book(2))[id] })) };
    else if (routePath.endsWith('/players/1/appearance')) body = { ok: true, kind: 'preset', preset: 1, guardian: 'deer' };
    else if (routePath.endsWith('/me/versions')) body = { ok: true, versions: [] };
    else if (routePath.endsWith('/me/matches')) body = { ok: true, battles: [{ matchUrlId: 'local900', opponentName: '本机巫师乙', result: 'win', reason: 'time' }] };
    else if (routePath === '/api/games/wizard/match/local900') body = { ok: true, replayAvailable: true, replay, challengerName: summary.name, challengedName: '本机巫师乙' };
    else return route.continue();
    await route.fulfill({ json: body });
  });
}

async function instrument(page) {
  await page.evaluate(() => {
    const monitor = window.__resourceQa = { player: null, frame: null, resources: null, created: 0, frames: 0, errors: [] };
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, options, hooks) {
      monitor.live = render.createLive(canvas, options, {
        ...hooks,
        onFrame(frame) {
          monitor.liveFrame = { sceneMs: frame.position.sceneMs, pos: frame.view.me.pos };
          hooks.onFrame?.(frame);
        },
        onError(error) {
          monitor.errors.push(error.message);
          hooks.onError?.(error);
        },
      });
      monitor.pool = hooks.assetOptions?.pool;
      return monitor.live;
    }, createReplay(canvas, payload, hooks) {
      monitor.created++;
      monitor.frame = null;
      monitor.resources = null;
      monitor.pool = hooks.assetOptions?.pool;
      monitor.frames = 0;
      monitor.firstFrameMs = null;
      const start = performance.now();
      monitor.player = render.createReplay(canvas, payload, {
        ...hooks,
        onFrame(frame) {
          monitor.firstFrameMs ??= performance.now() - start;
          monitor.frames++;
          monitor.frame = frame.position;
          hooks.onFrame?.(frame);
        },
        onResourceState(state) {
          monitor.resources = { pending: state.pending, ready: state.ready, requested: state.requested, committed: state.committed };
          hooks.onResourceState?.(state);
        },
        onFrameMetrics(metrics) {
          if (monitor.sample) {
            const stamp = performance.now();
            const sample = monitor.sample;
            if (sample.last != null) sample.gaps.push(stamp - sample.last);
            sample.last = stamp;
            sample.cpu.push(metrics.cpuMs);
            if (metrics.cold) sample.waits.push(metrics.waitMs);
          }
          hooks.onFrameMetrics?.(metrics);
        },
        onError(error) {
          monitor.errors.push(error.message);
          hooks.onError?.(error);
        },
      });
      return monitor.player;
    } };
  });
}

async function measurePlayback(page) {
  const startMediaMs = await page.evaluate(() => {
    const q = window.__resourceQa;
    q.sample = { cpu: [], gaps: [], waits: [], last: null };
    q.player.setSpeed(1);
    q.player.play();
    return q.frame.mediaMs;
  });
  await delay(3000);
  const measured = await page.evaluate(() => {
    const q = window.__resourceQa;
    const sample = q.sample;
    q.sample = null;
    q.player.pause();
    return { ...sample, endMediaMs: q.frame.mediaMs };
  });
  function p95(samples) {
    const sorted = samples.slice().sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
  }
  return { startMediaMs, endMediaMs: measured.endMediaMs, frames: measured.cpu.length,
    cpuP95Ms: p95(measured.cpu), paintGapP95Ms: p95(measured.gaps), coldWaits: measured.waits.length,
    coldWaitP95Ms: p95(measured.waits) };
}

async function state(page) {
  return page.evaluate(() => {
    const q = window.__resourceQa;
    const canvas = document.querySelector('#wzReplayCanvas');
    return {
      frames: q.frames, firstFrameMs: q.firstFrameMs, position: q.frame, resources: q.resources,
      debug: q.player?._debug?.(), status: q.player?.status(), errors: q.errors.slice(),
      sharedPool: q.pool?.snapshot(),
      canvas: { width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight },
      names: ['#wzRpMeName', '#wzRpOppName'].map(id => document.querySelector(id).textContent),
    };
  });
}

async function verifyLive(page) {
  await page.locator('#wzOppSel option').first().waitFor({ state: 'attached' });
  await page.locator('#wzOppSel').selectOption({ index: 0 });
  await page.locator('#wzStartBtn').click();
  await page.waitForFunction(() => !!window.__resourceQa.liveFrame || window.__resourceQa.errors.length > 0);
  const start = await page.evaluate(() => window.__resourceQa.liveFrame);
  assert.ok(start, 'live never committed its first full frame');
  await page.keyboard.down('ArrowUp');
  try {
    await page.waitForFunction(initial => {
      const frame = window.__resourceQa.liveFrame;
      return frame.sceneMs > initial.sceneMs && frame.pos[1] !== initial.pos[1];
    }, start);
  } finally { await page.keyboard.up('ArrowUp'); }
  const moved = await page.evaluate(() => window.__resourceQa.liveFrame);
  await page.locator('[data-navkey="wzguide"]').click();
  await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
  const released = await page.evaluate(() => {
    const canvas = document.querySelector('#wzPlayCanvas');
    const q = window.__resourceQa;
    return { status: q.live.status(), canvas: [canvas.width, canvas.height], poolBytes: q.pool.snapshot().imageBytes, errors: q.errors };
  });
  assert.equal(released.status, 'destroyed');
  assert.deepEqual(released.canvas, [0, 0]);
  assert.deepEqual(released.errors, []);
  return { start, moved, released };
}

async function measure(cdp, action) {
  const initial = await cdp.send('Runtime.getHeapUsage');
  const peak = { ...initial };
  let samples = 0;
  let sampling = true;
  function take(usage) {
    samples++;
    for (const [key, value] of Object.entries(usage)) peak[key] = Math.max(peak[key] ?? 0, value);
  }
  const sampler = (async () => {
    while (sampling) {
      take(await cdp.send('Runtime.getHeapUsage'));
      await delay(8);
    }
  })();
  try { await action(); }
  finally { sampling = false; await sampler; }
  const last = await cdp.send('Runtime.getHeapUsage');
  take(last);
  return { initial, peak, last, samples, jsPeakDelta: peak.usedSize - initial.usedSize };
}

async function openReplay(page) {
  await page.locator('[data-navkey="wzmybot"]').click();
  await page.locator('#wzGoDetail').click();
  await page.locator('[data-wz-detail-tab="matches"]').click();
  await page.locator('#wzRpArtStyle').evaluate(select => { select.value = 'handpainted'; });
  await page.locator('[data-wz-replay="local900"]').click();
  await page.waitForFunction(() => {
    const q = window.__resourceQa;
    return q.errors.length || (q.frames > 0 && q.resources?.ready);
  }, null, { timeout: 12_000 });
  assert.deepEqual((await state(page)).errors, []);
}

async function runCase(browser, service, viewport, deviceScaleFactor, id) {
  const row = { id, viewport, deviceScaleFactor, errors: [], consoleErrors: [], requestFailures: [], responses: {}, reopens: [] };
  report.cases.push(row);
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  try {
    await install(context, service);
    const page = await context.newPage();
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    page.on('response', response => {
      if (response.url().includes('/games/wizard/resources/')) {
        const key = String(response.status());
        row.responses[key] = (row.responses[key] || 0) + 1;
      }
    });
    await page.goto(`${service.base}/g/wizard`, { waitUntil: 'networkidle' });
    assert.ok(await page.evaluate(() => !window.WizardMotion && !window.WizardSpellEffects && !window.WizardHandPainted));
    await instrument(page);
    const cdp = await context.newCDPSession(page);
    row.openingHeap = await measure(cdp, () => openReplay(page));
    row.first = await state(page);
    assert.deepEqual(row.first.names, ['本机巫师乙', '本机巫师甲']);
    await page.evaluate(() => window.__resourceQa.player.pause());
    await page.waitForFunction(() => window.__resourceQa.resources?.pending === false);

    await page.evaluate(() => {
      const player = window.__resourceQa.player;
      player.seekTime(1200);
      player.seekTime(11_000);
      player.seekTime(5500);
    });
    await page.waitForFunction(() => window.__resourceQa.frame?.sceneMs === 5500 && !window.__resourceQa.resources?.pending);
    row.seek = await state(page);
    assert.equal(row.seek.position.sceneMs, 5500);
    await page.screenshot({ path: path.join(output, `${id}-replay.png`) });

    await page.locator('#wzRpArtStyle').selectOption('pixel');
    await page.waitForFunction(() => window.__resourceQa.created === 2 && window.__resourceQa.frames > 0 && window.__resourceQa.resources?.ready);
    row.switch = await state(page);
    assert.equal(row.switch.position.sceneMs, 5500);
    assert.deepEqual(row.switch.errors, []);
    row.playback = await measurePlayback(page);
    assert.ok(row.playback.endMediaMs > row.playback.startMediaMs);

    for (let count = 1; count <= reopens; count++) {
      await page.locator('[data-navkey="wzplay"]').click();
      if ([1, 10, 20].includes(count)) {
        await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
        const released = await state(page);
        assert.equal(released.sharedPool.imageBytes, 0);
        assert.deepEqual([released.canvas.width, released.canvas.height], [0, 0]);
        row.reopens.push({ count, released, heap: await cdp.send('Runtime.getHeapUsage') });
      }
      if (count < reopens) await openReplay(page);
    }
    row.live = await verifyLive(page);
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.consoleErrors, []);
  } finally { await context.close(); }
}

async function main() {
  const cleanup = [];
  let service, browser;
  try {
    service = await startApp({ after: run => cleanup.push(run) });
    assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
    assert.match(path.basename(service.dir), /^claw-retirement-/);
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    report.chrome = browser.version();
    await runCase(browser, service, { width: 1280, height: 1000 }, 1, 'desktop');
    await runCase(browser, service, { width: 390, height: 884 }, 2, 'narrow');
    assert.deepEqual(sourceDigests(), report.sourceDigests, 'candidate scripts changed during run');
    report.completed = true;
  } catch (error) {
    report.errors.push(error.stack || error.message);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close();
      report.cleanup.browserClosed = true;
    }
    for (const run of cleanup.reverse()) await run();
    report.cleanup.temporaryDatabaseDirectoryRemoved = service ? !fs.existsSync(service.dir) : null;
    report.finished = new Date().toISOString();
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, completed: !!report.completed, errors: report.errors, cases: report.cases.map(row => ({ id: row.id, firstFrameMs: row.first?.firstFrameMs, jsPeakDelta: row.openingHeap?.jsPeakDelta, responses: row.responses })) }));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
