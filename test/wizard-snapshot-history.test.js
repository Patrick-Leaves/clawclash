'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../games/wizard/public/snapshot-history');
const Presentation = require('../games/wizard/public/presentation');
const fixtures = require('./helpers/wizard-presentation-storage');
const original = require('../QA/巫师对决资源返修_2026-11-17/task-3-1-original-values.json');
const { streamedPlayerHarness } = require('./helpers/wizard-streamed-player');

test('精确重建历史快照，乱序读取跨越检查点，原始输入可以继续被修改', () => {
  const initial = { actors: { a: { x: 10, name: '鹿' }, b: { x: 0 } }, hits: [] };
  const history = History.create(initial);
  const expected = [JSON.stringify(initial)];
  for (let i = 1; i <= 90; i++) {
    const snapshot = { actors: { a: { x: (100 - i) / 7, name: '鹿' }, b: { x: i } },
      hits: i % 13 === 0 ? [{ id: '护壁', from: [-20, 3], damage: 0 }] : [], extra: i % 5 ? null : '动作' };
    expected.push(JSON.stringify(snapshot));
    history.append(snapshot);
    snapshot.actors.a.name = '已改动';
  }
  initial.actors.a.x = 999;
  for (const index of Array.from({ length: expected.length }, (_, i) => (i * 17) % expected.length)) {
    assert.equal(JSON.stringify(history.at(index)), expected[index]);
  }
  assert.equal(history.at(-1), undefined);
  assert.equal(history.at(999), undefined);
  const counts = history.stats();
  assert.ok(counts.archiveBytes < Buffer.byteLength(expected.join('')));
  assert.ok(counts.maxAppliedDeltas <= 15);
  assert.ok(counts.cacheEntries <= 4);
  assert.ok(counts.reconstructionBufferBytes <= 2 * counts.maxSnapshotBytes);
});

test('关闭长回放后，仍持有的播放器只保留最终读数，释放轨迹并忽略迟到的跳转', async t => {
  const h = streamedPlayerHarness({staged: true});
  h.sandbox.WizardSnapshotHistory = History;
  const player = h.replay({}, fixtures.replayFor('dense900', 'b'));
  t.after(() => { player.destroy(); h.pool.destroy(); h.transport.destroy(); });
  await h.until(() => player.status() !== 'loading');
  assert.equal(player._debug().snapshotStorage.rows, 901);
  const before = player.state(), end = player.endMediaMs();
  player.seekTime(79700);
  player.destroy();
  player.destroy();
  player.seekTime(1300);
  await new Promise(resolve => setTimeout(resolve, 20));
  h.pump();
  assert.equal(player.status(), 'destroyed');
  assert.equal(player._debug().snapshotStorage, null);
  assert.equal(player.marks().length, 0);
  assert.deepEqual(player.state(), before);
  assert.equal(player.endTick(), 900);
  assert.equal(player.endMediaMs(), end);
});

for (const reference of original.scenarios) {
  test(`紧凑快照 ${reference.name} 左席 ${reference.leftSeat} 全部画面与原版逐值相同`, () => {
    let history;
    const compact = { createTrack: record => Presentation.createTrack(record, {
      createSnapshotHistory(initial) { return history = History.create(initial); },
    }) };
    const actual = fixtures.summarize(compact, fixtures.replayFor(reference.name, reference.leftSeat));
    assert.ok(history, '播放器必须实际使用差量历史');
    assert.equal(history.stats().rows, 901);
    assert.deepEqual({ name: reference.name, leftSeat: reference.leftSeat, ...actual }, reference);
  });
}
