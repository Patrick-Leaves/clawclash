'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { isDeepStrictEqual: same } = require('node:util');
const { LIMITS } = require('../../games/wizard/public/frame-residency');
const { decode } = require('../../games/wizard/public/resource-codec');
const { resources: sampleIndex } = require('../../games/wizard/public/handpainted-samples-index');
const { MiB, heapWindows } = require('../巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs');
const { growthGate, summarizeAcceptance } = require('../巫师对决试玩交帧复验_2026-11-24/summary.cjs');
const { captureReplay } = require('../../test/helpers/wizard-full-scenarios');
const { createPlayback } = require('../../games/wizard/public/director');
const { makeSampleReplay } = require('./performance-workload.cjs');

const archiveDir = path.join(__dirname, 'raw', 'performance');
const publicDir = path.resolve(__dirname, '../../games/wizard/public');
const archivedScripts = ['/wizard-engine.js', ...[
  'visual', 'resource-codec', 'frame-residency', 'bounded-transport', 'resource-index', 'stage-index',
  'handpainted-samples-index', 'handpainted-expansion-index', 'streamed-assets', 'assets', 'snapshot-history',
  'presentation', 'director', 'render', 'pixelate', 'app',
].map(name => '/games/wizard/' + name + '.js')];
const originalThreeSpellCommits = new Set([
  'ebb8735ce5fce507b346d1b70563f1b224cb8fb5',
  'f372f3c0aa98dcd1a82d885f6d5fe04b124fb935',
]);
const originalThreeSpellScripts = archivedScripts.filter(url => url !== '/games/wizard/handpainted-expansion-index.js');
const firstGroup = {
  baseDir: __dirname,
  art: { index: sampleIndex, phases: { stun: 'flight', frost: 'flight', hellfire: 'status' } },
  makeReplay: makeSampleReplay,
};
const viewport = { width: 1280, height: 1000 };
const canvasLimit = 3840 * 2160 * 4;
const graphicsAndTransfer = 2 * (LIMITS.imageBytes + canvasLimit + LIMITS.variantBytes) + LIMITS.responseBytes;
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const empty = list => Array.isArray(list) && list.length === 0;
const within = (value, limit) => Number.isFinite(value) && value >= 0 && value <= limit;
const mib = bytes => Number.isFinite(bytes) ? bytes / MiB : null;
const unpack = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const check = (checks, name, pass) => { checks[name] = Boolean(pass); };
const all = checks => Object.values(checks).every(Boolean);

function evidenceFile(dir, name) {
  const exact = path.join(dir, name + '.json.gz');
  if (fs.existsSync(exact)) return exact;
  const filenames = fs.readdirSync(dir).filter(file => file.startsWith(name + '-') && file.endsWith('.FAILED.json.gz'));
  if (filenames.length !== 1) throw Error(`缺少唯一的 ${name} 记录。找到 ${filenames.length} 份失败归档`);
  return path.join(dir, filenames[0]);
}

function artifact(read, summarize, baseDir) {
  try {
    const file = read();
    const raw = unpack(file);
    return { file: path.relative(baseDir, file), ...summarize(raw) };
  } catch (error) { return { passed: false, error: error.message }; }
}

function ordinary(native, commit, expectedScripts) {
  const scripts = expectedScripts ?? (originalThreeSpellCommits.has(commit) ? originalThreeSpellScripts : archivedScripts);
  return native?.visibility === 'visible' && native.oldGlobals === false &&
    same(native.scripts, scripts) && same(native.limits, LIMITS) &&
    sha(native.htmlSha256) && scripts.every(url => sha(native.sha256?.[url]));
}

function noErrors(row) {
  return empty(row?.errors) && empty(row.consoleErrors) &&
    Array.isArray(row.requestFailures) && row.requestFailures.every(request => request.error === 'net::ERR_ABORTED');
}

