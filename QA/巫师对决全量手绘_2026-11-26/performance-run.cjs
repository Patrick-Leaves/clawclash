'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');

const root = path.join(__dirname, 'raw', 'performance');
const preflight = path.join(root, 'preflight');
const flags = ['--native', '--layout=desktop', '--only=handpainted', '--completion-full-art'];
const cases = [['live-long', '--live-long'], ['replay-long', '--long-only']];
const read = (dir, name) => JSON.parse(gunzipSync(fs.readFileSync(path.join(dir, name + '.json.gz'))));

function verifyPreflight() {
  for (const [name] of cases) {
    const raw = read(preflight, name);
    assert.equal(raw.completed, true);
    assert.equal(raw.preflightSteps, 245);
    const row = raw.cases[0];
    const proof = row.paintedDraw;
    assert.equal(proof?.provenance, 'committed-canvas-drawImage-url-rect', name);
    assert.ok(proof.actors?.a && proof.actors?.b && proof.seats.a.preset !== proof.seats.b.preset, name + ' 的两套人物画布图');
    const witness = proof.guardianOverlaps?.a || proof.guardianOverlaps?.b;
    assert.ok(witness?.guardian && new Set(witness.effects.map(effect => effect.id)).size >= 2, name + ' 的守护兽和多咒同帧画布图');
    const events = name === 'live-long' ? proof.rules : row.fixture.ruleEvents;
    assert.ok(events.some(event => event.type === 'release' && event.spell === 'guardian' &&
      event.actorSeat === witness.guardian.seat), name + ' 的守护兽释放事件');
  }
}

function runPreflight() {
  for (const [name, mode] of cases) runHarness(name, [...flags, '--preflight-steps=245', mode], preflight);
  verifyPreflight();
  console.log('短段确认两套手绘人物、真实召唤和同帧多咒，正式计时尚未运行。');
}

async function runFormal() {
  verifyPreflight();
  fs.mkdirSync(root, { recursive: true });
  for (const [name, mode] of cases) {
    const alreadyFailed = fs.readdirSync(root).some(file => file.startsWith(name + '-') && file.endsWith('.FAILED.json.gz'));
    if (alreadyFailed) {
      console.log(name + ' 已保留首份失败记录，继续后续实测。');
      process.exitCode = 1;
      continue;
    }
    try { runHarness(name, [...flags, mode], root); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
  const repeated = path.join(root, 'repeated-live');
  if (fs.existsSync(repeated) && fs.readdirSync(repeated).some(name => /^handpainted-\d+\.json\.gz$/.test(name))) {
    console.log('已有同页连续三局记录，保留原始采样。');
    return;
  }
  process.argv.push('--native', '--live-long', '--art=handpainted', '--completion-full-art');
  const { main } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
  await main(repeated);
}

if (require.main === module) {
  const [mode] = process.argv.slice(2);
  assert.ok(mode === '--preflight' || mode === '--formal', '请明确指定 --preflight 或 --formal');
  Promise.resolve().then(mode === '--preflight' ? runPreflight : runFormal).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
