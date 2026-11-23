'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const root = path.join(__dirname, 'raw-ab');
const { heapWindows } = require('../heap-windows.cjs');
const read = name => JSON.parse(gunzipSync(fs.readFileSync(path.join(root, name))));
const session = process.argv.find(arg => arg.startsWith('--session='))?.slice(10);
const names = fs.readdirSync(root).filter(name => name.startsWith('live-') && name.endsWith('.json.gz')
  && (!session || name.endsWith('-' + session + '.json.gz') || name.endsWith('-' + session + '.FAILED.json.gz')));
const all = names.map(file => ({ file, ...read(file) }));
const rows = all.filter(row => !row.failed).sort((a, b) => a.started.localeCompare(b.started));
const terms = ['pixel', 'handpainted'];
const mib = n => (n / 1024 ** 2).toFixed(2);
const fmtDelta = n => (n >= 0 ? '+' : '') + n.toFixed(3);
const median = list => list.toSorted((a,b) => a - b)[Math.floor(list.length / 2)];
const sourceIdentical = (a,b) => assert.deepEqual(a.native, b.native);
const maxInput = 2 * 1024 ** 2;
const stageHeadroom = 512 * 1024, imageHeadroom = 8 * 1024 ** 2;

function requestEvidence(row, job) {
  if (!job.finishedAt) return { stage: [], page: [] };
  const timeOrigin = row.game.timeOrigin;
  const range = row.resources.filter(([, start, duration]) =>
    start >= timeOrigin + job.at - 2 && start + duration <= timeOrigin + job.finishedAt + 2);
  return {
    stage: range.filter(([url]) => url.includes('-spell-' + job.spell + '/flight.json')),
    page: range.filter(([url]) => url === job.page),
  };
}

console.log('| 场次 | 美术 | 预取 | 规则秒数 | 速度 | 等待帧 | 等待秒数 | 帧间隔 P95 ms | 处理 P95 ms | 开局堆 / 长局堆 / 保守总量 MiB | 图片 / 阶段 / 输入峰值 MiB | 堆低点变化 MiB（全段 / 首帧起） | 准备阶段 / 页 |');
console.log('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const row of rows) {
  const s = row.summary;
  const f = row.game.fixture;
  const evidence = f.jobs.map(job => ({ job, ...requestEvidence(row, job) }));
  const stages = evidence.filter(({ job, stage }) => !job.stageAlreadyReady && job.stageReady && job.samples > 1 && stage.length);
  const pages = evidence.filter(({ job, page }) => job.loadedImage && page.length);
  assert.equal(stages.length, s.firstStages, row.file + ' unmatched stage load');
  assert.equal(pages.length, s.loadedPages, row.file + ' unmatched image load');
  if (row.mode === 'off') assert.equal(f.jobs.length, 0);
  else {
    assert.ok(stages.length && pages.length, row.file + ' no proven prefetch');
    assert.equal(new Set(f.jobs.map(job => job.key)).size, f.jobs.length);
    const releases = new Map(f.events.filter(([, ,kind]) => kind === 'release').map(([tick,,,,,castId]) => [castId, tick]));
    for (const { job } of stages.concat(pages)) {
      const castId = +job.key.split('/')[0];
      assert.ok(f.events.some(([tick,,kind,,,id]) => kind === 'chant' && id === castId && tick <= job.tick));
      if (releases.has(castId)) assert.ok(job.tick <= releases.get(castId), row.file + ' forecast already released');
    }
  }
  const pool = row.after.debug.residency.pool;
  const stagePeak = s.stagePeakBytes;
  assert.equal(s.transport.maxConcurrent, 2);
  assert.equal(s.transport.overruns, 0);
  assert.deepEqual(row.after.debug.residency.faults, []);
  const rawHeap = heapWindows(row.heap.timeline, row.heap.initial.usedSize);
  const alignedHeap = heapWindows(row.heap.timeline.filter(([time]) => time >= row.game.firstFrameEpoch), row.heap.initial.usedSize);
  assert.ok(s.transport.peakActive <= 2);
  assert.equal(s.transport.maxInputBytes, maxInput);
  assert.ok(s.transport.peakInputBytes <= maxInput);
  assert.ok(stagePeak <= row.model.stageBytes && pool.peakImageBytes <= row.model.limits.imageBytes);
  assert.ok(s.paintGapP95Ms <= 33.4 && s.cpuP95Ms <= 8.3);
  assert.ok(s.jsOpeningPeakDelta <= s.jsPeakDelta && s.jsPeakDelta <= row.model.auxiliaryLimitBytes);
  assert.ok(s.modeledPeakBytes <= row.model.totalLimitBytes);
  console.log('|', row.pair, '|', row.style === 'pixel' ? '像素' : '手绘混合', '|', row.mode === 'off' ? '关' : '开', '|',
    (s.wallMs / 1000).toFixed(3), '|', s.speed.toFixed(4), '|', s.coldFrames, '|', (s.coldWaitMs / 1000).toFixed(3), '|',
    s.paintGapP95Ms.toFixed(2), '|', s.cpuP95Ms.toFixed(2), '|',
    [s.jsOpeningPeakDelta,s.jsPeakDelta,s.modeledPeakBytes].map(mib).join(' / '), '|',
    [s.peakImageBytes,s.stagePeakBytes,s.transport.peakInputBytes].map(mib).join(' / '), '|',
    [rawHeap.growth,alignedHeap.growth].map(mib).join(' / '), '|', stages.length, '/', pages.length, '|');
}
if (rows.length) {
  for (const row of rows) {
    sourceIdentical(rows[0], row);
    assert.equal(row.fixtureHash, rows[0].fixtureHash, row.file);
  }
  console.log('\n同组与跨美术输入、吟唱释放中断事件与结局一致：', rows[0].fixtureHash);
  console.log('预取留量（由原有实现执行）', mib(imageHeadroom), 'MiB 图片 /', mib(stageHeadroom), 'MiB 阶段缓存。');
}
for (const style of terms) {
  const pairs = [1,2,3].map(pair => ({ off: rows.find(row => row.pair === pair && row.style === style && row.mode === 'off'),
    next: rows.find(row => row.pair === pair && row.style === style && row.mode === 'next') })).filter(({ off, next }) => off && next);
  if (!pairs.length) continue;
  const deltas = pairs.map(({ off: a, next: b }) => ({ wall: (b.summary.wallMs - a.summary.wallMs) / 1000,
    cold: b.summary.coldFrames - a.summary.coldFrames, wait: (b.summary.coldWaitMs - a.summary.coldWaitMs) / 1000 }));
  console.log(style, '每对（开减关）', deltas.map(d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, fmtDelta(v)]))),
    '差值中位数', Object.fromEntries(['wall','cold','wait'].map(k => [k,fmtDelta(median(deltas.map(d=>d[k])))])),
    '速度 ≥0.95（对照 / 预取）', ['off','next'].map(mode => pairs.filter(p => p[mode].summary.speed >= 0.95).length).join('/'), '总对数', pairs.length);
}
const failed = all.filter(row => row.failed);
for (const row of failed) console.log('失败记录', row.file, row.failed);
if (rows.length !== 12 || failed.length) process.exitCode = 1;
