'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { isDeepStrictEqual: same } = require('node:util');
const { decode } = require('../../games/wizard/public/resource-codec');
const { captureReplay } = require('../../test/helpers/wizard-full-scenarios');
const first = require('../巫师对决三咒手绘小样_2026-11-24/performance-summary.cjs');
const second = require('../巫师对决第二组三咒手绘_2026-11-25/performance-summary.cjs');
const { liveSpells, liveOpponentSpells, liveAppearances, liveActions, liveSeed, simulateLive } = require('./performance-live.cjs');
const { makeFullReplay } = require('./performance-workload.cjs');

const publicDir = path.resolve(__dirname, '../../games/wizard/public');
const seats = ['a', 'b'];
const decks = { a: liveSpells, b: liveOpponentSpells };
const spellIds = [...new Set([...liveSpells, ...liveOpponentSpells])].filter(id => id !== 'guardian');
const completionIndexes = ['spells', 'guardians', 'presets'].map(kind => 'handpainted-completion-' + kind + '-index');
const indexes = ['resource-index', 'handpainted-samples-index', 'handpainted-expansion-index', ...completionIndexes]
  .map(name => { const value = require(path.join(publicDir, name)); return value.resources ?? value; });
const artworkVersions = Object.fromEntries(completionIndexes.map((name, i) => [name, indexes[3 + i].version]));
const groupIndex = Object.assign({}, ...indexes.map(index => index.groups));
const expectedScripts = first.archivedScripts.flatMap(script => script.endsWith('/handpainted-expansion-index.js')
  ? [script, ...completionIndexes.map(name => '/games/wizard/' + name + '.js')] : [script]);
const resourcePath = url => path.join(publicDir, url.slice('/games/wizard/'.length));
const hashes = new Map();
const manifests = new Map();
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const eventTypes = new Set(['chant', 'release', 'hit', 'blocked', 'interrupt', 'entitySpawn', 'entityEnd', 'charge', 'outcome']);
const recordEvent = event => [event.stepTick, event.type, event.actorSeat, event.targetSeat, event.spell, event.eventId,
  event.castId, event.entityId, event.reason, event.endReason];
const activeStages = new Set(['flight', 'impact', 'status']);

let replayFixture;
let ruleEvents;
function makeReplay() {
  return replayFixture ??= makeFullReplay();
}

function manifestFor(group) {
  if (!manifests.has(group)) {
    const descriptor = groupIndex[group];
    if (!descriptor) throw Error('缺少手绘资源组 ' + group);
    const bytes = fs.readFileSync(resourcePath(descriptor.url));
    if (sha256(bytes) !== descriptor.sha256) throw Error('资源清单摘要不符 ' + group);
    const manifest = decode(JSON.parse(bytes));
    if (manifest.artStyle !== 'handpainted' || manifest.audit.group !== group) throw Error('资源清单身份不符 ' + group);
    manifests.set(group, { manifest, pages: new Map(manifest.pages.map(page => [page.id, page])) });
  }
  return manifests.get(group);
}

function positionValid({ sceneMs, mediaMs } = {}) {
  return Number.isFinite(sceneMs) && sceneMs >= 0 && sceneMs <= 90_000 &&
    Number.isFinite(mediaMs) && mediaMs >= 0 && mediaMs <= 91_200;
}

function verifiedDraw(sample, type, id, seat) {
  if (sample?.type !== type || sample.id !== id || sample.seat !== seat || !positionValid(sample)) return false;
  const group = 'handpainted-' + (type === 'actor' ? 'wizard' : type) + '-' + id;
  const { manifest, pages } = manifestFor(group);
  const frame = manifest.frames[sample.frameId];
  const page = pages.get(frame?.page);
  if (!page || page.url !== sample.url || page.sha256 !== sample.sha256 || !same(frame.rect, sample.rect)) return false;
  if (type !== 'actor' && !manifest.clips[sample.stage]?.frames.some(frame => frame.id === sample.frameId)) return false;
  if (!hashes.has(page.url)) hashes.set(page.url, sha256(fs.readFileSync(resourcePath(page.url))));
  return hashes.get(page.url) === page.sha256;
}

