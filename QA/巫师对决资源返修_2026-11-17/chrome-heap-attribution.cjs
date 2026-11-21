'use strict';

// Browser allocation sampling is diagnostic. It observes ordinary collection
// and cannot establish either dominator sizes or device memory ownership.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT || 'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require('../../test/helpers/app');
const { workload } = require('./chrome-legal-loadouts.cjs');
const index = require('../../games/wizard/public/resource-index');
const harness = require('./chrome-streamed-player.cjs');

const sampleInterval = 8192;
const argument = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const playWindowMs = Number(argument('play-ms') || 12_000);
const repeats = Number(argument('repeat') || 1);
const sampleAllocations = !process.argv.includes('--no-sampling');
const hotStacks = {
  'pool-snapshot': [['frame-residency.js', 'snapshot']],
  'history-reconstruction': [['snapshot-history.js', 'at']],
  'history-view-allocation': [['snapshot-history.js', 'apply'], ['', 'subarray']],
  'recent-effects': [['presentation.js', 'effectsAt']],
  'guardian-view': [['presentation.js', 'guardiansAt']],
};

function component(stack) {
  const matches = name => stack.some(frame => frame.file === name + '.js');
  if (matches('snapshot-history')) return 'snapshot-history';
  if (matches('wizard-engine')) return 'engine';
  if (matches('resource-codec') || matches('streamed-assets')) return 'manifest-and-resource-selection';
  if (matches('bounded-transport')) return 'transport';
  if (matches('frame-residency')) return 'image-pool';
  if (matches('director')) return 'director';
  if (matches('presentation')) return 'presentation';
  if (matches('visual')) return 'visual';
  if (matches('render')) return 'render';
  if (matches('app')) return 'page';
  return 'instrumentation-or-unknown';
}

function summarize(root) {
  const components = {};
  const hotspots = {};
  const rows = [];
  function visit(node, parents) {
    const frame = node.callFrame;
    const file = frame.url.split('/').at(-1);
    const stack = [...parents, { file, name: frame.functionName || '(anonymous)', line: frame.lineNumber + 1 }];
    if (node.selfSize) {
      const category = component(stack);
      components[category] = (components[category] || 0) + node.selfSize;
      rows.push({ category, bytes: node.selfSize, stack: stack.slice(-9) });
      for (const [label, parents] of Object.entries(hotStacks)) {
        if (parents.every(([file, name]) => stack.some(frame => frame.file === file && frame.name === name))) {
          hotspots[label] = (hotspots[label] || 0) + node.selfSize;
        }
      }
    }
    for (const child of node.children) visit(child, stack);
  }
  visit(root, []);
  return {
    sampledBytes: Object.values(components).reduce((sum, bytes) => sum + bytes, 0),
    components,
    hotspots,
    stacks: rows.sort((a, b) => b.bytes - a.bytes).slice(0, 48),
  };
}

