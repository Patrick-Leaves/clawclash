'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');

const baseline = path.join(__dirname, '../巫师对决全量手绘_2026-11-26/raw/performance');
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const sum = values => values.reduce((a, b) => a + b, 0);
const rounded = value => Number(value.toFixed(3));
const duration = ([start, end]) => end - start;
const overlap = (start, end, interval) => Math.max(0, Math.min(end, interval[1]) - Math.max(start, interval[0]));
const stats = values => {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = n => sorted[Math.ceil(sorted.length * n) - 1] ?? 0;
  return { count: values.length, totalMs: rounded(sum(values)), p50Ms: rounded(percentile(0.5)),
    p95Ms: rounded(percentile(0.95)), maxMs: rounded(sorted.at(-1) ?? 0) };
};
function union(intervals) {
  const merged = [];
  for (const interval of intervals.toSorted((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(interval[1], last[1]);
    else merged.push(interval.slice());
  }
  return merged;
}

function verify(report) {
  for (const field of ['errors', 'pageErrors', 'consoleErrors', 'pauses']) assert.deepEqual(report[field], [], field);
  assert.deepEqual(report.requestFailures.filter(([, reason]) => reason !== 'net::ERR_ABORTED'), []);
  assert.deepEqual(report.trace.ambiguities, []);
  assert.equal(report.trace.endpoint.simulationTick, report.endStep);
  assert.equal(report.endStep, 245);
  assert.equal(report.workload.liveSeed, 417031);
  assert.deepEqual(report.inputs.map(({ beforeKeyTick, key }) => [beforeKeyTick, key]), report.workload.liveActions);
  for (const seat of ['a', 'b']) {
    const { kind, preset, guardian } = report.appearances[seat];
    assert.deepEqual({ kind, preset, guardian }, report.workload.liveAppearances[seat]);
  }
  assert.equal(report.trace.selection.art, 'handpainted');
  assert.equal(report.trace.selection.quality, 'high');
  assert.equal(report.paint.provenance, 'committed-canvas-drawImage-url-rect');
  assert.ok(report.paint.actors.a && report.paint.actors.b);
  for (const seat of ['a', 'b']) {
    const witness = report.paint.guardianOverlaps[seat];
    assert.ok(new Set(witness.effects.map(effect => effect.id)).size >= 2);
    assert.ok(report.paint.rules.some(event => event.type === 'release' && event.spell === 'guardian' &&
      event.actorSeat === seat && event.castId === witness.guardian.castId));
  }
  assert.deepEqual(report.trace.waits.map(wait => wait.nativeWait), report.nativeWaits);
  assert.ok(report.trace.loads.filter(load => load.kind === 'image' && load.outcome === 'ok')
    .every(load => load.queued <= load.fetch && load.fetch <= load.headers && load.headers <= load.body &&
      load.body <= load.decode && load.decode <= load.decoded && load.decoded <= load.done));
}

function analyze(report) {
  verify(report);
  const { waits, clock, loads, releases, prefetch } = report.trace;
  const byUrl = Map.groupBy(loads, load => load.url);
  const byLoadId = new Map(loads.map(load => [load.id, load]));
  const byReleaseId = new Map(releases.map(release => [release.id, release]));
  const manifests = loads.filter(load => load.kind === 'manifest' && load.stage);
  const open = waits[0];
  const inGame = waits.slice(1);
  const rows = [];
  const stageTotals = new Map();
  const originTotals = new Map();
  const subjectTotals = new Map();
  const originByKind = new Map();
  const releaseScopes = new Map();
  let parallelImageRead = 0;
  let combinedImageRead = 0;
  let matchedMissingCount = 0;
  let missingCount = 0;
  let lastColdEnd = -Infinity;
  const poolDependencies = new Set();
  const reload = load => {
    const release = byReleaseId.get(load.release);
    const previous = byLoadId.get(release?.load);
    return release && previous?.outcome === 'ok' && previous.url === load.url && release.url === load.url &&
      previous.done <= release.at && release.at <= load.queued ? release : null;
  };
  const clockLoss = clock.slice(1).map(([raf, dt], i) => [clock[i][0], Math.max(clock[i][0], raf - dt)]);
  const accumulate = (map, key, ms) => {
    const row = map.get(key) || { count: 0, ms: 0 };
    row.count++;
    row.ms += ms;
    map.set(key, row);
  };
  const order = map => [...map].map(([label, { count, ms }]) => ({ label, count, ms: rounded(ms) }))
    .toSorted((a, b) => b.ms - a.ms);

  for (const wait of inGame) {
    assert.ok(wait.start <= wait.ready && wait.ready <= wait.submit && wait.submit <= wait.firstDraw &&
      wait.firstDraw <= wait.painted, '交帧时序 ' + wait.generation);
    assert.equal(clock[wait.clock][0], wait.raf);
    const segments = [];
    const record = (label, from, to, lower = wait.start, upper = wait.submit) => {
      const start = Math.max(from, lower, wait.start), end = Math.min(to, upper, wait.submit);
      if (start < end) segments.push({ label, start, end });
    };
    let stageMs = 0;
    const stageIds = [];
    for (const attempt of wait.attempts.filter(item => item.status === 'resample')) {
      const start = attempt.at, end = attempt.done;
      stageMs += end - start;
      const missing = new Set(attempt.subjects.filter(item => item.stageCached === false)
        .map(item => [item.kind, item.id, item.stage].join('/')));
      const tasks = manifests.filter(load => load.done >= start && load.queued <= end &&
        (load.foreground === wait.generation || (load.speculative && missing.has(load.stage.join('/').replace(/^(handpainted|pixel)-(spell|guardian)-/, '$2/')))));
      let cursor = start;
      for (const load of tasks.toSorted((a, b) => a.queued - b.queued)) {
        stageIds.push(load.id);
        const leg = (label, to) => {
          if (to == null) return;
          const next = Math.max(cursor, Math.min(end, to));
          record(label, cursor, next);
          cursor = next;
        };
        leg('阶段清单协调、解包与验证', load.queued);
        leg('阶段清单传输前等待', load.fetch);
        leg('阶段清单读取', load.body);
        leg('阶段清单校验及 JSON 解析', load.done);
      }
      record(tasks.length ? '阶段清单协调、解包与验证' : '阶段清单未细分', cursor, end);
    }
    let leader = null;
    let leaderOrigin = null;
    let leaderSubjects = [];
    let leaderMs = 0;
    const matched = [];
    for (const pool of wait.pools) {
      const missing = pool.images.filter(image => image.state !== 'ready');
      const matchedHere = [];
      for (const image of missing) {
        missingCount++;
        const matching = byUrl.get(image.url)?.filter(load =>
          load.outcome === 'ok' && load.done >= pool.at && load.queued <= pool.done);
        if (matching?.length === 1) {
          matchedMissingCount++;
          poolDependencies.add(matching[0].id);
          matchedHere.push(matching[0]);
        }
      }
      matched.push(...matchedHere.map(load => load.id));
      const intervals = matchedHere.map(load => [Math.max(pool.probed, load.fetch), Math.min(pool.done, load.body)])
        .filter(([start, end]) => start < end);
      parallelImageRead += sum(intervals.map(duration));
      combinedImageRead += sum(union(intervals).map(duration));

      if (missing.length === 0 || matchedHere.length !== missing.length) continue;
      leader = matchedHere.toSorted((a, b) => b.done - a.done)[0];
      leaderSubjects = wait.subjects.filter(item => item.url === leader.url);
      const prior = byUrl.get(leader.url).find(load => load.id < leader.id);
      leaderOrigin = reload(leader) ? '释放后再请' : prior ? '曾请求，未证实先释放' : '首次请求';
      let cursor = pool.probed;
      const leg = (label, to) => {
        if (to == null) return;
        const next = Math.max(cursor, Math.min(pool.done, to));
        record(label, cursor, next);
        cursor = next;
      };
      if (leader.poolStart != null) {
        leg('图片池同步检查与登记', Math.min(pool.returned, leader.poolStart));
        leg(wait.cleanup || missing.some(image => image.abandoned) ? '图片池清理／排队' : '图片池排队', leader.poolStart);
      }
      leg('图片传输前等待', leader.fetch);
      leg('图片读取', leader.body);
      leg('图片校验与解码准备', leader.decode);
      leg('图片解码', leader.decoded);
      leg('图片完成到池交回', pool.done);
      leaderMs += cursor - pool.probed;
    }
    record('素材备齐到提交开始', wait.ready, wait.submit);
    const merged = union(segments.map(segment => [segment.start, segment.end]));
    const measured = wait.submit - wait.start;
    const accounted = sum(merged.map(duration));
    assert.ok(Math.abs(accounted - sum(segments.map(segment => segment.end - segment.start))) < 0.001,
      '存在重复归因 ' + wait.generation);
    for (const { label, start, end } of segments) accumulate(stageTotals, label, end - start);
    if (measured > accounted) accumulate(stageTotals, '未细分或采样边界', measured - accounted);
    if (leader) {
      accumulate(originTotals, leaderOrigin, leaderMs);
      const subject = leaderSubjects.map(item => [item.kind, item.id, item.stage].join('/')).sort().join(' + ');
      accumulate(subjectTotals, subject || '其他画布依赖', leaderMs);
      accumulate(originByKind, leaderOrigin + ' · ' + (leaderSubjects[0]?.kind ?? 'other'), leaderMs);
      const released = reload(leader);
      if (released) {
        const scope = typeof released.scope === 'number' ? '前台准备' : released.scope === 'prefetch' ? '提前读图' : '未确定';
        accumulate(releaseScopes, scope, leaderMs);
      }
    }
    // The following RAF timestamp can still be behind the submission clock.
    // Include the observed loss carried into later callbacks, once per interval.
    const lostMs = clockLoss[wait.clock] ? sum(clockLoss.map(interval =>
      overlap(Math.max(wait.raf, lastColdEnd), wait.submit, interval))) : null;
    lastColdEnd = Math.max(lastColdEnd, wait.submit);
    rows.push({ generation: wait.generation, tick: wait.position[0], sceneMs: rounded(wait.position[1]),
      waitMs: rounded(measured), stageMs: rounded(stageMs), imageMs: rounded(leaderMs),
      lostMs: lostMs == null ? null : rounded(lostMs),
      fromReadyToFirstDrawMs: rounded(wait.firstDraw - wait.ready),
      fromReadyToPaintMs: rounded(wait.painted - wait.ready), stages: stageIds, matched,
      leader: leader?.id, origin: leaderOrigin, release: leader ? reload(leader)?.id : undefined,
      drawn: leader ? wait.draws.filter(([id]) => id === leader.id).map(([, at, rect, smooth]) => ({ at, rect, smooth })) : [],
      subjects: leaderSubjects, events: wait.events, segments });
  }
  const lostPerWait = sum(rows.map(row => row.lostMs ?? 0));
  const totalClockLoss = sum(clockLoss.map(duration));
  const ruleWallMs = report.ruleEnd - report.first;
  const images = loads.filter(load => load.kind === 'image');
  const successful = images.filter(load => load.outcome === 'ok');
  return {
    run: { commit: report.commit, chrome: report.chrome, ruleWallMs: rounded(ruleWallMs), speed: report.endStep * 100 / ruleWallMs,
      clockSamples: clock.length, ruleClockAdvancedMs: rounded(sum(clock.map(row => row[1]))),
      poolPeakBytes: report.residency.pool.peakImageBytes, stageEvictions: report.residency.metadata.stageCache.evictions },
    opening: { nativeWaitMs: rounded(open.nativeWait), readyToFirstDrawMs: rounded(open.firstDraw - open.ready) },
    waits: stats(inGame.map(wait => wait.nativeWait)),
    clock: { coldMs: rounded(lostPerWait), outsideColdMs: rounded(totalClockLoss - lostPerWait),
      missingResume: rows.filter(row => row.lostMs == null).map(row => row.generation),
      zeroDtAfterWait: inGame.filter(wait => clock[wait.clock + 1]?.[1] === 0).length },
    fromReadyToSubmit: stats(inGame.map(wait => wait.submit - wait.ready)),
    fromReadyToFirstDraw: stats(rows.map(row => row.fromReadyToFirstDrawMs)),
    fromReadyToPaint: stats(rows.map(row => row.fromReadyToPaintMs)),
    byStage: order(stageTotals), byImageOrigin: order(originTotals), byImageOriginAndKind: order(originByKind),
    bySubject: order(subjectTotals), releaseScopes: order(releaseScopes),
    resources: { missingCount, matchedMissingCount, poolDependencies: poolDependencies.size,
      multiImageWaits: rows.filter(row => row.matched.length > 1).length,
      imageReadSumMs: rounded(parallelImageRead), imageReadUnionMs: rounded(combinedImageRead),
      stageLoads: manifests.length, stageWaits: rows.filter(row => row.stageMs > 0).length,
      imageRequests: images.length, imageSuccesses: successful.length, uniqueSuccessfulUrls: new Set(successful.map(load => load.url)).size,
      imageReleasedBeforeRequest: images.filter(reload).length, imageReleasedBeforeSuccess: successful.filter(reload).length,
      guardianFirstReadWithoutStageLoad: stats(rows.filter(row => row.origin === '首次请求' && row.stageMs === 0 &&
        row.subjects.some(subject => subject.kind === 'guardian')).map(row => row.imageMs)),
      releases: releases.length, releasesInForegroundPrepare: releases.filter(release => typeof release.scope === 'number').length,
      releasesInPrefetchCall: releases.filter(release => release.scope === 'prefetch').length,
      prefetchCalls: prefetch.length, prefetchCompletedTrue: prefetch.filter(row => row.ok).length },
    coverage: report.paint.guardianOverlaps,
    rows,
  };
}

function historic(file) {
  const report = read(file);
  const row = report.cases[0];
  const game = row.games[0];
  const steps = report.preflightSteps ?? game.simulationTick;
  return { steps, exportedStep: game.simulationTick, ruleWallMs: game.ruleWallMs, speed: steps * 100 / game.ruleWallMs,
    openingMs: game.waits[0], waits: stats(game.waits.slice(1)), poolPeakBytes: row.poolPeak };
}

if (require.main === module) {
  const report = read(path.join(__dirname, 'raw/live-245.json.gz'));
  const formalFile = path.join(baseline, 'live-long.json.gz');
  const formal = read(formalFile).cases[0];
  assert.deepEqual(report.native.sha256, formal.native.sha256, '与正式试玩的页面脚本摘要一致');
  assert.deepEqual(report.native.limits, formal.native.limits, '与正式试玩的资源上限一致');
  const { rows, ...summary } = analyze(report);
  const selected = process.argv.slice(2).filter(arg => arg.startsWith('--frame=')).map(arg => Number(arg.slice(8)));
  if (selected.length) {
    const details = selected.map(generation => {
      const summary = rows.find(row => row.generation === generation);
      assert.ok(summary, '没有找到等待画面 ' + generation);
      const wait = report.trace.waits.find(wait => wait.generation === generation);
      const release = report.trace.releases.find(row => row.id === summary.release);
      const loads = report.trace.loads.filter(row => [...summary.stages, ...summary.matched, release?.load].includes(row.id));
      const rules = report.paint.rules.filter(rule => summary.events.includes(rule.eventId) ||
        summary.subjects.some(subject => subject.cast != null && subject.cast === rule.castId && rule.type === 'release'));
      return { summary, wait, rules, loads, release };
    });
    console.log(JSON.stringify(details, null, 2));
  } else {
    const details = process.argv.includes('--all') ? rows : rows.toSorted((a, b) => b.waitMs - a.waitMs).slice(0, 6);
    console.log(JSON.stringify({ ...summary, historicShort: historic(path.join(baseline, 'preflight/live-long.json.gz')),
      historicLong: historic(formalFile), waitsDetail: details }, null, 2));
  }
}

module.exports = { verify, analyze, read };
