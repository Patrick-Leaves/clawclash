'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require('../../../test/helpers/app');
const { setDenseOpponent, liveActions, liveSpells, liveOpponentSpells } = require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
const Engine = require('../../../games/wizard/engine/engine');
const Book = require('../../../games/wizard/engine/spellbook');
const manifest = require('../../../games/wizard');
const { buildBaselineRender, buildCandidateRender, sha256 } = require('./candidate.cjs');
const { installLiveFixture } = require('./fixture.cjs');

const root = path.resolve(__dirname, '../../..');
const MiB = 1024 ** 2;
const seed = 417031;
const styles = ['pixel', 'handpainted'];
const expectedScripts = manifest.client.scripts;
const memoryIntervalMs = 100;
const idleBeforeFirstGameMs = 10_300;
const releaseObservationMs = 20_300;
const artArg = process.argv.find(arg => arg.startsWith('--art='))?.slice(6);
const smoke = process.argv.includes('--smoke');
const visual = process.argv.includes('--visual');
const smokeTicks = 120;
// 901 is a diagnostic selector for the ended animation, not a rule step.
const visualTicks = [13, 27, 75, 139, 187, 243, 283, 571, 899, 900, 901];
assert.ok(!artArg || styles.includes(artArg), '--art must be pixel or handpainted');
assert.ok(!(smoke && visual), '--smoke and --visual cannot be combined');
assert.ok(!(smoke && artArg), '--smoke runs both arms with pixel art');

const chromePath = process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const clock = () => performance.timeOrigin + performance.now();
const hashJson = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fixedSummary = { id: 1, name: '本机巫师甲', currentVersion: 1, status: 'published', rp: 100,
  wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };

async function waitFor(page, read, predicate, limitMs, message) {
  const deadline = clock() + limitMs;
  while (clock() < deadline) {
    const value = await page.evaluate(read);
    if (predicate(value)) return value;
    await delay(200);
  }
  throw Error(message || '浏览器未在预定时限内到达目标状态');
}

function expectedEngineSource() {
  return ['fixed', 'spellbook', 'replay_validate', 'engine', 'training_bots']
    .map(name => fs.readFileSync(path.join(root, 'games/wizard/engine', name + '.js'), 'utf8')).join('\n;\n');
}

async function installApiFixtures(context, service) {
  const book = Engine.publicBook(Book.book(2));
  await context.route(service.base + '/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    let body;
    if (pathname === '/api/me') body = { ok: true, account: { id: 1, nickname: '本机验收' }, players: { wizard: fixedSummary } };
    else if (pathname === '/api/games/wizard/me') body = { ok: true, wizard: fixedSummary };
    else if (pathname.endsWith('/players/1/spells')) body = { ok: true, guardian: 'deer', spells: liveSpells.map(id => ({ id, ...book[id] })) };
    else if (pathname.endsWith('/players/1/appearance')) body = { ok: true, kind: 'preset', preset: 1, guardian: 'deer' };
    else if (pathname.endsWith('/me/versions')) body = { ok: true, versions: [] };
    else if (pathname.endsWith('/me/matches')) body = { ok: true, battles: [] };
    else return route.continue();
    await route.fulfill({ json: body });
  });
}

