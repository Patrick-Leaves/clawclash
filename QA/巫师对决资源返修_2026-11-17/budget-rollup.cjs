'use strict';

// Recompute the resource contract from isolated Chrome raw reports.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');

const MiB = 1024 ** 2;
const limits = {
  imageBytes: 8 * MiB,
  auxiliaryJsBytes: 6 * MiB,
  decodeInputBytes: 2 * MiB,
  variantBytes: 2 * MiB,
  stageCacheEstimateBytes: 512 * 1024,
  concurrentRequests: 2,
};
const tiers = {
  compact: { width: 2560, height: 1440, capacity: 64 * MiB },
  standard: { width: 3840, height: 2160, capacity: 96 * MiB },
};
const memoryKeys = ['usedSize', 'backingStorageSize', 'embedderHeapUsedSize'];
const max = values => {
  const measured = values.filter(Number.isFinite);
  return measured.length > 0 ? Math.max(...measured) : null;
};
const delta = (value, baseline) => Number.isFinite(value) && Number.isFinite(baseline) ? value - baseline : null;
const rawMemory = memory => Object.fromEntries(memoryKeys.map(key => [key, memory?.[key] ?? null]));
const memoryDelta = (sample, idle) => Object.fromEntries(memoryKeys.map(key => [key, delta(sample?.[key], idle[key])]));
const limit = (value, upperBound) => ({ value, upperBound, margin: delta(upperBound, value),
  withinLimit: value === null ? null : value <= upperBound });

function readReport(file) {
  const bytes = fs.readFileSync(file);
  const report = JSON.parse(file.endsWith('.gz') ? gunzipSync(bytes) : bytes);
  assert.ok(report.completed && report.errors.length === 0, 'Incomplete raw Chrome run: ' + file);
  assert.equal(report.cleanup.browserClosed, true, 'Chrome cleanup was not observed: ' + file);
  assert.equal(report.cleanup.temporaryDatabaseDirectoryRemoved, true, 'Test database cleanup was not observed: ' + file);
  return report;
}

function memoryWindows(row) {
  const idle = rawMemory(row.openingHeap.initial);
  const windows = Object.entries(row).filter(([name, value]) => name.endsWith('Heap') && value?.initial && value?.peak);
  if (row.longPlayback?.heap) windows.push(['continuousPlayback', row.longPlayback.heap]);
  const phases = Object.fromEntries(windows.map(([name, range]) => [name, {
    samples: range.samples,
    start: rawMemory(range.initial), independentPeaks: rawMemory(range.peak), end: rawMemory(range.last),
    independentPeakIncreaseFromIdle: memoryDelta(range.peak, idle),
  }]));
  return { idle, phases, marksUsedJsHeapOnly: row.first.openingPhases ?? null };
}

function modeledTiers(auxiliaryJsBytes, preloadedIndexEstimateBytes) {
  return Object.fromEntries(Object.entries(tiers).map(([tier, { width, height, capacity }]) => {
    const componentsWithContractCaps = {
      imageBytes: limits.imageBytes,
      extraImageCopyBytes: limits.imageBytes,
      canvasBytes: width * height * 4,
      extraCanvasCopyBytes: width * height * 4,
      variantBytes: limits.variantBytes,
      extraVariantCopyBytes: limits.variantBytes,
      responseAndDecodeInputBytes: limits.decodeInputBytes,
      auxiliaryJsBytes: limits.auxiliaryJsBytes,
    };
    const nominalTotal = Object.values(componentsWithContractCaps).reduce((sum, bytes) => sum + bytes, 0);
    const totalWithCaseJs = auxiliaryJsBytes === null ? null : nominalTotal - limits.auxiliaryJsBytes + auxiliaryJsBytes;
    const totalWithCaseJsAndIndexEstimate = totalWithCaseJs === null || preloadedIndexEstimateBytes === null
      ? null : totalWithCaseJs + preloadedIndexEstimateBytes;
    return [tier, { modelCanvas: [width, height], componentsWithContractCaps,
      nominalContract: limit(nominalTotal, capacity), capsPlusCaseJsPeak: limit(totalWithCaseJs, capacity),
      capsPlusCaseJsPeakAndPreloadedIndexEstimate: limit(totalWithCaseJsAndIndexEstimate, capacity) }];
  }));
}

