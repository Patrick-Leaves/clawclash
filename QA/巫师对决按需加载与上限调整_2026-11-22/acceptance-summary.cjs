'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const zlib = require('node:zlib');
const { isDeepStrictEqual: same } = require('node:util');
const { MiB, heapWindows, mib } = require('./heap-windows.cjs');
const { LIMITS } = require('../../games/wizard/public/frame-residency');

const out = path.join(__dirname, 'raw', 'acceptance');
const originalEvents = path.join(__dirname, '../巫师对决资源返修_2026-11-17/Chrome_2026-11-22/events-ca8692a.json.gz');
const canvasAllowance = 3840 * 2160 * 4;
const graphicsAllowance = 2 * (LIMITS.imageBytes + canvasAllowance + LIMITS.variantBytes);
const allowance = graphicsAllowance + LIMITS.responseBytes;
const stageLimit = 2 * MiB;
const replayMediaMs = 91_200;
const minSpeed = 0.95;
const maxPaintGap = 33.4;
const maxCpu = 8.3;
const maxGrowth = 2 * MiB;
const rows = [];
const runtimeIdentities = [];
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const zero = (...values) => values.every(value => value === 0);
const empty = list => Array.isArray(list) && list.length === 0;
const within = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;
const check = (label, pass, detail = '') => rows.push({ label, ok: pass === true, detail });
const fixed = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '缺测';
const mb = value => Number.isFinite(value) ? mib(value) : '缺测';