async function installRenderVariant(context, service, arm, row) {
  await context.route(service.base + '/games/wizard/render.js', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    const source = await response.text();
    const disk = fs.readFileSync(path.join(root, 'games/wizard/public/render.js'), 'utf8');
    assert.equal(sha256(source), sha256(disk), '本机服务提供的原始渲染器须与当前工作区逐字节相同');
    const transformed = arm === 'candidate' ? buildCandidateRender(source) : buildBaselineRender(source);
    const frameStart = "if (!pendingPlay && !resized && frames.streamed()) return;";
    const oldClock = "const dt = last === null ? 0 : Math.max(0, timestamp - last);";
    const newClock = "const dt = last === null ? 0 : 25; // QA: canonical canvas only";
    const newline = transformed.includes('\r\n') ? '\r\n' : '\n';
    const oldFrame = [frameStart, '      const cpuStart = frames.now();', '      ' + oldClock].join(newline);
    const newFrame = oldFrame.replace(oldClock, newClock);
    const liveStep = 'track.append(record);' + newline + '      playback.extend';
    const measuredStep = 'root.__task2RuleStep?.(record.events, st.rngLog, st.over ? st.log : null, record.completedSteps);'
      + newline + '      ' + liveStep;
    assert.equal(transformed.split(liveStep).length, 2, 'rule anchor must occur once');
    let served = transformed.replace(liveStep, measuredStep);
    const normalLog = 'log: false, capturePresentation: true';
    const visualLog = 'log: true, capturePresentation: true';
    if (row.mode === 'visual') {
      assert.equal(transformed.split(oldFrame).length, 2, 'canonical clock anchor must occur once');
      assert.equal(transformed.split(normalLog).length, 2, 'decision log anchor must occur once');
      served = served.replace(oldFrame, newFrame).replace(normalLog, visualLog);
    }
    let unclocked = served.replace(measuredStep, liveStep);
    if (row.mode === 'visual') unclocked = unclocked.replace(newFrame, oldFrame).replace(visualLog, normalLog);
    row.renderTransform = { originalSha256: sha256(source), servedSha256: sha256(served),
      canonicalVisualStepMs: row.mode === 'visual' ? 25 : null,
      reversible: arm === 'candidate' ? sha256(require('./candidate.cjs').stripCandidateRender(unclocked)) === sha256(source)
        : sha256(require('./candidate.cjs').stripBaselineRender(unclocked)) === sha256(source),
      changes: arm === 'candidate' ? ['试玩 createTrack 启用 WizardSnapshotHistory.create', '试玩 _debug 暴露历史容器统计']
        : ['两组共用的诊断字段：报告完整快照数组条目数'],
    };
    assert.equal(row.renderTransform.reversible, true);
    await route.fulfill({ response, body: served });
  });
}

async function openVerifiedPage(page, service, row) {
  const responses = new Map();
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname;
    if (pathname === '/wizard-engine.js' || pathname.startsWith('/games/wizard/')) responses.set(pathname, response);
  });
  const html = await page.goto(service.base + '/g/wizard', { waitUntil: 'networkidle' });
  assert.equal(html.status(), 200);
  const observed = await page.evaluate(() => ({
    scripts: Array.from(document.scripts, script => script.src ? new URL(script.src).pathname : null)
      .filter(pathname => pathname === '/wizard-engine.js' || pathname?.startsWith('/games/wizard/')),
    route: location.pathname,
    historyLoaded: !!window.WizardSnapshotHistory?.create,
    visibility: document.visibilityState,
    limits: window.WizardFrameResidency?.LIMITS,
  }));
  assert.equal(observed.route, '/g/wizard');
  assert.equal(observed.historyLoaded, true);
  assert.equal(observed.visibility, 'visible');
  assert.deepEqual(observed.limits, { imageBytes: 24 * MiB, variantBytes: 2 * MiB, responseBytes: 2 * MiB,
    auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB }, '不放宽图片、JS 堆和总量上限');
  assert.deepEqual(observed.scripts, expectedScripts);
  row.page = { route: observed.route, scripts: observed.scripts, htmlSha256: sha256(await html.body()),
    historyLoaded: observed.historyLoaded, limits: observed.limits, sha256: {} };
  assert.equal(sha256(await responses.get('/wizard-engine.js').body()), sha256(expectedEngineSource()));
  row.page.sha256['/wizard-engine.js'] = sha256(await responses.get('/wizard-engine.js').body());
  for (const pathname of expectedScripts.filter(item => item.startsWith('/games/wizard/'))) {
    const response = responses.get(pathname);
    assert.ok(response, `未收到页面正式脚本 ${pathname}`);
    assert.equal(response.status(), 200, pathname);
    const bytes = await response.body();
    const filename = path.join(root, 'games/wizard/public', path.basename(pathname));
    const expected = pathname.endsWith('/render.js')
      ? Buffer.from(row.renderTransform.servedSha256, 'hex')
      : fs.readFileSync(filename);
    if (pathname.endsWith('/render.js')) assert.equal(sha256(bytes), row.renderTransform.servedSha256);
    else assert.equal(sha256(bytes), sha256(expected), pathname + ' 必须与仓库原文件一致');
    row.page.sha256[pathname] = sha256(bytes);
  }
  row.page.htmlBaselineUnmodified = true;
  return observed;
}

