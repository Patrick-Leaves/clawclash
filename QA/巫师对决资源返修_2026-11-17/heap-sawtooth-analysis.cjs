#!/usr/bin/env node
'use strict';
// Read-only re-analysis of archived Chrome heap evidence for the wizard replay budget.
// It reads JSON evidence already stored in this folder and in the 2026-11-13 animation
// acceptance folder. It does not start a browser and writes nothing.
// Usage from the repository root:
//   node "QA/巫师对决资源返修_2026-11-17/heap-sawtooth-analysis.cjs"

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DIR = __dirname;
const MiB = 1048576;
const MEDIA_S = 91.2;          // 900 rule steps x 100 ms + 1,200 ms end tail
const WINDOW_MS = 10000;       // floor/peak windows
const MIN_WINDOW_SAMPLES = 50; // drop partial windows; samples are about 100 ms apart
const DROP_BYTES = 4 * MiB;    // an adjacent-sample fall this large counts as one collection
const AUX_LIMIT = 6 * MiB;     // auxiliary JS allowance in the 64/96 MiB contract
const JUMP_BYTES = 25 * MiB;   // marks the raised collection ceiling

function load(rel) {
  const raw = fs.readFileSync(path.join(DIR, rel));
  return JSON.parse((rel.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString('utf8'));
}
const mib = (bytes, digits = 2) => (bytes / MiB).toFixed(digits);
const span = values => `${mib(Math.min(...values))}-${mib(Math.max(...values))}`;
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

function analyzeLong(c) {
  const heap = c.longPlayback && c.longPlayback.heap;
  const base = c.openingHeap && c.openingHeap.initial && c.openingHeap.initial.usedSize;
  if (!heap || !Array.isArray(heap.timeline) || typeof base !== 'number') {
    throw new Error(`case ${c.id} lacks a long-playback heap timeline or an idle baseline`);
  }
  const timeline = heap.timeline; // [epochMs, usedSize, backingStorageSize, embedderHeapUsedSize]
  const t0 = timeline[0][0];
  const windows = new Map();
  const drops = [];
  let rise = 0;
  timeline.forEach(([t, used], i) => {
    const key = Math.floor((t - t0) / WINDOW_MS);
    if (!windows.has(key)) windows.set(key, { n: 0, min: Infinity, max: -Infinity, drops: 0 });
    const w = windows.get(key);
    w.n++;
    w.min = Math.min(w.min, used);
    w.max = Math.max(w.max, used);
    if (i === 0) return;
    const delta = used - timeline[i - 1][1];
    if (delta > 0) rise += delta;
    if (-delta > DROP_BYTES) {
      w.drops++;
      drops.push({ s: (t - t0) / 1000, top: timeline[i - 1][1] - base, bottom: used - base });
    }
  });
  const full = [...windows.entries()].sort((a, b) => a[0] - b[0])
    .map(([, w]) => w).filter(w => w.n >= MIN_WINDOW_SAMPLES);
  const used = timeline.map(row => row[1]);
  const firstOver = timeline.find(row => row[1] - base > JUMP_BYTES);
  return {
    base,
    peakDelta: Math.max(...used) - base,
    recordedPeakDelta: c.longPlayback.jsPeakDeltaFromIdle,
    floors: full.map(w => w.min - base),
    windowPeaks: full.map(w => w.max - base),
    dropsPerWindow: full.map(w => w.drops),
    jump: full.findIndex(w => w.max - base > JUMP_BYTES),
    firstOverS: firstOver ? (firstOver[0] - t0) / 1000 : null,
    aboveShare: used.filter(u => u - base > AUX_LIMIT).length / used.length,
    medianDelta: median(used.map(u => u - base)),
    riseRate: rise / ((timeline[timeline.length - 1][0] - t0) / 1000),
    drops,
    committed: [heap.initial.totalSize, heap.peak.totalSize],
    wallS: c.longPlayback.wallMs / 1000,
    frames: c.longPlayback.frames,
    coldSteps: c.longPlayback.coldSteps,
    coldWaitP95Ms: c.longPlayback.coldWaitP95Ms,
  };
}

const lines = [];
const say = (line = '') => lines.push(line);

say('== 1. 900-step replays: natural JS heap over the idle page (MiB) ==');
say('   rise = sum of positive deltas between ~100 ms samples per second (a lower bound on allocation)');
const long = {};
for (const rev of ['6c7c81d', 'ba2d772', 'ca8692a']) {
  long[rev] = load(`Chrome_2026-11-22/long-${rev}.json.gz`);
  say(`-- ${rev} (file revision ${String(long[rev].revision).slice(0, 7)}, Chrome ${long[rev].chrome})`);
  for (const c of long[rev].cases) {
    const a = analyzeLong(c);
    say(`   ${c.id.padEnd(20)} peak +${mib(a.peakDelta)} (recorded ${a.recordedPeakDelta} B) | rise ${mib(a.riseRate, 1)}/s | 10 s floors ${span(a.floors)}`);
  }
}

say();
say('== 2. ca8692a detail ==');
for (const c of long.ca8692a.cases) {
  const a = analyzeLong(c);
  const afterJump = a.jump >= 0 ? a.dropsPerWindow.slice(a.jump) : [];
  say(`-- ${c.id}`);
  say(`   floors per 10 s window: ${a.floors.map(f => mib(f)).join(' ')} (absolute ${span(a.floors.map(f => f + a.base))})`);
  say(`   window peaks: ${a.windowPeaks.map(f => mib(f, 0)).join(' ')}`);
  say(`   collections (falls > 4 MiB) per window: ${a.dropsPerWindow.join(' ')} | after the raised ceiling: ${afterJump.length ? `${Math.min(...afterJump)}-${Math.max(...afterJump)}` : 'n/a'}`);
  say(`   first reading above +25 MiB: ${a.firstOverS === null ? 'never' : `${a.firstOverS.toFixed(1)} s`}`);
  say(`   readings above +6 MiB: ${(100 * a.aboveShare).toFixed(1)}% | median +${mib(a.medianDelta)}`);
  say(`   V8 committed heap (totalSize): ${mib(a.committed[0], 1)} -> ${mib(a.committed[1], 1)}`);
  say(`   wall ${a.wallS.toFixed(1)} s for ${MEDIA_S} s of media = x${(MEDIA_S / a.wallS).toFixed(2)} | cold frames ${a.coldSteps}/${a.frames} | cold wait P95 ${Number(a.coldWaitP95Ms).toFixed(1)} ms`);
}

say();
say('== 3. Saw-tooth sample: ca8692a pixel-desktop, collections from 50 s to 60 s (MiB over idle, before -> after) ==');
const pixelDesktop = analyzeLong(long.ca8692a.cases.find(c => c.id === 'pixel-desktop'));
say(`   ${pixelDesktop.drops.filter(d => d.s >= 50 && d.s < 60).map(d => `${d.s.toFixed(1)} s ${mib(d.top, 0)}->${mib(d.bottom, 1)}`).join(' | ')}`);

say();
say('== 4. Same code 6c7c81d and fixtures, opening peak delta on two days (MiB) ==');
const day21 = load('Chrome_2026-11-21/baseline-matrix.json.gz');
for (const c of long['6c7c81d'].cases) {
  const earlier = day21.cases.find(x => x.id === c.id);
  if (!earlier) continue;
  say(`   ${c.id.padEnd(20)} 11-21 ${mib(earlier.openingHeap.jsPeakDelta)} | 11-22 ${mib(c.openingHeap.jsPeakDelta)} | fixture ${earlier.fixture.endHash} / ${c.fixture.endHash}`);
}

say();
say('== 5. Single-change trials on desktop pixel 77c3422f (MiB) ==');
const effectBaseline = load('Chrome_2026-11-22_特效时间筛选对照/long-baseline.json.gz');
const trials = [
  ['effect-loop baseline', effectBaseline.cases.find(c => c.id === 'pixel-desktop')],
  ['effect-loop trial   ', load('Chrome_2026-11-22_特效时间筛选对照/long-trial-pixel-desktop.json.gz').cases[0]],
  ['actor-reuse baseline', load('Chrome_2026-11-22_历史角色复用对照/long-baseline.json.gz').cases[0]],
  ['actor-reuse trial   ', load('Chrome_2026-11-22_历史角色复用对照/long-trial.json.gz').cases[0]],
];
for (const [label, c] of trials) {
  const a = analyzeLong(c);
  say(`   ${label} peak +${mib(a.peakDelta)} | rise ${mib(a.riseRate, 1)}/s | 10 s floors ${span(a.floors)}`);
}
say(`   effect-loop baseline paint-gap P95 (ms): ${effectBaseline.cases.map(c => `${c.id} ${Number(c.longPlayback.paintGapP95Ms).toFixed(1)}`).join(' | ')}`);

say();
say('== 6. At-rest readings, ca8692a desktop pixel, three isolated pages (MiB over idle) ==');
const phaseUsed = p => {
  if (!p) return null;
  const o = p.after || p.heap || p.last || p.settled || p;
  if (o && typeof o.usedSize === 'number') return o.usedSize;
  return typeof p.usedSize === 'number' ? p.usedSize : null;
};
const triplicate = load('Chrome_2026-11-22/heap-attribution-B-triplicate.json.gz');
for (const name of ['firstCommitted', 'afterSeeks', 'afterPlayWindow', 'ended', 'closed', 'closedSettled']) {
  const values = triplicate.rows.map(r => phaseUsed(r.phases[name]) - phaseUsed(r.phases.idle));
  say(`   ${name.padEnd(16)} +${span(values)}`);
}

say();
say('== 7. Live play evidence in the ca8692a short acceptance ==');
const acceptance = load('Chrome_2026-11-22/acceptance-ca8692a.json.gz');
for (const c of acceptance.cases) {
  const live = c.live || {};
  const heapKeys = Object.keys(live).filter(k => /heap/i.test(k));
  say(`   ${c.id.padEnd(20)} moved after ${live.moved ? Number(live.moved.sceneMs).toFixed(1) : 'n/a'} ms of scene time | released: ${live.released ? live.released.status : 'n/a'} | heap fields: ${heapKeys.length}`);
}

say();
say('== 8. Ordinary-entry reference: 2026-11-13 animation acceptance (legacy scripts) ==');
const legacy = JSON.parse(fs.readFileSync(path.join(DIR, '..', '巫师对决动画全量验收_2026-11-13', '浏览器验收.json'), 'utf8'));
let maxImageLedger = 0;
(function walk(o) {
  if (!o || typeof o !== 'object') return;
  for (const [k, v] of Object.entries(o)) {
    if (k === 'memoryBytes' && typeof v === 'number') maxImageLedger = Math.max(maxImageLedger, v);
    walk(v);
  }
})(legacy);
const afterCollection = legacy.resources && legacy.resources.heapAfterCollection;
say(`   heapAfterCollection used ${afterCollection.usedSize} B (${mib(afterCollection.usedSize)}), total ${mib(afterCollection.totalSize)}`);
say(`   largest decoded-image ledger (memoryBytes) ${maxImageLedger} B (${mib(maxImageLedger)})`);

say();
say('== 9. 64/96 MiB contract with the measured JS peak substituted for the 6 MiB allowance (MiB) ==');
// Non-JS items: image pool, one image graphics copy, main canvas, one canvas copy,
// frame variants, one variant copy, response/decode input.
const tiers = {
  compact: { limit: 64, fixed: 8 + 8 + 14.0625 + 14.0625 + 2 + 2 + 2 },
  standard: { limit: 96, fixed: 8 + 8 + 31.640625 + 31.640625 + 2 + 2 + 2 },
};
for (const [name, t] of Object.entries(tiers)) say(`   ${name.padEnd(8)} non-JS items ${t.fixed} | room left for JS ${t.limit - t.fixed}`);
for (const c of long.ca8692a.cases) {
  const js = analyzeLong(c).peakDelta / MiB;
  say(`   ${c.id.padEnd(20)} compact ${(tiers.compact.fixed + js).toFixed(2)} / 64 | standard ${(tiers.standard.fixed + js).toFixed(2)} / 96`);
}

process.stdout.write(`${lines.join('\n')}\n`);
