'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require('../../../test/helpers/app');
process.argv.push('--native', '--live-long');
const { install, instrument, openPage, setDenseOpponent, snapshotLive, verifyRelease, liveActions,
  liveSpells, liveOpponentSpells, measure, report } = require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
const { attachLiveFixture } = require('./fixture.cjs');

const target = path.join(__dirname, 'raw-ab');
const viewport = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const smoke = process.argv.includes('--smoke');
const need = process.argv.find(s => s.startsWith('--case='))?.slice(7);
const matrix = [[1,'pixel','off'],[1,'pixel','next'],[1,'handpainted','next'],[1,'handpainted','off'],
  [2,'handpainted','off'],[2,'handpainted','next'],[2,'pixel','next'],[2,'pixel','off'],
  [3,'pixel','next'],[3,'pixel','off'],[3,'handpainted','off'],[3,'handpainted','next']];
const out = smoke ? path.resolve(__dirname, '../../../.superpowers/sdd/2026-11-22-wizard-streamed-entry-raised-limits/live-wait-smoke') : target;
const selected = smoke ? [[0,'pixel','next']] : matrix.filter(parts => !need || parts.join('-') === need);

function write(name, data) {
  fs.writeFileSync(path.join(out, name + '.json.gz'), gzipSync(JSON.stringify(data)), { flag: 'wx' });
}
const p95 = samples => samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
const hash = data => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