async function attachObserver(page, cdp, row, withMemory) {
  if (withMemory) {
    await page.exposeBinding('__task2HeapMark', async (_, index, label) => {
      const before = clock();
      const heap = await cdp.send('Runtime.getHeapUsage');
      const sample = [clock(), heap.usedSize, clock() - before, label];
      if (row.games[index]) row.games[index].openingSamples.push(sample);
      return sample;
    });
  }
  if (row.mode === 'visual') {
    await page.exposeBinding('__task2VisualCapture', async (_, capture) => {
      row.games.at(-1)?.visualCaptures.push(capture);
    });
  }
  await page.evaluate(withMemory => {
    const q = window.__resourceQa = { live: null, pool: null, index: -1, start: null, first: null,
      end: null, leave: null, paused: null, error: null, heapPending: 0, frameStats: null };
    const now = () => performance.timeOrigin + performance.now();
    const mark = (label, index = q.index) => {
      if (!withMemory || typeof window.__task2HeapMark !== 'function') return;
      q.heapPending++;
      window.__task2HeapMark(index, label).catch(error => { q.error = error.message; }).finally(() => { q.heapPending--; });
    };
    document.getElementById('wzStartBtn').addEventListener('click', () => {
      q.index++;
      q.start = now();
      q.first = q.ruleEnd = q.end = q.leave = q.paused = q.error = null;
      q.frameStats = window.__liveFixture.frameStats = { cpuBins: Array(201).fill(0), cpuCount: 0, cpuMax: 0,
        gapBins: Array(121).fill(0), gapCount: 0, gapMax: 0, lastFrameAt: null };
      mark('click');
      for (const delayMs of [25, 50]) setTimeout(() => { if (q.first === null) mark('open+' + delayMs + 'ms'); }, delayMs);
    }, true);
    document.querySelector('[data-navkey="wzguide"]').addEventListener('click', () => { q.leave = now(); }, true);
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, options, hooks) {
      q.pool = hooks.assetOptions?.pool || null;
      q.live = render.createLive(canvas, options, {
        ...hooks,
        onFrame(frame) {
          if (q.ruleEnd == null && q.live?.state().simulationTick === 900) q.ruleEnd = now();
          if (q.frameStats) {
            const frameAt = now();
            if (q.frameStats.lastFrameAt !== null) {
              const gap = frameAt - q.frameStats.lastFrameAt;
              q.frameStats.gapBins[Math.min(120, Math.floor(gap))]++;
              q.frameStats.gapCount++;
              q.frameStats.gapMax = Math.max(q.frameStats.gapMax, gap);
            }
            q.frameStats.lastFrameAt = frameAt;
          }
          if (q.first === null) {
            q.first = now();
            mark('first-frame');
          }
          if (frame.status === 'paused') q.paused = frame.pauseReason;
          hooks.onFrame?.(frame);
        },
        onFrameMetrics(metrics) {
          if (q.frameStats) {
            const i = Math.min(200, Math.floor(Math.max(0, metrics.cpuMs) * 10));
            q.frameStats.cpuBins[i]++;
            q.frameStats.cpuCount++;
            q.frameStats.cpuMax = Math.max(q.frameStats.cpuMax, metrics.cpuMs);
          }
          hooks.onFrameMetrics?.(metrics);
        },
        onEnd(end) { q.end = now(); hooks.onEnd?.(end); },
        onError(error) { q.error = error.message; hooks.onError?.(error); },
      });
      return q.live;
    } };
  }, withMemory);
}

