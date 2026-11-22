'use strict';

// Isolated browser diagnostic for the current streamed player candidate.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root = path.resolve(__dirname, '../..');
const argument = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const revision = argument('revision');
if (revision) assert.match(revision, /^[0-9a-f]{7,40}$/);
const layouts = {
  desktop: { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 },
  narrow: { viewport: { width: 390, height: 884 }, deviceScaleFactor: 2 },
};
const layout = argument('layout');
if (layout) assert.ok(Object.hasOwn(layouts, layout), `Unknown viewport layout: ${layout}`);
const { startApp } = require('../../test/helpers/app');
const { captureReplay, makeDenseScenario, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const index = require('../../games/wizard/public/resource-index');

const modules = ['resource-codec', 'frame-residency', 'bounded-transport', 'resource-index', 'streamed-assets'];
if (process.argv.includes('--staged')) modules.splice(modules.indexOf('streamed-assets'), 0, 'stage-index');
const historyModule = process.argv.includes('--history') ? ['snapshot-history'] : [];
const sourceNames = ['visual', ...modules, 'assets', ...historyModule, 'presentation', 'director', 'render', 'app'];
const replaced = ['motion', 'effects', 'handpainted'];
const script = name => `<script src="/games/wizard/${name}.js"></script>`;
const dense = makeVisualReplay(makeDenseScenario({ maxTicks: 900, leftSeat: 'b', seed: 5 }).replay, { presetA: 1, presetB: 2 });
let replay = dense;
assert.equal(replay.ticks, 900);
assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
for (const ids of Object.values(replay.spells)) {
  assert.equal(new Set(ids).size, 6);
  for (const level of [1, 2, 3]) assert.equal(ids.filter(id => Book.book(2)[id].level === level).length, 2);
}

function readSources() {
  return Object.fromEntries(sourceNames.map(name => {
    const file = `games/wizard/public/${name}.js`;
    const source = revision ? execFileSync('git', ['show', revision + ':' + file], {cwd: root, maxBuffer: 16 * 1024 * 1024}) : fs.readFileSync(path.join(root, file));
    return [name, source];
  }));
}
const sources = readSources();
// Change only the script buffers served by the diagnostic. Missing or ambiguous
// anchors fail loudly when the runtime limit definitions change.
const experimentOverride = {};
function patchOnce(name, from, to) {
  const source = sources[name].toString('utf8');
  const at = source.indexOf(from);
  assert.ok(at >= 0 && source.indexOf(from, at + 1) < 0, `${name}: expected exactly one "${from}"`);
  sources[name] = Buffer.from(source.slice(0, at) + to + source.slice(at + from.length));
}
const poolMiB = argument('pool-mib');
if (poolMiB !== undefined) {
  assert.match(poolMiB, /^(8|16|24|32)$/);
  patchOnce('frame-residency', 'maxBytes = 8 * MiB,', `maxBytes = ${poolMiB} * MiB,`);
  patchOnce('frame-residency', 'maxBytes > 8 * MiB', `maxBytes > ${poolMiB} * MiB`);
  experimentOverride.poolMiB = Number(poolMiB);
}
const stageKiB = argument('stage-kib');
if (stageKiB !== undefined) {
  assert.match(stageKiB, /^(512|2048)$/);
  patchOnce('streamed-assets', 'options.stageCacheBytes ?? 512 * 1024;', `options.stageCacheBytes ?? ${stageKiB} * 1024;`);
  patchOnce('streamed-assets', 'stageLimit > 512 * 1024', `stageLimit > ${stageKiB} * 1024`);
  experimentOverride.stageKiB = Number(stageKiB);
}
const prefetch = argument('prefetch');
if (prefetch !== undefined) {
  assert.match(prefetch, /^(off|next)$/);
  assert.ok(modules.includes('stage-index') && historyModule.length && process.argv.includes('--long-only'));
  experimentOverride.prefetch = prefetch;
  if (prefetch === 'next') {
    require('../巫师对决按需加载与上限调整_2026-11-22/prefetch/browser-patch.cjs').install(patchOnce);
  }
}
const sourceDigests = () => Object.fromEntries(Object.entries(sources).map(([name, source]) =>
  [name, crypto.createHash('sha256').update(source).digest('hex')]));
const report = {
  diagnosticOnly: true, resourcesAccepted: false, artAccepted: false,
  started: new Date().toISOString(), resourceVersion: index.version,
  sourceDigests: sourceDigests(), replay: { ticks: replay.ticks, leftSeat: replay.leftSeat, endHash: replay.endHash, spells: replay.spells },
  revision: revision || 'working-tree-snapshot', cases: [], errors: [], cleanup: {},
  heapTimelineColumns: ['epochMs', 'usedSize', 'backingStorageSize', 'embedderHeapUsedSize'],
};
report.indices = {
  runtime: {rawBytes:sources['resource-index'].length, estimatedRetainedBytes:index.metadataBounds.indexBytes},
  stages: sources['stage-index'] ? {rawBytes:sources['stage-index'].length,
    estimatedRetainedBytes:require('../../games/wizard/public/stage-index').metadataBounds.indexBytes} : null,
};
report.unmeasured = ['browser compositor cache and independent GPU allocation/release, including driver copies; not measured by the page or the JS heap API'];
report.experimentOverride = Object.keys(experimentOverride).length ? experimentOverride : null;
report.model = { extraImageCopyBytes:8*1024**2, extraCanvasCopyBytes:{compact:2560*1440*4, standard:3840*2160*4}, frameVariantsAndExtraCopy:[2*1024**2,2*1024**2],
  auxiliaryLimitBytes:6*1024**2, compactLimitBytes:64*1024**2, standardLimitBytes:96*1024**2 };

const rawReopens = process.argv.find(arg => arg.startsWith('--reopens='));
const reopens = rawReopens == null ? 1 : Number(rawReopens.slice('--reopens='.length));
assert.ok(Number.isInteger(reopens) && reopens >= 1 && reopens <= 20);
let output;
const summary = { id: 1, name: '本机巫师甲', currentVersion: 1, status: 'published', rp: 100, wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };

async function install(context, service) {
  for (const [name, source] of Object.entries(sources)) {
    await context.route(service.base + '/games/wizard/' + name + '.js', route => route.fulfill({ contentType: 'text/javascript', body: source }));
  }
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
      if (historyModule.length) html = html.replace(script('presentation'), [...historyModule, 'presentation'].map(script).join('\n'));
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
    const monitor = window.__resourceQa = {
      player: null, frame: null, resources: null, created: 0, frames: 0, errors: [],
      liveStarts: 0, liveFrame: null,
      fetches: { png: { total: 0, urls: new Set() }, json: { total: 0, urls: new Set() } },
    };
    const mark = label => {
      if (monitor.phase && monitor.phase[label] == null) monitor.phase[label] = { time: performance.now(), wallMs: Date.now(), usedJSHeapSize: performance.memory?.usedJSHeapSize ?? null };
    };
    const assets = window.WizardAssets;
    window.WizardAssets = { ...assets, prepare(...args) {
      mark('trackCompleteBeforeAssets');
      return assets.prepare(...args);
    } };
    const fetch = window.fetch;
    window.fetch = function(input, ...args) {
      const url = typeof input === 'string' ? input : input.url;
      if (url?.includes('/resources/')) {
        const kind = url.endsWith('.png') ? 'png' : url.endsWith('.json') ? 'json' : null;
        if (kind) {
          mark(kind === 'png' ? 'firstImageFetch' : 'firstMetadataFetch');
          monitor.fetches[kind].total++;
          monitor.fetches[kind].urls.add(url);
        }
      }
      return fetch.call(this, input, ...args);
    };
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, options, hooks) {
      monitor.liveStarts++;
      monitor.liveFrame = null;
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
      monitor.end = null;
      monitor.firstFrameMs = null;
      monitor.phase = {};
      mark('playerCreation');
      const start = performance.now();
      monitor.player = render.createReplay(canvas, payload, {
        ...hooks,
        onFrame(frame) {
          monitor.firstFrameMs ??= performance.now() - start;
          mark('firstCommittedFrame');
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
        onEnd(end) {
          monitor.end = { over: end.over, integrityOk: end.integrityOk };
          hooks.onEnd?.(end);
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

async function measureWholeMatch(page, cdp, idle) {
  await page.evaluate(() => {
    const q = window.__resourceQa;
    q.player.pause();
    q.player.seek(0);
  });
  await page.waitForFunction(() => window.__resourceQa.frame?.sceneMs === 0 && !window.__resourceQa.resources.pending);
  const started = Date.now();
  const heap = await measure(cdp, async () => {
    await page.evaluate(prefetchMode => {
      const q = window.__resourceQa;
      if (document.visibilityState !== 'visible') throw Error('Playback document is not visible');
      q.sample = { cpu: [], gaps: [], waits: [], last: null };
      q.player.setSpeed(1);
      if (prefetchMode) q.prefetch = { mode: prefetchMode, jobs: 0, stages: 0, images: 0, skips: 0, failures: [], examples: [],
        sampleCpuMs: [] };
      q.player.play();
    }, prefetch);
    await page.waitForFunction(() => window.__resourceQa.frame?.phase === 'ended' || window.__resourceQa.errors.length > 0, null, {timeout: 360_000, polling: 500});
  }, 100);
  const samples = await page.evaluate(() => {
    const q = window.__resourceQa;
    const {cpu, gaps, waits} = q.sample;
    const quantile = a => a.length ? a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1] : null;
    q.sample = null;
    return { frames: cpu.length, cpuP95Ms: quantile(cpu), paintGapP95Ms: quantile(gaps), coldSteps: waits.length,
      ...(q.prefetch ? { prefetch: q.prefetch, coldWaitTotalMs: waits.reduce((sum, ms) => sum + ms, 0),
        paintGapMaxMs: Math.max(...gaps) } : {}),
      coldWaitP95Ms: quantile(waits), end: q.frame, endTick: q.player.endTick(), result: q.end,
      fetches: Object.fromEntries(Object.entries(q.fetches).map(([kind, c]) => [kind, { total: c.total, unique: c.urls.size }])),
      speed: q.player.speed(), visibility: document.visibilityState,
      resultText: document.querySelector('#wzRpResult').textContent, errors: q.errors };
  });
  assert.equal(samples.end.phase, 'ended');
  assert.equal(samples.endTick, 900);
  assert.equal(samples.end.sceneMs, 90_000);
  assert.equal(samples.end.tailMs, 1_200);
  assert.ok(samples.frames >= 900, 'continuous playback drew fewer than 900 frames');
  assert.equal(samples.speed, 1);
  assert.equal(samples.visibility, 'visible');
  assert.equal(samples.result?.over?.winner, replay.winner);
  assert.equal(samples.result?.over?.reason, replay.reason);
  assert.equal(samples.result?.integrityOk, true);
  assert.match(samples.resultText, /与记录一致/);
  assert.deepEqual(samples.errors, []);
  return { ...samples, wallMs: Date.now() - started, heap, jsPeakDeltaFromIdle: heap.peak.usedSize - idle };
}

async function verifyCanvas(page, viewport, dpr) {
  const rows = [];
  // Exercise native fullscreen and explicit user quality selection. Changing CSS
  // width here is a fixture to test exact backing sizes independently of shell padding.
  const canvas = page.locator('#wzReplayCanvas');
  await page.locator('#wzRpFull').click();
  await page.waitForFunction(() => document.fullscreenElement || document.querySelector('.wz-pseudo-full'));
  const fullscreenMode = await page.evaluate(() => document.fullscreenElement ? 'native' : 'viewport');
  try {
    for (const cssWidth of [960, 1280, 1920]) {
      await canvas.evaluate((node, width) => {
        node.style.setProperty('width', width + 'px', 'important');
        node.style.setProperty('max-width', 'none', 'important');
        node.style.setProperty('flex-shrink', '0', 'important');
        node.style.setProperty('box-sizing', 'content-box', 'important');
      }, cssWidth);
      for (const compact of [true, false]) {
        await page.locator('#wzRpLow').evaluate((node, value) => {
          node.checked = value;
          node.dispatchEvent(new Event('change', {bubbles: true}));
        }, compact);
        const tier = compact ? 'compact' : 'standard';
        await page.waitForFunction(({cssWidth, tier}) => {
          const q = window.__resourceQa;
          return document.querySelector('#wzReplayCanvas').clientWidth === cssWidth && q.player._debug().canvas.budgetTier === tier && !q.resources.pending;
        }, {cssWidth, tier}, {timeout: 3000}).catch(async error => {
          const actual = await state(page);
          throw Error('Canvas fixture ' + JSON.stringify({cssWidth, tier, fullscreenMode, actual:actual.canvas, debug:actual.debug.canvas}) + ': ' + error.message);
        });
        const debug = (await state(page)).debug.canvas;
        const expected = Math.min(compact ? 2560 : 3840, Math.round(cssWidth * dpr));
        assert.deepEqual([debug.width, debug.height], [expected, Math.round(expected * 360 / 640)]);
        rows.push({cssWidth, deviceScaleFactor:dpr, viewport, fullscreenMode, ...debug});
      }
    }
  } finally {
    await canvas.evaluate(node => { for (const property of ['width','max-width','flex-shrink','box-sizing']) node.style.removeProperty(property); });
    if (fullscreenMode === 'native') await page.evaluate(() => document.exitFullscreen());
    else await page.locator('#wzRpFull').click();
  }
  return rows;
}

async function verifySlowAndFailure(page, row, style) {
  const frameUrl = '**/games/wizard/resources/**/frames/*.png';
  const qState = () => page.evaluate(async () => {
    const q = window.__resourceQa;
    const canvas = document.querySelector('#wzReplayCanvas');
    const image = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canvas.toDataURL()));
    const pixels = Array.from(new Uint8Array(image), byte => byte.toString(16).padStart(2, '0')).join('');
    return {committed:q.frame?.mediaMs, frames:q.frames, pending:q.resources?.pending, errors:q.errors.slice(), pixels};
  });
  await openReplay(page, style);
  await page.evaluate(() => window.__resourceQa.player.pause());
  await page.waitForFunction(() => !window.__resourceQa.resources.pending);
  const before = await qState();
  let unblock, first;
  const held = new Promise(resolve => { unblock = resolve; });
  const started = new Promise(resolve => { first = resolve; });
  const slow = async route => {
    first(true);
    await held;
    await route.continue().catch(() => {});
  };
  await page.route(frameUrl, slow);
  let during, after;
  try {
    await page.evaluate(() => window.__resourceQa.player.seekTime(12_500));
    assert.ok(await Promise.race([started, delay(2500).then(() => false)]), 'cold seek did not issue a PNG request');
    await delay(180);
    during = await qState();
    assert.equal(during.pending, true);
    assert.equal(during.committed, before.committed);
    assert.equal(during.pixels, before.pixels, 'slow load changed the displayed canvas before committing');
    await page.evaluate(() => {
      const player = window.__resourceQa.player;
      player.seekTime(3_200); player.seekTime(22_200); player.seekTime(5_500);
    });
  } finally {
    unblock();
    await page.unroute(frameUrl, slow);
  }
  await page.waitForFunction(() => window.__resourceQa.frame.sceneMs === 5_500 && !window.__resourceQa.resources.pending);
  after = await qState();
  assert.notEqual(after.pixels, before.pixels, 'last seek did not change displayed pixels');
  const initialImages = row.first.sharedPool.images;
  const image = initialImages.find(item => item.url.includes('/frames/') && (style === 'pixel' || item.size[1] > 100));
  assert.ok(image);
  await page.locator('[data-navkey="wzplay"]').click();
  await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
  const url = new URL(image.url, page.url()).href;
  let injected = 0;
  const failing = async route => {
    if (injected++) return route.continue();
    return route.fulfill({ status: 404, body: 'isolated missing image' });
  };
  await page.route(url, failing);
  try { await openReplay(page, style); }
  finally { await page.unroute(url, failing); }
  const fallback = await state(page);
  assert.ok(injected > 0 && fallback.debug.residency.faults.length > 0);
  assert.ok(fallback.debug.residency.faults.some(fault => fault.group.startsWith('wizard:')));
  await page.locator('[data-navkey="wzplay"]').click();
  return { slow: { before, during, after, lastTargetSceneMs: 5500 }, missing: { url:image.url, injected, faults:fallback.debug.residency.faults,
    position:fallback.position, ready:fallback.resources.ready, assetMode: fallback.debug.assetMode } };
}

async function state(page) {
  return page.evaluate(() => {
    const q = window.__resourceQa;
    const canvas = document.querySelector('#wzReplayCanvas');
    return {
      frames: q.frames, firstFrameMs: q.firstFrameMs, position: q.frame, resources: q.resources,
      openingPhases: q.phase,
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

async function measure(cdp, action, interval = 8) {
  const initial = await cdp.send('Runtime.getHeapUsage');
  const peak = { ...initial };
  let samples = 0;
  const timeline = [];
  let sampling = true;
  function take(usage) {
    samples++;
    timeline.push([Date.now(), usage.usedSize, usage.backingStorageSize ?? null, usage.embedderHeapUsedSize ?? null]);
    for (const [key, value] of Object.entries(usage)) peak[key] = Math.max(peak[key] ?? 0, value);
  }
  const sampler = (async () => {
    while (sampling) {
      take(await cdp.send('Runtime.getHeapUsage'));
      await delay(interval);
    }
  })();
  try { await action(); }
  finally { sampling = false; await sampler; }
  const last = await cdp.send('Runtime.getHeapUsage');
  take(last);
  return { initial, peak, last, samples, jsPeakDelta: peak.usedSize - initial.usedSize, timeline };
}

async function openReplay(page, style = 'handpainted') {
  const previous = await page.evaluate(() => window.__resourceQa.created);
  await page.locator('[data-navkey="wzmybot"]').click();
  await page.locator('#wzGoDetail').click();
  await page.locator('[data-wz-detail-tab="matches"]').click();
  await page.locator('#wzRpArtStyle').evaluate((select, value) => { select.value = value; }, style);
  await page.locator('[data-wz-replay="local900"]').click();
  await page.waitForFunction(previous => {
    const q = window.__resourceQa;
    return q.errors.length || (q.created === previous + 1 && q.frames > 0 && q.resources?.ready && q.player?.status() !== 'destroyed');
  }, previous, { timeout: 12_000 });
  const opened = await state(page);
  assert.deepEqual(opened.errors, []);
  if (historyModule.length) assert.equal(opened.debug.snapshotStorage.rows, replay.ticks + 1);
}

// Isolate pixel readback from performance measurements. Seek in reverse as
// well as forward, on real recorded reflection and knockback boundaries.
async function checkEventFrames(browser, service, layoutName) {
  const {makeInteractionScenarios} = require('../../test/helpers/wizard-full-scenarios');
  const {replayFor} = require('../../test/helpers/wizard-presentation-storage');
  const interactions = makeInteractionScenarios({leftSeat: 'b'});
  const moving = replayFor('knock900', 'b');
  const cases = [
    ['reflection', interactions.shieldReflection, ['blocked', 'reflect', 'hit']],
    ['wall', interactions.wallKnockback, ['release', 'hit', 'entityEnd']],
    ['knockback', {replay: moving, events: captureReplay(moving).events}, ['release', 'hit']],
  ];
  for (const [id, match, types] of cases) {
    replay = makeVisualReplay(match.replay);
    assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
    const row = {id, layout: layoutName, endHash: replay.endHash, ticks: replay.ticks, frames: [], errors: []};
    report.cases.push(row);
    const context = await browser.newContext(layouts[layoutName]);
    try {
      await install(context, service);
      const page = await context.newPage();
      page.on('pageerror', e => row.errors.push(e.message));
      await page.goto(service.base + '/g/wizard', {waitUntil: 'networkidle'});
      await instrument(page);
      await openReplay(page);
      const start = await page.evaluate(() => {
        const q = window.__resourceQa;
        q.player.setSpeed(2);
        q.player.play();
        return q.frame.mediaMs;
      });
      await page.waitForFunction(from => window.__resourceQa.frame.mediaMs > from + 300, start);
      row.playedAtSpeed = await page.evaluate(() => {
        const q = window.__resourceQa;
        q.player.pause();
        return q.player.speed();
      });
      assert.equal(row.playedAtSpeed, 2);
      await page.waitForFunction(() => !window.__resourceQa.resources.pending);
      for (const type of types.slice().reverse()) {
        const event = match.events.find(e => e.type === type);
        assert.ok(event, id + ' requires ' + type);
        if (id === 'knockback' && type === 'hit') assert.notDeepEqual(event.beforePos, event.afterPos);
        const old = await page.evaluate(id => {
          const q = window.__resourceQa, frames = q.frames;
          q.player.seekEvent(id);
          return frames;
        }, event.eventId);
        await page.waitForFunction(old => window.__resourceQa.frames > old && !window.__resourceQa.resources.pending, old);
        const anchor = await page.evaluate(() => window.__resourceQa.frame.mediaMs);
        for (const offset of [1, -1, 0]) {
          await page.evaluate(ms => window.__resourceQa.player.seekMedia(ms), anchor + offset);
          await page.waitForFunction(ms => Math.abs(window.__resourceQa.frame.mediaMs - ms) < 0.001 && !window.__resourceQa.resources.pending, anchor + offset);
          const observed = await page.evaluate(async () => {
            const q = window.__resourceQa, c = document.getElementById('wzReplayCanvas');
            const bytes = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            return {position: q.frame, width: c.width, height: c.height, faults: q.player._debug().residency.faults,
              pixels: Array.from(sha, n => n.toString(16).padStart(2, '0')).join('')};
          });
          assert.deepEqual(observed.faults, []);
          row.frames.push({type, eventId: event.eventId, offset, ...observed});
          if (offset === 0 && ((id === 'reflection' && type === 'reflect') || (id === 'knockback' && type === 'hit'))) {
            await page.screenshot({ path: path.join(output, `${id}-${type}-${layoutName}.png`) });
          }
        }
      }
      assert.deepEqual(row.errors, []);
    } finally { await context.close(); }
  }
}

async function runCase(browser, service, viewport, deviceScaleFactor, id, style = 'handpainted', fixture = null) {
  const row = { id, viewport, deviceScaleFactor, errors: [], consoleErrors: [], requestFailures: [], responses: {}, reopens: [] };
  replay = fixture?.replay || dense;
  const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const {events} = captureReplay(replay);
  row.fixture = { style, selection: fixture?.selection, releases: fixture?.releases, endHash: replay.endHash, ticks: replay.ticks,
    leftSeat: replay.leftSeat, winner: replay.winner, reason: replay.reason, hp: replay.hp, spells: replay.spells, appearances: replay.appearances,
    eventCount: events.length, eventsSha256: digest(events), decisionsSha256: digest(replay.decisionLog), randomSha256: digest(replay.rngLog),
    logSha256: digest([replay.decisionLog, replay.rngLog]) };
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
    row.idlePageHeap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    row.openingHeap = await measure(cdp, () => openReplay(page, style));
    row.first = await state(page);
    console.log(JSON.stringify({event:'first-frame', id, endHash:replay.endHash, jsPeakDelta:row.openingHeap.jsPeakDelta,
      peakBytes:row.openingHeap.peak.usedSize, firstFrameMs:row.first.firstFrameMs, metadata:row.first.debug.residency.metadata}));
    assert.deepEqual(row.first.names, ['本机巫师乙', '本机巫师甲']);
    await page.evaluate(() => window.__resourceQa.player.pause());
    await page.waitForFunction(() => window.__resourceQa.resources?.pending === false);

    if (process.argv.includes('--long-only')) {
      row.longPlayback = await measureWholeMatch(page, cdp, row.openingHeap.initial.usedSize);
      row.afterLong = await state(page);
      console.log(JSON.stringify({ event: 'end-of-replay', id, result: row.longPlayback.result, wallMs: row.longPlayback.wallMs,
        jsPeakDeltaFromIdle: row.longPlayback.jsPeakDeltaFromIdle }));
      await page.screenshot({ path: path.join(output, `${id}-final.png`) });
      await page.locator('[data-navkey="wzplay"]').click();
      await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
      const released = await state(page);
      assert.equal(released.status, 'destroyed');
      assert.deepEqual([released.canvas.width, released.canvas.height], [0, 0]);
      row.reopens.push({ count: 1, released, heap: await cdp.send('Runtime.getHeapUsage') });
      assert.deepEqual(row.errors, []);
      assert.deepEqual(row.consoleErrors, []);
      assert.deepEqual(row.requestFailures.filter(request => request.error !== 'net::ERR_ABORTED'), []);
      return;
    }

    row.seekHeap = await measure(cdp, async () => {
      await page.evaluate(() => {
        const player = window.__resourceQa.player;
        player.seekTime(1200);
        player.seekTime(11_000);
        player.seekTime(5500);
      });
      await page.waitForFunction(() => window.__resourceQa.frame?.sceneMs === 5500 && !window.__resourceQa.resources?.pending);
    });
    row.seek = await state(page);
    assert.equal(row.seek.position.sceneMs, 5500);
    await page.screenshot({ path: path.join(output, `${id}-replay.png`) });

    row.switchHeap = await measure(cdp, async () => {
      await page.locator('#wzRpArtStyle').selectOption(style === 'pixel' ? 'handpainted' : 'pixel');
      await page.waitForFunction(() => window.__resourceQa.created === 2 && window.__resourceQa.frames > 0 && window.__resourceQa.resources?.ready);
    });
    row.switch = await state(page);
    assert.equal(row.switch.position.sceneMs, 5500);
    assert.deepEqual(row.switch.errors, []);
    row.playback = await measurePlayback(page);
    assert.ok(row.playback.endMediaMs > row.playback.startMediaMs);
    if (process.argv.includes('--extended')) {
      await page.evaluate(() => window.__resourceQa.player.pause());
      if (style === 'pixel') row.fullscreen = await verifyCanvas(page, viewport, deviceScaleFactor);
    }

    for (let count = 1; count <= reopens; count++) {
      await page.locator('[data-navkey="wzplay"]').click();
      if ([1, 10, 20].includes(count)) {
        await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
        const released = await state(page);
        assert.ok(released.frames > 0);
        assert.equal(released.status, 'destroyed');
        if (historyModule.length) assert.equal(released.debug.snapshotStorage, null);
        const stages = released.debug.residency?.metadata.stageCache;
        if (stages) {
          assert.equal(stages.retainedBytes, 0);
          assert.equal(stages.constructingBytes, 0);
        }
        assert.equal(released.sharedPool.imageBytes, 0);
        assert.equal(released.sharedPool.activeLoads, 0);
        assert.equal(released.debug.residency?.transport.inputBytes, 0);
        assert.deepEqual([released.canvas.width, released.canvas.height], [0, 0]);
        row.reopens.push({ count, released, heap: await cdp.send('Runtime.getHeapUsage') });
      }
      if (count < reopens) await openReplay(page, style);
    }
    if (process.argv.includes('--extended')) {
      if (process.argv.includes('--long') && !id.startsWith('historical')) {
        await openReplay(page, style);
        row.longPlayback = await measureWholeMatch(page, cdp, row.openingHeap.initial.usedSize);
        row.afterLong = await state(page);
        await page.locator('[data-navkey="wzplay"]').click();
      }
      if (!id.startsWith('historical')) row.stress = await verifySlowAndFailure(page, row, style);
    }
    row.live = await verifyLive(page);
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.consoleErrors.filter(msg => !row.stress || !msg.includes('404')), []);
    assert.deepEqual(row.requestFailures.filter(x => !Object.hasOwn(x, 'error') || !/ERR_ABORTED/.test(x.error)), []);
  } finally { await context.close(); }
}

async function main() {
  const cleanup = [];
  const outputParent = path.join(root, '.superpowers/sdd/2026-11-17-wizard-handpainted-resource-repair-plan');
  fs.mkdirSync(outputParent, { recursive: true });
  output = fs.mkdtempSync(path.join(outputParent, 'chrome-player-'));
  let service, browser;
  let chromeProcessIds = [];
  try {
    const previous = argument('after-report');
    if (previous) {
      assert.match(previous, /^chrome-player-[a-zA-Z0-9]+$/);
      const done = path.join(path.dirname(output), previous, 'result.json');
      const deadline = Date.now() + 20 * 60_000;
      while (!fs.existsSync(done)) {
        if (Date.now() > deadline) throw Error('Prior Chrome session has not completed');
        await delay(500);
      }
    }
    service = await startApp({ after: run => cleanup.push(run) });
    assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
    assert.match(path.basename(service.dir), /^claw-retirement-/);
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
      args: ['--enable-precise-memory-info'] });
    report.chrome = browser.version();
    const browserCdp = await browser.newBrowserCDPSession();
    chromeProcessIds = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo.filter(info => info.type === 'browser').map(info => info.id);
    const {gpu} = await browserCdp.send('SystemInfo.getInfo');
    report.graphicsContext = { renderer: gpu.auxAttributes?.glRenderer ?? null,
      canvas2d: gpu.featureStatus?.['2d_canvas'] ?? null, compositing: gpu.featureStatus?.gpu_compositing ?? null };
    await browserCdp.detach();
    report.processes = { server: service.pid, chrome: chromeProcessIds };
    if (process.argv.includes('--event-frames')) {
      for (const name of layout ? [layout] : process.argv.includes('--both-viewports') ? Object.keys(layouts) : ['desktop']) {
        await checkEventFrames(browser, service, name);
      }
      report.completed = true;
      return;
    }
    const { workload } = require('./chrome-legal-loadouts.cjs');
    const matrix = process.argv.includes('--opening-order') ? [
      ['pixel', workload(index, 'pixel', false, true)], ['handpainted', workload(index, 'handpainted', false, true)],
    ] : process.argv.includes('--matrix') ? [
      ['pixel', workload(index, 'pixel')], ['handpainted', workload(index, 'handpainted')], ['historical', workload(index, 'handpainted', true)],
    ] : [['dense', null]];
    for (const [name, fixture] of matrix) {
      if (argument('only') && name !== argument('only')) continue;
      if ((process.argv.includes('--long-only') || process.argv.includes('--skip-historical')) && name === 'historical') continue;
      const style = name === 'pixel' ? 'pixel' : 'handpainted';
      for (const layoutName of layout ? [layout] : Object.keys(layouts)) {
        const { viewport, deviceScaleFactor } = layouts[layoutName];
        await runCase(browser, service, viewport, deviceScaleFactor, name + '-' + layoutName, style, fixture);
      }
    }
    assert.ok(report.cases.length > 0);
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
    const processExited = pid => {
      if (!Number.isInteger(pid) || pid <= 0) return null;
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    };
    report.cleanup.serverExited = processExited(service?.pid);
    report.cleanup.chromeExited = chromeProcessIds.length ? chromeProcessIds.every(pid => processExited(pid)) : null;
    report.cleanup.temporaryDatabaseDirectoryRemoved = service ? !fs.existsSync(service.dir) : null;
    report.finished = new Date().toISOString();
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, completed: !!report.completed, errors: report.errors, cases: report.cases.map(row => ({ id: row.id, firstFrameMs: row.first?.firstFrameMs, jsPeakDelta: row.openingHeap?.jsPeakDelta, responses: row.responses })) }));
  }
}

function setReplay(value) { replay = value; }

module.exports = { install, instrument, state, openReplay, measure, runCase, report, setReplay };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
