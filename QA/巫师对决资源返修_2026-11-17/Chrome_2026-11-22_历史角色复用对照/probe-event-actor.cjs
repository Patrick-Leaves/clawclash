'use strict';

// Separate from Chrome budget runs. Count calls and actual historical role builds
// for a fixed sequence; compare complete presentation values at the same positions.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { workload } = require('../chrome-legal-loadouts.cjs');
const { captureReplay } = require('../../../test/helpers/wizard-full-scenarios');
const Engine = require('../../../games/wizard/engine/engine');
const Book = require('../../../games/wizard/engine/spellbook');
const Director = require('../../../games/wizard/public/director');
const History = require('../../../games/wizard/public/snapshot-history');
const motion = require('../../../games/wizard/public/motion');
const index = require('../../../games/wizard/public/resource-index');
const root = path.resolve(__dirname, '../../..');
const sourcePath = 'games/wizard/public/presentation.js';
const baseline = execFileSync('git', ['show', 'ca8692a:' + sourcePath], { cwd: root, encoding: 'utf8' });
const fixture = workload(index, 'pixel');
assert.equal(fixture.replay.endHash, '77c3422f');
const capture = captureReplay(fixture.replay);

function run(source) {
  let calls = 0, builds = 0, repeatsInStep = 0, samples = 0;
  const seen = new Set();
  const marker = 'function eventActor(event, seat, assetSelection) {';
  const build = 'actorAt(seat, event.sceneMs, 0, Math.min(event.stepTick + 1, steps.length), assetSelection)';
  assert.equal(source.split(marker).length, 2);
  assert.equal(source.split(build).length, 2);
  const instrumented = source.replace(marker, marker + ' countCall(event.stepTick, seat);')
    .replace(build, '(countBuild(), ' + build + ')');
  const module = { exports: {} };
  const load = new Function('module', 'require', 'countCall', 'countBuild', instrumented);
  load(module, createRequire(path.join(root, sourcePath)), (tick, seat) => {
    calls++;
    const key = 2 * tick + (seat === 'b' ? 1 : 0);
    if (seen.has(key)) repeatsInStep++;
    seen.add(key);
  }, () => builds++);

  const track = module.exports.createTrack(capture.initial, {
    createSnapshotHistory: History.create,
    spellbook: Engine.publicBook(Book.book(fixture.replay.version)),
    appearances: fixture.replay.appearances,
  });
  for (const step of capture.steps) track.append(step);
  const timeline = Director.createPlayback({ events: track.events(), endTick: capture.steps.length, speed: 1 });
  const chooseAssets = () => ({
    actors: { a: { manifest: motion.presets[1] }, b: { manifest: motion.presets[3] } },
    revision: 1,
  });
  let assets = chooseAssets();
  const hash = createHash('sha256');
  const extra = createHash('sha256');
  function sample(sceneMs, digest) {
    timeline.seekMedia(timeline.sceneToMedia(sceneMs));
    digest.update(JSON.stringify(track.sample(timeline.position(), assets, timeline)));
    samples++;
  }

  for (let tick = 0; tick < 90; tick++) {
    seen.clear();
    for (let frame = 0; frame < 10; frame++) sample(tick * 100 + frame * 10, hash);
  }
  const window = { samples, calls, builds, repeatsInStep, digest: hash.digest('hex') };

  // Repeated same position, reverse seeks, changed speed, same-object fallback
  // and replacement by an entirely new selection.
  for (const speed of [2, .25, 1]) {
    timeline.setSpeed(speed);
    for (const ms of [6400, 6400, 2000, 6500, 1700, 90000]) sample(ms, extra);
    sample(3300, extra);
    assets.actors.a = { manifest: motion.presets[2] };
    assets.revision++;
    sample(3300, extra);
    assets = chooseAssets();
    sample(3300, extra);
  }
  return { window, controlSamples: samples - window.samples, controlDigest: extra.digest('hex') };
}

const original = run(baseline);
const candidatePath = process.argv[2];
if (!candidatePath) {
  console.log(JSON.stringify({ replay: fixture.replay.endHash, original }, null, 2));
} else {
  const candidate = run(readFileSync(candidatePath, 'utf8'));
  console.log(JSON.stringify({ replay: fixture.replay.endHash, original, candidate }, null, 2));
  assert.equal(candidate.window.calls, original.window.calls, 'same historical role requests');
  assert.equal(candidate.window.digest, original.window.digest, 'same sample values');
  assert.equal(candidate.controlDigest, original.controlDigest, 'same control values');
  assert.ok(candidate.window.builds <= original.window.builds * .25, 'rebuilds must drop by at least 75% in the fixed probe');
}