async function readFixture(page, withVisual) {
  return page.evaluate(withVisual => {
    const fixture = window.__liveFixture;
    const q = window.__resourceQa;
    const percentile = (bins, count, step) => {
      if (!count) return null;
      let seen = 0;
      for (let i = 0; i < bins.length; i++) if ((seen += bins[i]) >= Math.ceil(count * 0.95)) return (i + 1) * step;
      return bins.length * step;
    };
    const frameStats = fixture.frameStats ? {
      frames: fixture.frameStats.gapCount + 1,
      gapCount: fixture.frameStats.gapCount,
      cpuCount: fixture.frameStats.cpuCount,
      frameGapP95UpperMs: percentile(fixture.frameStats.gapBins, fixture.frameStats.gapCount, 1),
      frameGapMaxMs: fixture.frameStats.gapMax,
      frameCpuP95UpperMs: percentile(fixture.frameStats.cpuBins, fixture.frameStats.cpuCount, 0.1),
      frameCpuMaxMs: fixture.frameStats.cpuMax,
      p95Method: '固定大小直方图，分别以 1ms 和 0.1ms 分箱，报告所在箱上界；不保存逐帧对象',
    } : null;
    const out = {
      simulationTick: q.live.state().simulationTick,
      state: q.live.state(), text: document.querySelector('#wzPlayStatus').textContent,
      artStatus: document.querySelector('#wzPlayArtStatus').textContent,
      seed: fixture.seed, seedCalls: fixture.seedCalls, inputs: fixture.inputs.slice(),
      events: { count: fixture.eventCount,
        rollingHash: fixture.eventHashA.toString(16).padStart(8, '0') + '-' + fixture.eventHashB.toString(16).padStart(8, '0'),
        types: { ...fixture.eventTypeCounts }, rng: fixture.rng },
      final: fixture.final, errors: fixture.errors.slice(), jobs: fixture.jobs.slice(), frameStats,
    };
    if (withVisual) {
      out.allEvents = fixture.allEvents.slice();
      out.decisionLog = fixture.decisionLog;
    }
    return out;
  }, withVisual);
}

function expectedInputShape() { return liveActions.map(([tick, key]) => [tick, tick, String(key), 'keydown']); }

function verifyFixture(result, full, withVisual) {
  assert.equal(result.seed, seed);
  assert.equal(result.seedCalls, 1, '每局必须只用固定种子覆盖一次随机种子生成');
  if (full) {
    assert.equal(result.simulationTick, 900);
    assert.equal(result.state.over?.reason, 'time');
    assert.match(result.text, /时间到/);
    assert.equal(result.final?.over?.reason, 'time');
    assert.equal(result.final?.hp?.length, 2);
    assert.equal(result.final?.focus?.length, 2);
    assert.equal(result.final?.pos?.length, 2);
    assert.deepEqual(result.inputs.map(({ scheduled, tick, key, type }) => [scheduled, tick, key, type]), expectedInputShape());
    assert.ok(result.events.count > 0);
    assert.equal(result.errors.length, 0);
    assert.equal(result.jobs.length, 0);
  } else {
    assert.ok(result.simulationTick >= smokeTicks || result.state.over, '短测应至少走到 120 步或完成对局');
    assert.ok(result.inputs.length > 0);
  }
  if (withVisual) {
    assert.ok(Array.isArray(result.allEvents) && result.allEvents.length === result.events.count);
    const ids = result.allEvents.map(event => event.eventId).filter(id => id != null);
    assert.equal(new Set(ids).size, ids.length, '视觉核验记录中的事件 ID 不应重复');
    assert.ok(Object.keys(result.events.types).length > 0);
    assert.ok(result.decisionLog.length > 0);
  } else assert.equal(result.allEvents, undefined);
}

async function preparePage(page, style) {
  await page.locator('[data-navkey="wzplay"]').click();
  await page.locator('#wzOppSel option[value="qa-dense"]').waitFor({ state: 'attached' });
  await page.locator('#wzOppSel').selectOption('qa-dense');
  await page.locator('#wzPlayArtStyle').selectOption(style);
  await page.evaluate(() => document.activeElement?.blur());
}

