'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const { runHarness } = require('../巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs');
const { summarizeBrowserImageCache } = require('./browser-image-cache.cjs');

const repository = path.resolve(__dirname, '../..');
const archive = path.join(__dirname, 'raw', 'formal');
const shortArchive = path.join(archive, 'preflight');
const flags = ['--native', '--layout=desktop', '--only=handpainted', '--completion-full-art', '--browser-image-cache'];
const modes = [['live-long', '--live-long'], ['replay-long', '--long-only']];
const shortSteps = 245;

function git(args) {
  return execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
}

function fixedCommit() {
  assert.equal(git(['status', '--porcelain', '--untracked-files=no', '--', 'games/wizard', 'server.js']), '',
    '正式复验使用已保存的游戏和服务代码，先核对此处的未提交差异');
  return git(['rev-parse', 'HEAD']);
}

function verifyPreflight(commit) {
  const reports = [];
  for (const [name] of modes) {
    const file = path.join(shortArchive, name + '.json.gz');
    const summary = JSON.parse(gunzipSync(fs.readFileSync(file)));
    assert.equal(summary.native.commit, commit, '预检与正式使用同一份本地代码');
    assert.equal(summary.completed, true);
    assert.equal(summary.preflightSteps, shortSteps);
    assert.equal(summary.native.mode, 'ordinary-entry');
    assert.equal(summary.native.apiFixtureTransport, 'loopback-server');
    assert.equal(summary.native.browserRouting, false);
    const row = summary.cases[0];
    const draw = row.paintedDraw;
    assert.equal(draw?.provenance, 'committed-canvas-drawImage-url-rect', name);
    assert.ok(draw.actors?.a && draw.actors?.b && draw.seats.a.preset !== draw.seats.b.preset, name + ' 的两套手绘人物');
    const events = name === 'live-long' ? draw.rules : row.fixture.ruleEvents;
    for (const seat of ['a', 'b']) {
      const witness = draw.guardianOverlaps?.[seat];
      assert.ok(witness?.guardian && new Set(witness.effects.map(effect => effect.id)).size >= 2,
        name + ' 的 ' + seat + ' 方守护兽与多咒同帧');
      assert.ok(events.some(event => event.type === 'release' && event.spell === 'guardian' &&
        event.actorSeat === seat && event.castId === witness.guardian.castId), name + ' 的真实召唤事件');
    }
    const cache = summarizeBrowserImageCache(row.browserImageCache);
    assert.equal(cache.cachedOutsidePolicy, 0, name + ' 的缓存命中符合资源范围');
    assert.equal(cache.completeBodyScope, true, name + ' 的编码响应字节已记录');
    if (name === 'live-long') assert.ok(cache.repeatCacheHits > 0 && cache.zeroTransferCacheHits > 0,
      '试玩预检需要重复读取时命中浏览器缓存，并证明无需重复传输');
    reports.push({ name, chrome: summary.chrome, repeatedImageHits: cache.repeatCacheHits,
      resourceRoutesSha256: summary.native.resourceRoutesSha256 });
  }
  assert.equal(reports[0].chrome, reports[1].chrome, '试玩与回放预检使用同版 Chrome');
  assert.equal(reports[0].resourceRoutesSha256, reports[1].resourceRoutesSha256);
  return reports;
}

function runPreflight(commit) {
  for (const [name, mode] of modes) runHarness(name, [...flags, '--preflight-steps=' + shortSteps, mode], shortArchive);
  console.log(JSON.stringify({ commit, preflight: verifyPreflight(commit) }));
}

async function runFormal(commit) {
  verifyPreflight(commit);
  for (const [name, mode] of modes) {
    assert.equal(fixedCommit(), commit, '复验过程中候选版本变化');
    const alreadyFailed = fs.readdirSync(archive).some(file => file.startsWith(name + '-') && file.endsWith('.FAILED.json.gz'));
    if (alreadyFailed) {
      console.log(name + ' 已归档一份失败记录，先保留首份数据');
      process.exitCode = 1;
      continue;
    }
    try { runHarness(name, [...flags, mode], archive); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
  assert.equal(fixedCommit(), commit, '复验过程中候选版本变化');
  const repeated = path.join(archive, 'repeated-live');
  if (fs.existsSync(repeated) && fs.readdirSync(repeated).some(name => /^handpainted-\d+\.json\.gz$/.test(name))) {
    console.log('已有同页连续试玩记录，保留首份数据');
    return;
  }
  process.argv.push('--native', '--live-long', '--art=handpainted', '--completion-full-art', '--browser-image-cache');
  const { main } = require('../巫师对决按需加载与上限调整_2026-11-22/live-diagnosis/heap-session.cjs');
  console.log('开始同页连续试玩三局');
  await main(repeated);
}

if (require.main === module) {
  const [mode] = process.argv.slice(2);
  assert.ok(mode === '--preflight' || mode === '--formal', '请明确指定 --preflight 或 --formal');
  const commit = fixedCommit();
  Promise.resolve().then(() => (mode === '--preflight' ? runPreflight(commit) : runFormal(commit))).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { verifyPreflight };
