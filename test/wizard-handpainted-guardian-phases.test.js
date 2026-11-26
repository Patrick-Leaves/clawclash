'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const Presentation = require('../games/wizard/public/presentation');
const { buildGuardian, calibratedDeer } = require('../tools/wizard-art/build-handpainted-guardians');
const { compileFrameDictionary, decodeRgba } = require('../tools/wizard-art/frame-dictionary');
const { captureReplay, makeShowcaseInteractionScenarios } = require('./helpers/wizard-full-scenarios');

function trackFor(replay, omitChargeCounts = false) {
  const { initial, steps } = captureReplay(replay);
  const track = Presentation.createTrack(initial, { appearances: { a: { guardian: 'wolf' } } });
  for (const step of steps) {
    if (omitChargeCounts) {
      for (const event of step.events) {
        if (event.statusDelta?.guardian?.before) delete event.statusDelta.guardian.before.charges;
      }
    }
    track.append(step);
  }
  return track;
}

function wolves(track, sceneMs) {
  return track.sample({ sceneMs, mediaMs: sceneMs, tailMs: 0 }, {
    guardians: { wolf: { artStyle: 'handpainted', stages: new Map() } },
  }).view.game.guardians.filter(beast => beast.guardianId === 'wolf');
}

for (const version of [1, 2]) {
  test(`规则 ${version} 的真实守护兽拦截派生受击和耗尽，并保留自然冲撞`, () => {
    const scenes = makeShowcaseInteractionScenarios({ version, maxTicks: version === 1 ? 170 : 120 });
    const track = trackFor(scenes.guardianExhaustion.replay);
    const blocks = track.events().filter(event => event.type === 'blocked' && event.reason === 'guardian');
    const first = blocks[0], final = blocks.at(-1);
    const at = (event, extra) => wolves(track, event.sceneMs + extra)[0];
    assert.equal(at(first, 5).state, 'intercept');
    assert.equal(at(first, 160).state, 'hit');
    assert.equal(at(first, 160).charges, blocks.length - 1);
    assert.equal(at(first, 160).eventId, first.eventId);
    assert.equal(at(final, 160).state, 'hit');
    assert.equal(at(final, 350).state, 'exhaust');
    assert.equal(at(final, 350).charges, 0);
    assert.equal(at(final, 650).state, 'end');
    assert.equal(wolves(track, final.sceneMs + 950).length, 0);

    const charge = trackFor(scenes.guardianCharge.replay);
    const started = charge.events().find(event => event.type === 'charge');
    const ended = charge.events().find(event => event.type === 'entityEnd' && event.spell === 'guardian');
    assert.ok(wolves(charge, started.sceneMs + 200).some(beast => beast.state === 'charge'));
    assert.ok(wolves(charge, ended.sceneMs + 10).some(beast => beast.state === 'end'));
  });
}

test('旧守护兽记录缺少扣层字段时保留拦截和消散', () => {
  const track = trackFor(makeShowcaseInteractionScenarios().guardianExhaustion.replay, true);
  const final = track.events().filter(event => event.type === 'blocked' && event.reason === 'guardian').at(-1);
  assert.equal(wolves(track, final.sceneMs + 150)[0].state, 'intercept');
  assert.equal(wolves(track, final.sceneMs + 350)[0].state, 'end');
});

const phases = ['form', 'guard', 'intercept', 'charge', 'hit', 'exhaust', 'end'];
for (const id of ['wolf', 'fox', 'owl', 'hare', 'otter']) {
  test(`${id} 的七阶段保留 18 张独立的原画裁片和校准挂点`, async () => {
    const { manifest, originals, audit } = buildGuardian(id);
    assert.deepEqual(Object.keys(manifest.clips), phases);
    const outputs = new Map();
    const { manifest: runtime, stats } = await compileFrameDictionary(manifest, {
      readPage: page => originals.get(page.url),
      writeFile: (name, bytes) => outputs.set(name, bytes),
    });
    assert.equal(stats.uniqueFrames, 18);
    for (const [frameId, frame] of Object.entries(runtime.frames)) {
      const { rgba, width, height } = decodeRgba(outputs.get('frames/' + frame.page + '.png'));
      const recorded = audit.poses[frameId];
      const original = decodeRgba(originals.get(recorded.source));
      const [x, y, w, h] = recorded.sourceCrop;
      assert.deepEqual([width, height], [w, h]);
      assert.ok(recorded.alpha.translucent > 128 && recorded.alpha.transparent > 256);
      assert.deepEqual(frame.sockets.root, manifest.rootAnchor);
      assert.ok(['contact', 'pawNear', 'pawFar'].every(key => frame.sockets[key].length === 2));
      const cropped = createHash('sha256');
      for (let row = 0; row < h; row++) {
        const start = ((y + row) * original.width + x) * 4;
        cropped.update(original.rgba.subarray(start, start + w * 4));
      }
      assert.equal(cropped.digest('hex'), createHash('sha256').update(rgba).digest('hex'));
    }
  });
}

test('鹿保留原图、裁切、挂点及原有阶段，受击和耗尽使用同一图页', () => {
  const source = require('../games/wizard/public/handpainted').guardians.deer;
  const deer = calibratedDeer();
  assert.deepEqual(deer.pages, source.pages);
  assert.deepEqual(deer.frames, source.frames);
  assert.deepEqual(phases.filter(phase => !Object.hasOwn(source.clips, phase)), ['hit', 'exhaust']);
  for (const [phase, clip] of Object.entries(source.clips)) assert.deepEqual(deer.clips[phase], clip);
  for (const page of deer.pages) {
    const file = path.basename(page.url.split('?')[0]);
    const bytes = fs.readFileSync(path.join(__dirname, '../games/wizard/public/sprites', file));
    assert.equal(createHash('sha256').update(decodeRgba(bytes).rgba).digest('hex'), page.sha256);
  }
});