function discharged(state, replay = false) {
  const { canvas, sharedPool: pool, debug } = state || {};
  const { transport, metadata } = debug?.residency || {};
  return state?.status === 'destroyed' && (!replay || debug.snapshotStorage === null) &&
    [canvas?.width, canvas?.height, pool?.imageBytes, pool?.responseBytes, pool?.activeLoads, pool?.leaseCount,
      pool?.requestCount, transport?.inputBytes, transport?.activeLoads, transport?.queued,
      metadata?.stageCache?.retainedBytes, metadata?.stageCache?.constructingBytes, debug?.variants?.bytes]
      .every(value => value === 0);
}

function resources(first, end, checks) {
  const values = [first, end].map(state => {
    const { debug, sharedPool: pool } = state || {};
    const { transport, metadata, faults, variantBytes } = debug?.residency || {};
    const stage = metadata?.stageCache;
    return {
      settings: pool?.maxBytes === LIMITS.imageBytes && pool?.maxResponseBytes === LIMITS.responseBytes &&
        pool?.maxConcurrent === 2 && stage?.limitBytes === 2 * MiB &&
        transport?.maxInputBytes === LIMITS.responseBytes && transport?.maxConcurrent === 2,
      inputsValid: transport?.overruns === 0 && empty(faults),
      canvasValid: debug?.canvas?.width > 0 && debug.canvas.width <= 3840 &&
        debug.canvas.height > 0 && debug.canvas.height <= 2160 && within(debug.canvas.bytes, canvasLimit),
      imageBytes: pool?.peakImageBytes, stageBytes: stage?.peakBytes,
      inputBytes: transport?.peakInputBytes, poolInputBytes: pool?.peakResponseBytes, requests: transport?.peakActive,
      variantBytes, variantAuxPeakBytes: debug?.variants?.auxPeakBytes,
    };
  });
  check(checks, 'declaredResourceLimits', values.every(row => row.settings));
  check(checks, 'resourceIntegrityAndCanvas', values.every(row => row.inputsValid && row.canvasValid));
  const caps = { imageBytes: LIMITS.imageBytes, stageBytes: 2 * MiB,
    inputBytes: LIMITS.responseBytes, poolInputBytes: LIMITS.responseBytes,
    requests: 2, variantBytes: LIMITS.variantBytes, variantAuxPeakBytes: LIMITS.variantBytes };
  return Object.fromEntries(Object.entries(caps).map(([name, limit]) => {
    const measured = values.map(row => row[name]);
    check(checks, name, measured.every(value => within(value, limit)));
    return [name, { opening: measured[0] ?? null, end: measured[1] ?? null, limit }];
  }));
}

function artworkUrls({ index, phases }) {
  return new Map(Object.entries(phases).map(([spell, stage]) => {
    const group = index.groups['handpainted-spell-' + spell];
    const manifest = decode(JSON.parse(fs.readFileSync(path.join(publicDir, group.url.slice('/games/wizard/'.length)))));
    const pages = new Map(manifest.pages.map(page => [page.id, page.url]));
    const urls = new Set(manifest.clips[stage].frames.filter(frame => frame.id.startsWith(stage + '/'))
      .map(frame => pages.get(manifest.frames[frame.id].page)));
    return [spell, { stage, urls }];
  }));
}

function paintedEffect(artwork, effect) {
  const match = artwork.get(effect?.spell);
  return !!match && effect.stage === match.stage && match.urls.has(effect.url);
}

function battlePosition(point) {
  return within(point?.sceneMs, 90_000) && within(point?.mediaMs, 91_200);
}

