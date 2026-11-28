'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const completion = process.argv.includes('--completion-full-art');
const completionDir = '../../巫师对决全量手绘_2026-11-26/';
const { startApp, openBrowserImageCache, install, openPage, setDenseOpponent, snapshotLive, verifyRelease, report, selectArtStyle, liveActions, liveSpells, liveOpponentSpells } =
  require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
const { attachLiveFixture } = require('./fixture.cjs');

const styles = ['pixel', 'handpainted'];
const only = process.argv.find(arg => arg.startsWith('--art='))?.slice(6);
const secondSpells = process.argv.includes('--second-spell-samples');
const MiB = 1024 ** 2;
const intervalMs = 100;
const browserContext = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const minimumIdleMs = 10_300;
const cooldownMs = 20_300;
// An absolute system clock shared by the browser and Node sampler. The two
// processes' performance.timeOrigin values need not agree on the same epoch.
const clock = Date.now;

async function attachObserver(page, cdp, firstFrameSamples) {
  await page.exposeBinding('__liveHeapFirstFrame', async (_, index) => {
    const before = clock();
    const heap = await cdp.send('Runtime.getHeapUsage');
    firstFrameSamples[index] = [clock(), heap.usedSize, clock() - before];
  });
  await page.evaluate(() => {
    const q = window.__resourceQa = {
      live: null, pool: null, index: -1, start: null, first: null, end: null, leave: null, paused: null, error: null,
    };
    const now = Date.now;
    document.getElementById('wzStartBtn').addEventListener('click', () => {
      q.index++;
      q.start = now();
      q.first = q.end = q.leave = q.paused = q.error = null;
    }, true);
    document.querySelector('[data-navkey="wzguide"]').addEventListener('click', () => { q.leave = now(); }, true);
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, options, hooks) {
      q.pool = hooks.assetOptions.pool;
      q.live = render.createLive(canvas, options, {
        ...hooks,
        onFrame(frame) {
          if (q.first === null) {
            q.first = now();
            window.__liveHeapFirstFrame(q.index).catch(error => { q.error = error.message; });
          }
          if (frame.status === 'paused') q.paused = frame.pauseReason;
          hooks.onFrame?.(frame);
        },
        onEnd(end) {
          q.end = now();
          hooks.onEnd?.(end);
        },
        onError(error) {
          q.error = error.message;
          hooks.onError?.(error);
        },
      });
      return q.live;
    } };
  });
}

async function waitFor(page, read, predicate, limitMs) {
  const deadline = clock() + limitMs;
  while (clock() < deadline) {
    const value = await page.evaluate(read);
    if (predicate(value)) return value;
    await delay(250);
  }
  throw Error('浏览器状态在预定时限内未达到');
}

async function prepareGame(page, style) {
  await page.locator('[data-navkey="wzplay"]').click();
  await page.locator('#wzOppSel option[value="qa-dense"]').waitFor({ state: 'attached' });
  await page.locator('#wzOppSel').selectOption('qa-dense');
  await selectArtStyle(page, 'live', style);
  await page.evaluate(() => document.activeElement?.blur());
}

