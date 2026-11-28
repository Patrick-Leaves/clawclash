'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { analyze, read } = require('../巫师对决全量手绘试玩等图_2026-11-28/summarize.cjs');

const archive = path.join(__dirname, 'raw');
const round = value => Number(value.toFixed(3));
const countSum = rows => round(rows.reduce((sum, row) => sum + row.ms, 0));
const isCache = entry => entry.delivery === 'cache' || (entry.transferBytes === 0 && entry.encodedBytes > 0);

function imageCache(report) {
  const entries = report.resourceTimings.filter(entry => entry.url.endsWith('.png'));
  const byUrl = Map.groupBy(entries, entry => entry.url);
  const ids = new Map(report.trace.releases.map(release => [release.id, release]));
  const matchedHits = [];
  const usedCacheUrls = new Set();
  const consumed = new Set();
  let matched = 0;
  for (const load of report.trace.loads) {
    if (load.kind !== 'image' || load.outcome !== 'ok') continue;
    const nearby = (byUrl.get(load.url) ?? []).filter(entry =>
      !consumed.has(entry) && Math.abs(entry.start - load.fetch) <= 2);
    if (nearby.length !== 1) continue;
    const [entry] = nearby;
    consumed.add(entry);
    matched++;
    if (isCache(entry)) {
      matchedHits.push({ load: load.id, release: ids.get(load.release)?.id, entry });
      usedCacheUrls.add(load.url);
    }
  }
  const distinctPngs = new Map(entries.map(entry => [entry.url, entry.encodedBytes]));
  return { pngTimings: entries.length, pngCacheHits: entries.filter(isCache).length,
    matched, matchedCacheHits: matchedHits.length,
    matchedCacheHitsAfterRelease: matchedHits.filter(row => row.release != null).length,
    transferredBytes: entries.reduce((sum, entry) => sum + entry.transferBytes, 0),
    distinctPngEncodedBytes: [...distinctPngs.values()].reduce((sum, bytes) => sum + bytes, 0),
    distinctHitPngEncodedBytes: [...usedCacheUrls].reduce((sum, url) => sum + distinctPngs.get(url), 0),
    examples: matchedHits.filter(row => row.release != null).slice(0, 3) };
}

function heapWindows(timeline) {
  const start = timeline[0][0];
  const complete = Math.floor((timeline.at(-1)[0] - start) / 10000);
  const lowPoints = Array(complete).fill(Infinity);
  for (const [at, bytes] of timeline) {
    const window = Math.floor((at - start) / 10000);
    if (window < complete) lowPoints[window] = Math.min(lowPoints[window], bytes);
  }
  return { complete, lowPoints, growthBytes: complete > 1 ? lowPoints.at(-1) - lowPoints[0] : null };
}

function summarize(report) {
  if (report.failure) return { label: report.label, failure: report.failure };
  const analysis = analyze(report);
  const { run, waits, clock, byStage, byImageOrigin, releaseScopes, resources } = analysis;
  const { metadata, transport } = report.residency;
  const limits = report.native.limits;
  const modeledBytes = 2 * (limits.imageBytes + 3840 * 2160 * 4 + limits.variantBytes) +
    limits.responseBytes + report.heap.jsPeakDelta;
  assert.ok(modeledBytes <= limits.totalBytes, report.label + ' 保守总量估算');
  const stage = label => byStage.find(row => row.label === label)?.ms ?? 0;
  const origin = label => byImageOrigin.find(row => row.label === label) ?? { count: 0, ms: 0 };
  const speculatedStages = report.trace.loads.filter(row => row.stage && row.speculative && row.outcome === 'ok')
    .map(row => row.stage.join('/'));
  return {
    label: report.label, commit: report.commit, chrome: report.chrome, serverSha256: report.serverSha256,
    resourceRoutesSha256: report.resourceRoutesSha256,
    scriptSha256: Object.fromEntries(Object.entries(report.native.sha256).filter(([url]) =>
      /\/(?:frame-residency|bounded-transport|streamed-assets|render|app)\.js$/.test(url))),
    ruleWallMs: run.ruleWallMs, shortSpeed: round(run.speed), waitCount: waits.count, waitMs: waits.totalMs,
    waitP95Ms: waits.p95Ms, clockLossMs: clock.coldMs,
    firstImage: origin('首次请求'), rereadImage: origin('释放后再请'), releaseScopes,
    guardianFirstReadWithoutStageLoad: resources.guardianFirstReadWithoutStageLoad,
    stageWaitFrames: resources.stageWaits, stageReadMs: stage('阶段清单读取'),
    stagePreparationMs: countSum(byStage.filter(row => row.label.startsWith('阶段清单'))),
    speculatedStages,
    ruleEventCount: report.paint.rules.length,
    ruleEventsSha256: createHash('sha256').update(JSON.stringify(report.paint.rules)).digest('hex'),
    successfulImageLoads: resources.imageSuccesses, allReloadsAfterRelease: resources.imageReleasedBeforeSuccess,
    imageReadMs: stage('图片读取'), imageDecodeMs: stage('图片解码'), httpCache: imageCache(report),
    paintWitness: Object.fromEntries(Object.entries(report.paint.guardianOverlaps).map(([seat, frame]) =>
      [seat, { guardian: frame.guardian.id, effects: frame.effects.map(effect => effect.id), sceneMs: round(frame.sceneMs) }])),
    budget: {
      imagePeakBytes: run.poolPeakBytes, stagePeakBytes: metadata.stageCache.peakBytes,
      stageEvictions: run.stageEvictions, transferPeakBytes: transport.peakInputBytes,
      requestConcurrency: transport.peakActive, jsNaturalPeakDeltaBytes: report.heap.jsPeakDelta,
      sampledVariantBytes: report.variants?.bytes ?? null,
      conservativeApplicationBytes: modeledBytes, heapSamples: report.heap.samples,
      shortHeapWindows: heapWindows(report.heap.timeline),
      releasedOnExit: report.released.status === 'destroyed',
    },
  };
}

if (require.main === module) {
  const labels = process.argv.slice(2);
  for (const label of labels) assert.match(label, /^[a-z0-9][a-z0-9-]{0,47}$/);
  const filenames = labels.length ? labels.map(label => label + '.json.gz')
    : fs.readdirSync(archive).filter(file => file.endsWith('.json.gz')).sort();
  const rows = filenames.map(file => summarize(read(path.join(archive, file))));
  const valid = rows.filter(row => !row.failure);
  const baseline = valid.find(row => row.label === 'baseline') ?? valid[0];
  if (baseline) {
    for (const row of valid) {
      assert.equal(row.ruleEventsSha256, baseline.ruleEventsSha256, row.label + ' 规则事件与基线不同');
      row.deltaToBaseline = {
        wallMs: round(row.ruleWallMs - baseline.ruleWallMs), waitCount: row.waitCount - baseline.waitCount,
        waitMs: round(row.waitMs - baseline.waitMs), clockLossMs: round(row.clockLossMs - baseline.clockLossMs),
      };
    }
  }
  console.log(JSON.stringify(rows, null, 2));
  if (rows.some(row => row.failure)) process.exitCode = 1;
}

module.exports = { summarize };