function summarizeCase(row, indexEstimate) {
  const memory = memoryWindows(row);
  const peakJsIncrease = max(Object.values(memory.phases).map(phase => phase.independentPeakIncreaseFromIdle.usedSize));
  const scopedProbes = [['firstFrame', row.first], ['rapidSeek', row.seek], ['styleSwitch', row.switch],
    ['continuousPlaybackEnd', row.afterLong], ...row.reopens.map(item => ['close' + item.count, item.released])]
    .filter(([, probe]) => Boolean(probe));
  const probes = scopedProbes.map(([, probe]) => probe);
  const pools = probes.map(probe => probe.sharedPool).filter(Boolean);
  const residencies = probes.map(probe => probe.debug?.residency).filter(Boolean);
  const transports = residencies.map(state => state.transport).filter(Boolean);
  const metadata = residencies.map(state => state.metadata).filter(Boolean);

  const close = row.reopens.map(({ count, heap, released }) => ({
    count, memory: rawMemory(heap), memoryIncreaseFromIdle: memoryDelta(heap, memory.idle),
    appImageBytes: released.sharedPool?.imageBytes ?? null, imageRequests: released.sharedPool?.activeLoads ?? null,
    canvas: [released.canvas.width, released.canvas.height],
    stageCacheEstimateBytes: released.debug?.residency?.metadata?.stageCache?.retainedBytes ?? null,
    stageCacheConstructionEstimateBytes: released.debug?.residency?.metadata?.stageCache?.constructingBytes ?? null,
    compactHistoryReleased: Object.hasOwn(released.debug || {}, 'snapshotStorage') ? released.debug.snapshotStorage === null : null,
  }));
  const observedCanvasBytes = canvas => Number.isFinite(canvas?.width) && Number.isFinite(canvas?.height)
    ? canvas.width * canvas.height * 4 : null;
  const fullscreen = Object.fromEntries(Object.keys(tiers).map(tier => [tier,
    max((row.fullscreen || []).filter(canvas => canvas.budgetTier === tier).map(observedCanvasBytes))]));
  const slow = row.stress?.slow;
  const missing = row.stress?.missing;
  const measurementCoverage = {
    budgetCounterSnapshots: scopedProbes.map(([name]) => name),
    slowLoading: slow ? {
      pendingHeldCommittedPosition: slow.during.pending && slow.before.committed === slow.during.committed,
      pendingHeldCanvasPixels: slow.before.pixels === slow.during.pixels,
      completedTargetSceneMs: slow.lastTargetSceneMs, independentBudgetPeaks: null,
    } : null,
    missingImage: missing ? {
      injected: missing.injected, fallbackReady: missing.ready, fallbackPosition: missing.position,
      independentBudgetPeaks: null,
    } : null,
    fullscreen: row.fullscreen ? { backingCanvasMaxByTier: fullscreen, independentNonCanvasBudgetPeaks: null } : null,
    live: row.live ? { released: row.live.released, independentActiveBudgetPeaks: null } : null,
  };
  const full900 = row.longPlayback ? {
    sceneMs: row.longPlayback.end.sceneMs, tailMs: row.longPlayback.end.tailMs,
    endTick: row.longPlayback.endTick, phase: row.longPlayback.end.phase,
    verdict: row.longPlayback.result ?? null, verdictText: row.longPlayback.resultText ?? null,
    frames: row.longPlayback.frames, cpuP95Ms: row.longPlayback.cpuP95Ms,
    paintGapP95Ms: row.longPlayback.paintGapP95Ms, coldWaitP95Ms: row.longPlayback.coldWaitP95Ms,
  } : null;
  if (full900) {
    assert.deepEqual([full900.sceneMs, full900.tailMs, full900.endTick, full900.phase],
      [90_000, 1_200, 900, 'ended'], 'Long case did not finish: ' + row.id);
  }
  return {
    case: row.id, viewport: row.viewport, deviceScaleFactor: row.deviceScaleFactor,
    fixture: row.fixture, firstFrameMs: row.first.firstFrameMs,
    shortPlayback: row.playback ?? null, full900, memory, close, measurementCoverage,
    monitoredSubLimits: {
      auxiliaryJsGrowth: limit(peakJsIncrease, limits.auxiliaryJsBytes),
      auxiliaryJsGrowthAfterClose: limit(max(close.map(point => point.memoryIncreaseFromIdle.usedSize)), limits.auxiliaryJsBytes),
      appImageReservations: limit(max(pools.map(pool => pool.peakImageBytes)), limits.imageBytes),
      poolResponseReservations: limit(max(pools.map(pool => pool.peakResponseBytes)), limits.decodeInputBytes),
      decodeInputReservations: limit(max(transports.map(transport => transport.peakInputBytes)), limits.decodeInputBytes),
      transportConcurrency: limit(max(transports.map(transport => transport.peakActive)), limits.concurrentRequests),
      variantObserved: limit(max(probes.map(probe => probe.debug?.variants?.bytes)), limits.variantBytes),
      stageCacheStructureEstimate: limit(max(metadata.map(state => state.stageCache?.peakBytes)), limits.stageCacheEstimateBytes),
    },
    otherObservations: {
      largestSampledMetadataStructureBytes: max(metadata.map(value => value.peakEstimatedHeapBytes)),
      auxiliaryVariantScratchPeakBytes: max(probes.map(probe => probe.debug?.variants?.auxPeakBytes)),
      primaryCanvasBackingObservedBytes: max(probes.map(probe => observedCanvasBytes(probe.canvas))),
      preloadedIndexStructureEstimateBytes: indexEstimate,
    },
    modeledTiers: modeledTiers(peakJsIncrease, indexEstimate),
  };
}

