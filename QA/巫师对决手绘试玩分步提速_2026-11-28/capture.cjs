'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { startLoopback } = require('./loopback.cjs');
const { liveActions, liveSeed, liveSpells, liveOpponentSpells, liveAppearances } =
  require('../巫师对决全量手绘_2026-11-26/performance-live.cjs');
const priorQa = '../巫师对决全量手绘试玩等图_2026-11-28/';
const { installTrace } = require(priorQa + 'trace-hooks.cjs');
const { verify } = require(priorQa + 'summarize.cjs');

const endStep = 245;
const layout = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const root = path.resolve(__dirname, '../..');

async function sample(page, report) {
  await page.evaluate(() => {
    performance.clearResourceTimings();
    performance.setResourceTimingBufferSize(8192);
    const qa = window.__resourceQa;
    qa.liveSample = { cpu: [], gaps: [], waits: [], last: null, requestedAt: performance.now() };
    qa.livePauses = new Set();
    qa.liveReleases = new Set();
    window.__liveWaitTrace.active = true;
  });
  try {
    await page.locator('#wzStartBtn').click();
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForFunction(() => window.__liveWaitTrace.end != null || window.__resourceQa.errors.length,
      null, { polling: 25, timeout: 45_000 });
  } finally {
    Object.assign(report, await page.evaluate(() => {
      const qa = window.__resourceQa;
      const trace = window.__liveWaitTrace;
      trace.active = false;
      const { residency, canvas, variants } = qa.live?._debug() || {};
      const resourceTimings = performance.getEntriesByType('resource')
        .filter(entry => entry.name.startsWith(location.origin + '/games/wizard/') && entry.startTime <= (trace.end ?? Infinity))
        .map(entry => ({
          url: new URL(entry.name).pathname, start: entry.startTime, durationMs: entry.duration,
          transferBytes: entry.transferSize, encodedBytes: entry.encodedBodySize,
          status: entry.responseStatus, delivery: entry.deliveryType,
        }));
      const sample = qa.liveSample;
      const nativeWaits = sample.waits.slice(0, trace.waits.length);
      return { trace, inputs: qa.liveInputs, paint: qa.paintedDraw, appearances: qa.liveAppearances,
        residency, canvas, variants, resourceTimings, errors: qa.errors, pauses: [...qa.livePauses],
        first: qa.liveFirst, ruleEnd: qa.liveRuleEnd, nativeWaits,
        extraWaitsAfterEndpoint: sample.waits.length - nativeWaits.length };
    }));
  }
}

async function main() {
  const label = process.argv.find(arg => arg.startsWith('--case='))?.slice(7);
  assert.match(label ?? '', /^[a-z0-9][a-z0-9-]{0,47}$/, '需要 --case=baseline 一类的独立标签');
  const file = path.join(__dirname, 'raw', label + '.json.gz');
  assert.ok(!fs.existsSync(file), '原始档案已存在，请换用新标签。');

  process.argv.push('--native', '--layout=desktop', '--only=handpainted', '--completion-full-art',
    '--preflight-steps=' + endStep, '--live-long');
  const harness = require('../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
  const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
    'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
  const report = {
    label, started: new Date().toISOString(), commit: harness.report.native.commit, layout, endStep,
    serverSha256: createHash('sha256').update(fs.readFileSync(path.join(root, 'server.js'))).digest('hex'),
    resourceRoutesSha256: createHash('sha256')
      .update(fs.readFileSync(path.join(root, 'games/wizard/resource-routes.js'))).digest('hex'),
    workload: { liveSeed, liveSpells, liveOpponentSpells, liveAppearances,
      liveActions: liveActions.filter(([tick]) => tick < endStep) },
    observations: { originalScripts: true, apiFixtures: 'loopback-server', browserRouting: false,
      screenshots: false, manualGc: false, timeUnit: 'browser monotonic milliseconds' },
    pageErrors: [], consoleErrors: [], requestFailures: [],
  };
  let service, browser, context;
  try {
    service = await startLoopback();
    browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, args: ['--enable-precise-memory-info'],
    });
    report.chrome = browser.version();
    context = await browser.newContext(layout);
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => report.requestFailures.push([new URL(request.url()).pathname, request.failure()?.errorText]));
    await harness.openPage(page, service, report);
    await page.evaluate(installTrace);
    await harness.instrument(page);
    await harness.setDenseOpponent(page);
    await page.locator('#wzPlayArtStyle').selectOption('handpainted');
    const cdp = await context.newCDPSession(page);
    console.log(label + ' 开始普通试玩，固定到第 245 步。');
    try {
      report.heap = await harness.measure(cdp, () => sample(page, report), 100);
    } finally { await cdp.detach(); }
    verify(report);
    const { pool, metadata, transport } = report.residency;
    assert.ok(pool.peakImageBytes <= pool.maxBytes, '图片池峰值');
    assert.ok(metadata.stageCache.peakBytes <= metadata.stageCache.limitBytes, '阶段清单峰值');
    assert.ok(transport.peakInputBytes <= transport.maxInputBytes, '传输输入峰值');
    assert.ok(transport.peakActive <= transport.maxConcurrent, '请求并发峰值');
    assert.ok(report.heap.jsPeakDelta <= report.native.limits.auxiliaryJsBytes, '脚本自然堆峰值增量');
    await page.locator('[data-navkey="wzguide"]').click();
    await page.waitForFunction(() => {
      const pool = window.__resourceQa.pool.snapshot();
      const transport = window.__resourceQa.live._debug().residency.transport;
      return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0 &&
        transport.inputBytes === 0 && transport.activeLoads === 0 && transport.queued === 0;
    });
    report.released = await harness.snapshotLive(page);
    harness.verifyRelease(report.released);
  } catch (error) {
    report.failure = error.stack;
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    if (service) await service.stop();
    report.finished = new Date().toISOString();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, gzipSync(JSON.stringify(report)), { flag: 'wx' });
  }
  if (report.failure) throw Error(report.failure + '\n' + file);
  console.log('已归档短测。', file);
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
