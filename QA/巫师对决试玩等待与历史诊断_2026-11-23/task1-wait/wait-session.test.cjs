'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareSources, PATCHES, BASE_COMMIT, parseCase } = require('./wait-session.cjs');
const nativeFixture = require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

test('documented case names parse without an extra style suffix', () => {
  assert.deepEqual(parseCase('smoke-pixel'), { condition: 'smoke', style: 'pixel', pair: null });
  assert.equal(parseCase('smoke-pixel-pixel'), null);
  assert.deepEqual(parseCase('baseline-handpainted-2'), { condition: 'baseline', style: 'handpainted', pair: 2 });
  assert.deepEqual(parseCase('candidate-pixel-1'), { condition: 'candidate', style: 'pixel', pair: 1 });
});
test('legacy fixture is loaded in read-only native mode with a real source baseline', () => {
  assert.ok(nativeFixture.report);
  assert.equal(nativeFixture.report.native?.mode, 'ordinary-entry');
  assert.equal(nativeFixture.report.native?.htmlOverride, false);
  assert.equal(nativeFixture.report.native?.scriptOverride, false);
  assert.match(nativeFixture.report.native?.commit, /^[a-f0-9]{40}$/);
  assert.equal(typeof nativeFixture.report.sourceDigests?.render, 'string');
});
test('baseline diagnostic rewrites only the exact guarded source anchors', () => {
  const prepared = prepareSources(false);
  assert.equal(Object.keys(prepared.sources).length, Object.keys(PATCHES).length);
  assert.ok(prepared.anchors.length >= 15);
  assert.ok(prepared.anchors.every(anchor => anchor.occurrences === 1));
  assert.equal(BASE_COMMIT, '4738ed8');
  for (const name of Object.keys(PATCHES)) assert.notEqual(prepared.sourceDigests[name], prepared.patchedDigests[name]);
});

test('candidate submits a current prepared frame without touching the RAF handle or driving rule ticks', () => {
  const baseline = prepareSources(false);
  const candidate = prepareSources(true);
  const extra = candidate.anchors.filter(anchor => anchor.candidate === 'submit-prepared-on-ready');
  assert.equal(extra.length, 1);
  const modified = candidate.sources.render.toString();
  assert.match(modified, /waiting === target && raf === null && target.advancing && player.playing\(\)/);
  assert.match(modified, /'ready-early-submit'[^\n]+\r?\n\s+submit\(target, prepared\);\r?\n\s+\} else wake\(\);/);
  for (const name of Object.keys(PATCHES)) {
    if (name === 'render') assert.notEqual(candidate.patchedDigests[name], baseline.patchedDigests[name]);
    else assert.equal(candidate.patchedDigests[name], baseline.patchedDigests[name]);
  }
});