function paintedDraws(row, report, checks, profile) {
  const artwork = artworkUrls(profile.art);
  const evidence = Array.isArray(row.sampleArtDraws) ? row.sampleArtDraws : [];
  check(checks, 'exactlyThreeSampleDraws', evidence.length === artwork.size);
  const versionMatches = report.sampleResourceVersion === profile.art.index.version;
  for (const spell of artwork.keys()) {
    const matches = evidence.filter(draw => draw?.spell === spell && paintedEffect(artwork, draw) && battlePosition(draw));
    check(checks, 'painted-' + spell, versionMatches && matches.length === 1);
  }
  const result = { drawEvidence: evidence };
  if (profile.overlap) {
    const overlap = row.sampleOverlap;
    check(checks, 'oldAndNewPaintedInSameFrame',
      versionMatches && report.overlapResourceVersion === profile.overlap.index.version &&
      battlePosition(overlap) && paintedEffect(artwork, overlap.newEffect) &&
      paintedEffect(artworkUrls(profile.overlap), overlap.oldEffect));
    result.overlapEvidence = overlap ?? null;
  }
  return result;
}

function p95(values) {
  if (!values?.length || !values.every(value => within(value, Infinity))) return null;
  return values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
}

function timing(mode, row, sample, checks) {
  const live = mode === 'live';
  const wallMs = live ? sample.ruleWallMs : sample.nativeWallMs;
  const speed = (live ? 90_000 : 91_200) / wallMs;
  const { cpuP95Ms, paintGapP95Ms, cpu, gaps, frames } = sample;
  check(checks, 'speed', Number.isFinite(speed) && speed >= 0.95);
  check(checks, 'cpuP95', within(cpuP95Ms, 8.3));
  check(checks, 'frameGapP95', within(paintGapP95Ms, 33.4));
  check(checks, 'frameSampleIntegrity', frames >= 900 && cpu?.length === frames && gaps?.length === frames - 1 &&
    p95(cpu) === cpuP95Ms && p95(gaps) === paintGapP95Ms);

  const heap = live ? row.heap : sample.heap;
  const idle = live ? row.idleHeap : row.openingHeap?.initial?.usedSize;
  const peakDelta = Math.max(row.openingHeap?.jsPeakDelta, heap?.peak?.usedSize - idle);
  const total = graphicsAndTransfer + peakDelta;
  check(checks, 'naturalHeapPeak', within(peakDelta, LIMITS.auxiliaryJsBytes));
  check(checks, 'modeledTotal', within(total, LIMITS.totalBytes));
  const heapPeak = item => Math.max(idle, item?.initial?.usedSize ?? idle,
    ...(item?.timeline ?? []).map(sample => sample[1]));
  check(checks, 'heapPeakIntegrity', heapPeak(heap) === heap?.peak?.usedSize &&
    heapPeak(row.openingHeap) - idle === row.openingHeap?.jsPeakDelta);

  let windows;
  const timeline = heap?.timeline;
  if (timeline) {
    try { windows = heapWindows(timeline, idle); } catch {}
  }
  const first = timeline?.[0]?.[0], last = timeline?.at(-1)?.[0];
  const duration = last - first;
  const maxGap = timeline?.length > 1 ? Math.max(...timeline.slice(1).map(([time], i) => time - timeline[i][0])) : null;
  check(checks, 'continuousHeapSampling', windows && duration >= wallMs - 250 && duration <= wallMs + 2000 &&
    windows.full.length === Math.floor(duration / 10_000) && maxGap <= 500 &&
    timeline.slice(1).every(([time], i) => time > timeline[i][0]));
  const growth = windows ? growthGate(mode, windows.growth) : { growthLimitMiB: live ? 5 : 2, growthPass: false };
  check(checks, 'heapLowGrowth', growth.growthPass);
  return { wallMs, speed, frames, cpuP95Ms, paintGapP95Ms, heapWindows: windows?.full.length ?? 0,
    coldFrames: live ? sample.coldFrames : sample.coldSteps, coldWaitTotalMs: sample.waits?.reduce((sum, wait) => sum + wait, 0),
    ...(live ? { coldWaitAfterOpeningMs: sample.waits?.slice(1).reduce((sum, wait) => sum + wait, 0) } : {}),
    coldWaitP95Ms: p95(sample.waits), fetches: sample.fetches,
    heapSampleDurationMs: duration, maxHeapSampleGapMs: maxGap, firstLowMiB: mib(windows?.firstLow),
    lastLowMiB: mib(windows?.lastLow), growthMiB: mib(windows?.growth), ...growth,
    openingPeakMiB: mib(row.openingHeap?.jsPeakDelta), peakMiB: mib(peakDelta), modeledTotalMiB: mib(total) };
}

