'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../games/wizard/public/director.js');

function event(eventId, stepTick, type, extra = {}) {
  return { eventId, stepTick, type, phase: 'impact', order: 0, ...extra };
}

function advanceFor(playback, ms) {
  let left = ms;
  while (left > 0) {
    const dt = Math.min(left, 100);
    playback.advance(dt);
    left -= dt;
  }
  return playback.position();
}

function reflectionEvents(stepTick = 1) {
  const common = { castId: 7, spell: 'stun', entityId: null };
  return [
    event('release', stepTick, 'release', { ...common, actorSeat: 'b', order: 0 }),
    event('block', stepTick, 'blocked', { ...common, actorSeat: 'b', targetSeat: 'a', reason: 'shield', order: 1 }),
    event('reflect', stepTick, 'reflect', { ...common, actorSeat: 'a', targetSeat: 'b', order: 2 }),
    event('hit', stepTick, 'hit', { ...common, actorSeat: 'a', targetSeat: 'b', damage: 3, order: 3 }),
    event('status', stepTick, 'statusChanged', { ...common, actorSeat: 'a', targetSeat: 'b',
      statusDelta: { stun: { before: 0, after: 5 } }, order: 4 }),
  ];
}

test('护壁反射在全部速度档共享来程、接触、返程和命中媒体锚点', () => {
  for (const speed of ['smart', .25, .5, 1, 2]) {
    const events = reflectionEvents();
    const before = JSON.stringify(events);
    const p = D.createPlayback({ events, endTick: 4, speed });
    const start = p.eventMediaMs('release');
    assert.equal(p.eventMediaMs('block') - start, 120);
    assert.equal(p.eventMediaMs('reflect') - start, 180);
    assert.equal(p.eventMediaMs('hit') - start, 300);
    assert.equal(p.eventMediaMs('status'), p.eventMediaMs('hit'));
    for (const offset of [1, 119, 120, 179, 180, 299]) {
      assert.equal(p.seekMedia(start + offset).sceneMs, 200);
    }
    assert.equal(p.seekEvent('hit').mediaMs, start + 300);
    assert.equal(JSON.stringify(events), before);
  }
});

test('护壁反射停顿中切速、暂停、追加记录和快照迁移保持同一进度', () => {
  const p = D.createPlayback({ events: reflectionEvents(), endTick: 2, live: true, speed: 1 });
  p.seekMedia(350);
  for (const speed of ['smart', .5, 2, 1]) {
    p.setSpeed(speed);
    assert.equal(p.position().mediaMs, 350);
    assert.equal(p.position().sceneMs, 200);
    assert.equal(p.eventMediaMs('reflect'), 380);
    assert.equal(p.eventMediaMs('hit'), 500);
  }
  p.play();
  p.advance(10);
  p.pause();
  const frozen = p.position();
  p.advance(100);
  assert.deepEqual(p.position(), frozen);
  p.extend({ endTick: 5 });
  assert.equal(p.position().mediaMs, 360);
  assert.equal(p.eventMediaMs('reflect'), 380);
  assert.equal(p.eventMediaMs('hit'), 500);
  const restored = D.createPlayback();
  restored.restore(p.snapshot());
  assert.deepEqual(restored.position(), p.position());
  restored.play();
  restored.advance(100);
  assert.equal(restored.position().sceneMs, 200);
  assert.equal(restored.eventMediaMs('hit'), 500);
  restored.advance(100);
  assert.equal(restored.position().sceneMs, 260);
});

test('最后一步反射先完成命中再进入完整1200毫秒终局尾段', () => {
  const events = reflectionEvents();
  events.push(event('outcome', 1, 'outcome', { over: { reason: 'ko', winner: 'a' }, order: 5 }));
  const p = D.createPlayback({ events, endTick: 2, speed: 1 });
  assert.equal(p.eventMediaMs('outcome'), 500);
  assert.equal(p.endMediaMs(), 1700);
  assert.equal(p.seekMedia(499).tailMs, 0);
  assert.equal(p.seekMedia(500).tailMs, 0);
  assert.equal(p.seekMedia(501).tailMs, 1);
  assert.equal(p.seekMedia(1700).tailMs, 1200);
});

