'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { decode } = require('../../games/wizard/public/resource-codec');
const { resources } = require('../../games/wizard/public/handpainted-samples-index');

const qa = __dirname;
const artManifests = Object.entries(resources.groups).map(([group, spec]) => {
  const filename = spec.url.slice('/games/wizard/'.length);
  const manifest = decode(JSON.parse(fs.readFileSync(path.resolve(qa, '../../games/wizard/public', filename), 'utf8')));
  return { name: group.slice('handpainted-spell-'.length), pages: manifest.pages };
});
const imageNames = new Map(artManifests.flatMap(({ name, pages }) => pages.map(page => [page.url, name])));
const unpack = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const sum = values => values.reduce((a, b) => a + b, 0);
const MiB = 1024 ** 2;

function describe(list) {
  const sorted = list.filter(Number.isFinite).toSorted((a, b) => a - b);
  const pick = percentile => sorted[Math.ceil(sorted.length * percentile) - 1] ?? null;
  return { n: sorted.length, sum: sum(sorted), p50: pick(0.5), p95: pick(0.95) };
}

function phases(loads) {
  const good = loads.filter(load => load.outcome === 'ok');
  return {
    queueMs: describe(good.map(load => load.fetchAt - load.queuedAt)),
    fetchAndReadMs: describe(good.map(load => load.bodyAt - load.fetchAt)),
    validateAndBlobMs: describe(good.map(load => load.bitmapAt - load.bodyAt)),
    decodeMs: describe(good.map(load => load.bitmapDoneAt - load.bitmapAt)),
    imageReadyMs: describe(good.map(load => load.doneAt - load.queuedAt)),
  };
}

function summarizeShort({ mode, trace, snapshot, inputs }) {
  const { advances, prepares, frames, resources } = trace;
  const { loads, evictions, prefetch, json } = resources;
  const preparedByGeneration = new Map(prepares.filter(row => row.status === 'ready')
    .map(row => [row.generation, row]));
  const cold = frames.filter(frame => frame.cold && frame.advance >= 0);
  const completed = cold.filter(frame => advances[frame.advance + 1]);
  const matched = completed.flatMap(frame => {
    const prepare = preparedByGeneration.get(frame.generation);
    const current = advances[frame.advance];
    const next = advances[frame.advance + 1];
    if (!prepare || !Number.isFinite(current.raf) || !Number.isFinite(next.raf)) return [];
    const start = frame.commit - frame.waitMs;
    return [{
      prepareMs: prepare.ready - start,
      readyToCommitMs: frame.commit - prepare.ready,
      commitToNextAdvanceMs: next.at - frame.commit,
      clockLossMs: next.raf - current.raf - next.dt,
      postCommitCreditMs: next.dt,
      syncBeforeWaitMs: start - current.at,
      reportedWaitMs: frame.waitMs,
    }];
  });
  const ordered = [...loads.map(load => ({ ...load, at: load.queuedAt, load: true })), ...evictions]
    .toSorted((a, b) => a.at - b.at);
  const seen = new Set(), closed = new Set(), counts = {};
  for (const item of ordered) {
    const key = imageNames.get(item.url) ?? '既有素材';
    const count = counts[key] ??= { requests: 0, distinct: 0, repeats: 0, afterClose: 0, closes: 0, fileBytes: 0 };
    if (!item.load) {
      closed.add(item.url);
      count.closes++;
      continue;
    }
    count.requests++;
    count.fileBytes += item.bodyBytes;
    if (seen.has(item.url)) count.repeats++;
    else count.distinct++;
    if (closed.delete(item.url)) count.afterClose++;
    seen.add(item.url);
  }
  const credits = sum(advances.slice(1).map(row => row.dt));
  const wall = advances.at(-1).at - advances[0].at;
  const successful = new Map(loads.filter(load => load.outcome === 'ok').map(load => [load.url, load]));
  const decoded = images => sum(images.map(image => image.decodedBytes)) / MiB;
  const { metadata: { stageCache }, faults } = snapshot.debug.residency;
  assert.deepEqual(faults, []);
  assert.ok(inputs?.every(input => input.actual === input.tick) ?? true);
  assert.ok(matched.length >= completed.length * 0.99, '缺图交帧对应的恢复样本不足');
  assert.ok(loads.filter(load => load.outcome === 'ok').every(load => (load.reusedPng
    ? load.queuedAt <= load.bitmapAt && load.fetchAt === undefined
    : load.queuedAt <= load.fetchAt && load.fetchAt <= load.bodyAt && load.bodyAt <= load.bitmapAt) &&
    load.bitmapAt <= load.bitmapDoneAt && load.bitmapDoneAt <= load.doneAt), '成功图片缺少连续时戳');
  return {
    mode, inputs, advancedSceneMs: advances.at(-1).scene - advances[0].scene, inputsOnTime: inputs?.every(input => input.tick === input.actual),
    wall, credits, lostMs: wall - credits, paused: advances.filter(row => row.paused).length,
    coldFrames: cold.length, coldWithNext: completed.length, matchedRestart: matched.length,
    metrics: Object.fromEntries(Object.keys(matched[0] ?? {}).map(key => [key, describe(matched.map(row => row[key]))])),
    frameCpuMs: describe(frames.map(row => row.cpuMs)), imagePoolBytes: snapshot.sharedPool.peakImageBytes,
    stageEvictions: stageCache.evictions, png: loads.length, json: json.length, byAsset: counts,
    pngFetches: loads.filter(row => Number.isFinite(row.fetchAt)).length,
    pngReuses: loads.filter(row => row.reusedPng).length,
    workingSet: { distinctSuccessfulImages: successful.size, decodedMiB: decoded([...successful.values()]),
      handpaintedSampleDecodedMiB: decoded([...successful.values()].filter(image => imageNames.has(image.url))) },
    imagePhases: phases(loads),
    sampleImagePhases: phases(loads.filter(load => imageNames.has(load.url))),
    prefetch: { attemptsAtPool: prefetch.length, withMissingImages: prefetch.filter(row => row.missingBytes > 0).length,
      headroomBlocked: prefetch.filter(row => row.headroomBlocked).length, successful: prefetch.filter(row => row.outcome === 'ok').length },
  };
}