function summarize(file) {
  const report = readReport(file);
  const indexValues = [report.indices?.runtime, report.indices?.stages].filter(Boolean).map(index => index.estimatedRetainedBytes);
  const indexEstimate = indexValues.length && indexValues.every(Number.isFinite)
    ? indexValues.reduce((sum, bytes) => sum + bytes, 0) : null;
  return {
    file: path.basename(file), revision: report.revision, chrome: report.chrome, started: report.started, finished: report.finished,
    unmeasuredByRunner: report.unmeasured ?? null, cleanup: report.cleanup,
    cases: report.cases.filter(row => row.openingHeap).map(row => summarizeCase(row, indexEstimate)),
  };
}

const files = process.argv.slice(2);
assert.ok(files.length > 0, 'Pass isolated Chrome JSON or JSON.GZ report paths');
console.log(JSON.stringify({
  units: 'bytes unless specified',
  measurementNotes: [
    'Chrome natural JS heap, ArrayBuffer/backing storage and embedder heap are independent observations. Their reported maxima can occur at different times. They are not summed.',
    'Auxiliary growth uses open-phase sampled JS peaks relative to each page idle. Repeated-close readings have a separate comparison to the same threshold and are excluded from the scene model. Ordinary browser/runtime activity and unswept objects may be included.',
    'Pool and transport lifetime counters can include operations that preceded a budget snapshot. Fullscreen has individual Canvas backing sizes. Slow loading and single-image fallback verify behavior; live play verifies movement and release. Those phases do not have separate active pool, input, metadata or heap peak observations.',
    'The preloaded manifest indices may already be in the idle baseline. The optional modeled estimate adds their structural estimate once; it is kept separate from measured JS growth.',
    'Both budget totals reserve specification caps for image/Canvas/variants/input and one additional graphics copy for each applicable component. The case-specific model substitutes the sampled JS peak for the 6 MiB allowance.',
  ],
  unknown: [
    'GPU driver/compositor actual independent buffers and release time to the operating system',
    'Overall process and device peak, and overlap between browser backing storage, input reservations and modeled buffers',
    'Full transient physical memory around each history rebuild, including samples between polling points',
  ],
  reports: files.map(summarize),
}, null, 2));