async function snapshotLive(page) {
  return page.evaluate(() => {
    const q = window.__resourceQa;
    const canvas = document.querySelector('#wzPlayCanvas');
    return { status: q.live.status(), sharedPool: q.pool.snapshot(), debug: q.live._debug(),
      canvas: { width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight } };
  });
}

function verifyResourceRelease(released) {
  const { sharedPool, debug, canvas } = released;
  const { metadata, transport } = debug.residency;
  const zeroValues = [canvas.width, canvas.height, sharedPool.imageBytes, sharedPool.responseBytes,
    sharedPool.activeLoads, sharedPool.leaseCount, sharedPool.requestCount, transport.inputBytes,
    transport.activeLoads, transport.queued, metadata.stageCache.retainedBytes,
    metadata.stageCache.constructingBytes, debug.variants.bytes];
  assert.deepEqual(zeroValues, Array(zeroValues.length).fill(0));
  assert.equal(released.status, 'destroyed');
  assert.deepEqual(debug.residency.faults, []);
}

async function runGame(page, row, style, { withMemory, full, withVisual }) {
  const game = { openingSamples: [], visualCaptures: [] };
  row.games.push(game);
  await installLiveFixture(page, { seed, actions: liveActions, visual: withVisual, visualTicks,
    eventLimit: full ? 900 : smokeTicks });
  game.driverStart = clock();
  await page.locator('#wzStartBtn').click();
  await page.evaluate(() => document.activeElement?.blur());
  await waitFor(page, () => ({ first: window.__resourceQa.first, error: window.__resourceQa.error }),
    state => !!(state.first || state.error), 60_000, '试玩未提交首帧');
  Object.assign(game, await page.evaluate(() => ({ start: window.__resourceQa.start, first: window.__resourceQa.first })));
  if (full) {
    await waitFor(page, () => ({ end: window.__resourceQa.end, paused: window.__resourceQa.paused, error: window.__resourceQa.error }),
      state => !!(state.end || state.paused || state.error), 210_000, '试玩未在规定时间内显示结局');
  } else {
    await waitFor(page, () => ({ tick: window.__resourceQa.live.state().simulationTick,
      end: window.__resourceQa.end, error: window.__resourceQa.error }),
    state => state.tick >= smokeTicks || state.end || state.error, 60_000, '短测试玩未达到 120 步');
  }
  Object.assign(game, await page.evaluate(() => ({ end: window.__resourceQa.end, ruleEnd: window.__resourceQa.ruleEnd,
    paused: window.__resourceQa.paused, error: window.__resourceQa.error })));
  assert.equal(game.error, null);
  assert.equal(game.paused, null);
  // Browser timestamps are ordered within Chrome. Node's driverStart is a
  // separate clock; the offline analysis brackets the between-clock offset.
  assert.ok(Number.isFinite(game.driverStart) && game.first > game.start);
  if (full) assert.ok(game.end >= game.ruleEnd && game.ruleEnd > game.first);
  if (withVisual) await page.evaluate(() => window.__task2WaitVisual());
  game.result = await readFixture(page, withVisual);
  verifyFixture(game.result, full, withVisual);
  assert.match(game.result.artStatus, style === 'pixel' ? /当前像素版/ : /当前手绘样例.*[1-9]\d*组手绘/);
  game.playMs = game.ruleEnd ? game.ruleEnd - game.first : clock() - game.first;
  game.speed = full && !withVisual ? 90_000 / game.playMs : null;
  game.frameStats = game.result.frameStats;
  game.rawCanvasCaptures = game.visualCaptures.slice();

  game.beforeLeave = await snapshotLive(page);
  const { sharedPool, debug } = game.beforeLeave;
  const { metadata, transport, faults } = debug.residency;
  assert.equal(sharedPool.maxBytes, 24 * MiB);
  assert.equal(metadata.stageCache.limitBytes, 2 * MiB);
  assert.equal(transport.maxInputBytes, 2 * MiB);
  assert.ok(sharedPool.peakImageBytes <= sharedPool.maxBytes);
  assert.ok(metadata.stageCache.peakBytes <= metadata.stageCache.limitBytes);
  assert.ok(transport.peakInputBytes <= transport.maxInputBytes);
  assert.deepEqual(faults, []);
  game.historyBeforeLeave = debug.snapshotStorage;
  if (full) assert.equal(game.historyBeforeLeave?.rows, 901);
  if (row.arm === 'candidate') {
    if (full) assert.equal(game.historyBeforeLeave?.rows, 901);
    else {
      assert.ok(game.historyBeforeLeave?.rows > 1);
      assert.ok(game.historyBeforeLeave?.archiveBytes > 0);
    }
    if (full) {
      assert.ok(game.historyBeforeLeave.archiveBytes > 0);
      assert.ok(game.historyBeforeLeave.cacheEntries <= 4);
      assert.ok(game.historyBeforeLeave.maxAppliedDeltas <= 15);
      assert.ok(game.historyBeforeLeave.reconstructionBufferBytes <= 2 * game.historyBeforeLeave.maxSnapshotBytes);
    }
  }

  await page.locator('[data-navkey="wzguide"]').click();
  await waitFor(page, () => {
    const q = window.__resourceQa;
    return q.live?.status() === 'destroyed' && q.pool?.snapshot().imageBytes === 0
      && q.pool.snapshot().activeLoads === 0 && q.pool.snapshot().requestCount === 0;
  }, Boolean, 20_000, '离场后资源池未清零');
  game.released = await snapshotLive(page);
  verifyResourceRelease(game.released);
  game.storageAfterDestroyWhileHeld = game.released.debug.snapshotStorage;
  if (full) assert.equal(game.storageAfterDestroyWhileHeld?.rows, 901,
    '现有 live destroy 不主动改写历史；保留旧 API 的测试引用时，历史应仍可读');
  game.releaseMarks = await page.evaluate(() => {
    const q = window.__resourceQa;
    const leave = q.leave;
    q.live = null;
    q.pool = null;
    q.frameStats = null;
    if (window.__task2RestoreLiveFixture) window.__task2RestoreLiveFixture();
    return { leave, discarded: performance.timeOrigin + performance.now(),
      playerReferenceCleared: q.live === null, poolReferenceCleared: q.pool === null,
      fixtureReferenceCleared: window.__liveFixture === null };
  });
  assert.deepEqual([game.releaseMarks.playerReferenceCleared, game.releaseMarks.poolReferenceCleared,
    game.releaseMarks.fixtureReferenceCleared], [true, true, true]);
  if (withMemory) await delay(releaseObservationMs);
}