async function capture(cdp, action) {
  if (!sampleAllocations) return { naturalHeap: await harness.measure(cdp, action, 30) };
  await cdp.send('HeapProfiler.startSampling', {
    samplingInterval: sampleInterval,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  let result;
  let profile;
  try {
    result = await harness.measure(cdp, action, 30);
  } finally {
    ({ profile } = await cdp.send('HeapProfiler.stopSampling'));
  }
  return { naturalHeap: result, allocationProfile: summarize(profile.head), samples: profile.samples.length };
}

async function observe(cdp, page) {
  const heap = await cdp.send('Runtime.getHeapUsage');
  return { heap, page: await harness.state(page) };
}

async function seek(page, ticks) {
  for (const tick of ticks) {
    await page.evaluate(tick => window.__resourceQa.player.seek(tick), tick);
    await page.waitForFunction(tick => window.__resourceQa.frame?.sceneMs === tick * 100 && !window.__resourceQa.resources.pending, tick);
  }
}

async function installIntegrityProbe(page) {
  await page.evaluate(() => {
    const engine = window.WizardEngine;
    window.WizardEngine = {
      ...engine,
      replayFrom(payload) {
        const before = performance.memory.usedJSHeapSize;
        const began = performance.now();
        const result = engine.replayFrom(payload);
        window.__resourceQa.integrity = {
          before, after: performance.memory.usedJSHeapSize, elapsedMs: performance.now() - began, endHash: result.endHash,
        };
        return result;
      },
    };
  });
}

async function historyProbe(cdp, page, replay) {
  const build = await capture(cdp, () => page.evaluate(replay => {
    const E = window.WizardEngine, D = window.WizardDirector;
    const st = E.initMatchState({
      version: replay.version, spells: replay.spells, leftSeat: replay.leftSeat, maxTicks: replay.maxTicks,
      rngLog: replay.seatDrawn === false ? replay.rngLog : replay.rngLog.slice(1),
      replay: D.mapDecisions(replay.decisionLog), capturePresentation: true,
    });
    const initial = E.takePresentationStep(st);
    const archive = window.WizardSnapshotHistory.create(initial.finalSnapshot);
    while (!st.over) {
      E.step(st, null);
      archive.append(E.takePresentationStep(st).finalSnapshot);
    }
    window.__resourceQa.historyProbe = archive;
  }, replay));
  // Revisit every state in a permutation. Warm both reusable typed byte arrays
  // first so their initialization cannot masquerade as the parse cost.
  const cold = await page.evaluate(() => {
    const archive = window.__resourceQa.historyProbe;
    const before = performance.memory.usedJSHeapSize;
    archive.at(15);
    return { before, after: performance.memory.usedJSHeapSize, archive: archive.stats() };
  });
  let measurement;
  const reconstruction = await capture(cdp, async () => {
    measurement = await page.evaluate(async () => {
      const archive = window.__resourceQa.historyProbe;
      const stats = archive.stats();
      const count = stats.rows;
      const times = new Float64Array(count);
      const deltas = new Float64Array(count);
      let positive = 0, decreases = 0, checksum = 0, peak = 0;
      for (let i = 0; i < count; i++) {
        const before = performance.memory.usedJSHeapSize;
        const begin = performance.now();
        const value = archive.at(i * 137 % count);
        times[i] = performance.now() - begin;
        const after = performance.memory.usedJSHeapSize;
        const delta = after - before;
        deltas[i] = delta;
        peak = Math.max(peak, after);
        if (delta >= 0) positive += delta;
        else decreases++;
        checksum += value.actors.a.hp + value.actors.b.hp;
        if (i % 30 === 29) await new Promise(resolve => setTimeout(resolve, 0));
      }
      const values = Array.from(deltas).filter(delta => delta >= 0).sort((a, b) => a - b);
      times.sort();
      // Net deltas include decoder string, parsed object graph and intermediate
      // view churn where represented in the JS heap, with ordinary GC still enabled.
      return { count, peak, decreases, positive, checksum, p95Ms: times[Math.ceil(count * .95) - 1],
        maxMs: times.at(-1), p95PositiveNetBytes: values[Math.ceil(values.length * .95) - 1],
        maxPositiveNetBytes: values.at(-1), archive: archive.stats() };
    });
  });
  // A separate pass reads synchronous boundaries inside the reconstruction.
  // These readings include probe overhead. The unmodified timing pass above
  // does not wrap or intercept JSON/TextDecoder.
  const boundaries = await page.evaluate(() => {
    const archive = window.__resourceQa.historyProbe;
    const count = archive.stats().rows;
    const decode = TextDecoder.prototype.decode;
    const parse = JSON.parse;
    const readings = [];
    let current = null;
    TextDecoder.prototype.decode = function (...args) {
      if (current) current.beforeDecode = performance.memory.usedJSHeapSize;
      const result = decode.apply(this, args);
      if (current) {
        current.afterDecode = performance.memory.usedJSHeapSize;
        current.decodedBytes = args[0].byteLength;
        current.stringCodeUnits = result.length;
      }
      return result;
    };
    JSON.parse = function (...args) {
      const result = parse.apply(this, args);
      if (current) current.afterParse = performance.memory.usedJSHeapSize;
      return result;
    };
    try {
      for (let i = 0; i < count; i++) {
        current = { before: performance.memory.usedJSHeapSize };
        archive.at((i * 137 + 79) % count);
        current.after = performance.memory.usedJSHeapSize;
        if (current.afterParse !== undefined) readings.push(current);
      }
    } finally {
      current = null;
      TextDecoder.prototype.decode = decode;
      JSON.parse = parse;
    }
    const pick = key => readings.map(row => row[key] - row.before).filter(value => value >= 0).sort((a, b) => a - b);
    const bounds = Object.fromEntries(['beforeDecode', 'afterDecode', 'afterParse', 'after'].map(key => {
      const positive = pick(key);
      return [key, { positiveReadings: positive.length, p95: positive[Math.ceil(positive.length * .95) - 1], max: positive.at(-1) }];
    }));
    return { misses: readings.length, maxDecodedBytes: Math.max(...readings.map(row => row.decodedBytes)),
      maxStringCodeUnits: Math.max(...readings.map(row => row.stringCodeUnits)), nonnegativeHeapDeltasByBoundary: bounds };
  });
  await page.evaluate(() => { delete window.__resourceQa.historyProbe; });
  return { build, firstReconstruction: cold, warmedReconstruction: { ...measurement, ...reconstruction }, boundaries };
}

async function run(browser, service, style, viewport, deviceScaleFactor, withHistory) {
  const fixture = workload(index, style);
  harness.setReplay(fixture.replay);
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  try {
    await harness.install(context, service);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(service.base + '/g/wizard', { waitUntil: 'networkidle' });
    await harness.instrument(page);
    await installIntegrityProbe(page);
    const cdp = await context.newCDPSession(page);
    const phases = {};
    const row = { style, viewport, deviceScaleFactor, endHash: fixture.replay.endHash, phases, errors };
    phases.idle = await observe(cdp, page);
    phases.opening = await capture(cdp, async () => {
      await harness.openReplay(page, style);
      await page.evaluate(() => window.__resourceQa.player.pause());
      await page.waitForFunction(() => !window.__resourceQa.resources.pending);
    });
    phases.firstCommitted = await observe(cdp, page);
    console.log(JSON.stringify({ phase: 'opened', style, viewport, heap: phases.opening.naturalHeap.peak,
      allocation: phases.opening.allocationProfile?.components }));
    phases.stageLoadsAndSeeks = await capture(cdp, async () => {
      await seek(page, [20, 110, 410, 30, 700, 550, 5, 0]);
      // Three requests in the same browser turn probe cancellation, resampling
      // and the exact final target without instrumentation inside the hot path.
      await page.evaluate(() => {
        const player = window.__resourceQa.player;
        player.seek(12);
        player.seek(110);
        player.seek(55);
      });
      await page.waitForFunction(() => window.__resourceQa.frame?.sceneMs === 5500 && !window.__resourceQa.resources.pending);
    });
    phases.afterSeeks = await observe(cdp, page);
    await seek(page, [0]);
    const beforePlay = await page.evaluate(() => window.__resourceQa.frames);
    phases.playWindow = await capture(cdp, async () => {
      await page.evaluate(() => {
        const q = window.__resourceQa;
        q.player.setSpeed(1);
        q.player.play();
      });
      await delay(playWindowMs);
      await page.evaluate(() => window.__resourceQa.player.pause());
      await page.waitForFunction(() => !window.__resourceQa.resources.pending);
    });
    phases.afterPlayWindow = await observe(cdp, page);
    phases.playWindow.committedFrames = phases.afterPlayWindow.page.frames - beforePlay;
    console.log(JSON.stringify({ phase: 'played', style, viewport, position: phases.afterPlayWindow.page.position,
      heap: phases.playWindow.naturalHeap.peak, frames: phases.playWindow.committedFrames,
      allocation: phases.playWindow.allocationProfile?.components, hotspots: phases.playWindow.allocationProfile?.hotspots,
      top: phases.playWindow.allocationProfile?.stacks.slice(0, 5) }));
    await seek(page, [880]);
    phases.finalPlayback = await capture(cdp, async () => {
      await page.evaluate(() => window.__resourceQa.player.play());
      await page.waitForFunction(() => window.__resourceQa.frame?.phase === 'ended', null, { timeout: 45_000 });
    });
    phases.ended = await observe(cdp, page);
    assert.equal(phases.ended.page.position.sceneMs, 90_000);
    row.integrityReplay = await page.evaluate(() => window.__resourceQa.integrity ?? null);
    row.result = await page.locator('#wzRpResult').innerText();
    assert.match(row.result, /与记录一致/);
    if (row.integrityReplay) assert.equal(row.integrityReplay.endHash, fixture.replay.endHash);
    await page.locator('[data-navkey="wzplay"]').click();
    phases.closed = await observe(cdp, page);
    assert.equal(phases.closed.page.status, 'destroyed');
    assert.equal(phases.closed.page.sharedPool.imageBytes, 0);
    assert.deepEqual([phases.closed.page.canvas.width, phases.closed.page.canvas.height], [0, 0]);
    await delay(750);
    phases.closedSettled = await observe(cdp, page);
    if (withHistory) row.history = await historyProbe(cdp, page, fixture.replay);
    assert.deepEqual(errors, []);
    return row;
  } finally {
    await context.close();
  }
}

async function main() {
  const output = argument('output');
  assert.ok(output, 'Pass a fresh --output=<file.json.gz> path.');
  assert.ok(Number.isInteger(playWindowMs) && playWindowMs > 0 && playWindowMs <= 60_000);
  assert.ok(Number.isInteger(repeats) && repeats > 0 && repeats <= 5);
  const cleanup = [];
  const report = { diagnosticOnly: true, revision: harness.report.revision, sourceDigests: harness.report.sourceDigests,
    sampleInterval: sampleAllocations ? sampleInterval : null, playWindowMs, repeats, rows: [], errors: [],
    unknown: ['Exact retained per-component object sizes', 'Physical parse temporaries outside the JS heap',
      'GPU/compositor copies and device-side release time', 'Canvas backing memory beyond the RGBA accounting model'] };
  let service, browser;
  try {
    service = await startApp({ after: run => cleanup.push(run) });
    assert.equal(path.dirname(path.resolve(service.dir)), path.resolve(os.tmpdir()));
    browser = await chromium.launch({ executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
      args: ['--enable-precise-memory-info'] });
    report.chrome = browser.version();
    for (const style of ['pixel', 'handpainted']) {
      if (argument('style') && argument('style') !== style) continue;
      const narrow = style === 'handpainted';
      const viewport = narrow ? { width: 390, height: 884 } : { width: 1280, height: 1000 };
      for (let repeat = 1; repeat <= repeats; repeat++) {
        const row = await run(browser, service, style, viewport, narrow ? 2 : 1, !narrow && repeat === 1);
        report.rows.push({ repeat, ...row });
      }
    }
    assert.ok(report.rows.length);
  } catch (error) {
    report.errors.push(error.stack || error.message);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    for (const run of cleanup.reverse()) await run();
    report.cleanup = { browserClosed: !!browser, databaseRemoved: service ? !fs.existsSync(service.dir) : null };
    fs.writeFileSync(output, gzipSync(JSON.stringify(report, null, 2) + '\n'), { flag: 'wx' });
    console.log(JSON.stringify({ output, errors: report.errors, cleanup: report.cleanup }));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