test('播放以显式时间推进并在暂停时冻结位置', () => {
  const p = D.createPlayback({ events: [], endTick: 10, speed: 1 });
  assert.equal(p.status(), 'ready');
  assert.equal(p.position().sceneMs, 0);
  p.play();
  assert.equal(p.advance(150).sceneMs, 150);
  p.pause();
  const paused = p.position();
  assert.equal(p.advance(100).mediaMs, paused.mediaMs);
  assert.equal(p.playing(), false);
  assert.equal(p.position().phase, 'paused');
  p.play();
  assert.equal(p.advance(50).sceneMs, 200);
});

test('五档速度各自推进场景且非法档位不改变安排', () => {
  for (const [speed, sceneMs] of [['smart', 100], [0.25, 25], [0.5, 50], [1, 100], [2, 200]]) {
    const p = D.createPlayback({ events: [], endTick: 10, speed });
    p.play();
    assert.equal(p.advance(100).sceneMs, sceneMs);
    assert.equal(p.position().mediaMs, sceneMs, '手动档媒体轴与场景轴同步推进');
    const before = p.position();
    assert.throws(() => p.setSpeed(4), /速度/);
    assert.deepEqual(p.position(), before);
  }
});

test('事件在下一状态边界展示并可在顿帧内部定位', () => {
  const p = D.createPlayback({ events: [event('chant', 1, 'chant')], endTick: 4 });
  assert.equal(p.eventMediaMs('chant'), 200);
  assert.equal(p.sceneToMedia(200), 200);
  assert.equal(p.sceneToMedia(300), 400);
  p.seekMedia(250);
  assert.equal(p.position().sceneMs, 200);
  assert.equal(p.position().mediaMs, 250);
  assert.equal(p.position().phase, 'paused');
  p.play();
  assert.equal(p.advance(75).sceneMs, 225);
});

test('重叠慢放和同边界顿帧只合并一次', () => {
  const p = D.createPlayback({
    events: [event('low', 1, 'hit', { damage: 10 }), event('top', 1, 'hit', { damage: 30, spell: 'top' }), event('chant', 1, 'chant')],
    endTick: 5, spellbook: { top: { level: 3 } },
  });
  assert.equal(p.eventMediaMs('top'), 500);
  assert.equal(p.sceneToMedia(300), 1000);
  assert.equal(p.endMediaMs(), 2550);
});

test('状态命中与击倒分别触发慢放与停顿', () => {
  const p = D.createPlayback({ events: [event('status', 1, 'hit', { damage: 0, statusDelta: { rooted: { before: 0, after: 5 } } })], endTick: 4 });
  assert.equal(p.eventMediaMs('status'), 500);
  assert.equal(p.sceneToMedia(300), 900);
  const ko = D.createPlayback({ events: [event('ko', 5, 'ko')], endTick: 6 });
  assert.equal(ko.eventMediaMs('ko'), 1500);
  assert.equal(ko.endMediaMs(), 3000);
});

test('状态跳转覆盖S0和SN并定位到生效后首个完整展示位置', () => {
  const p = D.createPlayback({ events: [event('hit', 1, 'hit', { damage: 10, order: 3 })], endTick: 4 });
  assert.equal(p.seekState(2).mediaMs, 500);
  assert.equal(p.position().sceneMs, 200);
  assert.equal(p.seekEvent('hit').eventOrder, 3);
  assert.equal(p.position().mediaMs, 500);
  const before = p.position();
  assert.deepEqual(p.seekEvent('missing'), before);
  assert.equal(p.seekState(0).sceneMs, 0);
  assert.equal(p.seekState(100).sceneMs, 400);
  assert.equal(p.seekState(-1).sceneMs, 0);
});

