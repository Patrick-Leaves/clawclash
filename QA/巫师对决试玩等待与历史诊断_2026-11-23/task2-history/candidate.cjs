'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const optionAnchor = 'spellbook: E.publicBook(st.book), names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances,';
const optionInsert = optionAnchor + '\n      createSnapshotHistory: root.WizardSnapshotHistory?.create,';
const debugAnchor = 'visualTimeMs: frames.status().committed?.mediaMs || 0, quality, ...frames.debug()';
const debugInsert = 'visualTimeMs: frames.status().committed?.mediaMs || 0, quality, snapshotStorage: track?.snapshotStorage?.() ?? (track ? { mode: \'full-snapshot-array\', rows: track.endTick() + 1 } : null), ...frames.debug()';

function replaceExactlyOnce(source, from, to, label) {
  const first = source.indexOf(from);
  assert.ok(first >= 0 && source.indexOf(from, first + from.length) < 0, `${label}: expected exactly once`);
  return source.slice(0, first) + to + source.slice(first + from.length);
}

function buildBaselineRender(source) {
  assert.equal(typeof source, 'string');
  return replaceExactlyOnce(source, debugAnchor, debugInsert, 'shared diagnostic stats');
}

function buildCandidateRender(source) {
  assert.equal(typeof source, 'string');
  let result = replaceExactlyOnce(source, optionAnchor, optionInsert, 'live track options');
  result = buildBaselineRender(result);
  assert.equal(stripCandidateRender(result), source, 'candidate must be reversible to the served source');
  return result;
}

function stripBaselineRender(source) {
  return replaceExactlyOnce(source, debugInsert, debugAnchor, 'shared diagnostic stats');
}

function stripCandidateRender(source) {
  let result = stripBaselineRender(source);
  result = replaceExactlyOnce(result, optionInsert, optionAnchor, 'candidate live track options');
  return result;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

module.exports = { buildBaselineRender, buildCandidateRender, stripBaselineRender, stripCandidateRender, sha256 };
