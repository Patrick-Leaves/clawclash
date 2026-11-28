'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../..');
const fixtures = require(path.join(root, 'test/helpers/wizard-presentation-storage'));
const wizard = 'games/wizard/public/';
const original = require('../../巫师对决资源返修_2026-11-17/task-3-1-original-values.json');

function source(revision, file) {
  return revision === 'working'
    ? fs.readFileSync(path.join(root, file), 'utf8')
    : execFileSync('git', ['show', revision + ':' + file], { cwd: root, encoding: 'utf8' });
}

function modules(revision) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const localRequire = id => {
      assert.ok(id.startsWith('.'), id);
      const target = path.posix.join(path.posix.dirname(file), id);
      return load(path.posix.extname(target) ? target : target + '.js');
    };
    vm.runInThisContext('(function(module, exports, require) {\n' + source(revision, file) + '\n})',
      { filename: revision + ':' + file }).call(module.exports, module, module.exports, localRequire);
    return module.exports;
  }
  return load;
}

const digest = data => createHash('sha256').update(data).digest('hex');

function scan(revisions) {
  for (const revision of revisions) {
    const presentation = modules(revision)(wizard + 'presentation.js');
    const sourceSha256 = digest(source(revision, wizard + 'presentation.js'));
    if (revision === original.base) assert.equal(sourceSha256, original.sourceSha256);
    const seats = Object.fromEntries(['a', 'b'].map(seat => {
      const actual = fixtures.summarize(presentation, fixtures.replayFor('dense900', seat));
      if (revision === original.base) assert.equal(actual.digest,
        original.scenarios.find(row => row.name === 'dense900' && row.leftSeat === seat).digest);
      return [seat, actual.digest];
    }));
    console.log(JSON.stringify({ revision, sourceSha256, seats }));
  }
}

function differences(before, after, field = '') {
  if (Object.is(before, after)) return [];
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key =>
      differences(before[key], after[key], field ? field + '.' + key : key));
  }
  return [{ field, before, after }];
}

function compare(revision, candidate) {
  const oldModules = modules(revision);
  const newModules = modules(candidate);
  const oldPresentation = oldModules(wizard + 'presentation.js');
  const newPresentation = newModules(wizard + 'presentation.js');
  const oldDirector = oldModules(wizard + 'director.js');
  const newDirector = newModules(wizard + 'director.js');
  const originalEngine = oldModules('games/wizard/engine/engine.js');
  const currentEngine = newModules('games/wizard/engine/engine.js');
  return ['a', 'b'].map(leftSeat => {
    const replay = fixtures.replayFor('dense900', leftSeat);
    const rule1 = originalEngine.replayFrom(replay);
    const rule2 = currentEngine.replayFrom(replay);
    assert.deepEqual(rule2, rule1);
    assert.equal(rule2.endHash, replay.endHash);
    function newGroup() {
      return { total: 0, changed: 0, first: null, fields: {} };
    }
    const samples = { append: newGroup(), media: newGroup(), event: newGroup() };
    function check(group, label, position, beforeJson, afterJson) {
      group.total++;
      if (beforeJson === afterJson) return;
      group.changed++;
      const changes = differences(JSON.parse(beforeJson), JSON.parse(afterJson));
      assert.ok(changes.length, 'JSON changed without a value difference');
      if (!group.first || position.sceneMs < group.first.position.sceneMs) {
        group.first = { label, position, changes };
      }
      for (const change of changes) {
        const { field } = change;
        if (!group.fields[field]) group.fields[field] = { count: 0, example: { label, position, ...change } };
        group.fields[field].count++;
      }
    }
    // For the append pass, both tracks must contain exactly the same prefix.
    let currentOffset = 0;
    const oldFrames = [];
    const oldTrack = fixtures.build(oldPresentation, replay, (track, record) => {
      for (const offset of [-99, -50, 0]) {
        const position = { sceneMs: Math.max(0, record.completedSteps * 100 + offset),
          mediaMs: record.completedSteps * 100, tailMs: 0 };
        oldFrames.push(JSON.stringify(track.sample(position, null, null)));
      }
    });
    const newTrack = fixtures.build(newPresentation, replay, (track, record) => {
      for (const offset of [-99, -50, 0]) {
        const position = { sceneMs: Math.max(0, record.completedSteps * 100 + offset),
          mediaMs: record.completedSteps * 100, tailMs: 0 };
        check(samples.append, { step: record.completedSteps, offset }, position,
          oldFrames[currentOffset++], JSON.stringify(track.sample(position, null, null)));
      }
    });
    assert.equal(currentOffset, oldFrames.length);
    const events = oldTrack.events();
    assert.equal(JSON.stringify(newTrack.events()), JSON.stringify(events));
    assert.deepEqual(newTrack.outcome(), oldTrack.outcome());
    const timeline1 = oldDirector.createPlayback({ events, endTick: oldTrack.endTick(), speed: 'smart' });
    const timeline2 = newDirector.createPlayback({ events, endTick: newTrack.endTick(), speed: 'smart' });
    assert.equal(timeline1.endMediaMs(), timeline2.endMediaMs());
    function sampleAt(group, label, media) {
      timeline1.seekMedia(media);
      timeline2.seekMedia(media);
      const position = timeline1.position();
      assert.deepEqual(timeline2.position(), position);
      check(group, label, position, JSON.stringify(oldTrack.sample(position, null, timeline1)),
        JSON.stringify(newTrack.sample(position, null, timeline2)));
    }
    for (let media = 0; media <= timeline1.endMediaMs(); media += 33.333333333333) sampleAt(samples.media, null, media);
    sampleAt(samples.media, 'end', timeline1.endMediaMs());
    for (const event of events) {
      const at = timeline1.eventMediaMs(event.eventId);
      assert.equal(timeline2.eventMediaMs(event.eventId), at);
      for (const delta of [-1, 0, 1]) sampleAt(samples.event, { event, delta }, at + delta);
    }
    return { leftSeat, ticks: replay.ticks, endHash: replay.endHash, outcome: newTrack.outcome(),
      events: { count: events.length, sha256: digest(JSON.stringify(events)) },
      ruleSha256: digest(JSON.stringify(rule2)), decisionSha256: digest(JSON.stringify(replay.decisionLog)),
      rngSha256: digest(JSON.stringify(replay.rngLog)), endMediaMs: timeline2.endMediaMs(), samples };
  });
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'compare') console.log(JSON.stringify({ original: args[0], candidate: args[1], seats: compare(...args) }, null, 2));
  else scan([mode, ...args]);
}
module.exports = { fixtures, modules, wizard, root, source, digest };