function boundToRule(sample, rules, spell) {
  if (sample.castId == null) return false;
  const occurred = event => (event.stepTick + 1) * 100 <= sample.sceneMs + 1;
  const release = rules.some(event => event.type === 'release' && event.spell === spell && event.actorSeat === sample.seat &&
    event.castId === sample.castId && occurred(event));
  if (!release) return false;
  if (sample.eventId != null && !rules.some(event => event.eventId === sample.eventId && event.castId === sample.castId &&
    event.spell === spell && occurred(event))) return false;
  return sample.entityId == null || rules.some(event => event.type === 'entitySpawn' && event.entityId === sample.entityId &&
    event.castId === sample.castId && event.spell === spell && occurred(event));
}

function spellDraw(sample, rules) {
  return decks[sample?.seat]?.includes(sample.id) && activeStages.has(sample.stage) &&
    verifiedDraw(sample, 'spell', sample.id, sample.seat) && boundToRule(sample, rules, sample.id);
}

function frameMatch(sample, frame) {
  return sample?.sceneMs === frame.sceneMs && sample?.mediaMs === frame.mediaMs;
}

function overlapValid(overlap, rules) {
  return !!overlap && positionValid(overlap) && Array.isArray(overlap.effects) &&
    new Set(overlap.effects.map(effect => effect.id)).size >= 2 &&
    overlap.effects.every(effect => frameMatch(effect, overlap) && spellDraw(effect, rules));
}

function timedLineup(row, mode, preflightSteps) {
  const live = mode === 'live';
  const { appearances, spells } = live ? {
    appearances: row.workload?.appearances,
    spells: { a: row.workload?.spells, b: row.workload?.opponentSpells },
  } : row.fixture ?? {};
  const metadata = row.afterLong?.debug?.residency?.metadata;
  const stageKeys = metadata?.stageCache?.keys;
  const actorGroups = Object.values(liveAppearances).map(({ preset }) => 'handpainted-wizard-' + preset);
  const validGroups = Array.isArray(metadata?.groups) && same([...metadata.groups].sort(), actorGroups.sort());
  // Archived mixed-art runs used a separate group for the summon effect.
  const validStages = Array.isArray(stageKeys) && stageKeys.length > 0 && stageKeys.every(key =>
    key.startsWith('handpainted-') || !row.native?.art && key.startsWith('pixel-spell-guardian/'));
  const correctFixture = live ? row.workload?.seed === liveSeed && same(row.workload?.actions,
    preflightSteps ? liveActions.filter(([tick]) => tick < preflightSteps) : liveActions)
    : row.fixture?.style === 'handpainted' && row.fixture?.selection?.seed === liveSeed;
  return correctFixture && validGroups && validStages && same(spells, decks) && seats.every(seat => {
    const { kind, preset, guardian } = appearances?.[seat] ?? {};
    return same({ kind, preset, guardian }, liveAppearances[seat]);
  });
}

function rulesMatch(rules, mode, preflightSteps) {
  if (!Array.isArray(rules) || !rules.length || !rules.every(event => Number.isInteger(event.stepTick))) return false;
  if (mode === 'live') {
    const last = rules.at(-1).stepTick;
    const expected = (ruleEvents ??= simulateLive().events).filter(event => event.stepTick <= last && eventTypes.has(event.type));
    return same(rules.map(recordEvent), expected.map(recordEvent));
  }
  const fixture = preflightSteps ? makeFullReplay({ maxTicks: preflightSteps }) : makeReplay();
  const expected = captureReplay(fixture.replay).events.filter(event => eventTypes.has(event.type));
  return same(rules, expected);
}