function addSampleLoop(cdp, row) {
  let stopped = false;
  const sample = async () => {
    let due = clock();
    while (!stopped) {
      const before = clock();
      const heap = await cdp.send('Runtime.getHeapUsage');
      row.timeline.push([clock(), heap.usedSize, heap.backingStorageSize, heap.embedderHeapUsedSize, clock() - before]);
      due += memoryIntervalMs;
      if (due <= clock()) due = clock() + memoryIntervalMs;
      await delay(Math.max(0, due - clock()));
    }
  };
  const running = sample().catch(error => { row.errors.push(error.stack || error.message); });
  return async () => { stopped = true; await running; };
}

async function runRow(browser, service, { style, arm, mode, repetitions }) {
  const row = { style, arm, mode, games: [], timeline: [], errors: [], consoleErrors: [], requestFailures: [],
    navigations: [], heapColumns: ['epochMs', 'usedSize', 'backingStorageSize', 'embedderHeapUsedSize', 'sampleRequestDurationMs'],
    nearSampleColumns: ['epochMs', 'usedSize', 'sampleRequestDurationMs', 'label'],
    workload: { seed, opponent: '长局训练巫师（qa-dense）', spells: liveSpells,
      opponentSpells: liveOpponentSpells, actions: liveActions, movement: false } };
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  let cdp, stopSampling;
  try {
    await installApiFixtures(context, service);
    await installRenderVariant(context, service, arm, row);
    const page = await context.newPage();
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({
      path: new URL(request.url()).pathname, error: request.failure()?.errorText,
    }));
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) row.navigations.push(frame.url().replace(service.base, 'local')); });
    const pageInfo = await openVerifiedPage(page, service, row);
    row.visibilityState = pageInfo.visibility;
    row.chromePath = chromePath;
    const withMemory = mode === 'memory';
    if (withMemory) cdp = await context.newCDPSession(page);
    await attachObserver(page, cdp, row, withMemory);
    if (mode === 'visual') {
      // The hash callback is external to the page; only compact event frames are retained in this no-heap run.
      row.memorySampling = false;
    }
    await page.locator('[data-navkey="wzplay"]').click();
    await page.locator('#wzOppSel[data-loaded="1"]').waitFor({ state: 'attached' });
    await setDenseOpponent(page);
    if (withMemory) stopSampling = addSampleLoop(cdp, row);
    for (let i = 0; i < repetitions; i++) {
      if (withMemory) {
        const idleStart = i === 0 ? clock() : row.games[i - 1].releaseMarks.discarded;
        const alreadyIdle = clock() - idleStart;
        if (alreadyIdle < idleBeforeFirstGameMs) await delay(idleBeforeFirstGameMs - alreadyIdle);
      }
      await preparePage(page, style);
      await runGame(page, row, style, { withMemory, full: mode !== 'smoke', withVisual: mode === 'visual' });
      console.log(`[${mode}] ${style} ${arm} 第 ${i + 1}/${repetitions} 局完成：${row.games.at(-1).result.simulationTick} 步`);
    }
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.consoleErrors, []);
    assert.deepEqual(row.requestFailures.filter(item => item.error !== 'net::ERR_ABORTED'), []);
    assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), 1);
    row.navigationCount = await page.evaluate(() => performance.getEntriesByType('navigation').length);
    if (withMemory) {
      const gaps = row.timeline.slice(1).map((sample, i) => sample[0] - row.timeline[i][0]).sort((a, b) => a - b);
      row.sampleGapP95Ms = gaps[Math.ceil(gaps.length * 0.95) - 1];
      row.sampleGapMaxMs = gaps.at(-1);
    }
  } catch (error) {
    error.partialRow = row;
    throw error;
  } finally {
    if (stopSampling) await stopSampling();
    if (cdp) await cdp.detach();
    await context.close();
  }
  return row;
}

