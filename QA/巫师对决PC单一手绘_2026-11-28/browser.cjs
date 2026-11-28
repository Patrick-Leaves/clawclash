'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');

const flags = ['--native', '--layout=desktop', '--completion-full-art', '--browser-image-cache', '--handpainted-only'];
const modes = [
  ['live-long', '--live-long'],
  ['replay-long', '--long-only'],
];
const shortSteps = 245;

function archive(name, flag, target, steps) {
  const file = runHarness(name, [...flags, '--only=handpainted', flag,
    ...(steps ? ['--preflight-steps=' + steps] : [])], target);
  const record = JSON.parse(gunzipSync(fs.readFileSync(file)));
  assert.ok(record.completed && record.native.apiFixtureTransport === 'loopback-server');
  assert.equal(record.native.browserRouting, false);
  const row = record.cases[0];
  assert.equal(row.native.art.controls, 0);
  assert.deepEqual(row.native.art.legacyRequests, []);
  const drawn = row.paintedDraw;
  assert.equal(drawn?.provenance, 'committed-canvas-drawImage-url-rect');
  assert.ok(drawn.actors?.a && drawn.actors?.b);
  for (const seat of ['a', 'b']) {
    assert.ok(drawn.guardians?.[seat], seat + ' 的手绘守护兽未实际绘制');
  }
  console.log(JSON.stringify({ file, commit: record.native.commit, chrome: record.chrome,
    ticks: steps ?? 900, paintedActors: Object.values(drawn.actors).map(actor => actor.id),
    paintedGuardians: Object.values(drawn.guardians).map(guardian => guardian.id) }));
}

async function main() {
  const [mode, label] = process.argv.slice(2);
  assert.ok(['--short', '--preflight', '--live', '--replay', '--repeated', '--summary'].includes(mode),
    '使用 --short、--live、--replay、--repeated 或 --summary');
  const run = label ?? new Date().toISOString().replace(/[:.]/g, '-');
  assert.match(run, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  const target = path.join(__dirname, 'raw', run);
  const short = ['--short', '--preflight'].includes(mode);
  if (mode === '--summary') {
    assert.ok(label, '填写正式采样使用的档案名');
    const { summarizeDirectory } = require('../巫师对决全量手绘_2026-11-26/performance-summary.cjs');
    const result = summarizeDirectory(target, undefined, __dirname, { handpaintedOnly: true });
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
    return;
  }
  if (mode === '--repeated') {
    process.argv.push(...flags, '--live-long', '--art=handpainted');
    const { main: repeated } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
    await repeated(path.join(target, 'repeated-live'));
    return;
  }
  const selected = short ? modes : [modes[mode === '--live' ? 0 : 1]];
  for (const [name, flag] of selected) {
    archive(name, flag, short ? path.join(target, 'preflight') : target, short ? shortSteps : undefined);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
