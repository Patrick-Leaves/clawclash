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
const native = process.argv.includes('--native');
const liveLong = process.argv.includes('--live-long');
const threeSpells = process.argv.includes('--three-spell-samples');
const secondSpells = process.argv.includes('--second-spell-samples');
const completion = process.argv.includes('--completion-full-art');
const browserCache = process.argv.includes('--browser-image-cache');
const handpaintedOnly = process.argv.includes('--handpainted-only');
const spellSamples = threeSpells || secondSpells || completion;
const shortSteps = argument('preflight-steps');
const liveEndStep = shortSteps === undefined ? 900 : Number(shortSteps);
if (shortSteps !== undefined) assert.ok(completion && Number.isInteger(liveEndStep) && liveEndStep >= 30 && liveEndStep <= 250);
if (native) assert.ok(!revision && ['pool-mib', 'stage-kib', 'prefetch'].every(name => argument(name) === undefined));
if (liveLong) assert.ok(native);
if (handpaintedOnly) assert.ok(native && completion);
if (browserCache) assert.ok(native && completion && (liveLong || process.argv.includes('--long-only')));
if (spellSamples) assert.ok(native && [threeSpells, secondSpells, completion].filter(Boolean).length === 1 &&
  (argument('only') || argument('art')) === 'handpainted');
if (revision) assert.match(revision, /^[0-9a-f]{7,40}$/);
const layouts = {
  desktop: { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 },
  narrow: { viewport: { width: 390, height: 884 }, deviceScaleFactor: 2 },
};
const layout = argument('layout');
if (layout) assert.ok(Object.hasOwn(layouts, layout), `Unknown viewport layout: ${layout}`);
const completionDir = '../巫师对决全量手绘_2026-11-26/';
const cacheQaDir = '../巫师对决手绘试玩分步提速_2026-11-28/';
async function startApp(test) {
  if (browserCache) {
    const { startLoopback } = require(cacheQaDir + 'loopback.cjs');
    const service = await startLoopback({ ...(liveLong ? {} : { replaySteps: liveEndStep }) });
    test.after(service.stop);
    return service;
  }
  const { startLoopbackApp } = completion ? require(completionDir + 'performance-service.cjs') : {};
  return (startLoopbackApp ?? require('../../test/helpers/app').startApp)(test);
}

