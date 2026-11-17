'use strict';
// Reproducible Node diagnostic, NOT Chrome / total metadata budget acceptance.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const H = require(path.join(root, 'test/helpers/wizard-presentation-storage'));
const D = require(path.join(root, 'games/wizard/public/director'));
const V = require(path.join(root, 'games/wizard/public/visual'));
const BASE = 'b4d943b';

function load(mode) {
  const source = mode === 'original'
    ? cp.execFileSync('git', ['show', BASE + ':games/wizard/public/presentation.js'], { cwd: root, encoding: 'utf8' })
    : fs.readFileSync(path.join(root, 'games/wizard/public/presentation.js'), 'utf8');
  const context = { module: { exports: {} }, require: id => { assert.equal(id, './visual'); return V; } };
  vm.runInNewContext(source, context, { filename: 'presentation-' + mode + '.js' });
  return { P: context.module.exports, sourceSha256: crypto.createHash('sha256').update(source).digest('hex') };
}

if (process.argv[2] === 'worker') {
  assert.ok(global.gc, 'Run worker with --expose-gc');
  const [mode, scenario, leftSeat = 'a'] = process.argv.slice(3);
  const { P, sourceSha256 } = load(mode);
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const replay = H.replayFor(scenario, leftSeat);
  const started = performance.now();
  const track = H.build(P, replay);
  const buildMs = performance.now() - started;
  global.gc();
  const replayTrackBytes = process.memoryUsage().heapUsed - before;
  const playback = D.createPlayback({ events: track.events(), endTick: track.endTick(), speed: 'smart' });
  global.gc();
  const replayTrackDirectorBytes = process.memoryUsage().heapUsed - before;
  console.log(JSON.stringify({ mode, scenario, leftSeat, sourceSha256, node: process.version,
    ticks: track.endTick(), replayJsonBytes: Buffer.byteLength(JSON.stringify(replay)),
    replayTrackBytes, replayTrackDirectorBytes, buildMs, endMediaMs: playback.endMediaMs() }));
} else if (process.argv[2] === 'baseline') {
  const { P, sourceSha256 } = load('original');
  const scenarios = [];
  for (const leftSeat of ['a', 'b']) for (const name of H.names) {
    scenarios.push({ name, leftSeat, ...H.summarize(P, H.replayFor(name, leftSeat)) });
  }
  const result = { base: BASE, sourceSha256, node: process.version,
    note: 'Frozen original JSON value summaries; generated before production edit. Null asset selection; actual assets covered by existing tests.', scenarios };
  const target = process.argv[3] || path.join(__dirname, 'task-3-1-original-values.json');
  assert.ok(!fs.existsSync(target), 'Do not overwrite frozen original evidence');
  fs.writeFileSync(target, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
} else {
  const measurements = [];
  for (const name of H.names) for (const mode of ['original', 'current']) for (let run = 1; run <= 3; run++) {
    const child = cp.spawnSync(process.execPath, ['--expose-gc', __filename, 'worker', mode, name], { cwd: root, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    measurements.push({ run, ...JSON.parse(child.stdout) });
  }
  const baseline = require('./task-3-1-original-values.json');
  const { P } = load('current');
  const verification = baseline.scenarios.map(expected => {
    const actual = { name: expected.name, leftSeat: expected.leftSeat,
      ...H.summarize(P, H.replayFor(expected.name, expected.leftSeat)) };
    // VM outcome objects have a distinct prototype; compare the JSON contract.
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
    return actual;
  });
  const summary = H.names.map(scenario => {
    const median = (mode, key) => measurements.filter(m => m.scenario === scenario && m.mode === mode)
      .map(m => m[key]).sort((a, b) => a - b)[1];
    return { scenario, originalBytes: median('original', 'replayTrackDirectorBytes'),
      currentBytes: median('current', 'replayTrackDirectorBytes'),
      originalBuildMs: median('original', 'buildMs'), currentBuildMs: median('current', 'buildMs') };
  });
  const result = { diagnosticOnly: true, base: BASE,
    note: 'Isolated Node retained replay+track+Director after forced GC. Excludes browser, module load, runtime metadata, candidates, transient peak and graphics. Does not establish final 6MiB gate.',
    summary, measurements, verification };
  const target = process.argv[2] || path.join(__dirname,
    'task-3-1-node-diagnostic-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  assert.ok(!fs.existsSync(target), 'Use a new evidence filename');
  fs.writeFileSync(target, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ outputFile: target, summary, verifiedScenarios: verification.length }, null, 2));
}