test('终局尾段固定场景并完整推进1200毫秒', () => {
  const p = D.createPlayback({ events: [], endTick: 2, speed: 2 });
  p.play();
  const ending = p.advance(125);
  assert.equal(ending.sceneMs, 200);
  assert.equal(ending.tailMs, 50);
  assert.equal(ending.phase, 'ending');
  p.pause();
  assert.equal(p.advance(100).tailMs, 50);
  p.play();
  const end = advanceFor(p, 575);
  assert.equal(end.phase, 'ended');
  assert.equal(end.tailMs, 1200);
  assert.equal(end.sceneMs, 200);
  assert.equal(p.playing(), false);
});

test('超过250毫秒的卡顿自动暂停且保留当前位置', () => {
  const p = D.createPlayback({ events: [], endTick: 10, speed: 1 });
  p.play();
  p.advance(100);
  assert.equal(p.advance(251).sceneMs, 100);
  assert.equal(p.status(), 'paused');
  p.play();
  assert.equal(p.advance(250).sceneMs, 350);
});

test('顿帧内部切档保留过去和事件起点且不重新进入同一顿帧', () => {
  const p = D.createPlayback({ events: [event('chant', 1, 'chant'), event('future', 4, 'chant')], endTick: 8 });
  p.seekMedia(250);
  const old = p.position();
  p.setSpeed(1);
  assert.equal(p.position().mediaMs, 250);
  assert.equal(p.position().sceneMs, 200);
  assert.ok(p.position().planRevision > old.planRevision);
  assert.equal(p.eventMediaMs('chant'), 200);
  assert.equal(p.sceneToMedia(100), 100);
  assert.equal(p.eventMediaMs('future'), 550);
  p.setSpeed('smart');
  p.play();
  assert.equal(p.advance(50).sceneMs, 250);
  assert.equal(p.eventMediaMs('chant'), 200);
  p.seekMedia(225);
  assert.equal(p.position().sceneMs, 200);
});

test('运动中切档只重建未来并保留已发生事件锚点', () => {
  const p = D.createPlayback({ events: [event('seen', 0, 'release'), event('next', 3, 'release')], endTick: 6, speed: 1 });
  p.play();
  p.advance(150);
  p.setSpeed(0.5);
  assert.equal(p.eventMediaMs('seen'), 100);
  assert.equal(p.eventMediaMs('next'), 400);
  assert.equal(p.sceneToMedia(100), 100);
  assert.equal(p.advance(100).sceneMs, 200);
});

test('试玩可延长已展示前缀且只有终局确认才追加尾段', () => {
  const p = D.createPlayback({ events: [], endTick: 2, live: true, speed: 1 });
  assert.equal(p.endMediaMs(), 200);
  p.play();
  p.advance(200);
  assert.equal(p.position().tailMs, 0);
  assert.equal(p.position().phase, 'playing');
  p.extend({ events: [event('next', 2, 'release')], endTick: 4 });
  assert.equal(p.endMediaMs(), 400);
  assert.equal(p.eventMediaMs('next'), 300);
  assert.equal(p.advance(100).sceneMs, 300);
  p.extend({ events: [event('next', 2, 'release')], endTick: 4, over: { winner: 'a' } });
  assert.equal(p.endMediaMs(), 1600);
  assert.equal(p.marks().filter((mark) => mark.eventId === 'next').length, 1);
  advanceFor(p, 1300);
  assert.equal(p.status(), 'ended');
});

test('切换尾段速度保留尾段进度并保持总尾长', () => {
  const p = D.createPlayback({ events: [], endTick: 1, speed: 1 });
  p.play();
  p.advance(200);
  p.setSpeed(0.25);
  assert.equal(p.position().tailMs, 100);
  assert.equal(p.endMediaMs(), 1300);
  advanceFor(p, 4400);
  assert.equal(p.status(), 'ended');
});

