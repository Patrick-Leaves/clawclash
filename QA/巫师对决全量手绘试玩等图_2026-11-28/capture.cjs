'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startLoopbackApp } = require('../巫师对决全量手绘_2026-11-26/performance-service.cjs');
const { liveActions, liveSeed, liveSpells, liveOpponentSpells, liveAppearances } =
  require('../巫师对决全量手绘_2026-11-26/performance-live.cjs');
const { installTrace } = require('./trace-hooks.cjs');
const { verify } = require('./summarize.cjs');

const endStep = 245;
process.argv.push('--native', '--layout=desktop', '--only=handpainted', '--completion-full-art',
  '--preflight-steps=' + endStep, '--live-long');
const harness = require('../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

const file = path.join(__dirname, 'raw', 'live-245.json.gz');
const layout = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };

async function main() {
  assert.ok(!fs.existsSync(file), '已存在采样档案，请保留。');
  const callbacks = [];
  let browser, context;
  const report = {
    started: new Date().toISOString(), commit: harness.report.native.commit, layout, endStep,
    workload: { liveSeed, liveSpells, liveOpponentSpells, liveAppearances, liveActions: liveActions.filter(([tick]) => tick < endStep) },
    observations: { originalScripts: true, screenshots: false, manualGc: false, timeUnit: 'browser monotonic milliseconds' },
    pageErrors: [], consoleErrors: [], requestFailures: [],
  };
  try {
    const service = await startLoopbackApp({ after: close => callbacks.push(close) });
    assert.ok(service.inMemory && service.base.startsWith('http://127.0.0.1:'));
    browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, args: ['--enable-precise-memory-info'],
    });
    report.chrome = browser.version();
    context = await browser.newContext(layout);
    await harness.install(context, service);
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => report.requestFailures.push([new URL(request.url()).pathname, request.failure()?.errorText]));
    await harness.openPage(page, service, report);
    await page.evaluate(installTrace);
    await harness.instrument(page);
    await harness.setDenseOpponent(page);
    await page.locator('#wzPlayArtStyle').selectOption('handpainted');
    await page.evaluate(() => {
      const qa = window.__resourceQa;
      qa.liveSample = { cpu: [], gaps: [], waits: [], last: null, requestedAt: performance.now() };
      qa.livePauses = new Set();
      qa.liveReleases = new Set();
      window.__liveWaitTrace.active = true;
    });
    console.log('开始唯一一局普通试玩短测，目标 245 步。');
    try {
      await page.locator('#wzStartBtn').click();
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForFunction(() => window.__liveWaitTrace.end != null || window.__resourceQa.errors.length,
        null, { polling: 25, timeout: 45000 });
    } finally {
      Object.assign(report, await page.evaluate(() => {
        const qa = window.__resourceQa;
        const trace = window.__liveWaitTrace;
        trace.active = false;
        const { error, ...debug } = qa.live?._debug() || {};
        const { residency, canvas } = debug;
        return { trace, inputs: qa.liveInputs, paint: qa.paintedDraw, appearances: qa.liveAppearances,
          residency, canvas, errors: qa.errors, pauses: [...qa.livePauses], first: qa.liveFirst,
          ruleEnd: qa.liveRuleEnd, nativeWaits: qa.liveSample.waits };
      }));
    }
    verify(report);
  } catch (error) {
    report.failure = error.stack;
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    for (const close of callbacks.reverse()) await close();
    report.finished = new Date().toISOString();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, gzipSync(JSON.stringify(report)), { flag: 'wx' });
  }
  if (report.failure) throw Error(report.failure + '\n' + file);
  console.log('已归档短测。', file);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