const layouts = {
  desktop: { width: 1280, height: 1000, dpr: 1 },
  narrow: { width: 390, height: 884, dpr: 2 },
};
const paths = ['/wizard-engine.js', ...[
  'visual', 'resource-codec', 'frame-residency', 'bounded-transport', 'resource-index', 'stage-index',
  'streamed-assets', 'assets', 'snapshot-history', 'presentation', 'director', 'render', 'pixelate', 'app',
].map(name => '/games/wizard/' + name + '.js')];
const currentDigests = Object.fromEntries(paths.filter(url => url !== '/wizard-engine.js').map(url => {
  const file = path.resolve(__dirname, '../../games/wizard/public', path.basename(url));
  return [url, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
}));
const engineBundle = ['fixed', 'spellbook', 'replay_validate', 'engine', 'training_bots']
  .map(name => fs.readFileSync(path.resolve(__dirname, '../../games/wizard/engine', name + '.js'), 'utf8')).join('\n;\n');
currentDigests['/wizard-engine.js'] = crypto.createHash('sha256').update(engineBundle).digest('hex');

function open(name, expectedIds, identify = c => c.id) {
  try {
    const archive = path.join(out, name + '.json.gz');
    const result = JSON.parse(zlib.gunzipSync(fs.readFileSync(archive)));
    const finished = Date.parse(result.finished);
    const newerFailure = fs.readdirSync(out).find(file => {
      if (!file.startsWith(name + '-') || !file.endsWith('.FAILED.json.gz')) return false;
      const filename = path.join(out, file);
      try {
        const failure = JSON.parse(zlib.gunzipSync(fs.readFileSync(filename)));
        const failedAt = Date.parse(failure.finished ?? failure.recordedAt);
        if (Number.isFinite(finished) && Number.isFinite(failedAt)) return failedAt > finished;
      } catch { return true; }
      return fs.statSync(filename).mtimeMs > fs.statSync(archive).mtimeMs;
    });
    check(name + ' 最新归档', !newerFailure, newerFailure ?? '没有更新的失败记录');
    const ids = result.cases.map(identify);
    check(name + ' 完成、案例数和隔离清理',
      result.completed && empty(result.errors) && same(ids.toSorted(), expectedIds.toSorted())
      && ['browserClosed', 'serverExited', 'chromeExited', 'temporaryDatabaseDirectoryRemoved'].every(key => result.cleanup?.[key] === true),
      ids.join('、'));
    const version = /^runtime-v1-[a-f0-9]{64}$/.test(result.resourceVersion);
    check(name + ' 普通入口与运行上限',
      result.native?.mode === 'ordinary-entry' && result.native.htmlOverride === false && result.native.scriptOverride === false
      && result.native.apiFixtures === true && /^[a-f0-9]{40}$/.test(result.native.commit)
      && result.experimentOverride === null && result.model?.contract === 'desktop-single-tier-2026-11-22'
      && same(result.model.limits, LIMITS) && result.model.stageBytes === stageLimit && version,
      [result.native?.commit?.slice(0, 7), result.chrome, result.resourceVersion].join(' / '));
    for (const c of result.cases) {
      const native = c.native;
      const layout = layouts[c.layout || identify(c).split('-').at(-1)];
      if (native) runtimeIdentities.push([result.native?.commit, result.resourceVersion, paths.map(url => native.sha256?.[url])]);
      check(identify(c) + ' 页面脚本及浏览器错误',
        Boolean(native && same(native.scripts, paths) && same(native.limits, LIMITS) && native.version === result.resourceVersion
        && native.visibility === 'visible' && native.oldGlobals === false && sha(native.htmlSha256)
        && paths.every(url => sha(native.sha256?.[url])
          && native.sha256[url] === currentDigests[url]
          && (url === '/wizard-engine.js' || url.endsWith('/pixelate.js') || native.sha256[url] === result.sourceDigests[path.basename(url, '.js')]))
        && layout && c.viewport?.width === layout.width && c.viewport?.height === layout.height && c.deviceScaleFactor === layout.dpr
        && empty(c.errors) && Array.isArray(c.consoleErrors)
        && c.consoleErrors.every(msg => name === 'reopens' && c.stress?.missing?.injected > 0 && msg.includes('404'))
        && Array.isArray(c.requestFailures) && c.requestFailures.every(r => r.error === 'net::ERR_ABORTED')));
    }
    return result;
  } catch (error) {
    check(name + ' 原始证据', false, error.code === 'ENOENT' ? '缺少完整归档，检查同目录的 FAILED 文件' : error.message);
    return { cases: [] };
  }
}

function checkRelease(id, state, replay) {
  const pool = state?.sharedPool;
  const debug = state?.debug;
  const residency = debug?.residency;
  check(id + ' 关闭后资源归零', state?.status === 'destroyed'
    && (!replay || debug.snapshotStorage === null)
    && zero(state.canvas?.width, state.canvas?.height, pool?.imageBytes, pool?.responseBytes, pool?.activeLoads, pool?.requestCount, pool?.leaseCount,
      residency?.transport?.inputBytes, residency?.transport?.activeLoads, residency?.transport?.queued,
      residency?.metadata?.stageCache?.retainedBytes, residency?.metadata?.stageCache?.constructingBytes, debug?.variants?.bytes));
}

function budget(id, first, end, openingJs, longJs) {
  const js = Math.max(openingJs, longJs);
  check(id + ' JS 开局 / 整段峰值 ≤ 48 MiB', within(openingJs, LIMITS.auxiliaryJsBytes) && within(longJs, LIMITS.auxiliaryJsBytes),
    mb(openingJs) + ' / ' + mb(longJs) + ' MiB');
  check(id + ' 保守合计 ≤ 192 MiB', within(allowance + js, LIMITS.totalBytes), mb(allowance + js) + ' MiB');
  for (const [phase, state] of [['开局', first], ['整段', end]]) {
    const pool = state?.sharedPool;
    const debug = state?.debug;
    const { metadata, transport, variantBytes, faults } = debug?.residency || {};
    const stage = metadata?.stageCache;
    const canvas = debug?.canvas;
    check(id + ' ' + phase + '图片、阶段、输入、变体、画布与并发',
      pool?.maxBytes === LIMITS.imageBytes && pool?.maxResponseBytes === LIMITS.responseBytes && pool?.maxConcurrent === 2
      && within(pool.peakImageBytes, LIMITS.imageBytes) && within(pool.peakResponseBytes, LIMITS.responseBytes)
      && stage?.limitBytes === stageLimit && within(stage.peakBytes, stageLimit)
      && transport?.maxInputBytes === LIMITS.responseBytes && transport?.maxConcurrent === 2
      && within(transport.peakInputBytes, LIMITS.responseBytes) && within(transport.peakActive, 2) && transport.overruns === 0
      && within(variantBytes, LIMITS.variantBytes) && within(debug?.variants?.auxPeakBytes, LIMITS.variantBytes)
      && canvas?.width > 0 && canvas?.height > 0 && canvas.width <= 3840 && canvas.height <= 2160
      && within(canvas.bytes, canvasAllowance) && empty(faults),
      [mb(pool?.peakImageBytes), mb(stage?.peakBytes), mb(pool?.peakResponseBytes), mb(transport?.peakInputBytes),
        mb(variantBytes), mb(debug?.variants?.auxPeakBytes), mb(canvas?.bytes)].join(' / ') + ' MiB，并发 ' + (transport?.peakActive ?? '缺测'));
  }
}

function speedAndHeap(id, speed, cpu, gap, timeline, baseline, elapsed) {
  check(id + ' 折合速度 ≥ 0.95×', Number.isFinite(speed) && speed >= minSpeed, fixed(speed, 3) + '×');
  check(id + ' 帧间隔 P95 ≤ 33.4 ms', within(gap, maxPaintGap), fixed(gap, 1) + ' ms');
  check(id + ' 处理耗时 P95 ≤ 8.3 ms', within(cpu, maxCpu), fixed(cpu, 1) + ' ms');
  try {
    const w = heapWindows(timeline, baseline);
    const duration = timeline.at(-1)[0] - timeline[0][0];
    const gaps = timeline.slice(1).map((sample, i) => sample[0] - timeline[i][0]);
    check(id + ' 堆采样覆盖全段且 10 秒窗口连续', Number.isFinite(elapsed) && duration >= elapsed - 250
      && duration <= elapsed + 2000 && w.full.length === Math.floor(duration / 10_000)
      && gaps.every(value => value > 0 && value <= 500),
      fixed(duration / 1000, 2) + ' 秒，' + w.full.length + ' 个完整窗口，最长采样间隔 ' + Math.max(...gaps) + ' ms');
    check(id + ' 末窗低点增量 ≤ 2 MiB', Number.isFinite(w.growth) && w.growth <= maxGrowth, mb(w.firstLow) + ' → ' + mb(w.lastLow) + ' MiB');
  } catch (error) { check(id + ' 堆采样完整低点窗口', false, error.message); }
}

function checkStyles(id, style, state) {
  const groups = state?.debug?.residency?.metadata?.groups;
  const pixel = Array.isArray(groups) && groups.some(key => key.startsWith('pixel-wizard-'));
  const handpainted = Array.isArray(groups) && groups.some(key => key.startsWith('handpainted-wizard-'));
  check(id + ' 实际角色素材', pixel && handpainted === (style === 'handpainted'), groups?.join('、') ?? '缺测');
}

function checkPeak(id, heap, baseline, delta) {
  const timeline = heap?.timeline;
  const initial = heap?.initial?.usedSize ?? baseline;
  const samples = Array.isArray(timeline) ? timeline.map(row => row[1]) : [];
  check(id + ' 峰值和原始堆采样一致', Number.isFinite(initial) && Number.isFinite(baseline) && samples.length > 0
    && samples.every(value => Number.isFinite(value) && value >= 0) && Math.max(initial, ...samples) - baseline === delta);
}

function percentile95(samples) {
  if (!Array.isArray(samples) || !samples.length || !samples.every(value => within(value, Infinity))) return null;
  return samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
}

function run() {
  const replay = open('replay-long', ['pixel-desktop', 'pixel-narrow', 'handpainted-desktop', 'handpainted-narrow']);
  for (const c of replay.cases) {
    const p = c.longPlayback || {};
    check(c.id + ' 完整终局、内容与计时',
      c.fixture?.ticks === 900 && c.fixture.style === c.id.split('-')[0]
      && p.endTick === 900 && p.frames >= 900 && p.end?.phase === 'ended' && p.end?.mediaMs === replayMediaMs
      && p.end.sceneMs === 90_000 && p.end.tailMs === 1200 && p.result?.integrityOk === true && /与记录一致/.test(p.resultText)
      && p.result.over?.winner === c.fixture.winner && p.result.over?.reason === c.fixture.reason
      && p.speed === 1 && p.visibility === 'visible' && (!Object.hasOwn(p, 'startMediaMs') || p.startMediaMs === 0)
      && p.nativeWallMs > 0 && p.nativeWallMs === p.endAt - p.startAt && empty(p.errors),
      fixed(p.nativeWallMs / 1000, 2) + ' 秒，旧计时 ' + fixed(p.wallMs / 1000, 2) + ' 秒');
    speedAndHeap(c.id, replayMediaMs / p.nativeWallMs, p.cpuP95Ms, p.paintGapP95Ms, p.heap?.timeline,
      c.openingHeap?.initial?.usedSize, p.nativeWallMs);
    checkPeak(c.id + ' 开局', c.openingHeap, c.openingHeap?.initial?.usedSize, c.openingHeap?.jsPeakDelta);
    checkPeak(c.id + ' 整段', p.heap, c.openingHeap?.initial?.usedSize, p.jsPeakDeltaFromIdle);
    checkStyles(c.id, c.fixture?.style, c.first);
    budget(c.id, c.first, c.afterLong, c.openingHeap?.jsPeakDelta, p.jsPeakDeltaFromIdle);
    checkRelease(c.id, c.reopens?.[0]?.released, true);
  }
  if (replay.cases.length === 4) {
    for (const style of ['pixel', 'handpainted']) {
      const [a, b] = replay.cases.filter(c => c.id.startsWith(style + '-'));
      check(style + ' 两种视口使用同一回放', Boolean(a?.fixture && same(a.fixture, b?.fixture)));
    }
  }

  const live = open('live-long', ['live-pixel-desktop', 'live-handpainted-desktop']);
  for (const c of live.cases) {
    const g = c.games?.[0] || {};
    check(c.id + ' 真实规则走完 900 步并显示结果',
      c.games?.length === 1 && c.style === c.id.split('-')[1] && g.simulationTick === 900 && g.frames >= 900
      && g.ruleWallMs > 0 && g.ruleWallMs === g.ruleEndAt - g.ruleStartAt && Number.isFinite(g.tailWallMs)
      && g.openMs > 0 && g.end?.over?.reason === 'time' && g.over?.reason === 'time'
      && /时间到/.test(g.resultText) && empty(g.errors) && empty(g.pauses),
      fixed(g.ruleWallMs / 1000, 2) + ' 秒 + 尾段 ' + fixed(g.tailWallMs / 1000, 2) + ' 秒');
    check(c.id + ' 实际按键及释放技能', Array.isArray(g.actions) && g.actions.length === c.workload?.actions?.length
      && g.actions.every((action, i) => same([action.targetTick, action.key], c.workload.actions[i])
        && within(action.beforeKeyTick - action.targetTick, 3))
      && Array.isArray(g.releases) && g.releases.length >= 4, (g.releases ?? []).join('、'));
    check(c.id + ' 帧百分位和原始样本一致', g.cpu?.length === g.frames && g.gaps?.length === g.frames - 1
      && percentile95(g.cpu) !== null && percentile95(g.gaps) !== null
      && percentile95(g.cpu) === g.cpuP95Ms && percentile95(g.gaps) === g.paintGapP95Ms);
    speedAndHeap(c.id, 90_000 / g.ruleWallMs, g.cpuP95Ms, g.paintGapP95Ms, c.heap?.timeline, c.idleHeap, g.openMs + g.wallMs);
    checkPeak(c.id + ' 开局', c.openingHeap, c.idleHeap, c.openingHeap?.jsPeakDelta);
    checkPeak(c.id + ' 整段', c.heap, c.idleHeap, c.jsPeakDeltaFromIdle);
    checkStyles(c.id, c.style, c.first);
    budget(c.id, c.first, c.afterLong, c.openingHeap?.jsPeakDelta, c.jsPeakDeltaFromIdle);
    checkRelease(c.id, c.released, false);
  }

  const eventIds = Object.keys(layouts).flatMap(layout => ['reflection', 'wall', 'knockback'].map(id => id + '-' + layout));
  const events = open('event-frames', eventIds, c => c.id + '-' + c.layout);
  const original = JSON.parse(zlib.gunzipSync(fs.readFileSync(originalEvents)));
  for (const c of events.cases) {
    const expected = c.id === 'knockback' ? 6 : 9;
    const frames = c.frames ?? [];
    const originalCase = original.cases.find(ref => ref.id === c.id && ref.layout === c.layout);
    const matching = frames.filter(f => {
      const ref = originalCase?.frames.find(r => r.type === f.type && r.eventId === f.eventId && r.offset === f.offset);
      return ref && sha(f.pixels) && f.pixels === ref.pixels && f.width === ref.width && f.height === ref.height
        && ['mediaMs', 'sceneMs', 'tailMs', 'phase'].every(key => f.position?.[key] === ref.position[key]);
    });
    check(c.id + '-' + c.layout + ' 关键事件锚点与历史画面一致', c.playedAtSpeed === 2
      && frames.length === expected && c.reference?.frames === expected && c.reference.endHash === c.endHash
      && originalCase?.endHash === c.endHash && originalCase?.frames.length === expected
      && new Set(frames.map(f => JSON.stringify([f.type, f.eventId, f.offset]))).size === expected
      && matching.length === expected && frames.every(f => empty(f.faults)),
      matching.length + ' / ' + expected + ' 张');
  }

  const reopen = open('reopens', ['pixel-desktop']);
  for (const c of reopen.cases) {
    const count = c.reopens?.length ?? 0;
    check('连续重开并释放 20 次', count === 20 && c.reopens.every((r, i) => r.count === i + 1), String(count));
    for (const r of c.reopens ?? []) checkRelease('第 ' + r.count + ' 次关闭', r.released, true);
    const {slow, missing} = c.stress || {};
    check('慢图保留已提交画面，缺图回退', slow?.during?.pending === true && slow.during.pixels === slow.before?.pixels
      && sha(slow.before.pixels) && sha(slow.after?.pixels) && slow.after.pixels !== slow.before.pixels
      && missing?.ready === true && missing?.injected > 0 && missing.faults?.some(f => f.group.startsWith('wizard:')));
  }
  const historic = open('historical', ['historical-desktop']);
  for (const c of historic.cases) {
    check('旧外观回放打开、定位、换美术与播放', c.fixture?.selection?.metric?.startsWith('historical ')
      && c.first?.resources?.ready === true && c.seek?.position?.sceneMs === 5500 && c.switch?.position?.sceneMs === 5500
      && c.playback?.endMediaMs > c.playback?.startMediaMs && empty(c.first?.debug?.residency?.faults)
      && empty(c.switch?.debug?.residency?.faults));
    checkRelease('旧外观回放', c.reopens?.[0]?.released, true);
    check('普通训练对手方向键移动与离场', c.live?.moved?.sceneMs > c.live?.start?.sceneMs
      && c.live.moved.pos?.[1] !== c.live.start.pos?.[1] && c.live.released?.status === 'destroyed'
      && same(c.live.released.canvas, [0, 0]) && c.live.released.poolBytes === 0);
  }
  check('五组使用同一个运行版本及脚本摘要', runtimeIdentities.length === 14
    && runtimeIdentities.every(identity => same(identity, runtimeIdentities[0])), runtimeIdentities[0]?.[0]?.slice(0, 7) ?? '缺测');

  console.log('| 结果 | 检查项 | 实测 |\n|---|---|---|');
  for (const r of rows) console.log('| ' + (r.ok ? '通过' : '**未通过**') + ' | ' + r.label + ' | ' + r.detail.replaceAll('|', '\\|') + ' |');
  const failed = rows.filter(r => !r.ok).length;
  console.log(failed ? '\n结论：' + failed + '/' + rows.length + ' 项未通过' : '\n结论：全部 ' + rows.length + ' 项通过');
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) run();
