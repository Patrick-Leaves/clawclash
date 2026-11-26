'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');
const Director = require('../../games/wizard/public/director');
const Presentation = require('../../games/wizard/public/presentation');
const { decode } = require('../../games/wizard/public/resource-codec');
const firstBatch = require('../../games/wizard/public/handpainted-samples-index');
const secondBatch = require('../../games/wizard/public/handpainted-expansion-index');
const { captureReplay, makeVisualReplay } = require('../../test/helpers/wizard-full-scenarios');
const { liveSpells } = require('./scenes.cjs');

const newStages = Object.freeze({ cleave: 'flight', petrify: 'status', dispel: 'impact' });
const oldStages = Object.freeze({ stun: 'flight', frost: 'flight', hellfire: 'status' });
const book = Book.book(2);
const appearances = { presetA: 1, presetB: 1, guardianA: 'deer', guardianB: 'deer' };
const opening = {
  a: { 39: ['dispel'], 57: ['cleave', 'opponent'], 66: ['petrify', 'opponent'], 75: ['frost', 'opponent'] },
  b: { 12: ['hellfire'], 30: ['fireball', 'opponent'], 57: ['stun'] },
};

function castSpell(spell, me, opponent, target) {
  const { type } = book[spell];
  if (type === 'self') return { cast: { spell } };
  const aim = target === 'opponent' ? opponent.pos : type === 'area' ? [9, 0.4] : [me.pos[0], 0.4];
  return { cast: { spell, aim } };
}

function artworkForChecks() {
  const spells = {};
  for (const [batch, targets] of [[firstBatch, oldStages], [secondBatch, newStages]]) {
    for (const spell of Object.keys(targets)) {
      const descriptor = batch.resources.groups['handpainted-spell-' + spell];
      const filename = descriptor.url.replace('/games/wizard/', '');
      const manifest = decode(JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../games/wizard/public', filename), 'utf8')));
      spells[spell] = { artStyle: manifest.artStyle,
        stages: new Map(Object.keys(manifest.clips).map(stage => [stage, manifest])) };
    }
  }
  return { artStyle: 'handpainted', spells };
}

function exactOverlap(replay, records, checkpoints) {
  const track = Presentation.createTrack(records.initial, { spellbook: Engine.publicBook(book) });
  for (const step of records.steps) track.append(step);
  const timeline = Director.createPlayback({ events: records.events, endTick: replay.ticks, speed: 1 });
  const selection = artworkForChecks();
  return checkpoints.map(({ event, spell, old }) => {
    const sceneMs = (event.stepTick + 1) * 100 + 40;
    const position = timeline.peekMedia(timeline.sceneToMedia(sceneMs));
    const frame = track.sample(position, selection, timeline);
    const stages = [
      ...frame.fx,
      ...frame.view.game.projectiles.map(item => ({ ...item, stage: 'flight' })),
      ...frame.view.game.zones.map(item => ({ ...item, stage: 'status' })),
    ];
    const expected = [[spell, newStages[spell]], ...old.map(id => [id, oldStages[id]])];
    const motion = expected.map(([id, stage]) => {
      const item = stages.find(row => row.spell === id && row.stage === stage && row.motion?.artStyle === 'handpainted');
      assert.ok(item, `新旧手绘叠加须包含 ${id}/${stage}（${sceneMs} 毫秒）`);
      return { spell: id, stage, url: item.motion.url };
    });
    return { sceneMs, mediaMs: position.mediaMs, stepTick: event.stepTick, motion };
  });
}

function makeExpansionReplay() {
  const spells = { a: liveSpells.slice(), b: ['stun', 'fireball', 'shield', 'dispel', 'hellfire', 'blast'] };
  for (const deck of Object.values(spells)) {
    for (const level of [1, 2, 3]) assert.equal(deck.filter(id => book[id].level === level).length, 2);
  }

  function bot(seat) {
    let next = 0;
    return { onTurn(me, opponent, game) {
      if (game.clash) return { focus: 0 };
      if (game.tick < 6 || game.tick >= 45 && game.tick < 51) return { move: [1, 0] };
      if (game.tick < 156) {
        const planned = opening[seat][game.tick];
        return planned ? castSpell(planned[0], me, opponent, planned[1]) : {};
      }
      // 接触段过后按冷却向空地持续施放，双方保留血量跑满 900 步。
      if (me.casting || me.shield) return {};
      for (let offset = 0; offset < spells[seat].length; offset += 1) {
        const i = (next + offset) % spells[seat].length;
        const spell = spells[seat][i];
        if (!me.spells.some(entry => entry.id === spell && !entry.cooldown)) continue;
        next = (i + 1) % spells[seat].length;
        return castSpell(spell, me, opponent);
      }
      return {};
    } };
  }

  const replay = makeVisualReplay(Engine.playMatch({ a: bot('a'), b: bot('b') }, 5, {
    version: 2, leftSeat: 'b', maxTicks: 900, spells, log: true, timing: false,
  }), appearances);
  assert.equal(replay.ticks, 900);
  assert.equal(replay.reason, 'time');
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash);

  const records = captureReplay(replay);
  const { events } = records;
  const released = events.filter(event => event.type === 'release');
  const releases = [...new Set(released.map(event => event.spell))].sort();
  assert.deepEqual(releases, [...new Set([...spells.a, ...spells.b])].sort());
  for (const spell of Object.keys(newStages)) assert.ok(released.filter(event => event.spell === spell).length >= 2);

  const cleave = events.find(event => event.spell === 'cleave' && event.type === 'hit' && event.damage > 0);
  const petrify = events.find(event => event.spell === 'petrify' && event.type === 'hit' && event.statusDelta?.petrify?.after > 0);
  const expire = events.find(event => event.type === 'statusChanged' && event.statusDelta?.petrify?.after === 0);
  const dispel = released.find(event => event.spell === 'dispel' && event.actorSeat === 'a');
  const cleared = events.find(event => event.spell === 'fireball' && event.type === 'entityEnd' &&
    event.endReason === 'cleared' && event.targetSeat === 'a' && event.stepTick === dispel?.stepTick);
  const frost = events.find(event => event.spell === 'frost' && event.type === 'entitySpawn');
  assert.ok(cleave && petrify && dispel && cleared && frost && expire?.stepTick > frost.stepTick &&
    petrify.stepTick < frost.stepTick, '须有裂风命中、石缚生效及解除、止咒令清除来袭炎弹');
  const overlap = exactOverlap(replay, records, [
    { event: dispel, spell: 'dispel', old: ['hellfire'] },
    { event: cleave, spell: 'cleave', old: ['stun', 'hellfire'] },
    { event: frost, spell: 'petrify', old: ['frost'] },
  ]);
  const coverage = { cleave, petrify, expire, dispel, cleared, overlap };
  return { replay, selection: { metric: '前段真实命中、解除及新旧手绘叠加，随后按冷却向场边持续施放', spells, appearances },
    releases, coverage };
}

module.exports = { makeExpansionReplay, newStages, oldStages };