function summarizeLong(report, mode, profile) {
  const live = mode === 'live';
  const row = report.cases?.[0];
  const checks = {};
  check(checks, 'ordinaryHandpaintedDesktop', ordinary(row?.native, report.native?.commit, profile.expectedScripts) && same(row.viewport, viewport) &&
    row.deviceScaleFactor === 1 && row.id === (live ? 'live-handpainted-desktop' : 'handpainted-desktop') &&
    report.cases.length === 1 && row.native.version === report.resourceVersion &&
    report.native?.mode === 'ordinary-entry' && report.native.htmlOverride === false &&
    report.native.scriptOverride === false && report.native.apiFixtures === true && report.experimentOverride === null);
  check(checks, 'naturalObservation', report.observation?.screenshots === false && report.observation?.manualGc === false);
  check(checks, 'completedWithoutErrors', report.completed === true && empty(report.errors) && noErrors(row));
  check(checks, 'isolatedCleanup', ['browserClosed', 'serverExited', 'chromeExited', 'temporaryDatabaseDirectoryRemoved']
    .every(key => report.cleanup?.[key] === true));
  const sample = live ? row?.games?.[0] : row?.longPlayback;
  const answer = { checks, commit: report.native?.commit, chrome: report.chrome,
    graphics: report.graphicsContext, started: report.started, finished: report.finished,
    resourceVersion: report.resourceVersion, sampleResourceVersion: report.sampleResourceVersion,
    scripts: row?.native?.sha256, errors: report.errors ?? [], cleanup: report.cleanup };
  if (!sample) return { ...answer, passed: false };

  const releases = live ? sample.releases : row.fixture?.releases;
  const required = profile.requiredReleases ?? Object.keys(profile.art.phases);
  check(checks, profile.requiredReleases ? 'requiredSpellsReleased' : 'threeSpellsReleased', required.every(spell => releases?.includes(spell)));
  const draws = profile.drawEvidence ? profile.drawEvidence(row, report, checks, mode) : paintedDraws(row, report, checks, profile);
  if (profile.paintedLineup) check(checks, 'paintedLineup', profile.paintedLineup(row, mode));
  let plannedReplayMs;
  if (live) {
    check(checks, 'full900StepGame', row.games.length === 1 && sample.simulationTick === 900 &&
      sample.end?.over?.reason === 'time' && sample.over?.reason === 'time' && /时间到/.test(sample.resultText) &&
      sample.ruleWallMs > 0 && sample.ruleEndAt - sample.ruleStartAt === sample.ruleWallMs &&
      empty(sample.pauses) && empty(sample.errors));
    check(checks, 'scheduledKeyboardInput', same(sample.actions?.map(({ targetTick, key }) => [targetTick, key]),
      row.workload?.actions) && sample.actions?.every(action => action.beforeKeyTick === action.targetTick));
  } else {
    const { replay, coverage } = profile.makeReplay();
    const { events } = captureReplay(replay);
    const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    plannedReplayMs = createPlayback({ events, endTick: replay.ticks, speed: 1 }).endMediaMs();
    check(checks, 'replayFixtureMatches', row.fixture?.endHash === replay.endHash &&
      row.fixture?.eventCount === events.length && row.fixture?.eventsSha256 === digest(events) &&
      row.fixture?.logSha256 === digest([replay.decisionLog, replay.rngLog]));
    if (coverage !== undefined) check(checks, 'replayFixtureCoverage', same(row.fixture?.coverage, coverage));
    check(checks, 'full900StepReplay', row.fixture?.ticks === 900 && sample.endTick === 900 &&
      sample.end?.phase === 'ended' && sample.end.sceneMs === 90_000 && sample.end.tailMs === 1200 &&
      sample.end.mediaMs === plannedReplayMs && sample.speed === 1 && sample.visibility === 'visible' && sample.startMediaMs === 0 &&
      sample.nativeWallMs > 0 && sample.endAt - sample.startAt === sample.nativeWallMs &&
      sample.result?.integrityOk === true && /与记录一致/.test(sample.resultText) &&
      sample.result.over?.winner === row.fixture.winner && sample.result.over?.reason === row.fixture.reason &&
      empty(sample.errors));
  }
  check(checks, 'releasedAfterExit', discharged(row.released || row.reopens?.[0]?.released, !live));
  const measured = timing(mode, row, sample, checks);
  const resourcePeaks = resources(row.first, row.afterLong, checks);
  return { ...answer, passed: all(checks), releases, ...draws, ...measured, resourcePeaks,
    ...(plannedReplayMs === undefined ? {} : { plannedReplayMs, speedIncludingReflection: plannedReplayMs / measured.wallMs }) };
}

