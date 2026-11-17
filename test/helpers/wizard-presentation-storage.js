'use strict';

// Real legal 900-step matches. No fabricated captures or changed engine state.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const E = require('../../games/wizard/engine/engine');
const D = require('../../games/wizard/public/director');
const { makeDenseScenario } = require('./wizard-full-scenarios');
const names = ['idle900', 'knock900', 'dense900'];

function replayFor(name, leftSeat = 'a') {
  if (name === 'dense900') return makeDenseScenario({ maxTicks: 900, leftSeat, seed: 5 }).replay;
  const spells = name === 'knock900'
    ? ['stun', 'fireball', 'impede', 'shield', 'shatter', 'blast']
    : ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
  const bot = seat => {
    let direction = 1;
    return { onTurn(me, opponent, game) {
      if (name === 'idle900') return {};
      if (me.pos[1] > 4.5) direction = -1;
      else if (me.pos[1] < 1.5) direction = 1;
      const move = game.tick < 6 ? [me.pos[0] < opponent.pos[0] ? 1 : -1, 0]
        : game.tick >= 100 ? [0, direction] : null;
      return { move, ...(seat === 'a' && game.tick === 30 ? { cast: { spell: 'impede', aim: opponent.pos } } : {}) };
    } };
  };
  return E.playMatch({ a: bot('a'), b: bot('b') }, name === 'idle900' ? 11 : 5,
    { version: 2, leftSeat, maxTicks: 900, spells: { a: spells, b: spells }, log: true, timing: false });
}

function stateFor(replay) {
  return E.initMatchState({ version: replay.version, spells: replay.spells, leftSeat: replay.leftSeat,
    maxTicks: replay.maxTicks, rngLog: replay.seatDrawn === false ? replay.rngLog : replay.rngLog.slice(1),
    replay: D.mapDecisions(replay.decisionLog), capturePresentation: true });
}

function build(P, replay, afterAppend) {
  const state = stateFor(replay);
  const initial = E.takePresentationStep(state);
  const before = afterAppend && JSON.stringify(initial);
  const track = P.createTrack(initial);
  if (afterAppend) assert.equal(JSON.stringify(initial), before, 'createTrack changed initial capture');
  while (!state.over) {
    E.step(state, null);
    const record = E.takePresentationStep(state);
    const before = afterAppend && JSON.stringify(record);
    track.append(record);
    if (afterAppend) {
      assert.equal(JSON.stringify(record), before, 'append changed caller capture');
      afterAppend(track, record);
    }
  }
  assert.equal(state.tick, 900);
  assert.equal(state.over.winner, replay.winner);
  assert.equal(state.over.reason, replay.reason);
  return track;
}

function summarize(P, replay) {
  const hash = crypto.createHash('sha256');
  let appendSamples = 0, mediaSamples = 0, eventSamples = 0;
  const track = build(P, replay, (track, record) => {
    for (const offset of [-99, -50, 0]) {
      hash.update(JSON.stringify(track.sample({ sceneMs: Math.max(0, record.completedSteps * 100 + offset),
        mediaMs: record.completedSteps * 100, tailMs: 0 }, null, null)));
      appendSamples++;
    }
  });
  const events = track.events();
  const timeline = D.createPlayback({ events, endTick: track.endTick(), speed: 'smart' });
  const sampleAt = media => {
    timeline.seekMedia(media);
    hash.update(JSON.stringify(track.sample(timeline.position(), null, timeline)));
  };
  for (let media = 0; media <= timeline.endMediaMs(); media += 33.333333333333) {
    sampleAt(media);
    mediaSamples++;
  }
  // Include the exact completed ending, even if the 33.333ms grid does not land on it.
  sampleAt(timeline.endMediaMs());
  mediaSamples++;
  for (const event of events) {
    const at = timeline.eventMediaMs(event.eventId);
    for (const delta of [-1, 0, 1]) { sampleAt(at + delta); eventSamples++; }
  }
  hash.update(JSON.stringify(track.events()));
  hash.update(JSON.stringify(track.outcome()));
  return { digest: hash.digest('hex'), ticks: track.endTick(), appendSamples, mediaSamples, eventSamples,
    endMediaMs: timeline.endMediaMs(), outcome: track.outcome(),
    events: events.reduce((counts, e) => { counts[e.type] = (counts[e.type] || 0) + 1; return counts; }, {}),
    knockbackHits: events.filter(e => e.type === 'hit' && e.beforePos && e.afterPos
      && (e.beforePos[0] !== e.afterPos[0] || e.beforePos[1] !== e.afterPos[1])).length };
}

module.exports = { names, replayFor, stateFor, build, summarize };
