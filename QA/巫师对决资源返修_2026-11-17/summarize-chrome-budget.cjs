'use strict';

// Reported byte counts and natural heap samples have different owners.
// Keep their maxima separate instead of adding unrelated peaks.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

function maximum(values) {
  const numbers = values.filter(Number.isFinite);
  return numbers.length ? Math.max(...numbers) : null;
}

function memory(window, idle) {
  if (!window) return null;
  const points = window.timeline || [];
  const joint = points.filter(([, heap, backing]) => Number.isFinite(heap) && Number.isFinite(backing));
  return {
    js: window.peak.usedSize - idle.usedSize,
    backing: window.peak.backingStorageSize == null ? null : window.peak.backingStorageSize - idle.backingStorageSize,
    sameSampleSum: maximum(joint.map(([, heap, backing]) => heap + backing - idle.usedSize - idle.backingStorageSize)),
  };
}

function summarize(file) {
  const bytes = fs.readFileSync(file);
  const report = JSON.parse(file.endsWith('.gz') ? zlib.gunzipSync(bytes) : bytes);
  assert.ok(report.completed && report.errors.length === 0 && report.cleanup.browserClosed &&
    report.cleanup.temporaryDatabaseDirectoryRemoved, 'Incomplete run: ' + file);
  return report.cases.map(row => {
    const idle = row.openingHeap.initial;
    const probes = [row.first, row.seek, row.switch, row.afterLong, ...row.reopens.map(item => item.released)].filter(Boolean);
    const stages = probes.map(probe => probe.debug.residency?.metadata.stageCache).filter(Boolean);
    const long = row.longPlayback;
    if (long) assert.ok(long.endTick === 900 && long.end.sceneMs === 90000 && long.end.tailMs === 1200 &&
      long.end.phase === 'ended' && long.errors.length === 0, 'Incomplete long replay: ' + row.id);
    const counts = row.reopens.map(item => item.count);
    assert.deepEqual(counts, [1, 10, 20]);
    for (const {released} of row.reopens) {
      assert.equal(released.sharedPool.imageBytes, 0);
      assert.equal(released.canvas.width, 0);
      assert.equal(released.canvas.height, 0);
      if (released.debug.residency?.metadata.stageCache) {
        assert.equal(released.debug.residency.metadata.stageCache.retainedBytes, 0);
        assert.equal(released.debug.residency.metadata.stageCache.constructingBytes, 0);
      }
    }
    return {
      id: row.id, endHash: row.fixture?.endHash || report.replay.endHash,
      logSha256: row.fixture?.logSha256 || null, firstFrameMs: row.first.firstFrameMs,
      opening: memory(row.openingHeap, idle), switching: memory(row.switchHeap, idle),
      long: long ? { ...memory(long.heap, idle), frames: long.frames, cpuP95Ms: long.cpuP95Ms, gapP95Ms: long.paintGapP95Ms,
        coldWaitP95Ms: long.coldWaitP95Ms, wallMs: long.wallMs } : null,
      imagePeak: maximum(probes.map(probe => probe.sharedPool.peakImageBytes)),
      inputPeak: maximum(probes.map(probe => probe.debug.residency?.transport.peakInputBytes)),
      inputConcurrency: maximum(probes.map(probe => probe.debug.residency?.transport.peakActive)),
      stagePeak: maximum(stages.map(stage => stage.peakBytes)), stageEvictions: maximum(stages.map(stage => stage.evictions)),
      variantObserved: maximum(probes.map(probe => probe.debug.variants.bytes)),
      variantScratchObserved: maximum(probes.map(probe => probe.debug.variants.auxPeakBytes)),
      firstMetadata: row.first.debug.residency?.metadata.estimatedHeapBytes,
      firstMetadataPeak: row.first.debug.residency?.metadata.peakEstimatedHeapBytes,
      closeCounts: counts,
    };
  });
}

const requested = process.argv.slice(2);
const directory = path.join(__dirname, 'Chrome_2026-11-21');
const files = requested.length ? requested : fs.readdirSync(directory).filter(file => file.endsWith('.json.gz')).map(file => path.join(directory, file));
const inputs = new Map();
const measurements = files.map(file => {
  const cases = summarize(file);
  for (const {id, endHash, logSha256} of cases) {
    if (!logSha256) continue;
    const input = endHash + '/' + logSha256;
    if (inputs.has(id)) assert.equal(input, inputs.get(id), 'Replay or decision/random log changed: ' + id);
    inputs.set(id, input);
  }
  return {file: path.basename(file), cases};
});
console.log(JSON.stringify(measurements, null, 2));
