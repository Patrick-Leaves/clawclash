'use strict';

// 只读复算实验归档。按图片池优先、阶段缓存其次的顺序，
// 选择两种美术所有试跑与复核都达到速度门槛的最小组合。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { MiB, heapWindows, mib } = require('./heap-windows.cjs');

const raw = path.join(__dirname, 'raw', 'experiment');
const mediaMs = 91_200;
const speedGate = 0.95;
const pools = [8, 16, 24, 32];
const stages = [512, 2048];
const styles = ['pixel', 'handpainted'];
const combinations = pools.flatMap(pool => stages.map(stage => [pool, stage]));
const rows = new Map();

for (const name of fs.readdirSync(raw)) {
  const match = name.match(/^(pixel|handpainted)-desktop-pool(8|16|24|32)-stage(512|2048)(-confirm)?\.json\.gz$/);
  if (!match) continue;
  const [, style, pool, stage, confirm] = match;
  const poolMiB = Number(pool);
  const stageKiB = Number(stage);
  const report = JSON.parse(gunzipSync(fs.readFileSync(path.join(raw, name))));
  assert.equal(report.completed, true, `${name} 未完成`);
  assert.deepEqual(report.errors, [], name);
  assert.deepEqual(report.experimentOverride, { poolMiB, stageKiB }, name);
  assert.equal(report.replay.ticks, 900, name);
  assert.equal(report.cases.length, 1, name);
  const c = report.cases[0];
  assert.equal(c.id, style + '-desktop', name);
  assert.equal(c.fixture.style, style, name);
  const long = c.longPlayback;
  const imagePool = c.afterLong.sharedPool;
  const stageCache = c.afterLong.debug.residency.metadata.stageCache;
  assert.equal(imagePool.maxBytes, poolMiB * MiB, `${name} 图片池替换未生效`);
  assert.equal(stageCache.limitBytes, stageKiB * 1024, `${name} 阶段缓存替换未生效`);
  assert.ok(Number.isFinite(long.wallMs) && long.wallMs > 0, name);
  for (const { total, unique } of [long.fetches.png, long.fetches.json]) {
    assert.ok(Number.isSafeInteger(total) && Number.isSafeInteger(unique) && total >= unique && unique > 0, name);
  }
  const windows = heapWindows(long.heap.timeline, c.openingHeap.initial.usedSize);
  const key = `${pool}:${stage}:${style}`;
  const group = rows.get(key) ?? {};
  group[confirm ? 'confirm' : 'initial'] = { long, imagePool, stageCache, windows, speed: mediaMs / long.wallMs };
  rows.set(key, group);
}

for (const [pool, stage] of combinations) {
  for (const style of styles) {
    assert.ok(rows.get(`${pool}:${stage}:${style}`)?.initial, `缺少结果：${style} / 图片池 ${pool} MiB / 阶段缓存 ${stage} KiB`);
  }
}

console.log('| 美术 | 图片池 | 阶段缓存 | 折合速度 | 冷等待帧/总帧 | 图片下载 总/不同 | 清单下载 总/不同 | 阶段淘汰 | 图片池峰值 | JS 峰值增量 | 首→末窗低点 | 帧间隔 P95 | 处理 P95 |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [pool, stage] of combinations) {
  for (const style of styles) {
    for (const [run, row] of Object.entries(rows.get(`${pool}:${stage}:${style}`))) {
      const { long, imagePool, stageCache, windows, speed } = row;
      const title = (style === 'pixel' ? '像素' : '手绘混合') + (run === 'confirm' ? '（复核）' : '');
      const formatFetch = kind => `${long.fetches[kind].total}/${long.fetches[kind].unique}`;
      console.log(`| ${title} | ${pool} MiB | ${stage} KiB | ${speed.toFixed(3)}× | ${long.coldSteps}/${long.frames} | ` +
        `${formatFetch('png')} | ${formatFetch('json')} | ${stageCache.evictions} | ${mib(imagePool.peakImageBytes)} MiB | ` +
        `${mib(long.jsPeakDeltaFromIdle)} MiB | ${mib(windows.firstLow)}→${mib(windows.lastLow)} MiB | ` +
        `${long.paintGapP95Ms.toFixed(1)} ms | ${long.cpuP95Ms.toFixed(1)} ms |`);
    }
  }
}

const pick = combinations.find(([pool, stage]) => styles.every(style =>
  Object.values(rows.get(`${pool}:${stage}:${style}`)).every(row => row.speed >= speedGate)));
if (!pick) {
  console.log(`\n结论：没有任何组合让两种美术都达到 ${speedGate}×。停止，向主人汇报，不进入 Task 2。`);
  process.exitCode = 2;
} else {
  const [pool, stage] = pick;
  const confirmed = styles.every(style => rows.get(`${pool}:${stage}:${style}`).confirm);
  console.log(`\n${confirmed ? '最终选定' : '推荐（待复核）'}：图片池 ${pool} MiB，阶段清单缓存 ${stage} KiB`);
  if (!confirmed) console.log(`下一步：node "QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs" --confirm=${pool}:${stage}`);
}