function persistCheckpoint(outputDir, run, row) {
  const checkpoint = { ...run, completed: false, checkpoint: true, checkpointAt: new Date().toISOString(), rows: [row] };
  const file = path.join(outputDir, `checkpoint-${run.mode}-${row.style}-${row.arm}-${Date.now()}.json.gz`);
  fs.writeFileSync(file, gzipSync(JSON.stringify(checkpoint)), { flag: 'wx' });
  return path.relative(root, file).replaceAll('\\', '/');
}

async function keepRow(outputDir, run, row) {
  run.rows.push(row);
  const rawPath = persistCheckpoint(outputDir, run, row);
  console.log(`本组原始数据已写入：${rawPath}`);
}

async function runSmoke(browser, service, outputDir, run) {
  const rows = [];
  for (const arm of ['original', 'candidate']) {
    const row = await runRow(browser, service, { style: 'pixel', arm, mode: 'smoke', repetitions: 1 });
    rows.push(row);
    await keepRow(outputDir, run, row);
  }
  assert.equal(rows[0].games[0].result.seed, rows[1].games[0].result.seed);
  assert.equal(rows[0].games[0].result.events.rollingHash, rows[1].games[0].result.events.rollingHash);
  assert.deepEqual(rows[0].games[0].result.inputs, rows[1].games[0].result.inputs);
  return { rows };
}

async function runMemory(browser, service, style, outputDir, run) {
  const order = style === 'pixel' ? ['original', 'candidate'] : ['candidate', 'original'];
  const rows = [];
  for (const arm of order) {
    const row = await runRow(browser, service, { style, arm, mode: 'memory', repetitions: 2 });
    rows.push(row);
    await keepRow(outputDir, run, row);
    console.log(`已完成 ${style} ${arm} 两局；释放后 20 秒自然观察已完成。`);
  }
  return { rows };
}