async function playGame(page, row, cache) {
  const game = {};
  row.games.push(game);
  const gameLabel = 'game-' + row.games.length;
  cache?.checkpoint(gameLabel + '-before');
  game.driverStart = clock();
  await page.locator('#wzStartBtn').click();
  await page.evaluate(() => document.activeElement?.blur());
  await waitFor(page, () => Boolean(window.__resourceQa.first || window.__resourceQa.error), Boolean, 60_000);
  game.groups = await page.evaluate(() => window.__resourceQa.live._debug().residency.metadata.groups);
  assert.equal(game.groups.some(key => key.startsWith('pixel-wizard-')), !secondSpells && !completion);
  assert.equal(game.groups.some(key => key.startsWith('handpainted-wizard-')), row.style === 'handpainted');
  await waitFor(page, () => {
    const q = window.__resourceQa;
    return Boolean(q.end || q.paused || q.error);
  }, Boolean, 210_000);
  Object.assign(game, await page.evaluate(() => {
    const { start, first, end, paused, error } = window.__resourceQa;
    return { start, first, end, paused, error };
  }));

  assert.equal(game.error, null);
  assert.equal(game.paused, null);
  assert.ok(game.start >= game.driverStart && game.first > game.start && game.end > game.first);
  game.result = await page.evaluate(() => ({
    ...window.__resourceQa.live.state(),
    text: document.querySelector('#wzPlayStatus').textContent,
    fixture: window.__liveFixture,
  }));
  assert.equal(game.result.simulationTick, 900);
  assert.equal(game.result.over?.reason, 'time');
  assert.match(game.result.text, /时间到/);
  assert.equal(game.result.fixture.seedCalls, 1);
  assert.deepEqual(game.result.fixture.inputs.map(({ scheduled, tick, key }) => [scheduled, tick, Number(key)]),
    liveActions.map(([tick, key]) => [tick, tick, key]));
  assert.deepEqual(game.result.fixture.jobs, []);
  assert.deepEqual(game.result.fixture.errors, []);
  game.beforeLeave = await snapshotLive(page);
  const { sharedPool, debug } = game.beforeLeave;
  cache?.checkpoint(gameLabel + '-end');
  const { transport, metadata, faults } = debug.residency;
  assert.equal(sharedPool.maxBytes, 24 * MiB);
  assert.equal(metadata.stageCache.limitBytes, 2 * MiB);
  assert.ok(sharedPool.peakImageBytes <= sharedPool.maxBytes);
  assert.ok(metadata.stageCache.peakBytes <= metadata.stageCache.limitBytes);
  assert.ok(transport.peakInputBytes <= transport.maxInputBytes);
  assert.deepEqual(faults, []);

  await page.locator('[data-navkey="wzguide"]').click();
  await waitFor(page, () => {
    const q = window.__resourceQa;
    const pool = q.pool.snapshot();
    return q.live.status() === 'destroyed' && pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
  }, Boolean, 20_000);
  game.released = await snapshotLive(page);
  verifyRelease(game.released);
  cache?.checkpoint(gameLabel + '-exit');
  game.releaseMarks = await page.evaluate(() => {
    const q = window.__resourceQa;
    q.live = null;
    q.pool = null;
    const fixture = window.__liveFixture;
    fixture.seedCalls = 0;
    fixture.inputs.length = fixture.events.length = fixture.jobs.length = fixture.errors.length = 0;
    fixture.final = null;
    return { leave: q.leave, discarded: Date.now(),
      playerReferenceCleared: q.live === null, poolReferenceCleared: q.pool === null };
  });
  await delay(cooldownMs);
  game.cooldownEnd = clock();
}

async function runStyle(browser, service, style, row) {
  const context = await browser.newContext(browserContext);
  let cache;
  try {
    await install(context, service);
    const page = await context.newPage();
    cache = await openBrowserImageCache(page, service);
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({
      path: new URL(request.url()).pathname, error: request.failure()?.errorText,
    }));
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) row.navigations.push(frame.url().replace(service.base, 'local'));
    });
    await openPage(page, service, row);
    const cdp = await context.newCDPSession(page);
    await attachObserver(page, cdp, row.firstFrameSamples);
    await attachLiveFixture(page, 'off', false);
    await page.locator('[data-navkey="wzplay"]').click();
    await page.locator('#wzOppSel[data-loaded="1"]').waitFor({ state: 'attached' });
    await setDenseOpponent(page);

    let stopped = false;
    const sample = async () => {
      let due = clock();
      while (!stopped) {
        const before = clock();
        const heap = await cdp.send('Runtime.getHeapUsage');
        row.timeline.push([clock(), heap.usedSize, heap.backingStorageSize, heap.embedderHeapUsedSize, clock() - before]);
        due += intervalMs;
        if (due <= clock()) due = clock() + intervalMs;
        await delay(Math.max(0, due - clock()));
      }
    };
    const sampling = sample().catch(error => { row.errors.push(error.message); });
    try {
      for (let i = 0; i < 3; i++) {
        await prepareGame(page, style);
        await delay(minimumIdleMs);
        await playGame(page, row, cache);
        console.log(style, i + 1, '900 steps, resources cleared');
      }
      assert.deepEqual(row.errors, []);
      assert.deepEqual(row.consoleErrors, []);
      assert.deepEqual(row.requestFailures.filter(f => f.error !== 'net::ERR_ABORTED'), []);
      if (row.native.art) assert.deepEqual(row.native.art.legacyRequests, []);
      assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1);
    } finally {
      stopped = true;
      await sampling;
      await cdp.detach();
    }
  } finally {
    if (cache) row.browserImageCache = cache.report();
    await context.close();
  }
}