test('销毁后停止推进且拒绝重新播放', () => {
  const p = D.createPlayback({ events: [], endTick: 4 });
  p.play();
  p.advance(100);
  p.destroy();
  const destroyed = p.position();
  p.play();
  p.advance(100);
  p.extend({ events: [], endTick: 10 });
  assert.deepEqual(p.position(), destroyed);
  assert.equal(p.playing(), false);
  assert.equal(p.status(), 'destroyed');
});

test('试玩追加未来记录时继续当前顿帧并保持已看前缀', () => {
  const p = D.createPlayback({ events: [event('chant', 0, 'chant')], endTick: 1, live: true });
  p.play();
  p.advance(150);
  p.extend({ events: [event('next', 1, 'release')], endTick: 2 });
  assert.equal(p.eventMediaMs('chant'), 100);
  assert.equal(p.eventMediaMs('next'), 300);
  assert.equal(p.advance(25).sceneMs, 100);
  assert.equal(p.advance(50).sceneMs, 125);
});

test('重复追加相同记录保持安排版本和结束时间', () => {
  const events = [event('chant', 0, 'chant')];
  const p = D.createPlayback({ events, endTick: 2, live: true });
  p.play();
  p.advance(150);
  const before = p.position();
  p.extend({ events, endTick: 2 });
  assert.deepEqual(p.position(), before);
  assert.equal(p.endMediaMs(), 300);
});

test('采集的击倒终局事件得到击倒慢放和300毫秒顿帧', () => {
  const p = D.createPlayback({ events: [event('outcome', 5, 'outcome', { over: { winner: 'a', reason: 'ko' } })], endTick: 6 });
  assert.equal(p.eventMediaMs('outcome'), 1500);
  assert.equal(p.endMediaMs(), 3000);
});

test('同边界追加更强事件时合并顿帧并扣掉已展示部分', () => {
  const p = D.createPlayback({ events: [event('chant', 0, 'chant')], endTick: 1, live: true });
  p.play();
  p.advance(150);
  p.extend({ events: [event('outcome', 0, 'outcome', { over: { reason: 'ko' } })], endTick: 1, over: true });
  assert.equal(p.eventMediaMs('outcome'), 100);
  assert.equal(p.endMediaMs(), 1600);
  assert.equal(p.advance(200).tailMs, 0);
  assert.equal(p.advance(100).tailMs, 50);
});

test('播放快照保留智能档改四分之一速之前的媒体前缀与事件锚点', () => {
  const source = D.createPlayback({ events: [event('chant', 1, 'chant'), event('future', 5, 'chant')], endTick: 8 });
  source.seekMedia(450);
  source.setSpeed(.25);
  source.play();
  const restored = D.createPlayback({ events: [], endTick: 1, speed: 2 });
  restored.restore(source.snapshot());
  assert.deepEqual(restored.position(), source.position());
  assert.equal(restored.position().sceneMs, 350);
  assert.equal(restored.position().mediaMs, 450);
  assert.equal(restored.eventMediaMs('chant'), 200);
  assert.equal(restored.eventMediaMs('future'), 700);
  assert.equal(restored.endMediaMs(), 2100);
  assert.deepEqual(restored.advance(100), source.advance(100));
  assert.equal(restored.position().sceneMs, 375);
  restored.seekEvent('chant');
  assert.equal(restored.position().sceneMs, 200);
  assert.equal(restored.position().mediaMs, 200);
});