async function openBrowserImageCache(page, service) {
  if (!browserCache) return;
  const { observeBrowserImageCache } = require(cacheQaDir + 'browser-image-cache.cjs');
  return observeBrowserImageCache(page, service.base);
}
const { captureReplay, makeDenseScenario, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const index = require('../../games/wizard/public/resource-index');

const modules = ['resource-codec', 'frame-residency', 'bounded-transport', 'resource-index', 'streamed-assets'];
if (native || process.argv.includes('--staged')) modules.splice(modules.indexOf('streamed-assets'), 0, 'stage-index');
const sampleIndex = native ? require('../../games/wizard/public/handpainted-samples-index').resources : null;
if (sampleIndex) modules.splice(modules.indexOf('streamed-assets'), 0, 'handpainted-samples-index');
const expansionIndex = native ? require('../../games/wizard/public/handpainted-expansion-index').resources : null;
if (expansionIndex) modules.splice(modules.indexOf('streamed-assets'), 0, 'handpainted-expansion-index');
const completionModules = native ? require('../../games/wizard').client.scripts.map(url => path.basename(url, '.js'))
  .filter(name => name.startsWith('handpainted-completion-')) : [];
modules.splice(modules.indexOf('streamed-assets'), 0, ...completionModules);
const sampleDrawSources = {};
function selectDrawSources(index, phases, previousBatch = false) {
  const codec = require('../../games/wizard/public/resource-codec');
  for (const [spell, stage] of Object.entries(phases)) {
    const groupFile = index.groups['handpainted-spell-' + spell].url.split('/').at(-1);
    const manifest = codec.decode(JSON.parse(fs.readFileSync(path.join(root, 'games/wizard/public/resources',
      index.version, 'groups', groupFile), 'utf8')));
    const pages = new Map(manifest.pages.map(page => [page.id, page.url]));
    for (const { id } of manifest.clips[stage].frames) {
      if (id.startsWith(stage + '/')) sampleDrawSources[pages.get(manifest.frames[id].page)] = { spell, stage, previousBatch };
    }
  }
}
if (threeSpells || secondSpells) {
  selectDrawSources(sampleIndex, { stun: 'flight', frost: 'flight', hellfire: 'status' }, secondSpells);
  if (secondSpells) selectDrawSources(expansionIndex, { cleave: 'flight', petrify: 'status', dispel: 'impact' });
}
function completionDrawUrls(seats, deck) {
  const codec = require('../../games/wizard/public/resource-codec');
  const allIndexes = [index, sampleIndex, expansionIndex,
    ...completionModules.map(name => require('../../games/wizard/public/' + name).resources)];
  const groupIds = [...new Set([
    ...Object.values(seats).flatMap(seat => ['handpainted-wizard-' + seat.preset, 'handpainted-guardian-' + seat.guardian]),
    ...deck.filter(id => id !== 'guardian').map(id => 'handpainted-spell-' + id),
  ])];
  const urls = {};
  for (const id of groupIds) {
    const descriptor = allIndexes.findLast(item => Object.hasOwn(item.groups, id))?.groups[id];
    assert.ok(descriptor, '未找到手绘资源组 ' + id);
    const file = path.join(root, 'games/wizard/public', descriptor.url.slice('/games/wizard/'.length));
    const manifest = codec.decode(JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.equal(manifest.artStyle, 'handpainted');
    for (const page of manifest.pages) {
      const proof = urls[page.url] ??= { sha256: page.sha256, groups: [] };
      assert.equal(proof.sha256, page.sha256);
      proof.groups.push(id);
    }
  }
  return urls;
}
const historyModule = native || process.argv.includes('--history') ? ['snapshot-history'] : [];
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
if (spellSamples) {
  report.sampleResourceVersion = completion ? require('../../games/wizard/public/handpainted-completion-spells-index').resources.version
    : (secondSpells ? expansionIndex : sampleIndex).version;
  report.observation = { screenshots: false, manualGc: false };
}
if (completion) {
  report.preflightSteps = shortSteps === undefined ? null : liveEndStep;
  report.artworkVersions = Object.fromEntries(completionModules.map(name =>
    [name, require('../../games/wizard/public/' + name).resources.version]));
}
if (secondSpells) report.overlapResourceVersion = sampleIndex.version;
report.model = { extraImageCopyBytes:8*1024**2, extraCanvasCopyBytes:{compact:2560*1440*4, standard:3840*2160*4}, frameVariantsAndExtraCopy:[2*1024**2,2*1024**2],
  auxiliaryLimitBytes:6*1024**2, compactLimitBytes:64*1024**2, standardLimitBytes:96*1024**2 };

if (native) {
  const limits = require('../../games/wizard/public/frame-residency').LIMITS;
  assert.ok(limits);
  const canvasBytes = 3840 * 2160 * 4;
  report.model = { contract: 'desktop-single-tier-2026-11-22', limits, stageBytes: 2 * 1024 ** 2,
    canvasBytes, graphicsAllowanceBytes: 2 * limits.imageBytes + 2 * canvasBytes + 2 * limits.variantBytes,
    auxiliaryLimitBytes: limits.auxiliaryJsBytes, totalLimitBytes: limits.totalBytes };
  report.native = { mode: 'ordinary-entry', htmlOverride: false, scriptOverride: false, apiFixtures: true,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() };
  if (browserCache) {
    const routeSource = fs.readFileSync(path.join(root, 'games/wizard/resource-routes.js'));
    Object.assign(report.native, { apiFixtureTransport: 'loopback-server', browserRouting: false,
      resourceRoutesSha256: crypto.createHash('sha256').update(routeSource).digest('hex') });
  }
}

async function openPage(page, service, row) {
  const responses = new Map();
  const legacyRequests = [];
  if (handpaintedOnly) {
    const versions = new Set([index.version, sampleIndex.version, expansionIndex.version,
      ...completionModules.map(name => require('../../games/wizard/public/' + name).resources.version)]);
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      const resource = pathname.match(/^\/games\/wizard\/resources\/([^/]+)\/(.+)$/);
      if ((resource && (!versions.has(resource[1]) || /^(?:groups|stages)\/pixel-/.test(resource[2])))
        || /^\/api\/games\/wizard\/players\/\d+\/sprite$/.test(pathname)
        || /^\/games\/wizard\/(?:pixelate\.js|sprites\/(?:wizard-(?:hd-)?\d\d|guardian-(?:deer|wolf|fox|owl|hare|otter))\.png)$/.test(pathname)) {
        legacyRequests.push(pathname);
      }
    });
  }
  if (native) page.on('response', response => {
    const pathname = new URL(response.url()).pathname;
    if (pathname === '/wizard-engine.js' || /^\/games\/wizard\/[^/]+\.js$/.test(pathname)) responses.set(pathname, response);
  });
  const html = await page.goto(service.base + '/g/wizard', { waitUntil: completion ? 'load' : 'networkidle' });
  if (!native) return;
  assert.equal(html.status(), 200);
  const expected = require('../../games/wizard').client.scripts;
  const observed = await page.evaluate(() => ({
    scripts: Array.from(document.scripts, script => script.src ? new URL(script.src).pathname : null)
      .filter(p => p === '/wizard-engine.js' || p?.startsWith('/games/wizard/')),
    oldGlobals: !!(window.WizardMotion || window.WizardSpellEffects || window.WizardHandPainted),
    limits: window.WizardFrameResidency?.LIMITS,
    version: window.WizardResourceIndex?.version,
    visibility: document.visibilityState,
  }));
  assert.deepEqual(observed.scripts, expected);
  assert.equal(observed.oldGlobals, false);
  assert.deepEqual(observed.limits, report.model.limits);
  assert.equal(observed.version, index.version);
  assert.equal(observed.visibility, 'visible');
  if (handpaintedOnly) {
    observed.art = await page.evaluate(() => ({
      controls: document.querySelectorAll('#wzPlayArtStyle, #wzRpArtStyle, #wzAppearanceModal input[type="file"]').length,
      resourceGroups: Object.keys(window.WizardResourceIndex.groups),
      stageGroups: Object.keys(window.WizardStageIndex.groups),
      legacyEditor: typeof window.WizardPixelate,
    }));
    assert.equal(observed.art.controls, 0);
    assert.equal(observed.art.legacyEditor, 'undefined');
    assert.ok(observed.art.resourceGroups.length && observed.art.resourceGroups.every(name => name.startsWith('handpainted-')));
    assert.ok(observed.art.stageGroups.length && observed.art.stageGroups.every(name => name.startsWith('handpainted-')));
    observed.art.legacyRequests = legacyRequests;
  }
  observed.htmlSha256 = crypto.createHash('sha256').update(await html.body()).digest('hex');
  observed.sha256 = {};
  for (const pathname of expected) {
    const response = responses.get(pathname);
    assert.equal(response?.status(), 200, pathname);
    const digest = crypto.createHash('sha256').update(await response.body()).digest('hex');
    const name = path.basename(pathname, '.js');
    if (Object.hasOwn(report.sourceDigests, name)) assert.equal(digest, report.sourceDigests[name], pathname);
    observed.sha256[pathname] = digest;
  }
  if (browserCache) {
    const { apiFixtureTransport, browserRouting, resourceRoutesSha256 } = report.native;
    Object.assign(observed, { apiFixtureTransport, browserRouting, resourceRoutesSha256 });
  }
  row.native = observed;
}

