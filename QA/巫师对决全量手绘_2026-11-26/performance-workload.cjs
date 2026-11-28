'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Engine = require('../../games/wizard/engine/engine');
const { book } = require('../../games/wizard/engine/spellbook');
const Director = require('../../games/wizard/public/director');
const Presentation = require('../../games/wizard/public/presentation');
const { decode } = require('../../games/wizard/public/resource-codec');
const { captureReplay } = require('../../test/helpers/wizard-full-scenarios');
const { rulesVersion, maxTicks, liveSpells, liveOpponentSpells, liveActions, liveSeed, liveAppearances,
  assertLegalDecks, makeLiveOpponent, simulateLive } = require('./performance-live.cjs');

const spells = Object.freeze({ a: liveSpells, b: liveOpponentSpells });
const addedEffects = Object.freeze(['tickle', 'disarm', 'dance', 'shatter', 'impede']);
const proofSpells = Object.freeze(['tickle', 'dance', 'frost', 'hellfire']);
const publicRoot = path.join(__dirname, '../../games/wizard/public');
const groupIndex = Object.assign({},
  ...['resource-index', 'handpainted-samples-index', 'handpainted-expansion-index',
    'handpainted-completion-spells-index', 'handpainted-completion-guardians-index',
    'handpainted-completion-presets-index'].map(name => {
    const index = require(path.join(publicRoot, name));
    return (index.resources || index).groups;
  }));
const spellbook = book(rulesVersion);