async function main(out = path.join(__dirname, 'raw', 'heap')) {
  assert.ok(report.native && (!only || styles.includes(only)), 'node heap-session.cjs --native --live-long [--art=pixel|handpainted]');
  fs.mkdirSync(out, { recursive: true });
  const series = {
    commit: report.native.commit, mode: 'off', browserContext, intervalMs, cleanup: {}, rows: [],
    observation: { sharedClock: 'Date.now', screenshots: false, manualGc: false, heapSnapshots: false },
    timelineColumns: ['epochMs', 'usedSize', 'backingStorageSize', 'embedderHeapUsedSize', 'sampleRequestDurationMs'],
    firstFrameColumns: ['epochMs', 'usedSize', 'sampleRequestDurationMs'],
    workload: { actions: liveActions, spells: liveSpells, opponentSpells: liveOpponentSpells, movement: false },
  };
  if (completion) {
    series.workload.appearances = require(completionDir + 'performance-live.cjs').liveAppearances;
    series.artworkVersions = report.artworkVersions;
  }
  if (report.native.browserRouting === false) series.native = report.native;
  if (report.sampleResourceVersion) series.sampleResourceVersion = report.sampleResourceVersion;
  const cleanup = [];
  let service, browser, chromePids = [];
  try {
    service = await startApp({ after: fn => cleanup.push(fn) });
    if (completion) assert.ok(service.inMemory && service.base.startsWith('http://127.0.0.1:'));
    else {
      assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
      assert.match(path.basename(service.dir), /^claw-retirement-/);
    }
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, args: ['--enable-precise-memory-info'] });
    series.chrome = browser.version();
    const browserCdp = await browser.newBrowserCDPSession();
    chromePids = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo.filter(info => info.type === 'browser').map(info => info.id);
    const { gpu } = await browserCdp.send('SystemInfo.getInfo');
    series.graphics = { renderer: gpu.auxAttributes?.glRenderer, canvas2d: gpu.featureStatus?.['2d_canvas'] };
    await browserCdp.detach();
    for (const style of only ? [only] : styles) {
      const row = { style, timeline: [], firstFrameSamples: [], games: [], errors: [], consoleErrors: [], requestFailures: [], navigations: [] };
      series.rows.push(row);
      try { await runStyle(browser, service, style, row); }
      catch (error) {
        row.failure = error.stack;
        process.exitCode = 1;
      }
    }
  } catch (error) {
    series.failure = error.stack;
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    for (const run of cleanup.reverse()) await run();
    function exited(pid) {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }
    if (service) series.cleanup = {
      serverExited: exited(service.pid), databaseRemoved: service.inMemory || !fs.existsSync(service.dir),
      chromeExited: chromePids.length > 0 && chromePids.every(exited),
    };
    const output = path.join(out, (only ?? 'both') + '-' + Date.now() + '.json.gz');
    fs.writeFileSync(output, gzipSync(JSON.stringify(series)), { flag: 'wx' });
    console.log(JSON.stringify({ output, errors: series.rows.map(row => row.failure).filter(Boolean), cleanup: series.cleanup, failure: series.failure }));
  }
}
module.exports = { main };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