async function selectArtStyle(page, surface, style) {
  const select = page.locator(surface === 'live' ? '#wzPlayArtStyle' : '#wzRpArtStyle');
  if (!await select.count()) {
    assert.equal(style, 'handpainted', '普通页面只提供手绘风格');
    return;
  }
  assert.equal(handpaintedOnly, false, '单一手绘入口不应保留画风控件');
  if (surface === 'live') await select.selectOption(style);
  else await select.evaluate((node, value) => { node.value = value; }, style);
}

const rawReopens = process.argv.find(arg => arg.startsWith('--reopens='));
const reopens = rawReopens == null ? 1 : Number(rawReopens.slice('--reopens='.length));
assert.ok(Number.isInteger(reopens) && reopens >= 1 && reopens <= 20);
let output;
const summary = { id: 1, name: '本机巫师甲', currentVersion: 1, status: 'published', rp: 100, wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };

async function install(context, service) {
  if (browserCache) return;
  if (!native) await installCandidate(context, service);
  await installFixtures(context, service);
}

async function installCandidate(context, service) {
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
}

async function installFixtures(context, service) {
  await context.route(`${service.base}/api/**`, async route => {
    const routePath = new URL(route.request().url()).pathname;
    const appearance = completion ? (liveLong ? fullLive.liveAppearances.a : replay.appearances.a) : { kind: 'preset', preset: 1, guardian: 'deer' };
    let body;
    if (routePath === '/api/me') body = { ok: true, account: { id: 1, nickname: '本机验收' }, players: { wizard: summary } };
    else if (routePath === '/api/games/wizard/me') body = { ok: true, wizard: summary };
    else if (routePath.endsWith('/players/1/spells')) body = { ok: true, guardian: appearance.guardian, spells: (liveLong ? liveSpells : replay.spells.a).map(id => ({ id, ...Engine.publicBook(Book.book(2))[id] })) };
    else if (routePath.endsWith('/players/1/appearance')) body = { ok: true, ...appearance };
    else if (routePath.endsWith('/me/versions')) body = { ok: true, versions: [] };
    else if (routePath.endsWith('/me/matches')) body = { ok: true, battles: [{ matchUrlId: 'local900', opponentName: '本机巫师乙', result: 'win', reason: 'time' }] };
    else if (routePath === '/api/games/wizard/match/local900') body = { ok: true, replayAvailable: true, replay, challengerName: summary.name, challengedName: '本机巫师乙' };
    else return route.continue();
    await route.fulfill({ json: body });
  });
}