function artwork(type, id) {
  const group = 'handpainted-' + type + '-' + id;
  const descriptor = groupIndex[group];
  assert.ok(descriptor, '缺少实际手绘资源 ' + group);
  const file = path.join(publicRoot, descriptor.url.replace('/games/wizard/', ''));
  const manifest = decode(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(manifest.artStyle, 'handpainted');
  assert.equal(manifest.audit.group, group);
  return manifest;
}

function stageArtwork(type, ids) {
  return Object.fromEntries(ids.map(id => {
    const manifest = artwork(type, id);
    return [id, { artStyle: manifest.artStyle,
      stages: new Map(Object.keys(manifest.clips).map(stage => [stage, manifest])) }];
  }));
}

function firstProof(track, timeline, selection, events, candidateTicks, guardian) {
  for (const tick of candidateTicks) {
    const sceneMs = tick * 100 + 40;
    const mediaMs = timeline.sceneToMedia(sceneMs);
    const sample = track.sample(timeline.peekMedia(mediaMs), selection, timeline);
    const { projectiles, zones, guardians } = sample.view.game;
    const rows = [
      ...sample.fx,
      ...projectiles.map(entity => ({ ...entity, stage: 'flight' })),
      ...zones.map(entity => ({ ...entity, stage: entity.spell === 'blast' ? 'flight' : 'status' })),
    ].filter(effect => proofSpells.includes(effect.spell) && effect.motion?.artStyle === 'handpainted');
    const guardianMotion = guardians.find(item => item.guardianId === guardian && item.motion?.artStyle === 'handpainted');
    if (new Set(rows.map(row => row.spell)).size < 3 || !guardianMotion) continue;
    const owners = Object.entries(sample.actors).map(([seat, actor]) => ({ seat,
      ...liveAppearances[seat], url: actor.motion?.url, artStyle: actor.motion?.artStyle }));
    assert.ok(owners.length === 2 && owners.every(actor => actor.artStyle === 'handpainted'));
    const summon = events.findLast(event => event.spell === 'guardian' && event.type === 'release' &&
      event.actorSeat === guardianMotion.ownerSeat && event.stepTick < tick);
    assert.ok(summon);
    const effects = Array.from(new Map(rows.map(({ spell, stage, motion }) =>
      [spell + '/' + stage, { spell, stage, url: motion.url }])).values());
    return { sceneMs, mediaMs, completedSteps: tick, actors: owners, motion: effects,
      guardians: [{ id: guardian, seat: guardianMotion.ownerSeat, stage: guardianMotion.state,
        url: guardianMotion.motion.url, summonTick: summon.stepTick }] };
  }
  assert.fail('缺少守护兽与三种真实手绘效果的同帧：' + guardian);
}

function proveArtwork(records, guardianIds = Object.values(liveAppearances).map(({ guardian }) => guardian)) {
  const actors = Object.fromEntries(Object.entries(liveAppearances).map(([seat, appearance]) =>
    [seat, { appearance, manifest: artwork('wizard', appearance.preset) }]));
  const spellIds = [...new Set([...spells.a, ...spells.b])].filter(id => id !== 'guardian');
  const selection = { artStyle: 'handpainted', actors, spells: stageArtwork('spell', spellIds),
    guardians: stageArtwork('guardian', Object.values(liveAppearances).map(item => item.guardian)) };
  const { initial, steps, events } = records;
  const track = Presentation.createTrack(initial, { appearances: liveAppearances, spellbook: Engine.publicBook(spellbook) });
  for (const step of steps) track.append(step);
  const timeline = Director.createPlayback({ events, endTick: steps.length, speed: 1 });
  const candidates = steps.flatMap(step => {
    const snapshot = step.finalSnapshot;
    const real = new Set([...snapshot.projectiles, ...snapshot.zones].map(entity => entity.spell));
    return proofSpells.filter(id => real.has(id)).length >= 3 ? [step.completedSteps] : [];
  });
  return guardianIds.map(guardian => firstProof(track, timeline, selection, events, candidates, guardian));
}

function makeReplayPlayer() {
  const actions = new Map(liveActions.filter(([tick]) => tick < 124));
  let next = 0;
  return { onTurn(me, opponent, game) {
    if (game.clash) return { focus: 0 };
    let spell, aim;
    if (game.tick < 156) {
      const key = actions.get(game.tick);
      if (!key) return {};
      spell = liveSpells[key - 1];
      aim = opponent.pos.slice();
    } else {
      if (me.casting || me.shield > 0) return {};
      for (let offset = 0; offset < liveSpells.length; offset++) {
        const index = (next + offset) % liveSpells.length;
        if (!me.spells.some(item => item.id === liveSpells[index] && item.cooldown === 0)) continue;
        spell = liveSpells[index];
        next = (index + 1) % liveSpells.length;
        break;
      }
      if (!spell) return {};
      const type = game.spellbook[spell].type;
      aim = type === 'beam' ? [me.pos[0], 0.4] : [opponent.pos[0], 0.4];
    }
    return { cast: { spell, aim } };
  } };
}

function makeFullReplay({ maxTicks: steps = maxTicks } = {}) {
  const formal = steps === maxTicks;
  assert.ok(formal || Number.isInteger(steps) && steps >= 240 && steps <= 250, '预检回放仅支持 240–250 步');
  assertLegalDecks(spells);
  const replay = Engine.playMatch({ a: makeReplayPlayer(), b: makeLiveOpponent(spells.b) }, liveSeed, {
    version: rulesVersion, leftSeat: 'a', maxTicks: steps, spells, log: true, timing: false,
  });
  replay.appearances = structuredClone(liveAppearances);
  replay.names = { a: '沙海旅人', b: '月下猫巫' };
  assert.equal(replay.ticks, steps);
  assert.equal(replay.reason, 'time');
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);
  const records = captureReplay(replay);
  const released = records.events.filter(event => event.type === 'release');
  const releases = [...new Set(released.map(event => event.spell))].sort();
  assert.deepEqual(releases, [...new Set([...spells.a, ...spells.b])].sort());
  const coverage = { overlap: proveArtwork(records, formal ? undefined : [liveAppearances.a.guardian]),
    releases: released.filter(event => addedEffects.includes(event.spell)).map(event =>
      ({ tick: event.stepTick, seat: event.actorSeat, spell: event.spell })) };
  const selection = { version: rulesVersion, seed: liveSeed, spells, appearances: liveAppearances,
    metric: '前段真实命中、拦截与冲撞，后半场按可用冷却持续施放保留到 900 步' };
  return { replay, selection, releases, coverage };
}

function verifyLiveArtwork() {
  return proveArtwork(simulateLive());
}

if (require.main === module) {
  const { replay, coverage, selection, releases } = makeFullReplay();
  console.log(JSON.stringify({ selection, ticks: replay.ticks, hp: replay.hp, endHash: replay.endHash,
    releases, replayOverlap: coverage.overlap, liveOverlap: verifyLiveArtwork() }, null, 2));
}

module.exports = { makeFullReplay, makeCompletionReplay: makeFullReplay, verifyLiveArtwork,
  addedEffects, proofSpells, liveAppearances };
