'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildSpell } = require('../tools/wizard-art/build-repair-samples');
const { decodeRgba } = require('../tools/wizard-art/frame-dictionary');
const Engine = require('../games/wizard/engine/engine');
const Book = require('../games/wizard/engine/spellbook');
const Presentation = require('../games/wizard/public/presentation');
const { captureReplay, makeShowcaseScenario } = require('./helpers/wizard-full-scenarios');

const spells = ['disarm', 'tickle', 'impede', 'silence', 'dance', 'shatter', 'shadowblade', 'hang'];
const phases = ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire'];
const beamSpells = new Set(['disarm', 'silence', 'shadowblade', 'hang']);
const projectileSpells = new Set(['tickle', 'impede', 'dance', 'shatter']);
const assets = path.join(__dirname, '../games/wizard/public/resources');
const sha256 = value => createHash('sha256').update(value).digest('hex');

test('剩余八咒使用独立原画和真实阶段挂点，运行裁片逐像素保持', () => {
  const { resources, stages } = require('../games/wizard/public/handpainted-completion-spells-index');
  const decoded = new Map();
  assert.deepEqual(Object.keys(resources.groups).sort(), spells.map(id => `handpainted-spell-${id}`).sort());
  for (const spell of spells) {
    const source = buildSpell(spell);
    const group = `handpainted-spell-${spell}`;
    const manifest = JSON.parse(fs.readFileSync(path.join(assets, resources.version, 'audit', `${group}.json`), 'utf8'));
    assert.equal(source.manifest.artStyle, 'handpainted');
    assert.ok(source.crops.size >= 18, `${spell} 独立原画不足`);
    assert.ok(source.sheets.every(({ image }) => image.width >= 768 && image.height >= 768), `${spell} 源图分辨率过低`);
    assert.deepEqual(Object.keys(source.manifest.clips), phases);
    assert.deepEqual(Object.keys(stages.groups[group].stages), phases);
    for (const frame of source.manifest.clips.flight.frames) {
      const sockets = source.manifest.frames[frame.id].sockets;
      if (beamSpells.has(spell)) assert.ok(sockets.beamStart[0] < sockets.beamEnd[0], `${spell} 束线需有方向`);
      if (projectileSpells.has(spell)) assert.ok(sockets.flightTip, `${spell} 飞弹需有弹头挂点`);
    }
    const pageOf = new Map(manifest.pages.map(page => [page.id, page]));
    for (const [id, frame] of Object.entries(manifest.frames)) {
      const page = pageOf.get(frame.page);
      const filename = new URL(page.url, 'http://localhost').pathname.split('/').at(-1);
      if (!decoded.has(filename)) decoded.set(filename, decodeRgba(fs.readFileSync(path.join(assets, resources.version, 'frames', filename))));
      const image = decoded.get(filename);
      assert.equal(sha256(image.data || image.rgba), source.calibration.poses[id].rgbaSha256, `${spell}/${id}`);
    }
  }
});

function trackWithPaintedStages(spell, names) {
  const scenario = makeShowcaseScenario(spell);
  const records = captureReplay(scenario.replay);
  const track = Presentation.createTrack(records.initial, { spellbook: Engine.publicBook(Book.book(2)) });
  records.steps.forEach(step => track.append(step));
  const stages = new Map(names.map(stage => [stage, {
    sourceSize: [64, 64], rootAnchor: [32, 32], pixelsPerUnit: 2, sampling: 'smooth', artStyle: 'handpainted',
    pages: [{ id: stage, url: `/test/${stage}.png` }],
    frames: { pose: { page: stage, rect: [0, 0, 48, 32], trim: [8, 16, 48, 32], sockets: {} } },
    clips: { [stage]: { loop: false, frames: [{ id: 'pose', durationMs: 360 }] } },
  }]));
  const selection = { artStyle: 'handpainted', actors: {}, spells: { [spell]: { artStyle: 'handpainted', stages } } };
  return { events: records.events, at(event) {
    const sceneMs = (event.stepTick + 1) * 100;
    return track.sample({ sceneMs, mediaMs: sceneMs }, selection);
  } };
}

test('噤声束结对齐受术者面部，并在同一部位自然松开', () => {
  const spell = 'silence';
  const { events, at } = trackWithPaintedStages(spell, ['status', 'expire']);
  const hit = events.find(event => event.type === 'hit' && event.spell === spell);
  const clear = events.find(event => event.type === 'statusChanged' && event.statusDelta?.silence?.after === 0);
  assert.ok(hit);
  assert.ok(clear);
  for (const [event, stage] of [[hit, 'status'], [clear, 'expire']]) {
    const frame = at(event);
    const effect = frame.fx.find(item => item.spell === spell && item.stage === stage);
    const body = frame.actors[hit.targetSeat].bodyBounds;
    assert.ok(effect?.motion);
    assert.ok(effect.contactScreen[1] < body.top + (body.bottom - body.top) / 3, `噤声${stage}需位于面部高度`);
  }
});

test('无影刃手绘首次命中用交叉切口，后续四次真实跳伤改用短斩痕', () => {
  const spell = 'shadowblade';
  const { events, at } = trackWithPaintedStages(spell, ['impact', 'status']);
  const hit = events.find(event => event.type === 'hit' && event.spell === spell);
  const ticks = events.filter(event => event.type === 'bleed' && event.spell === spell);
  assert.ok(hit);
  assert.equal(ticks.length, 4);
  for (const [event, stage] of [[hit, 'impact'], ...ticks.map(tick => [tick, 'status'])]) {
    const effect = at(event).fx.find(item => item.eventId === event.eventId && item.type === 'spell-phase');
    assert.equal(effect?.stage, stage);
    assert.equal(effect?.motion?.url, `/test/${stage}.png`);
  }
});