async function instrument(page) {
  const keyboardSchedule = completion ? liveActions.filter(([tick]) => tick < liveEndStep) : null;
  await page.evaluate(({ native, sampleDrawSources, liveSeed, checkOverlap, liveEndStep, keyboardSchedule }) => {
    const monitor = window.__resourceQa = {
      player: null, frame: null, resources: null, created: 0, frames: 0, errors: [],
      liveStarts: 0, liveFrame: null,
      fetches: { png: { total: 0, urls: new Set() }, json: { total: 0, urls: new Set() } },
    };
    let recordSampleDraws = () => {};
    if (Object.keys(sampleDrawSources).length) {
      const trackedImages = new WeakMap();
      const queued = new Map();
      const recorded = new Set();
      const complete = () => recorded.size === 3 && (!checkOverlap || !!monitor.sampleOverlap);
      const bounded = window.WizardBoundedTransport;
      window.WizardBoundedTransport = { ...bounded, createTransport(...args) {
        const transport = bounded.createTransport(...args);
        return { ...transport, async loadImage(spec, options) {
          const image = await transport.loadImage(spec, options);
          if (Object.hasOwn(sampleDrawSources, spec.url)) {
            const { spell, stage, previousBatch } = sampleDrawSources[spec.url];
            trackedImages.set(image, { spell, stage, url: spec.url, previousBatch });
          }
          return image;
        } };
      } };
      const drawImage = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (image, ...coords) {
        const result = drawImage.call(this, image, ...coords);
        const identity = trackedImages.get(image);
        if (identity && (!recorded.has(identity.spell) || checkOverlap && !monitor.sampleOverlap)) {
          const isMeasuredCanvas = this.canvas.id === 'wzPlayCanvas' ? monitor.liveSample
            : this.canvas.id === 'wzReplayCanvas' ? monitor.sample : null;
          if (isMeasuredCanvas) {
            queued.set(identity.spell, identity);
          }
        }
        return result;
      };
      monitor.sampleArtDraws = [];
      recordSampleDraws = frame => {
        if (!queued.size) return;
        const position = { sceneMs: frame.position.sceneMs, mediaMs: frame.position.mediaMs };
        let newEffect, oldEffect;
        for (const { previousBatch, ...identity } of queued.values()) {
          if (previousBatch) oldEffect ??= identity;
          else {
            newEffect ??= identity;
            if (!recorded.has(identity.spell)) {
              monitor.sampleArtDraws.push({ ...identity, ...position });
              recorded.add(identity.spell);
            }
          }
        }
        if (checkOverlap && !monitor.sampleOverlap && newEffect && oldEffect) {
          monitor.sampleOverlap = { ...position, newEffect, oldEffect };
        }
        queued.clear();
        if (complete()) {
          CanvasRenderingContext2D.prototype.drawImage = drawImage;
          recordSampleDraws = () => {};
        }
      };
    }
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
    function recordMetrics(sample, metrics) {
      const stamp = performance.now();
      if (sample.last != null) sample.gaps.push(stamp - sample.last);
      sample.last = stamp;
      sample.cpu.push(metrics.cpuMs);
      if (metrics.cold) sample.waits.push(metrics.waitMs);
    }
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, options, hooks) {
      monitor.liveStarts++;
      monitor.liveFrame = null;
      let actionIndex = 0;
      if (keyboardSchedule) monitor.liveInputs = [];
      const liveHooks = {
        ...hooks,
        onFrame(frame) {
          recordSampleDraws(frame);
          monitor.onPaintedFrame?.(frame, canvas, true);
          if (native && monitor.liveFirst == null) {
            monitor.liveFirst = performance.now();
            monitor.liveFirstEpoch = Date.now();
          }
          if (monitor.liveSample) {
            const tick = monitor.live.state().simulationTick;
            if (tick >= liveEndStep && monitor.liveRuleEnd == null) monitor.liveRuleEnd = performance.now();
            if (frame.status === 'paused') monitor.livePauses.add(frame.pauseReason);
            while (keyboardSchedule && actionIndex < keyboardSchedule.length && keyboardSchedule[actionIndex][0] <= tick) {
              const [targetTick, key] = keyboardSchedule[actionIndex++];
              monitor.liveInputs.push({ targetTick, beforeKeyTick: tick, key });
              document.body.dispatchEvent(new KeyboardEvent('keydown', { key: String(key), bubbles: true, cancelable: true }));
            }
          }
          monitor.liveFrame = { sceneMs: frame.position.sceneMs, pos: frame.view.me.pos };
          hooks.onFrame?.(frame);
        },
        onEnd(end) {
          monitor.liveEnd = { at: performance.now(), over: end.over };
          hooks.onEnd?.(end);
        },
        onFrameMetrics(metrics) {
          if (monitor.liveSample) recordMetrics(monitor.liveSample, metrics);
          hooks.onFrameMetrics?.(metrics);
        },
        onTick(info) {
          if (monitor.liveSample) for (const event of info.events) {
            if (event.type === 'release' && event.seat === 'a') monitor.liveReleases.add(event.spell);
          }
          hooks.onTick?.(info);
        },
        onError(error) {
          monitor.errors.push(error.message);
          hooks.onError?.(error);
        },
      };
      const random = Math.random;
      if (liveSeed != null) {
        Math.random = () => {
          Math.random = random;
          return (liveSeed + 0.25) / 1e9;
        };
      }
      try { monitor.live = render.createLive(canvas, options, liveHooks); }
      finally { Math.random = random; }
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
          recordSampleDraws(frame);
          monitor.onPaintedFrame?.(frame, canvas, false);
          monitor.firstFrameMs ??= performance.now() - start;
          mark('firstCommittedFrame');
          monitor.frames++;
          monitor.frame = frame.position;
          if (native && monitor.sample && frame.position.phase === 'ended') monitor.sample.endAt ??= performance.now();
          hooks.onFrame?.(frame);
        },
        onResourceState(state) {
          monitor.resources = { pending: state.pending, ready: state.ready, requested: state.requested, committed: state.committed };
          hooks.onResourceState?.(state);
        },
        onFrameMetrics(metrics) {
          if (monitor.sample) recordMetrics(monitor.sample, metrics);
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
  }, { native, sampleDrawSources, liveSeed: spellSamples ? liveSeed : null, checkOverlap: secondSpells, liveEndStep, keyboardSchedule });
  if (completion) {
    const { drawObserver } = require(completionDir + 'performance-draw.cjs');
    const seats = liveLong ? fullLive.liveAppearances : replay.appearances;
    const deck = [...new Set(liveLong ? [...liveSpells, ...liveOpponentSpells] : [...replay.spells.a, ...replay.spells.b])];
    await page.evaluate(drawObserver, { seats, urls: completionDrawUrls(seats, deck),
      spells: deck.filter(id => id !== 'guardian'), untilStep: liveEndStep });
  }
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
  await page.waitForFunction(requireZeroMedia => {
    const q = window.__resourceQa;
    return q.frame?.sceneMs === 0 && (!requireZeroMedia || q.frame.mediaMs === 0) && !q.resources.pending;
  }, native);
  const started = Date.now();
  const heap = await measure(cdp, async () => {
    await page.evaluate(prefetchMode => {
      const q = window.__resourceQa;
      if (document.visibilityState !== 'visible') throw Error('Playback document is not visible');
      q.sample = { cpu: [], gaps: [], waits: [], last: null };
      q.sample.startMediaMs = q.frame.mediaMs;
      q.player.setSpeed(1);
      if (prefetchMode) q.prefetch = { mode: prefetchMode, jobs: 0, stages: 0, images: 0, skips: 0, failures: [], examples: [],
        sampleCpuMs: [] };
      q.sample.startAt = performance.now();
      q.player.play();
    }, prefetch);
    await page.waitForFunction(() => window.__resourceQa.frame?.phase === 'ended' || window.__resourceQa.errors.length > 0, null, {timeout: 360_000, polling: 500});
  }, 100);
  const samples = await page.evaluate(saveFrames => {
    const q = window.__resourceQa;
    const {cpu, gaps, waits, startAt, endAt, startMediaMs} = q.sample;
    const quantile = a => a.length ? a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1] : null;
    q.sample = null;
    return { ...(Number.isFinite(endAt) ? { nativeWallMs: endAt - startAt, startAt, endAt, startMediaMs } : {}), frames: cpu.length,
      ...(saveFrames ? { cpu: cpu.slice(), gaps: gaps.slice(), waits: waits.slice() } : {}),
      cpuP95Ms: quantile(cpu), paintGapP95Ms: quantile(gaps), coldSteps: waits.length,
      ...(q.prefetch ? { prefetch: q.prefetch, coldWaitTotalMs: waits.reduce((sum, ms) => sum + ms, 0),
        paintGapMaxMs: Math.max(...gaps) } : {}),
      coldWaitP95Ms: quantile(waits), end: q.frame, endTick: q.player.endTick(), result: q.end,
      fetches: Object.fromEntries(Object.entries(q.fetches).map(([kind, c]) => [kind, { total: c.total, unique: c.urls.size }])),
      speed: q.player.speed(), visibility: document.visibilityState,
      resultText: document.querySelector('#wzRpResult').textContent, errors: q.errors };
  }, spellSamples);
  assert.equal(samples.end.phase, 'ended');
  assert.equal(samples.endTick, replay.ticks);
  assert.equal(samples.end.sceneMs, replay.ticks * 100);
  assert.equal(samples.end.tailMs, 1_200);
  assert.ok(samples.frames >= replay.ticks, 'continuous playback drew fewer frames than rule steps');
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

