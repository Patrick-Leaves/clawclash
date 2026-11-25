'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require('../../test/helpers/app');
const { makeSampleReplay } = require('./performance-workload.cjs');
const { attachResourceTrace } = require('./cause-resources.cjs');
process.argv.push('--native', '--three-spell-samples', '--only=handpainted', '--live-long', '--layout=desktop');
const harness = require('../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

const viewport = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const report = { started: new Date().toISOString(), commit: harness.report.native.commit, viewport,
  observation: { screenshots: false, manualGc: false, scriptOverride: false, diagnostic: true },
  sampleResourceVersion: harness.report.sampleResourceVersion, cases: [], errors: [] };

async function attachClockTrace(page) {
  await page.evaluate(() => {
    const q = window.__causeTrace = {
      active: false, advances: [], prepares: [], frames: [], events: [],
      resources: { loads: [], evictions: [], prefetch: [], json: [] },
      raf: null, commit: null,
    };
    const clock = () => performance.now();
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(timestamp => {
      q.raf = timestamp;
      try { callback(timestamp); }
      finally { q.raf = null; }
    });
    const director = window.WizardDirector;
    window.WizardDirector = { ...director, createPlayback(options) {
      const playback = director.createPlayback(options);
      const advance = playback.advance;
      playback.advance = function (dt) {
        const at = clock();
        const position = advance.call(this, dt);
        if (q.active) q.advances.push({ raf: q.raf, at, dt, media: position.mediaMs, scene: position.sceneMs,
          paused: position.phase === 'paused', reason: position.pauseReason });
        return position;
      };
      return playback;
    } };
    const assets = window.WizardAssets;
    window.WizardAssets = { ...assets, async prepare(...args) {
      const selection = await assets.prepare(...args);
      const prepareFrame = selection.prepareFrame;
      const commitFrame = selection.commitFrame;
      selection.prepareFrame = function (frame, options) {
        if (!q.active) return prepareFrame.call(this, frame, options);
        const row = { generation: options.generation, advance: q.advances.length - 1, start: clock() };
        q.prepares.push(row);
        return prepareFrame.call(this, frame, options).then(prepared => {
          row.ready = clock();
          row.status = prepared.status;
          return prepared;
        });
      };
      selection.commitFrame = function (record) {
        if (q.active) q.commit = { at: clock(), generation: record.generation };
        return commitFrame.call(this, record);
      };
      return selection;
    } };
    const render = window.WizardRender;
    const wrap = method => function (canvas, input, hooks) {
      return render[method](canvas, input, {
        ...hooks,
        onFrame(frame) {
          if (q.active) for (const event of frame.view.game.events) {
            if (['stun', 'frost', 'hellfire'].includes(event.spell) &&
              ['release', 'hit', 'burn', 'entitySpawn'].includes(event.type)) {
              q.events.push([event.eventId, event.stepTick, event.type, event.actorSeat, event.spell]);
            }
          }
          hooks.onFrame?.(frame);
        },
        onFrameMetrics(metrics) {
          if (q.active && q.commit) q.frames.push({ ...metrics, at: clock(), commit: q.commit.at,
            generation: q.commit.generation, advance: q.advances.length - 1 });
          hooks.onFrameMetrics?.(metrics);
        },
      });
    };
    window.WizardRender = { ...render, createLive: wrap('createLive'), createReplay: wrap('createReplay') };
  });
}

async function live(page, row) {
  await harness.setDenseOpponent(page);
  await page.locator('#wzPlayArtStyle').selectOption('handpainted');
  await page.evaluate(() => { window.__causeTrace.active = true; });
  await page.locator('#wzStartBtn').click();
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForFunction(() => !!window.__resourceQa.liveFrame, null, { timeout: 15000 });
  for (const [tick, key] of harness.liveActions.filter(([tick]) => tick < 300)) {
    await page.waitForFunction(tick => window.__resourceQa.live.state().simulationTick >= tick,
      tick, { polling: 20, timeout: 20000 });
    const actual = await page.evaluate(() => window.__resourceQa.live.state().simulationTick);
    await page.keyboard.press(String(key));
    (row.inputs ??= []).push({ tick, key, actual });
  }
  await page.waitForFunction(() => window.__resourceQa.live.state().simulationTick >= 300, null,
    { polling: 25, timeout: 35000 });
}

async function replay(page) {
  await harness.openReplay(page, 'handpainted');
  await page.evaluate(() => {
    const q = window.__resourceQa;
    q.player.pause();
    q.player.setSpeed(1);
    q.player.seek(0);
  });
  await page.waitForFunction(() => window.__resourceQa.frame?.mediaMs === 0 && !window.__resourceQa.resources?.pending);
  await page.evaluate(() => {
    window.__causeTrace.active = true;
    window.__resourceQa.player.play();
  });
  await page.waitForFunction(() => window.__resourceQa.frame?.sceneMs >= 45000, null,
    { polling: 25, timeout: 85000 });
}

async function capture(browser, service, mode) {
  const context = await browser.newContext(viewport);
  const row = { mode, errors: [], failedRequests: [] };
  report.cases.push(row);
  try {
    await harness.install(context, service);
    const page = await context.newPage();
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('requestfailed', request => row.failedRequests.push([new URL(request.url()).pathname, request.failure()?.errorText]));
    await harness.openPage(page, service, row);
    await harness.instrument(page);
    await attachClockTrace(page);
    await attachResourceTrace(page);
    try {
      if (mode === 'live') await live(page, row);
      else await replay(page);
    } finally {
      row.trace = await page.evaluate(mode => {
        const q = window.__causeTrace;
        q.active = false;
        const player = mode === 'live' ? window.__resourceQa.live : window.__resourceQa.player;
        player?.pause();
        return q;
      }, mode);
    }
    row.snapshot = await (mode === 'live' ? harness.snapshotLive(page) : harness.state(page));
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.failedRequests.filter(([, error]) => error !== 'net::ERR_ABORTED'), []);
    assert.ok(row.trace.advances.length > 1000 && row.trace.frames.some(frame => frame.cold));
    assert.ok(row.trace.events.some(row => row[4] === 'hellfire' && row[2] === 'entitySpawn'));
  } catch (error) {
    row.failure = error.stack;
    report.errors.push(row.failure);
  } finally {
    await context.close();
  }
  console.log(mode, row.failure || '诊断片段已采集');
}

async function main() {
  const callbacks = [];
  let service, browser;
  try {
    const fixture = makeSampleReplay();
    report.replayHash = fixture.replay.endHash;
    harness.setReplay(fixture.replay);
    service = await startApp({ after: close => callbacks.push(close) });
    browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, args: ['--enable-precise-memory-info'],
    });
    report.chrome = browser.version();
    await capture(browser, service, 'live');
    await capture(browser, service, 'replay');
  } catch (error) {
    report.errors.push(error.stack);
  } finally {
    if (browser) await browser.close();
    for (const close of callbacks.reverse()) await close();
    report.finished = new Date().toISOString();
    const dir = path.join(__dirname, 'raw', 'performance-cause');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'trace-' + Date.now() + '.json.gz');
    fs.writeFileSync(file, gzipSync(JSON.stringify(report)), { flag: 'wx' });
    console.log(JSON.stringify({ file, errors: report.errors }));
    if (report.errors.length) process.exitCode = 1;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