test('播放快照恢复智能顿帧中段并继续剩余停顿', () => {
  const source = D.createPlayback({ events: [event('chant', 1, 'chant')], endTick: 4 });
  source.seekMedia(250);
  source.play();
  const restored = D.createPlayback();
  restored.restore(source.snapshot());
  assert.deepEqual(restored.position(), source.position());
  assert.equal(restored.playing(), true);
  assert.deepEqual(restored.advance(25), source.advance(25));
  assert.equal(restored.position().sceneMs, 200);
  assert.equal(restored.position().mediaMs, 275);
  assert.deepEqual(restored.advance(50), source.advance(50));
  assert.equal(restored.position().sceneMs, 225);
  assert.equal(restored.position().mediaMs, 325);
});

test('播放快照恢复终局尾段并在剩余时长结束', () => {
  const source = D.createPlayback({ events: [], endTick: 2, speed: .25 });
  source.seekMedia(900);
  source.play();
  const restored = D.createPlayback();
  restored.restore(source.snapshot());
  assert.deepEqual(restored.position(), source.position());
  assert.equal(restored.status(), 'ending');
  assert.equal(restored.position().tailMs, 700);
  assert.deepEqual(restored.advance(100), source.advance(100));
  assert.equal(restored.position().tailMs, 725);
  assert.deepEqual(advanceFor(restored, 1900), advanceFor(source, 1900));
  assert.equal(restored.status(), 'ended');
  assert.equal(restored.position().tailMs, 1200);
});

test('播放快照保留事件顺序、暂停原因和终局状态', () => {
  const source = D.createPlayback({ events: [event('chant', 1, 'chant', { order: 42 })], endTick: 4 });
  source.seekEvent('chant');
  source.pause('hidden');
  const restored = D.createPlayback();
  restored.restore(source.snapshot());
  assert.deepEqual(restored.position(), source.position());
  assert.equal(restored.position().eventOrder, 42);
  assert.equal(restored.position().pauseReason, 'hidden');
  assert.equal(restored.playing(), false);
  source.seekMedia(source.endMediaMs());
  source.play();
  restored.restore(source.snapshot());
  assert.equal(restored.status(), 'ended');
  assert.equal(restored.playing(), false);
});

test('快照导出与恢复双向拷贝播放段、锚点及嵌套事件', () => {
  const source = D.createPlayback({ events: [event('chant', 1, 'chant', { detail: { pos: [1, 2] } })], endTick: 4 });
  source.seekMedia(250);
  const snapshot = source.snapshot();
  const saved = JSON.parse(JSON.stringify(snapshot));
  source.setSpeed(1);
  assert.deepEqual(snapshot, saved);
  const restored = D.createPlayback();
  restored.restore(snapshot);
  snapshot.segments[0].sceneEnd = 9999;
  snapshot.anchors[0][1] = 9999;
  snapshot.events[0].detail.pos[0] = 9999;
  snapshot.mediaMs = 9999;
  assert.equal(source.eventMediaMs('chant'), 200);
  assert.equal(source.marks()[0].detail.pos[0], 1);
  assert.equal(restored.eventMediaMs('chant'), 200);
  assert.equal(restored.marks()[0].detail.pos[0], 1);
  assert.equal(restored.position().mediaMs, 250);
  restored.seekMedia(50);
  assert.equal(restored.position().sceneMs, 50);
});

test('试玩快照恢复可延长状态且销毁后拒绝导出与恢复', () => {
  const source = D.createPlayback({ events: [], endTick: 2, live: true, speed: 1 });
  source.play();
  source.advance(150);
  const snapshot = source.snapshot();
  const restored = D.createPlayback();
  restored.restore(snapshot);
  assert.equal(restored.endMediaMs(), 200);
  restored.extend({ events: [event('next', 2, 'release')], endTick: 4, over: { winner: 'a' } });
  assert.equal(restored.endMediaMs(), 1600);
  assert.equal(restored.advance(150).sceneMs, 300);
  restored.destroy();
  const destroyed = restored.position();
  restored.restore(snapshot);
  assert.deepEqual(restored.position(), destroyed);
  assert.equal(restored.snapshot(), null);
  assert.equal(restored.status(), 'destroyed');
});