function lowForWindow(timeline, start) {
  const end = start + 10_000;
  const first = timeline.findLastIndex(([time]) => time <= start);
  const last = timeline.findIndex(([time]) => time >= end);
  const covered = first >= 0 && last > first && timeline.slice(first + 1, last + 1)
    .every(([time], i) => time > timeline[first + i][0] && time - timeline[first + i][0] <= 500);
  const values = covered ? timeline.slice(first, last + 1)
    .filter(([time]) => time >= start && time < end).map(([, used]) => used) : [];
  return values.length >= 50 && values.every(bytes => within(bytes, Infinity)) ? Math.min(...values) : null;
}

function summarizeRepeated(run, live, profile) {
  const row = run.rows?.[0];
  const checks = {};
  const games = row?.games ?? [];
  check(checks, 'sameHandpaintedPage', run.rows?.length === 1 && row.style === 'handpainted' && ordinary(row.native, run.commit, profile.expectedScripts) &&
    same(run.browserContext, { viewport, deviceScaleFactor: 1 }) && same(row.native.sha256, live.scripts) &&
    run.commit === live.commit && run.chrome === live.chrome && row.native.version === live.resourceVersion &&
    run.sampleResourceVersion === live.sampleResourceVersion && same(row.navigations, ['local/g/wizard',
      ...games.flatMap(() => ['local/g/wizard#play', 'local/g/wizard#guide'])]));
  check(checks, 'naturalObservation', run.observation?.sharedClock === 'Date.now' && run.observation.screenshots === false &&
    run.observation.manualGc === false && run.observation.heapSnapshots === false);
  check(checks, 'isolatedCleanup', same(run.cleanup, { serverExited: true, databaseRemoved: true, chromeExited: true }));
  check(checks, 'completedWithoutErrors', !run.failure && !row?.failure && noErrors(row));
  check(checks, 'threeDeterministicGames', games.length === 3 && games.every(game => game.result?.simulationTick === 900 &&
    game.result.over?.reason === 'time' && game.result.fixture && same(game.result.fixture, games[0].result.fixture)));
  const observations = games.map((game, i) => {
    const mark = game.releaseMarks;
    const timeline = row.timeline;
    const start = timeline.findLast(([time]) => time <= game.start)?.[0];
    const full = Math.max(0, Math.floor((game.end - start) / 10_000)) || 0;
    const lows = Array.from({ length: full }, (_, j) => lowForWindow(timeline, start + j * 10_000));
    const before = lowForWindow(timeline, game.start - 10_000);
    const early = lowForWindow(timeline, mark?.discarded);
    const late = lowForWindow(timeline, mark?.discarded + 10_000);
    const measured = full >= 2 && game.start - start <= 500 && [before, early, late, ...lows].every(Number.isFinite);
    const growth = measured ? lows.at(-1) - lows[0] : null;
    const cleared = discharged(game.released) && mark?.playerReferenceCleared === true &&
      mark.poolReferenceCleared === true && game.end <= mark.leave && mark.leave <= mark.discarded &&
      mark.discarded < mark.leave + 10_000;
    check(checks, 'game' + (i + 1) + '-exit', cleared);
    check(checks, 'game' + (i + 1) + '-heapObservation', measured);
    check(checks, 'game' + (i + 1) + '-heapLowGrowth', measured && growthGate('live', growth).growthPass);
    return { game: i + 1, windows: full, growthMiB: mib(growth), beforeClickLowMiB: mib(before),
      releasedFirstLowMiB: mib(early), releasedSecondLowMiB: mib(late), cleared };
  });
  const lows = observations.map(game => game.releasedSecondLowMiB);
  const complete = lows.length === 3 && lows.every(Number.isFinite);
  const closedRisesEveryRound = complete ? lows[0] < lows[1] && lows[1] < lows[2] : null;
  check(checks, 'noObservedSequentialAccumulation', complete && !closedRisesEveryRound);
  if (profile.repeatedEvidence) profile.repeatedEvidence(run, checks);
  return { passed: all(checks), checks, observations, closedRisesEveryRound, startEpochMs: games[0]?.driverStart,
    closedSpreadMiB: complete ? Math.max(...lows) - Math.min(...lows) : null,
    closedLastMinusFirstMiB: complete ? lows[2] - lows[0] : null, errors: [run.failure, row?.failure].filter(Boolean) };
}