async function play(browser, service, row) {
  const context = await browser.newContext(viewport);
  const page = await context.newPage();
  row.requestFailures = [];
  row.errors = [];
  row.resources = [];
  page.on('pageerror', error => row.errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') row.errors.push(msg.text()); });
  page.on('requestfailed', req => row.requestFailures.push([new URL(req.url()).pathname, req.failure()?.errorText]));
  page.on('requestfinished', req => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.includes('/resources/')) {
      const timing = req.timing();
      row.resources.push([pathname, timing.startTime, timing.responseEnd]);
    }
  });
  try {
    await install(context, service);
    await openPage(page, service, row);
    await instrument(page);
    await attachLiveFixture(page, row.mode);
    const cdp = await context.newCDPSession(page);
    await page.locator('[data-navkey="wzplay"]').click();
    await setDenseOpponent(page);
    await page.locator('#wzPlayArtStyle').selectOption(row.style);
    row.heap = await measure(cdp, async () => {
      await page.evaluate(() => {
        const q = window.__resourceQa;
        q.liveSample = { cpu: [], gaps: [], waits: [], last: null, requestedAt: performance.now() };
        q.livePauses = new Set();
        q.liveReleases = new Set();
      });
      await page.locator('#wzStartBtn').click();
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForFunction(smoke => {
        const q = window.__resourceQa;
        return q.liveEnd || q.errors.length || q.livePauses.size || (smoke && q.live?.state().simulationTick >= 90);
      }, smoke, { timeout: 175_000, polling: 250 });
    }, 100);
    row.game = await page.evaluate(() => {
      const q = window.__resourceQa;
      const { cpu, gaps, waits, requestedAt } = q.liveSample;
      q.liveSample = null;
      return { ...q.live.state(), openMs: q.liveFirst - requestedAt, wallMs: q.liveRuleEnd - q.liveFirst,
        firstFrameEpoch: q.liveFirstEpoch, timeOrigin: performance.timeOrigin,
        end: q.liveEnd, releaseSpells: [...q.liveReleases], resultText: document.querySelector('#wzPlayStatus').textContent,
        cpu, gaps, waits, pauses: [...q.livePauses], runtimeErrors: q.errors, fixture: window.__liveFixture };
    });
    const { game } = row;
    row.after = await snapshotLive(page);
    await page.locator('[data-navkey="wzguide"]').click();
    await page.waitForFunction(() => {
      const pool = window.__resourceQa.pool.snapshot();
      return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
    });
    row.released = await snapshotLive(page);
    verifyRelease(row.released);
    assert.deepEqual(game.runtimeErrors, []);
    assert.deepEqual(game.fixture.errors, []);
    assert.deepEqual(game.pauses, []);
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.requestFailures.filter(([,error]) => error !== 'net::ERR_ABORTED'), []);
    assert.equal(game.fixture.seedCalls, 1);
    for (const { scheduled, tick } of game.fixture.inputs) assert.equal(tick, scheduled);
    if (smoke) {
      assert.ok(game.fixture.jobs.length, 'no committed chants queued a forecast');
      assert.ok(game.fixture.jobs.some(job => job.samples && job.page && job.loadedImage), 'no forecast loaded a flight page');
      return;
    }
    assert.equal(game.simulationTick, 900);
    assert.equal(game.end.over.reason, 'time');
    assert.equal(game.fixture.inputs.length, liveActions.length);
    assert.deepEqual(game.releaseSpells.toSorted(), liveSpells.toSorted());
    const { stageCache } = row.after.debug.residency.metadata;
    const { transport, pool } = row.after.debug.residency;
    const limits = report.model.limits;
    assert.equal(stageCache.limitBytes, report.model.stageBytes);
    assert.ok(stageCache.peakBytes <= report.model.stageBytes);
    assert.ok(pool.peakImageBytes <= limits.imageBytes);
    assert.ok(transport.peakInputBytes <= limits.responseBytes);
    row.fixtureHash = hash([game.fixture.inputs, game.fixture.events, game.fixture.final]);
    const opening = row.heap.timeline.filter(point => point[0] <= game.firstFrameEpoch + 120);
    row.summary = {
      speed: 90_000 / game.wallMs, wallMs: game.wallMs, coldFrames: game.waits.length,
      coldWaitMs: game.waits.reduce((sum, ms) => sum + ms, 0), paintGapP95Ms: p95(game.gaps), cpuP95Ms: p95(game.cpu),
      openMs: game.openMs, peakImageBytes: pool.peakImageBytes, stagePeakBytes: stageCache.peakBytes,
      transport, jsPeakDelta: row.heap.jsPeakDelta,
      jsOpeningPeakDelta: Math.max(row.heap.initial.usedSize, ...opening.map(([,bytes]) => bytes)) - row.heap.initial.usedSize,
      modeledPeakBytes: report.model.graphicsAllowanceBytes + limits.responseBytes + row.heap.jsPeakDelta,
      forecasts: game.fixture.jobs.length, firstStages: game.fixture.jobs.filter(job => !job.stageAlreadyReady && job.stageReady && job.samples > 1).length,
      loadedPages: game.fixture.jobs.filter(job => job.loadedImage && job.page).length,
      fixtureHash: row.fixtureHash,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  assert.ok(selected.length, 'Unknown case');
  fs.mkdirSync(out, { recursive: true });
  const cleanup = [];
  const session = crypto.randomUUID().slice(0, 8);
  let service, browser;
  const saved = [];
  try {
    service = await startApp({ after: job => cleanup.push(job) });
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
      args: ['--enable-precise-memory-info'] });
    for (const [pair,style,mode] of selected) {
      const row = { pair, style, mode, viewport, smoke, source: report.native, chrome: browser.version(),
        workload: { player: liveSpells, opponent: liveOpponentSpells, inputs: liveActions },
        model: report.model, started: new Date().toISOString() };
      const name = ['live', pair, style, mode, session].join('-');
      console.log('Starting ' + name);
      try { await play(browser, service, row); }
      catch (error) { row.failed = error.stack; process.exitCode = 1; }
      row.finished = new Date().toISOString();
      write(name + (row.failed ? '.FAILED' : ''), row);
      saved.push({ name, failed: row.failed, summary: row.summary });
      console.log(JSON.stringify(saved.at(-1)));
      if (row.failed) break;
    }
  } finally {
    if (browser) await browser.close();
    for (const job of cleanup.reverse()) await job();
    write('session-' + session, { cases: saved, serverFixtureRemoved: service ? !fs.existsSync(service.dir) : null });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