function drawEvidence(row, report, checks, mode) {
  const proof = row.paintedDraw;
  const preflightSteps = report.preflightSteps;
  const rules = (mode === 'live' ? proof?.rules : row.fixture?.ruleEvents) ?? [];
  checks.completionResourceVersions = report.sampleResourceVersion === indexes[3].version &&
    same(report.artworkVersions, artworkVersions);
  checks.paintedLineup = timedLineup(row, mode, preflightSteps);
  checks.paintedDrawProvenance = proof?.provenance === 'committed-canvas-drawImage-url-rect' &&
    same(proof.seats, liveAppearances) && proof.seats.a.preset !== proof.seats.b.preset;
  checks.drawRulesMatch = rulesMatch(rules, mode, preflightSteps);
  for (const seat of seats) {
    const { preset, guardian } = liveAppearances[seat];
    checks['painted-actor-' + seat] = verifiedDraw(proof?.actors?.[seat], 'actor', preset, seat);
    const animal = sample => verifiedDraw(sample, 'guardian', guardian, seat) && boundToRule(sample, rules, 'guardian');
    checks['painted-guardian-' + seat] = animal(proof?.guardians?.[seat]);
    const overlap = proof?.guardianOverlaps?.[seat];
    checks['painted-guardian-overlap-' + seat] = overlapValid(overlap, rules) &&
      frameMatch(overlap.guardian, overlap) && animal(overlap.guardian);
  }
  for (const spell of spellIds) {
    const sample = proof?.spells?.[spell];
    checks['painted-spell-' + spell] = Boolean(sample?.id === spell && spellDraw(sample, rules));
  }
  checks.paintedSameFrame = overlapValid(proof?.overlap, rules);
  return { drawEvidence: { actors: proof?.actors ?? {}, guardians: proof?.guardians ?? {}, spells: proof?.spells ?? {},
    overlap: proof?.overlap ?? null, guardianOverlaps: proof?.guardianOverlaps ?? {} }, artworkVersions: report.artworkVersions };
}

function repeatedEvidence(run, checks) {
  const { appearances, spells, opponentSpells, actions, movement } = run.workload ?? {};
  checks.sameFullArtWorkload = same(appearances, liveAppearances) && same(spells, liveSpells) &&
    same(opponentSpells, liveOpponentSpells) && same(actions, liveActions) && movement === false &&
    same(run.artworkVersions, artworkVersions);
}

const profile = { baseDir: __dirname, expectedScripts, requiredReleases: liveSpells, makeReplay, drawEvidence, repeatedEvidence };

function summarizeDirectory(directory, repeatedRecord, baseDir = __dirname, { handpaintedOnly = false } = {}) {
  const scripts = handpaintedOnly ? require('../../games/wizard').client.scripts : expectedScripts;
  const report = first.summarize(directory, repeatedRecord, { ...profile, baseDir, expectedScripts: scripts });
  if (handpaintedOnly) return report;
  const prior = [first.summarize(path.resolve(__dirname, '../巫师对决三咒手绘小样_2026-11-24/raw/performance-recovery')),
    second.summarize()];
  return { ...report, previousAcceptedRuns: prior.map(({ passed, live, replay }) =>
    ({ passed, liveSpeed: live.speed, replaySpeed: replay.speed })) };
}

function summarize(archive = 'performance', repeatedRecord) {
  if (!/^performance(?:-[a-z0-9]+)*$/.test(archive)) throw Error('无效的归档名');
  return summarizeDirectory(path.join(__dirname, 'raw', archive), repeatedRecord);
}

function inspectPreflight(directory = path.join(__dirname, 'raw', 'performance', 'preflight')) {
  return Object.fromEntries(['live', 'replay'].map(mode => {
    const file = path.join(directory, mode + '-long.json.gz');
    const report = JSON.parse(gunzipSync(fs.readFileSync(file)));
    const checks = {};
    const measured = drawEvidence(report.cases[0], report, checks, mode);
    return [mode, { checks, passed: Object.values(checks).every(Boolean), steps: report.preflightSteps, ...measured }];
  }));
}

module.exports = { summarize, summarizeDirectory, inspectPreflight };
if (require.main === module) {
  const args = process.argv.slice(2);
  const archiveArgument = args.find(arg => arg.startsWith('--archive='));
  const result = args.includes('--preflight') ? inspectPreflight()
    : summarize(archiveArgument?.slice(10), args.find(arg => arg !== archiveArgument));
  console.log(JSON.stringify(result, null, 2));
  if (!(result.passed ?? (result.live.passed && result.replay.passed))) process.exitCode = 1;
}