async function runVisual(browser, service, style, outputDir, run) {
  const order = style === 'pixel' ? ['original', 'candidate'] : ['candidate', 'original'];
  const rows = [];
  for (const arm of order) {
    const row = await runRow(browser, service, { style, arm, mode: 'visual', repetitions: 1 });
    rows.push(row);
    await keepRow(outputDir, run, row);
    console.log(`[visual] 已完成 ${style} ${arm}：保存了完整事件对象和关键帧画布哈希。`);
  }
  return { rows };
}
function pidExited(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
}

async function main() {
  const mode = smoke ? 'smoke' : visual ? 'visual' : 'memory';
  const outputDir = path.join(__dirname, 'raw');
  fs.mkdirSync(outputDir, { recursive: true });
  const run = { task: 'wizard-live-snapshot-history-task2', mode, started: new Date().toISOString(),
    commit: require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    branch: require('node:child_process').execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim(),
    chrome: null, seed, viewport: { width: 1280, height: 1000, deviceScaleFactor: 1 },
    memoryIntervalMs: mode === 'memory' ? memoryIntervalMs : null, sampling: mode === 'memory',
    screenshot: false, manualGc: false, heapSnapshot: false, rows: [], cleanup: {}, workload: {
      opponent: '长局训练巫师（qa-dense）', spells: liveSpells, opponentSpells: liveOpponentSpells,
      actions: liveActions, movement: false, repetitions: mode === 'memory' ? 2 : 1,
      visualTicks: mode === 'visual' ? visualTicks : [],
    } };
  const cleanup = [];
  let service, browser, browserPids = [];
  try {
    service = await startApp({ after: fn => cleanup.push(fn) });
    assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
    assert.match(path.basename(service.dir), /^claw-retirement-/);
    browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--enable-precise-memory-info'] });
    run.chrome = browser.version();
    const browserCdp = await browser.newBrowserCDPSession();
    browserPids = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo
      .filter(info => info.type === 'browser').map(info => info.id);
    run.graphics = (await browserCdp.send('SystemInfo.getInfo')).gpu;
    await browserCdp.detach();
    const selectedStyles = smoke ? ['pixel'] : artArg ? [artArg] : styles;
    if (smoke) {
      await runSmoke(browser, service, outputDir, run);
    } else {
      for (const style of selectedStyles) {
        if (visual) await runVisual(browser, service, style, outputDir, run);
        else await runMemory(browser, service, style, outputDir, run);
        console.log(`完成 ${style} ${mode} 阶段；该阶段采用单车道，没有并行启动其他浏览器页。`);
      }
    }
    run.completed = true;
  } catch (error) {
    if (error.partialRow && !run.rows.includes(error.partialRow)) run.rows.push(error.partialRow);
    run.failure = error.stack || error.message;
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    for (const stop of cleanup.reverse()) await stop();
    if (service) run.cleanup = { serverExited: pidExited(service.pid), temporaryDatabaseRemoved: !fs.existsSync(service.dir),
      chromeExited: browserPids.length > 0 && browserPids.every(pidExited) };
    run.finished = new Date().toISOString();
    const label = mode === 'smoke' ? 'smoke' : mode === 'visual' ? 'visual-' + (artArg || 'both') : 'memory-' + (artArg || 'both');
    const output = path.join(outputDir, label + '-' + Date.now() + '.json.gz');
    fs.writeFileSync(output, gzipSync(JSON.stringify(run)), { flag: 'wx' });
    console.log(JSON.stringify({ output, completed: !!run.completed, failure: run.failure,
      cleanup: run.cleanup, rows: run.rows.map(row => ({ style: row.style, arm: row.arm,
        games: row.games.map(game => ({ tick: game.result?.simulationTick, speed: game.speed,
          openingSamples: game.openingSamples?.length, history: game.historyBeforeLeave })) })) }, null, 2));
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