function repeatedFile(dir, explicit) {
  if (explicit) return path.resolve(explicit);
  const repeated = path.join(dir, 'repeated-live');
  const files = fs.readdirSync(repeated).filter(name => /^handpainted-\d+\.json\.gz$/.test(name));
  if (files.length !== 1) throw Error('需有唯一的同页三局手绘记录，或在命令末尾明确传入档案路径');
  return path.join(repeated, files[0]);
}

function summarize(dir = archiveDir, repeatedRecord, profile = firstGroup) {
  const live = artifact(() => evidenceFile(dir, 'live-long'), raw => summarizeLong(raw, 'live', profile), profile.baseDir);
  const replay = artifact(() => evidenceFile(dir, 'replay-long'), raw => summarizeLong(raw, 'replay', profile), profile.baseDir);
  const repeated = artifact(() => repeatedFile(dir, repeatedRecord), raw => summarizeRepeated(raw, live, profile), profile.baseDir);
  const sameRun = Boolean(live.scripts && live.commit && live.chrome && live.graphics && live.sampleResourceVersion &&
    same(live.scripts, replay.scripts) && same(live.graphics, replay.graphics) &&
    live.commit === replay.commit && live.chrome === replay.chrome && live.resourceVersion === replay.resourceVersion &&
    live.sampleResourceVersion === replay.sampleResourceVersion && Date.parse(live.finished) <= Date.parse(replay.started));
  const repeatAfterReplay = Date.parse(replay.finished) <= repeated.startEpochMs;
  return { passed: sameRun && repeatAfterReplay && live.passed && replay.passed && repeated.passed, sameRun, repeatAfterReplay,
    limits: { ...LIMITS, stageBytes: 2 * MiB, maxRequests: 2, speed: 0.95, cpuP95Ms: 8.3, frameGapP95Ms: 33.4 },
    baseline: summarizeAcceptance(), live, replay, repeated };
}

module.exports = { summarize, archivedScripts };
if (require.main === module) {
  const archiveArgument = process.argv.slice(2).find(argument => argument.startsWith('--archive='));
  const archive = archiveArgument?.slice(10) ?? 'performance';
  if (!/^performance(?:-[a-z0-9]+)*$/.test(archive)) throw Error('无效的归档名');
  const repeated = process.argv.slice(2).find(argument => argument !== archiveArgument);
  const result = summarize(path.join(__dirname, 'raw', archive), repeated);
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