function verifyRelease(released) {
  const { sharedPool, debug, canvas } = released;
  const { metadata, transport } = debug.residency;
  assert.equal(released.status, 'destroyed');
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.deepEqual([sharedPool.imageBytes, sharedPool.responseBytes, sharedPool.activeLoads,
    sharedPool.leaseCount, sharedPool.requestCount, transport.inputBytes, transport.activeLoads, transport.queued,
    metadata.stageCache.retainedBytes, metadata.stageCache.constructingBytes, debug.variants.bytes], Array(11).fill(0));
}

async function verifyLive(page) {
  await page.locator('#wzOppSel option').first().waitFor({ state: 'attached' });
  await page.locator('#wzOppSel').selectOption({ index: 0 });
  await page.locator('#wzStartBtn').click();
  if (native) await page.evaluate(() => document.activeElement?.blur());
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

const secondLive = secondSpells ? require('../巫师对决第二组三咒手绘_2026-11-25/performance-live.cjs') : null;
const fullLive = completion ? require(completionDir + 'performance-live.cjs') : null;
const liveSpells = fullLive?.liveSpells ?? secondLive?.liveSpells ?? (threeSpells ? ['stun', 'frost', 'shield', 'petrify', 'hellfire', 'blast']
  : ['fireball', 'frost', 'shield', 'petrify', 'guardian', 'blast']);
const liveSeed = fullLive?.liveSeed ?? secondLive?.liveSeed ?? 417031;
const liveOpponentSpells = fullLive?.liveOpponentSpells ?? secondLive?.liveOpponentSpells ?? ['fireball', 'frost', 'shield', 'dispel', 'blast', 'hellfire'];
const legacyLiveActions = [[24, 1], [72, 2], [132, 6], [180, 4], [240, 5], [570, threeSpells ? 4 : 5]];
for (let tick = 12; tick < 900; tick += 96) legacyLiveActions.push([tick, 3]);
legacyLiveActions.sort((a, b) => a[0] - b[0]);
const liveActions = fullLive?.liveActions ?? secondLive?.liveActions ?? legacyLiveActions;

async function setDenseOpponent(page) {
  await page.evaluate(({ spells, paintedOpponent }) => {
    const def = {
      id: 'qa-dense', name: '长局训练巫师', spells,
      make() {
        let next = 0;
        return { onTurn(me, opponent, game) {
          if (me.casting || me.shield > 0) return {};
          const available = new Set(me.spells.filter(spell => spell.cooldown === 0).map(spell => spell.id));
          for (let offset = 0; offset < spells.length; offset++) {
            const i = (next + offset) % spells.length;
            const spell = spells[i];
            if (!available.has(spell)) continue;
            next = (i + 1) % spells.length;
            const type = game.spellbook[spell].type;
            const aim = type === 'area' ? [9, 0.4] : type === 'proj' ? [opponent.pos[0], 0.4] : undefined;
            return { cast: aim ? { spell, aim } : { spell } };
          }
          return {};
        } };
      },
    };
    window.WizardTrainingBots.TRAINING.push(def);
    document.querySelector('#wzOppSel').add(new Option(def.name, def.id));
    if (paintedOpponent) {
      const render = window.WizardRender;
      window.WizardRender = { ...render, createLive(canvas, options, hooks) {
        const appearances = { ...options.appearances, b: paintedOpponent };
        window.__resourceQa.liveAppearances = appearances;
        return render.createLive(canvas, { ...options, appearances }, hooks);
      } };
    }
  }, { spells: liveOpponentSpells, paintedOpponent: completion ? fullLive.liveAppearances.b
    : secondSpells ? { kind: 'preset', preset: 1, guardian: 'deer' } : null });
  if (completion) {
    const makeOpponent = fullLive.makeLiveOpponent.toString();
    await page.evaluate(({ make, spells }) => {
      const opponent = window.WizardTrainingBots.TRAINING.find(item => item.id === 'qa-dense');
      const factory = Function('return (' + make + ')')();
      opponent.make = () => factory(spells);
    }, { make: makeOpponent, spells: liveOpponentSpells });
  }
  await page.locator('#wzOppSel').selectOption('qa-dense');
}

async function snapshotLive(page) {
  return page.evaluate(() => {
    const q = window.__resourceQa;
    const c = document.querySelector('#wzPlayCanvas');
    return { status: q.live.status(), sharedPool: q.pool.snapshot(), debug: q.live._debug(),
      canvas: { width: c.width, height: c.height, cssWidth: c.clientWidth, cssHeight: c.clientHeight } };
  });
}

async function runLiveLong(browser, service, layoutName, style) {
  assert.ok(['pixel', 'handpainted'].includes(style), `Unknown art style: ${style}`);
  const scheduledActions = liveActions.filter(([tick]) => tick < liveEndStep);
  const row = { id: `live-${style}-${layoutName}`, ...layouts[layoutName], style,
    games: [], errors: [], consoleErrors: [], requestFailures: [],
    workload: { spells: liveSpells, opponentSpells: liveOpponentSpells, actions: scheduledActions } };
  if (spellSamples) row.workload.seed = liveSeed;
  report.cases.push(row);
  const context = await browser.newContext(layouts[layoutName]);
  let cache;
  try {
    await install(context, service);
    const page = await context.newPage();
    cache = await openBrowserImageCache(page, service);
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    await openPage(page, service, row);
    await instrument(page);
    const cdp = await context.newCDPSession(page);
    await setDenseOpponent(page);
    await selectArtStyle(page, 'live', style);
    cache?.checkpoint('before-play');
    const actions = [];
    row.heap = await measure(cdp, async () => {
      await page.evaluate(() => {
        const q = window.__resourceQa;
        q.liveSample = { cpu: [], gaps: [], waits: [], last: null, requestedAt: performance.now() };
        q.livePauses = new Set();
        q.liveReleases = new Set();
      });
      await page.locator('#wzStartBtn').click();
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForFunction(() => window.__resourceQa.liveFrame || window.__resourceQa.errors.length > 0,
        null, { timeout: 60_000 });
      assert.deepEqual(await page.evaluate(() => window.__resourceQa.errors), []);
      row.first = await snapshotLive(page);
      for (const [targetTick, key] of completion ? [] : scheduledActions) {
        await page.waitForFunction(tick => {
          const q = window.__resourceQa;
          return q.live.state().simulationTick >= tick || q.liveEnd || q.errors.length || q.livePauses.size;
        }, targetTick, { timeout: 60_000, polling: 20 });
        const progress = await page.evaluate(() => {
          const q = window.__resourceQa;
          return { beforeKeyTick: q.live.state().simulationTick,
            stopped: !!(q.liveEnd || q.errors.length || q.livePauses.size) };
        });
        if (progress.stopped) break;
        await page.keyboard.press(String(key));
        actions.push({ targetTick, key, beforeKeyTick: progress.beforeKeyTick });
      }
      await page.waitForFunction(steps => {
        const q = window.__resourceQa;
        return q.liveEnd || q.errors.length || q.livePauses.size || (steps < 900 && q.liveRuleEnd != null);
      }, liveEndStep, { timeout: 180_000, polling: 250 });
    }, 100);
    cache?.checkpoint('after-play');
    const game = await page.evaluate(() => {
      const q = window.__resourceQa;
      const { cpu, gaps, waits, requestedAt } = q.liveSample;
      q.liveSample = null;
      return { ...q.live.state(), ruleStartAt: q.liveFirst, ruleEndAt: q.liveRuleEnd, end: q.liveEnd, firstFrameEpoch: q.liveFirstEpoch,
        openMs: q.liveFirst - requestedAt, ruleWallMs: q.liveRuleEnd - q.liveFirst, wallMs: q.liveEnd?.at - q.liveFirst,
        tailWallMs: q.liveEnd?.at - q.liveRuleEnd, frames: cpu.length, coldFrames: waits.length,
        cpu, gaps, waits, releases: [...q.liveReleases], pauses: [...q.livePauses],
        resultText: document.querySelector('#wzPlayStatus').textContent, errors: q.errors };
    });
    const p95 = list => list.toSorted((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1] ?? null;
    game.cpuP95Ms = p95(game.cpu);
    game.paintGapP95Ms = p95(game.gaps);
    game.actions = completion ? await page.evaluate(() => window.__resourceQa.liveInputs) : actions;
    row.games.push(game);
    if (threeSpells || secondSpells) row.sampleArtDraws = await page.evaluate(() => window.__resourceQa.sampleArtDraws);
    if (secondSpells) {
      const { overlap, appearances } = await page.evaluate(() => {
        const q = window.__resourceQa;
        return { overlap: q.sampleOverlap, appearances: q.liveAppearances };
      });
      row.sampleOverlap = overlap;
      row.workload.appearances = appearances;
    }
    if (completion) {
      const { proof, appearances } = await page.evaluate(() => ({
        proof: window.__resourceQa.paintedDraw, appearances: window.__resourceQa.liveAppearances,
      }));
      row.paintedDraw = proof;
      row.workload.appearances = appearances;
    }
    row.idleHeap = row.heap.initial.usedSize;
    const afterOpen = row.heap.timeline.findIndex(sample => sample[0] >= game.firstFrameEpoch);
    if (afterOpen >= 0) {
      const openingTimeline = row.heap.timeline.slice(0, afterOpen + 1);
      row.openingHeap = { timeline: openingTimeline,
        jsPeakDelta: Math.max(row.idleHeap, ...openingTimeline.map(sample => sample[1])) - row.idleHeap };
    }
    row.jsPeakDeltaFromIdle = row.heap.jsPeakDelta;
    row.afterLong = await snapshotLive(page);
    row.poolPeak = row.afterLong.sharedPool.peakImageBytes;
    await page.locator('[data-navkey="wzguide"]').click();
    await page.waitForFunction(() => {
      const pool = window.__resourceQa.pool.snapshot();
      return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
    });
    row.released = await snapshotLive(page);
    cache?.checkpoint('after-exit');
    verifyRelease(row.released);
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.consoleErrors, []);
    assert.deepEqual(row.requestFailures.filter(r => r.error !== 'net::ERR_ABORTED'), []);
    if (handpaintedOnly) assert.deepEqual(row.native.art.legacyRequests, []);
  } finally {
    if (cache) row.browserImageCache = cache.report();
    await context.close();
  }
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
  await selectArtStyle(page, 'replay', style);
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
  const referenceFile = 'Chrome_2026-11-22/events-ca8692a.json.gz';
  const reference = native ? JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(path.join(__dirname, referenceFile)))) : null;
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
    const row = {id, layout: layoutName, ...layouts[layoutName], endHash: replay.endHash, ticks: replay.ticks, frames: [], errors: []};
    const expected = reference?.cases.find(c => c.id === id && c.layout === layoutName);
    if (native) {
      assert.equal(expected?.endHash, replay.endHash);
      row.reference = { file: referenceFile, frames: expected.frames.length, endHash: expected.endHash };
      row.consoleErrors = [];
      row.requestFailures = [];
    }
    report.cases.push(row);
    const context = await browser.newContext(layouts[layoutName]);
    try {
      await install(context, service);
      const page = await context.newPage();
      page.on('pageerror', e => row.errors.push(e.message));
      if (native) {
        page.on('console', msg => { if (msg.type() === 'error') row.consoleErrors.push(msg.text()); });
        page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
      }
      await openPage(page, service, row);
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
          const record = {type, eventId: event.eventId, offset, ...observed};
          if (native) {
            const before = expected.frames.find(f => f.type === type && f.eventId === event.eventId && f.offset === offset);
            assert.ok(before);
            record.baseline = { pixels: before.pixels, width: before.width, height: before.height, position: before.position,
              samePixels: before.pixels === observed.pixels, samePosition: ['mediaMs', 'sceneMs', 'tailMs', 'phase']
                .every(key => before.position[key] === observed.position[key]) };
          }
          row.frames.push(record);
          if (offset === 0 && ((id === 'reflection' && type === 'reflect') || (id === 'knockback' && type === 'hit'))) {
            await page.screenshot({ path: path.join(output, `${id}-${type}-${layoutName}.png`) });
          }
        }
      }
      assert.deepEqual(row.errors, []);
      if (native) {
        assert.deepEqual(row.consoleErrors, []);
        assert.deepEqual(row.requestFailures.filter(r => r.error !== 'net::ERR_ABORTED'), []);
      }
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
  if (secondSpells || completion) row.fixture.coverage = fixture?.coverage;
  if (completion) row.fixture.ruleEvents = events.filter(event => ['chant', 'release', 'hit', 'blocked', 'interrupt',
    'entitySpawn', 'entityEnd', 'charge', 'outcome'].includes(event.type));
  report.cases.push(row);
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  let cache;
  try {
    await install(context, service);
    const page = await context.newPage();
    cache = await openBrowserImageCache(page, service);
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    page.on('response', response => {
      if (response.url().includes('/games/wizard/resources/')) {
        const key = String(response.status());
        row.responses[key] = (row.responses[key] || 0) + 1;
      }
    });
    await openPage(page, service, row);
    assert.ok(await page.evaluate(() => !window.WizardMotion && !window.WizardSpellEffects && !window.WizardHandPainted));
    await instrument(page);
    const cdp = await context.newCDPSession(page);
    row.idlePageHeap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    cache?.checkpoint('before-play');
    row.openingHeap = await measure(cdp, () => openReplay(page, style));
    row.first = await state(page);
    console.log(JSON.stringify({event:'first-frame', id, endHash:replay.endHash, jsPeakDelta:row.openingHeap.jsPeakDelta,
      peakBytes:row.openingHeap.peak.usedSize, firstFrameMs:row.first.firstFrameMs, metadata:row.first.debug.residency.metadata}));
    assert.deepEqual(row.first.names, replay.leftSeat === 'b' ? ['本机巫师乙', '本机巫师甲'] : ['本机巫师甲', '本机巫师乙']);
    await page.evaluate(() => window.__resourceQa.player.pause());
    await page.waitForFunction(() => window.__resourceQa.resources?.pending === false);

    if (process.argv.includes('--long-only')) {
      row.longPlayback = await measureWholeMatch(page, cdp, row.openingHeap.initial.usedSize);
      cache?.checkpoint('after-play');
      row.afterLong = await state(page);
      console.log(JSON.stringify({ event: 'end-of-replay', id, result: row.longPlayback.result, wallMs: row.longPlayback.wallMs,
        jsPeakDeltaFromIdle: row.longPlayback.jsPeakDeltaFromIdle }));
      if (completion) row.paintedDraw = await page.evaluate(() => window.__resourceQa.paintedDraw);
      else if (spellSamples) row.sampleArtDraws = await page.evaluate(() => window.__resourceQa.sampleArtDraws);
      else await page.screenshot({ path: path.join(output, `${id}-final.png`) });
      if (secondSpells) row.sampleOverlap = await page.evaluate(() => window.__resourceQa.sampleOverlap);
      await page.locator('[data-navkey="wzplay"]').click();
      await page.waitForFunction(() => {
        const pool = window.__resourceQa.pool.snapshot();
        return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
      });
      const released = await state(page);
      cache?.checkpoint('after-exit');
      if (native) {
        verifyRelease(released);
        assert.equal(released.debug.snapshotStorage, null);
      }
      assert.equal(released.status, 'destroyed');
      assert.deepEqual([released.canvas.width, released.canvas.height], [0, 0]);
      row.reopens.push({ count: 1, released, heap: await cdp.send('Runtime.getHeapUsage') });
      assert.deepEqual(row.errors, []);
      assert.deepEqual(row.consoleErrors, []);
      assert.deepEqual(row.requestFailures.filter(request => request.error !== 'net::ERR_ABORTED'), []);
      if (handpaintedOnly) assert.deepEqual(row.native.art.legacyRequests, []);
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

    if (await page.locator('#wzRpArtStyle').count()) {
      row.switchHeap = await measure(cdp, async () => {
        await page.locator('#wzRpArtStyle').selectOption(style === 'pixel' ? 'handpainted' : 'pixel');
        await page.waitForFunction(() => window.__resourceQa.created === 2 && window.__resourceQa.frames > 0 && window.__resourceQa.resources?.ready);
      });
      row.switch = await state(page);
      assert.equal(row.switch.position.sceneMs, 5500);
      assert.deepEqual(row.switch.errors, []);
    }
    row.playback = await measurePlayback(page);
    assert.ok(row.playback.endMediaMs > row.playback.startMediaMs);
    if (process.argv.includes('--extended')) {
      await page.evaluate(() => window.__resourceQa.player.pause());
      if (style === 'pixel') row.fullscreen = await verifyCanvas(page, viewport, deviceScaleFactor);
    }

    for (let count = 1; count <= reopens; count++) {
      await page.locator('[data-navkey="wzplay"]').click();
      if (native || [1, 10, 20].includes(count)) {
        await page.waitForFunction(requireIdle => {
          const pool = window.__resourceQa.pool.snapshot();
          return pool.imageBytes === 0 && (!requireIdle || (pool.activeLoads === 0 && pool.requestCount === 0));
        }, native);
        const released = await state(page);
        if (native) verifyRelease(released);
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
  } finally {
    if (cache) row.browserImageCache = cache.report();
    await context.close();
  }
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
    if (completion) assert.ok(service.inMemory && service.base.startsWith('http://127.0.0.1:'));
    else {
      assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
      assert.match(path.basename(service.dir), /^claw-retirement-/);
    }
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
    if (liveLong) {
      for (const style of argument('only') ? [argument('only')] : ['pixel', 'handpainted']) {
        try { await runLiveLong(browser, service, layout || 'desktop', style); }
        catch (error) {
          report.errors.push(error.stack || error.message);
          process.exitCode = 1;
        }
      }
      report.completed = report.errors.length === 0;
      return;
    }
    if (process.argv.includes('--event-frames')) {
      for (const name of layout ? [layout] : process.argv.includes('--both-viewports') ? Object.keys(layouts) : ['desktop']) {
        await checkEventFrames(browser, service, name);
      }
      report.completed = true;
      return;
    }
    const { workload } = require('./chrome-legal-loadouts.cjs');
    const matrix = completion ? [
      ['handpainted', require(completionDir + 'performance-workload.cjs').makeFullReplay({ maxTicks: liveEndStep })],
    ] : secondSpells ? [
      ['handpainted', require('../巫师对决第二组三咒手绘_2026-11-25/performance-workload.cjs').makeExpansionReplay()],
    ] : threeSpells ? [
      ['handpainted', require('../巫师对决三咒手绘小样_2026-11-24/performance-workload.cjs').makeSampleReplay()],
    ] : process.argv.includes('--opening-order') ? [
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
        try { await runCase(browser, service, viewport, deviceScaleFactor, name + '-' + layoutName, style, fixture); }
        catch (error) {
          if (!native) throw error;
          report.errors.push(error.stack || error.message);
          process.exitCode = 1;
        }
      }
    }
    assert.ok(report.cases.length > 0);
    report.completed = report.errors.length === 0;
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
    report.cleanup.temporaryDatabaseDirectoryRemoved = service ? service.inMemory || !fs.existsSync(service.dir) : null;
    report.finished = new Date().toISOString();
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, completed: !!report.completed, errors: report.errors, cases: report.cases.map(row => ({ id: row.id, firstFrameMs: row.first?.firstFrameMs, jsPeakDelta: row.openingHeap?.jsPeakDelta, responses: row.responses })) }));
  }
}

function setReplay(value) { replay = value; }

module.exports = { startApp, openBrowserImageCache, install, instrument, state, openReplay, measure, runCase, report, setReplay, openPage, setDenseOpponent, snapshotLive, verifyRelease,
  selectArtStyle, liveActions, liveSpells, liveOpponentSpells, liveSeed };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
