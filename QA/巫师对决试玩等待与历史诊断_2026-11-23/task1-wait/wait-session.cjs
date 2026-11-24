'use strict';

// Browser-only, ordinary /g/wizard diagnostic. All source rewrites are served to
// this isolated page after the untouched page/scripts have passed the native digest check.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT
  || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.join(__dirname, 'raw');
const BASE_COMMIT = '4738ed8';
const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
function parseCase(value) {
  const match = value?.match(/^(?:(smoke)-(pixel)|(baseline|candidate)-(pixel|handpainted)(?:-([12]))?)$/);
  if (!match) return null;
  return { condition: match[1] ?? match[3], style: match[2] ?? match[4],
    pair: match[5] ? Number(match[5]) : null };
}
const testCase = arg('case');
const parsedCase = parseCase(testCase);
const condition = parsedCase?.condition ?? null;
const style = parsedCase?.style ?? null;
const pair = parsedCase?.pair ?? null;
const smoke = condition === 'smoke';
const candidate = condition === 'candidate';
const ART = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const outName = `wait-${testCase}-${Date.now()}.json.gz`;
const output = path.join(OUT, outName);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function loadNativeFixtureModules() {
  const previousArgv = process.argv.slice();
  const nativePath = require.resolve('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
  const fixturePath = require.resolve('../../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/fixture.cjs');
  // The live fixture imports chrome-streamed-player itself, so both flags must be
  // active before either module is evaluated. These modes only build read-only
  // metadata on import; the browser/service runner is behind require.main.
  delete require.cache[nativePath];
  delete require.cache[fixturePath];
  for (const flag of ['--native', '--live-long']) if (!process.argv.includes(flag)) process.argv.push(flag);
  try {
    const nativeTools = require(nativePath);
    const fixture = require(fixturePath);
    const report = nativeTools?.report;
    assert.ok(report && typeof report === 'object', 'native diagnostic report must be an object');
    assert.equal(report.native?.mode, 'ordinary-entry', 'legacy fixture must use read-only native mode');
    assert.equal(report.native?.htmlOverride, false);
    assert.equal(report.native?.scriptOverride, false);
    assert.match(report.native?.commit, /^[0-9a-f]{40}$/);
    assert.ok(report.sourceDigests && typeof report.sourceDigests.render === 'string', 'native script digests are required');
    return { fixture, nativeTools };
  } finally {
    process.argv.splice(0, process.argv.length, ...previousArgv);
  }
}
const { fixture, nativeTools } = loadNativeFixtureModules();
const { startApp } = require('../../../test/helpers/app');

function verifyBaselineInputs() {
  // Rerun from the archive commit, but not on different game or fixture code.
  execFileSync('git', ['diff', '--quiet', BASE_COMMIT, '--',
    'games', 'server.js', 'db.js', 'platform', 'public', 'test/helpers',
    'QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs',
    'QA/巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/fixture.cjs'], { cwd: ROOT });
}

const PATCHES = {
  'bounded-transport': [
    ['const job={spec,bound,run,resolve,reject,external,yieldForForeground,controller:new AbortController()};',
      'const job={spec,bound,run,resolve,reject,external,yieldForForeground,traceQueue:root.__wizardWaitTrace?.startQueue(spec.url),controller:new AbortController()};'],
    ['queue.splice(i, 1);\n    running.add(job);',
      'queue.splice(i, 1);\n    running.add(job);\n    root.__wizardWaitTrace?.endQueue(job.traceQueue);'],
    ['job.run(job.controller.signal)', 'job.run(job.controller.signal, job.traceQueue)'],
    ['async function read(spec,signal){',
      "async function read(spec,signal,kind,queue){const trace=root.__wizardWaitTrace?.startOperation(kind,spec.url,queue);"],
    ["response=await fetcher(spec.url,{signal,cache:'no-store',credentials:'same-origin'});if(signal.aborted)",
      "trace?.mark('requestStart');response=await fetcher(spec.url,{signal,cache:'no-store',credentials:'same-origin'});trace?.mark('responseHeaders');if(signal.aborted)"],
    ['if(item.done){complete=true;break;}', "if(item.done){complete=true;trace?.mark('downloadDone');break;}"],
    ['const result={bytes,used};bytes=null;return result;', 'trace?.mark(\'verified\');const result={bytes,used,trace};bytes=null;return result;'],
    ['}finally{chunk=null;bytes=null;if(reader){', '}finally{trace?.finish();chunk=null;bytes=null;if(reader){'],
    ['async function decodeImage(spec, signal)', 'async function decodeImage(spec, signal, queue)'],
    ['loadingSignal => decodeImage(spec, loadingSignal)', '(loadingSignal, queue) => decodeImage(spec, loadingSignal, queue)'],
    ['const result = await read(spec, signal);', "const result = await read(spec, signal, 'image', queue);"],
    ['image = await bitmap(blob);', "result.trace?.mark('decodeStart');image = await bitmap(blob);result.trace?.mark('decodeEnd');"],
    ['schedule(spec,options,async signal=>', 'schedule(spec,options,async (signal,queue)=>'],
    ['const result=await read(spec,signal);bytes=result.bytes;', "const result=await read(spec,signal,'json',queue);result.trace?.mark('parseStart');bytes=result.bytes;"],
    ['return JSON.parse(text);', "const parsed=JSON.parse(text);result.trace?.mark('parseEnd');return parsed;"],
  ],
  'frame-residency': [
    ["else { e.result = result; e.image = img; e.status = 'ready'; e.used = ++clock; }",
      "else { e.result = result; e.image = img; e.status = 'ready'; e.used = ++clock; globalThis.__wizardWaitTrace?.event('image-insert',{url:e.spec.url}); }"],
  ],
  'streamed-assets': [
    ['const manifest = codec.decode(packed);',
      "root.__wizardWaitTrace?.event('manifest-parse-start',{url:spec.url});const manifest = codec.decode(packed);root.__wizardWaitTrace?.event('manifest-parse-end',{url:spec.url});"],
    ['stageEntries.set(item.key, item);', "stageEntries.set(item.key, item);root.__wizardWaitTrace?.event('stage-insert',{url:item.spec.url,key:item.key});"],
  ],
  'render': [
    ['track.append(record);\n      playback.extend', 'root.__wizardWaitTrace?.ruleEvents.push(...record.events);\n      track.append(record);\n      playback.extend'],
    ['if (waiting === target) { target.prepared = hit; wake(); }',
      'if (waiting === target) { target.prepared = hit; root.__wizardWaitTrace?.ready(target); wake(); }'],
    ['target.waitStart ??= now();',
      'if (target.waitStart == null) { target.waitStart = now(); target.waitTrace = root.__wizardWaitTrace?.beginWait(target, target.frame); }'],
    ['const preparation = selection.prepareFrame(target.frame, options);',
      'root.__wizardWaitTrace?.beginBatch(target, target.frame); const preparation = selection.prepareFrame(target.frame, options);'],
    ["if (prepared.status === 'resample') attempt(target);",
      "root.__wizardWaitTrace?.endBatch(target, prepared);if (prepared.status === 'resample') attempt(target);"],
    ['target.prepared = prepared;\n          wake();',
      'target.prepared = prepared;\n          root.__wizardWaitTrace?.ready(target);\n          wake();'],
    ['const notifyFrame = player.paint(target.frame, target.position, size.commit(), target);',
      'const notifyFrame = player.paint(target.frame, target.position, size.commit(), target);\n      root.__wizardWaitTrace?.commit(target, start, now());'],
  ],
};

function count(source, needle) {
  return source.split(needle).length - 1;
}
function prepareSources(candidateMode = candidate, historicalSources = null) {
  const sourceDigests = Object.create(null);
  const patchedDigests = Object.create(null);
  const anchors = [];
  const sources = Object.create(null);
  for (const [name, edits] of Object.entries(PATCHES)) {
    const file = path.join(ROOT, 'games/wizard/public', `${name}.js`);
    let source = historicalSources ? historicalSources[name] : fs.readFileSync(file, 'utf8');
    const pristineHash = hash(source);
    if (!historicalSources) assert.equal(pristineHash, nativeTools.report.sourceDigests[name], `${name} differs from page preflight`);
    sourceDigests[name] = pristineHash;
    for (const [from, to] of edits) {
      let anchor = from, replacement = to;
      if (count(source, anchor) === 0 && from.includes('\n')) {
        anchor = from.replace(/\n/g, '\r\n');
        replacement = to.replace(/\n/g, '\r\n');
      }
      const occurrences = count(source, anchor);
      assert.equal(occurrences, 1, `${name}: instrumentation anchor must occur exactly once: ${JSON.stringify(anchor)}`);
      source = source.replace(anchor, replacement);
      anchors.push({ file: `${name}.js`, anchor: from, occurrences, replacementSha256: hash(replacement) });
    }
    new Function(source); // Parse the instrumented browser script before starting a browser.
    patchedDigests[name] = hash(source);
    sources[name] = Buffer.from(source);
  }
  if (candidateMode) {
    const name = 'render';
    let source = sources[name].toString('utf8');
    const from = 'root.__wizardWaitTrace?.ready(target);\n          wake();';
    // Use the normal ownership/paint/clock-reset path. Do not enter the RAF
    // callback out of band, manipulate its handle, or advance the rules here.
    const to = "root.__wizardWaitTrace?.ready(target);\n          if (waiting === target && raf === null && target.advancing && player.playing()) {\n            root.__wizardWaitTrace?.event('ready-early-submit',{waitId:target.waitTrace?.id});\n            submit(target, prepared);\n          } else wake();";
    let anchor = from, replacement = to;
    if (count(source, anchor) === 0 && from.includes('\n')) {
      anchor = from.replace(/\n/g, '\r\n');
      replacement = to.replace(/\n/g, '\r\n');
    }
    assert.equal(count(source, anchor), 1, 'candidate scheduling anchor must occur exactly once');
    source = source.replace(anchor, replacement);
    new Function(source);
    const added = { file: 'render.js', anchor: from, occurrences: 1, replacementSha256: hash(replacement), candidate: 'submit-prepared-on-ready' };
    anchors.push(added);
    patchedDigests[name] = hash(source);
    sources[name] = Buffer.from(source);
  }
  return { sources, sourceDigests, patchedDigests, anchors };
}

function installTrace() {
    const trace = window.__wizardWaitTrace = { events: [], operations: [], waits: [], batches: [], queues: [], ruleEvents: [],
      next: 1, activeWait: null, currentTick: null };
    const now = () => performance.now();
    const record = (kind, fields = {}) => {
      const item = { kind, at: now(), waitId: trace.activeWait, ...fields };
      trace.events.push(item);
      return item;
    };
    trace.event = record;
    trace.startQueue = url => {
      const queue = { id: trace.next++, url, waitId: trace.activeWait, start: now(), end: null };
      trace.queues.push(queue); return queue;
    };
    trace.endQueue = queue => { if (queue && queue.end == null) queue.end = now(); };
    trace.startOperation = (kind, url, queue) => {
      const op = { id: trace.next++, kind, url, waitId: queue?.waitId ?? null, queueId: queue?.id ?? null,
        startedAt: now(), marks: {}, endedAt: null };
      trace.operations.push(op);
      return { mark(name) { op.marks[name] = now(); }, finish() { op.endedAt = now(); } };
    };
    trace.beginWait = (target, frame) => {
      const wait = { id: trace.next++, generation: target.generation,
        tick: frame?.view?.game?.tick ?? frame?.tick ?? null, start: now(), readyAt: null, commitAt: null, batches: 0 };
      trace.waits.push(wait); trace.activeWait = wait.id; trace.currentTick = wait.tick;
      return wait;
    };
    trace.beginBatch = (target, frame) => {
      const batch = { id: trace.next++, waitId: target.waitTrace?.id ?? null,
        generation: target.generation, tick: frame?.view?.game?.tick ?? frame?.tick ?? null, start: now(), end: null };
      trace.batches.push(batch);
      if (target.waitTrace) target.waitTrace.batches++;
      target.traceBatch = batch;
    };
    trace.endBatch = (target, result) => {
      if (target.traceBatch) { target.traceBatch.end = now(); target.traceBatch.status = result?.status ?? 'ready'; }
    };
    trace.ready = target => {
      if (target.waitTrace && target.waitTrace.readyAt == null) {
        target.waitTrace.readyAt = now();
        record('frame-assets-ready', { waitId: target.waitTrace.id, tick: target.waitTrace.tick });
      }
    };
    trace.commit = (target, submitAt, at) => {
      if (!target.waitTrace) return;
      target.waitTrace.commitAt = at;
      target.waitTrace.submitAt = submitAt;
      record('frame-canvas-submitted', { waitId: target.waitTrace.id, tick: target.waitTrace.tick, at });
      if (trace.activeWait === target.waitTrace.id) trace.activeWait = null;
    };
    trace.snapshot = () => ({ events: trace.events, operations: trace.operations, waits: trace.waits,
      batches: trace.batches, queues: trace.queues, ruleEvents: trace.ruleEvents });
}

async function main() {
  assert.ok(testCase && parsedCase, 'Use --case=smoke-pixel, baseline-pixel-1, candidate-pixel-1, etc.');
  assert.equal(smoke, testCase === 'smoke-pixel', 'Smoke is a 90-step pixel-only wiring check.');
  assert.equal(pair != null, !smoke, 'Full runs require pair suffix 1 or 2.');
  verifyBaselineInputs();
  const instrumentation = prepareSources();
  fs.mkdirSync(OUT, { recursive: true });
  const cleanup = [];
  let service, browser, context, page;
  const row = { case: testCase, style, condition, pair, smoke, candidate,
    startedAt: new Date().toISOString(), workload: { player: nativeTools.liveSpells,
      opponent: nativeTools.liveOpponentSpells, actions: smoke ? nativeTools.liveActions.filter(([tick]) => tick <= 90) : nativeTools.liveActions },
    environment: { baseCommit: nativeTools.report.native.commit, viewport: ART.viewport, deviceScaleFactor: 1,
      browserExpectedScriptHashes: nativeTools.report.sourceDigests },
    instrumentation, errors: [], pageErrors: [], requestFailures: [] };
  const t = { after(fn) { cleanup.push(fn); } };
  try {
    service = await startApp(t);
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true, args: ['--enable-precise-memory-info'] });
    context = await browser.newContext(ART);
    page = await context.newPage();
    page.on('pageerror', error => row.pageErrors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') row.pageErrors.push(msg.text()); });
    page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname,
      error: request.failure()?.errorText }));
    await nativeTools.install(context, service);
    await nativeTools.openPage(page, service, row);
    row.environment.chrome = browser.version();

    const measuredScriptResponses = new Map();
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin === service.base && (url.pathname === '/wizard-engine.js' ||
        /^\/games\/wizard\/[^/]+\.js$/.test(url.pathname))) measuredScriptResponses.set(url.pathname, response);
    });
    await context.route(url => url.origin === service.base && url.pathname.startsWith('/games/wizard/')
      && url.pathname.endsWith('.js'), async route => {
      const pathname = new URL(route.request().url()).pathname;
      const name = path.basename(pathname, '.js');
      if (!instrumentation.sources[name]) return route.continue();
      await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8',
        headers: { 'cache-control': 'no-store' }, body: instrumentation.sources[name] });
    });
    await page.addInitScript(installTrace);
    const reload = await page.goto(service.base + '/g/wizard', { waitUntil: 'networkidle' });
    assert.equal(reload.status(), 200);
    row.measuredScriptHashes = {};
    for (const [pathname, expected] of Object.entries(row.native.sha256)) {
      const response = measuredScriptResponses.get(pathname);
      assert.ok(response?.ok(), 'missing measured page script ' + pathname);
      const name = path.basename(pathname, '.js');
      const actual = hash(await response.body());
      assert.equal(actual, instrumentation.patchedDigests[name] ?? expected, pathname);
      row.measuredScriptHashes[pathname] = actual;
    }
    await nativeTools.instrument(page);
    await fixture.attachLiveFixture(page, 'off', false);

    await page.locator('[data-navkey="wzplay"]').click();
    await page.locator('#wzOppSel option').first().waitFor({ state: 'attached' });
    await nativeTools.setDenseOpponent(page);
    await page.locator('#wzPlayArtStyle').selectOption(style);
    await page.evaluate(() => {
      const q = window.__resourceQa;
      q.liveSample = { cpu: [], gaps: [], waits: [], last: null, requestedAt: performance.now() };
      q.livePauses = new Set(); q.liveReleases = new Set();
    });
    const clickedAt = await page.evaluate(() => performance.now());
    await page.locator('#wzStartBtn').click();
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForFunction(limit => {
      const q = window.__resourceQa;
      return q.errors.length || q.livePauses.size || q.liveEnd || (q.live?.state().simulationTick >= limit);
    }, smoke ? 90 : 900, { timeout: smoke ? 90_000 : 240_000, polling: 100 });
    if (!smoke) await page.waitForFunction(() => {
      const q = window.__resourceQa; return q.liveEnd || q.errors.length || q.livePauses.size;
    }, null, { timeout: 30_000, polling: 50 });
    await delay(25);

    row.game = await page.evaluate(({ clickedAt, smoke }) => {
      const q = window.__resourceQa;
      const { cpu, gaps, waits, requestedAt } = q.liveSample;
      const trace = window.__wizardWaitTrace.snapshot();
      const startAt = requestedAt;
      const game = { startAt, firstFrameAt: q.liveFirst, ruleEndAt: q.liveRuleEnd,
        endAt: q.liveEnd?.at ?? performance.now(), simulationTick: q.live.state().simulationTick,
        finalOver: q.liveEnd?.over ?? null, openClickAt: clickedAt,
        frameGaps: gaps, frameWorkMs: cpu, rendererWaitSamplesMs: waits,
        fixture: window.__liveFixture, statusText: document.querySelector('#wzPlayStatus').textContent,
        runtimeErrors: q.errors, pauses: [...q.livePauses], releases: [...q.liveReleases], trace,
        smoke };
      return game;
    }, { clickedAt, smoke });
    row.trace = row.game.trace;
    const after = await nativeTools.snapshotLive(page);
    const { pool, transport, metadata } = after.debug.residency;
    row.resources = { imagePeakBytes: pool.peakImageBytes, imageLimitBytes: pool.maxBytes,
      stagePeakBytes: metadata.stageCache.peakBytes, stageLimitBytes: metadata.stageCache.limitBytes,
      inputPeakBytes: transport.peakInputBytes, inputLimitBytes: transport.maxInputBytes,
      maxConcurrentRequests: transport.peakActive,
      imageCount: pool.images.length, responseBytesPeak: pool.peakResponseBytes,
      transportSnapshot: transport, stageSnapshot: metadata.stageCache };
    row.fixtureHash = hash(JSON.stringify([row.game.fixture.inputs, row.game.fixture.events, row.game.fixture.final]));
    row.ruleEventsHash = hash(JSON.stringify(row.trace.ruleEvents));
    row.game.fixtureHash = row.fixtureHash;
    row.game.firstFrameAt = row.game.firstFrameAt ?? null;
    row.game.ruleEndAt = row.game.ruleEndAt ?? null;
    row.observedScriptDigests = await page.evaluate(() => ({
      scripts: Array.from(document.scripts, script => script.src).filter(src => src.includes('/games/wizard/')),
      resources: performance.getEntriesByType('resource').filter(entry => entry.name.includes('/games/wizard/resources/'))
        .map(entry => ({ url: new URL(entry.name).pathname, startTime: entry.startTime, responseEnd: entry.responseEnd,
          duration: entry.duration, transferSize: entry.transferSize })),
      trace: window.__wizardWaitTrace.snapshot(),
      limits: window.WizardFrameResidency.LIMITS,
      resourceIndexVersion: window.WizardResourceIndex.version,
      stageIndexVersion: window.WizardStageIndex.version,
    }));
    if (row.game.fixture.seedCalls !== 1) throw Error(`expected one seed override, got ${row.game.fixture.seedCalls}`);
    for (const input of row.game.fixture.inputs) if (input.tick !== input.scheduled) throw Error(`input tick drift: ${JSON.stringify(input)}`);
    if (!smoke) {
      assert.equal(row.game.simulationTick, 900, 'full case did not reach exactly 900 rules steps');
      assert.equal(row.game.finalOver?.reason, 'time', 'full case did not end naturally at time');
      assert.equal(row.game.fixture.inputs.length, nativeTools.liveActions.length, 'unexpected number of real keyboard dispatches');
      assert.deepEqual(row.game.releases.toSorted(), nativeTools.liveSpells.toSorted());
      assert.ok(row.resources.imagePeakBytes <= row.resources.imageLimitBytes, 'image cap exceeded');
      assert.ok(row.resources.stagePeakBytes <= row.resources.stageLimitBytes, 'stage cap exceeded');
      assert.ok(row.resources.inputPeakBytes <= row.resources.inputLimitBytes, 'input cap exceeded');
    } else assert.ok(row.game.simulationTick >= 90, 'smoke did not reach 90 ticks');
    assert.deepEqual(row.game.pauses, [], 'game paused/stalled during trace');
    assert.deepEqual(row.pageErrors, []);
    assert.deepEqual(row.game.runtimeErrors, []);
    assert.deepEqual(row.game.fixture.errors, []);
    assert.deepEqual(row.requestFailures.filter(item => item.error !== 'net::ERR_ABORTED'), []);

    await page.locator('[data-navkey="wzguide"]').click();
    await page.waitForFunction(() => {
      const q = window.__resourceQa, pool = q.pool.snapshot();
      return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
    }, null, { timeout: 20_000 });
    row.released = await nativeTools.snapshotLive(page);
    nativeTools.verifyRelease(row.released);
    row.finishedAt = new Date().toISOString();
    row.sourcePath = output;
    fs.writeFileSync(output, gzipSync(Buffer.from(JSON.stringify(row))), { flag: 'wx' });
    console.log(JSON.stringify({ output, case: testCase, tick: row.game.simulationTick,
      fixtureHash: row.fixtureHash, waits: row.trace.waits.length,
      imagePeakBytes: row.resources.imagePeakBytes, stagePeakBytes: row.resources.stagePeakBytes,
      inputPeakBytes: row.resources.inputPeakBytes, released: row.released.status }));
  } catch (error) {
    row.failure = error.stack || String(error);
    row.finishedAt = new Date().toISOString();
    try { fs.writeFileSync(output, gzipSync(Buffer.from(JSON.stringify(row))), { flag: 'wx' }); } catch {}
    console.error(JSON.stringify({ output, case: testCase, failure: row.failure }));
    process.exitCode = 1;
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    for (const fn of cleanup.reverse()) await fn().catch(() => {});
  }
}

module.exports = { prepareSources, PATCHES, BASE_COMMIT, parseCase };
if (require.main === module) main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