function liveArchive(dir) {
  const source = unpack(path.join(dir, 'live-long.json.gz')).cases[0];
  const [game] = source.games;
  const creditedMs = source.afterLong.debug.elapsedMs;
  return { ruleWallMs: game.ruleWallMs, wallMs: game.wallMs, creditedMs, lostMs: game.wallMs - creditedMs,
    afterOpeningWaitMs: sum(game.waits.slice(1)), coldFrames: game.coldFrames,
    networkBytes: source.afterLong.debug.residency.transport.receivedBytes };
}

function replayArchive() {
  const [source] = unpack(path.join(qa, 'raw/performance/replay-long.json.gz')).cases;
  const replay = source.longPlayback;
  const excess = replay.nativeWallMs - replay.end.mediaMs;
  const waits = sum(replay.waits);
  return { wallMs: replay.nativeWallMs, plannedMs: replay.end.mediaMs, coldFrames: replay.coldSteps,
    knownWaitMs: waits, extraMs: excess, unassignedMs: excess - waits,
    png: replay.fetches.png, stageEvictions: source.afterLong.debug.residency.metadata.stageCache.evictions };
}

function summarize(file) {
  const capture = unpack(file);
  assert.deepEqual(capture.errors, []);
  assert.deepEqual(capture.cases.map(row => row.mode), ['live', 'replay']);
  assert.deepEqual(capture.cases[0].native.sha256, capture.cases[1].native.sha256);
  assert.equal(capture.sampleResourceVersion, resources.version);
  assert.equal(capture.observation.scriptOverride, false);
  const old = liveArchive(path.resolve(qa, '../巫师对决试玩交帧复验_2026-11-24/raw'));
  const current = liveArchive(path.join(qa, 'raw/performance'));
  return { chrome: capture.chrome, commit: capture.commit, observation: capture.observation,
    evidence: { live: { old, current, addedLostMs: current.lostMs - old.lostMs,
      addedWaitMs: current.afterOpeningWaitMs - old.afterOpeningWaitMs }, replay: replayArchive() },
    art: artManifests.map(({ name, pages }) => ({ name, frames: pages.length,
      decodedMiB: sum(pages.map(page => page.decodedBytes)) / MiB })),
    short: capture.cases.map(summarizeShort) };
}

if (require.main === module) {
  assert.ok(process.argv[2], '请传入短段诊断原始记录路径');
  console.log(JSON.stringify(summarize(process.argv[2]), null, 2));
}
module.exports = { summarize };
