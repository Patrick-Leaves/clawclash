'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const History = require('../../../games/wizard/public/snapshot-history');
const { buildBaselineRender, buildCandidateRender, stripBaselineRender, stripCandidateRender } = require('./candidate.cjs');

const root = path.resolve(__dirname, '../../..');
const renderPath = path.join(root, 'games/wizard/public/render.js');

test('隔离候选只在试玩 createTrack 启用现有紧凑历史，并开放诊断计数', () => {
  const original = fs.readFileSync(renderPath, 'utf8');
  const baseline = buildBaselineRender(original);
  const candidate = buildCandidateRender(original);
  assert.notEqual(candidate, original);
  assert.equal(stripCandidateRender(candidate), original);
  assert.equal(stripBaselineRender(baseline), original);
  assert.ok(baseline.includes("mode: 'full-snapshot-array'"));
  assert.match(candidate, /createSnapshotHistory: root\.WizardSnapshotHistory\?\.create/);
  assert.match(candidate, /snapshotStorage: track\?\.snapshotStorage\?\.\(\) \?\?/);
  assert.match(original, /createSnapshotHistory: root\.WizardSnapshotHistory\?\.create/,
    '回放原本就使用该容器；该锚点在候选中只新增到试玩调用');
});

test('遇到缺失或重复锚点时拒绝生成候选，不猜测修改位置', () => {
  const original = fs.readFileSync(renderPath, 'utf8');
  const anchor = 'spellbook: E.publicBook(st.book), names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances,';
  const missing = original.replace(anchor, anchor.replace('appearances,', 'appearance,'));
  assert.throws(() => buildCandidateRender(missing), /exactly once/);
  assert.throws(() => buildCandidateRender(original + '\n' + original.slice(original.indexOf(anchor))), /exactly once/);
});

test('普通游戏页已先加载同一份紧凑历史模块，候选不需增加其他模块', () => {
  const manifest = fs.readFileSync(path.join(root, 'games/wizard/index.js'), 'utf8');
  const history = manifest.indexOf("'/games/wizard/snapshot-history.js'");
  const presentation = manifest.indexOf("'/games/wizard/presentation.js'");
  const render = manifest.indexOf("'/games/wizard/render.js'");
  assert.ok(history >= 0 && history < presentation && presentation < render);
});

test('现有历史容器保留 901 个快照索引，限制缓存与重建工作并能逐值恢复', () => {
  const first = { actors: { a: { hp: 100, pos: [0, 0] }, b: { hp: 100, pos: [9, 0] } }, events: [] };
  const history = History.create(first);
  const expected = [JSON.stringify(first)];
  for (let tick = 1; tick <= 900; tick++) {
    const value = { actors: { a: { hp: 100 - tick % 31, pos: [tick / 10, tick % 7] },
      b: { hp: 100 - tick % 19, pos: [9 - tick / 20, tick % 5] } },
    events: tick % 29 === 0 ? [{ tick, type: 'release', spell: 'fireball' }] : [] };
    expected.push(JSON.stringify(value));
    history.append(value);
  }
  assert.equal(history.stats().rows, 901);
  assert.equal(history.stats().cacheEntries, 4);
  assert.ok(history.stats().archiveBytes > 0);
  for (const index of [0, 1, 15, 16, 17, 450, 899, 900]) {
    assert.equal(JSON.stringify(history.at(index)), expected[index]);
  }
  assert.ok(history.stats().maxAppliedDeltas <= 15);
  assert.ok(history.stats().reconstructionBufferBytes <= 2 * history.stats().maxSnapshotBytes);
});


test('离线指标复算沿用完整 10 秒窗，并保留点击/首帧开局锚点', () => {
  const { computeGame } = require('./summary.cjs');
  const MiB = 1024 ** 2;
  const timeline = [];
  for (let time = 0; time <= 130_000; time += 100) {
    const used = 10 * MiB + Math.floor(time / 100) * 128;
    timeline.push([time, used, 0, 0, 1]);
  }
  const game = { start: 10_000, first: 10_080, end: 100_080, playMs: 90_000, speed: 1,
    openingSamples: [[10_001, 11 * MiB, 1, 'click'], [10_025, 12 * MiB, 2, 'open+25ms'],
      [10_081, 13 * MiB, 2, 'first-frame']],
    result: { simulationTick: 900, seed: 417031, seedCalls: 1, inputs: [], events: { count: 1, rollingHash: 'a-b', types: { chant: 1 } }, final: {}, frameStats: { frameGapP95UpperMs: 17, frameCpuP95UpperMs: 2 } },
    releaseMarks: { leave: 100_100, discarded: 100_120, playerReferenceCleared: true,
      poolReferenceCleared: true, fixtureReferenceCleared: true },
    beforeLeave: { sharedPool: { peakImageBytes: 1, maxBytes: 24 * MiB }, debug: { residency: {
      metadata: { stageCache: { peakBytes: 1, limitBytes: 2 * MiB } },
      transport: { peakInputBytes: 1, maxInputBytes: 2 * MiB } } } },
    historyBeforeLeave: { mode: 'compact', rows: 901, archiveBytes: 50_000, cacheEntries: 4,
      maxAppliedDeltas: 15, maxSnapshotBytes: 100, reconstructionBufferBytes: 200 },
    storageAfterDestroyWhileHeld: { rows: 901 } };
  const row = { mode: 'memory', timeline, games: [game], page: { limits: { imageBytes: 24 * MiB, variantBytes: 2 * MiB,
    responseBytes: 2 * MiB, auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB } } };
  const metrics = computeGame(row, game);
  assert.equal(metrics.wholeGame.fullWindows, 9);
  assert.equal(metrics.opening.peakMiB, 13);
  assert.equal(metrics.afterReferencesCleared.fromDiscard10to20s.samples, 100);
  assert.equal(metrics.performance.passedWithoutWideningLimits, true);
});


test('差量不划算时自动退回完整快照记录，而不是生成更大的差量', () => {
  const history = History.create({ payload: '旧' });
  const next = { changedShape: 'x'.repeat(10_000) };
  history.append(next);
  assert.equal(history.stats().rows, 2);
  assert.equal(history.stats().lastInputExtraBytes, 0, '完整检查点不应额外保留上一份输入文本');
  assert.deepEqual(history.at(1), next);
});
