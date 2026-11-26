'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../games/wizard/engine/engine');
const Spellbook = require('../games/wizard/engine/spellbook');
const Director = require('../games/wizard/public/director');
const Presentation = require('../games/wizard/public/presentation');
const { playerHarness } = require('./helpers/wizard-animation-player');
const { captureReplay, makeShowcaseScenario } = require('./helpers/wizard-full-scenarios');

function capture(spell, stages, scenario = makeShowcaseScenario(spell)) {
  const records = captureReplay(scenario.replay);
  const track = Presentation.createTrack(records.initial, { spellbook: Engine.publicBook(Spellbook.book(scenario.replay.version)) });
  records.steps.forEach(step => track.append(step));
  const selection = { artStyle: 'handpainted', actors: {}, spells: { [spell]: { artStyle: 'handpainted', stages: new Map() } },
    images: new Map(), assetMode: { fireball: 'legacy' } };
  for (const [stage, sockets] of Object.entries(stages)) {
    const page = { id: stage, url: `/calibration/${stage}.png` };
    const manifest = { sourceSize: [256, 256], rootAnchor: [128, 128], pixelsPerUnit: 2, sampling: 'smooth', artStyle: 'handpainted',
      pages: [page], frames: { pose: { page: stage, rect: [0, 0, 192, 160], trim: [32, 40, 192, 160], sockets } },
      clips: { [stage]: { loop: false, frames: [{ id: 'pose', durationMs: 450 }] } } };
    selection.images.set(page.url, { url: page.url });
    selection.spells[spell].stages.set(stage, manifest);
  }
  const h = playerHarness();
  let transforms = [];
  const stack = [];
  const draws = [];
  h.ctx.save = () => stack.push(transforms.slice());
  h.ctx.restore = () => { transforms = stack.pop(); };
  h.ctx.translate = (x, y) => transforms.push(['translate', x, y]);
  h.ctx.rotate = angle => transforms.push(['rotate', angle]);
  h.ctx.scale = (x, y) => transforms.push(['scale', x, y]);
  h.ctx.transform = (...matrix) => transforms.push(['transform', ...matrix]);
  h.ctx.drawImage = (image, ...rects) => {
    if (image.url?.startsWith('/calibration/')) draws.push({ url: image.url, rects, transforms: transforms.slice() });
  };
  return { track, events: track.events(), selection, sample(position, director) {
    const frame = track.sample(position, selection, director);
    h.sandbox.WizardRender.drawScene(h.ctx, { view: frame.view, fx: frame.fx, assetSelection: selection, time: position.mediaMs, flash: frame.flash });
    const selectedDraws = draws.splice(0);
    return { frame, paint: stage => selectedDraws.filter(draw => draw.url === `/calibration/${stage}.png`) };
  } };
}

const at = ms => ({ sceneMs: ms, mediaMs: ms });
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);
}

test('裂风依据规则释放事件覆盖同一扇形，左右朝向均从杖尖伸到真实范围', () => {
  for (const leftSeat of ['a', 'b']) {
    const scenario = makeShowcaseScenario('cleave', { leftSeat });
    const { events, sample } = capture('cleave', {
      flight: { fanOrigin: [48, 120], fanTip: [224, 120] },
      impact: { contact: [120, 120] },
    }, scenario);
    const release = events.find(event => event.type === 'release' && event.spell === 'cleave');
    assert.ok(release);
    assert.equal(sample(at(release.sceneMs - 1)).paint('flight').length, 0);
    const { frame, paint } = sample(at(release.sceneMs));
    const fan = frame.fx.find(effect => effect.spell === 'cleave' && effect.type === 'cone');
    assert.equal(fan.eventId, release.eventId);
    const draws = paint('flight');
    assert.equal(draws.length, 1);
    const [, xx, xy, yx, yy, x, y] = draws[0].transforms.find(op => op[0] === 'transform') || [];
    const span = fan.motion.sockets.fanTip[0] - fan.motion.sockets.fanOrigin[0];
    const firstRim = fan.polygon[1], lastRim = fan.polygon.at(-1);
    near(x, fan.originScreen[0]); near(y, fan.originScreen[1]);
    near(x + xx * span, fan.centerScreen[0]); near(y + xy * span, fan.centerScreen[1]);
    near(yx * span, firstRim[0] - lastRim[0]); near(yy * span, firstRim[1] - lastRim[1]);
    assert.equal(frame.view.game.projectiles.some(item => item.spell === 'cleave'), false);
  }
});

test('石缚的贴身石层和碎落分别绑定真实生效与清除事件', () => {
  const body = { bodyCenter: [128, 120], fitOrigin: [32, 40], fitCorner: [224, 200] };
  const { events, sample } = capture('petrify', { status: body, expire: body });
  const hit = events.find(event => event.type === 'hit' && event.spell === 'petrify');
  const clear = events.find(event => event.type === 'statusChanged' && event.statusDelta?.petrify?.after === 0);
  assert.ok(hit && clear);
  assert.equal(sample(at(hit.sceneMs - 1)).paint('status').length, 0);
  assert.equal(sample(at(clear.sceneMs - 1)).paint('status').length, 1);
  for (const [event, stage] of [[hit, 'status'], [clear, 'expire']]) {
    const { frame, paint } = sample(at(event.sceneMs));
    const bounds = frame.actors[event.targetSeat].bodyBounds;
    const [{ rects, transforms }] = paint(stage);
    assert.equal(transforms.length, 1);
    near(transforms[0][1] + rects[6] / 2, (bounds.left + bounds.right) / 2);
    near(transforms[0][2] + rects[7] / 2, (bounds.top + bounds.bottom) / 2);
    assert.ok(rects[7] >= bounds.bottom - bounds.top);
    if (stage === 'expire') assert.equal(paint('status').length, 0);
  }
});

test('止咒令用真实释放绘一张贴身光幕，噤声随真实状态清除事件消失', () => {
  const body = { bodyCenter: [128, 120], fitOrigin: [32, 40], fitCorner: [224, 200] };
  const { events, sample } = capture('dispel', { cast: { castContact: [100, 120] }, impact: body });
  const release = events.find(event => event.type === 'release' && event.spell === 'dispel');
  const clear = events.find(event => event.type === 'statusChanged' && event.spell === 'dispel');
  assert.equal(clear.castId, release.castId);
  assert.ok(clear.statusDelta.silence.before > 0 && clear.statusDelta.silence.after === 0);
  const before = sample(at(release.sceneMs - 1));
  assert.equal(before.paint('impact').length, 0);
  assert.ok(before.frame.actors[release.actorSeat].status.silence > 0);
  const { frame, paint } = sample(at(release.sceneMs));
  assert.equal(frame.actors[release.actorSeat].status.silence, 0);
  const effects = frame.fx.filter(effect => effect.spell === 'dispel');
  assert.equal(effects.length, 1);
  assert.equal(effects[0].eventId, release.eventId);
  assert.equal(effects[0].targetSeat, release.actorSeat);
  assert.equal(effects[0].type, 'self');
  const [{ rects, transforms }] = paint('impact');
  const bounds = frame.actors[release.actorSeat].bodyBounds;
  near(transforms[0][1] + rects[6] / 2, (bounds.left + bounds.right) / 2);
  near(transforms[0][2] + rects[7] / 2, (bounds.top + bounds.bottom) / 2);
  assert.equal(frame.view.game.projectiles.some(item => item.spell === 'dispel'), false);
});

test('没有阶段索引时仍用完整组清单里的止咒令贴身光幕', () => {
  const body = { bodyCenter: [128, 120], fitOrigin: [32, 40], fitCorner: [224, 200] };
  const { events, sample, selection } = capture('dispel', { impact: body });
  selection.spells.dispel = { manifest: selection.spells.dispel.stages.get('impact') };
  const release = events.find(event => event.type === 'release' && event.spell === 'dispel');
  const { frame, paint } = sample(at(release.sceneMs));
  assert.equal(paint('impact').length, 1);
  assert.deepEqual(frame.fx.filter(effect => effect.spell === 'dispel').map(effect => effect.stage), ['impact']);
});

test('一片魔焰按实际蔓延事件换中心，持续、跳伤与熄灭画在各自落点', () => {
  const { events, sample } = capture('hellfire', {
    status: { groundCenter: [128, 164], fitOrigin: [32, 40], fitCorner: [224, 200] },
    impact: { burnContact: [128, 176] },
    expire: { groundCenter: [128, 164], fitOrigin: [32, 40], fitCorner: [224, 200] },
  });
  const move = events.find(event => event.type === 'entityMove' && event.spell === 'hellfire');
  const spawn = events.find(event => event.type === 'entitySpawn' && event.spell === 'hellfire');
  const burn = events.find(event => event.type === 'burn' && event.spell === 'hellfire');
  const end = events.find(event => event.type === 'entityEnd' && event.spell === 'hellfire');
  assert.ok(move && spawn && burn && end);
  const forming = sample(at(spawn.sceneMs));
  const cast = forming.frame.fx.find(effect => effect.eventId === spawn.eventId && effect.stage === 'cast');
  assert.deepEqual(cast.at, spawn.center.map(value => value / 1000));
  assert.equal(cast.ground, true);
  assert.equal(forming.paint('status').length, 1);
  for (const [time, center] of [[move.sceneMs - 1, move.beforePos], [move.sceneMs, move.afterPos]]) {
    const { frame, paint } = sample(at(time));
    assert.equal(frame.view.game.zones.length, 1);
    const zone = frame.view.game.zones[0];
    assert.deepEqual(zone.center, center.map(value => value / 1000));
    assert.equal(paint('status').length, 1);
    const { rects, transforms } = paint('status')[0];
    const [_, left, top] = transforms[0];
    const [width, height] = rects.slice(6);
    near(left + width / 2, zone.screen[0]);
    near(top + height * 124 / 160, zone.screen[1]);
    near(width, 2 * 1.5 * 544 / 18);
    assert.equal(frame.fx.some(effect => effect.spell === 'hellfire' && ['blocked', 'flight'].includes(effect.stage)), false);
  }
  const burning = sample(at(burn.sceneMs));
  assert.equal(burning.paint('impact').length, 1);
  const burnOffsets = burning.paint('impact')[0].transforms.filter(op => op[0] === 'translate');
  near(burnOffsets[1][1], 0);
  near(burnOffsets[1][2], -24);
  const vanished = sample(at(end.sceneMs));
  assert.equal(vanished.frame.view.game.zones.length, 0);
  assert.equal(vanished.paint('status').length, 0);
  assert.equal(vanished.paint('expire').length, 1);

  const fallback = capture('hellfire', { status: {} }).sample(at(move.sceneMs));
  assert.equal(fallback.frame.view.game.zones.length, 1);
  assert.equal(fallback.paint('status').length, 1);
});

test('真实昏雷打断魔焰吟唱时不会画出魔焰火区', () => {
  const loadout = ['stun', 'frost', 'shield', 'dispel', 'hellfire', 'blast'];
  const bot = (tick, spell) => ({
    onTurn(_me, opponent, game) {
      return { move: game.tick < 6 ? [1, 0] : null, cast: game.tick === tick ? { spell, aim: opponent.pos } : null };
    },
  });
  const replay = Engine.playMatch({ a: bot(30, 'hellfire'), b: bot(33, 'stun') }, 5, {
    version: 2, leftSeat: 'a', maxTicks: 50, spells: { a: loadout, b: loadout }, log: true, timing: false,
  });
  const { events, sample } = capture('hellfire', { end: { groundCenter: [128, 164] } }, { replay });
  const interruption = events.find(event => event.type === 'interrupt' && event.spell === 'hellfire');
  assert.ok(interruption);
  assert.equal(events.some(event => event.type === 'entitySpawn' && event.spell === 'hellfire'), false);
  const { frame, paint } = sample(at(interruption.sceneMs));
  assert.equal(frame.view.game.zones.length, 0);
  assert.equal(frame.fx.some(effect => effect.eventId === interruption.eventId && effect.text === '打断'), true);
  assert.equal(paint('end').length, 0);
});

test('霜冻以冰锥尖端对准轨迹并以角色身体包络保持和解除冰霜', () => {
  const body = { bodyCenter: [128, 120], fitOrigin: [32, 40], fitCorner: [224, 200] };
  const { events, sample } = capture('frost', { flight: { flightTip: [206, 112] }, status: body, expire: body });
  const spawn = events.find(event => event.type === 'entitySpawn' && event.spell === 'frost');
  const hit = events.find(event => event.type === 'hit' && event.spell === 'frost');
  const clear = events.find(event => event.type === 'statusChanged' && event.statusDelta?.slowT?.after === 0);
  const air = sample(at((spawn.sceneMs + hit.sceneMs) / 2));
  assert.deepEqual(air.paint('flight')[0].transforms.at(-1), ['translate', -39, 8]);
  for (const [event, stage] of [[hit, 'status'], [clear, 'expire']]) {
    const { frame, paint } = sample(at(event.sceneMs));
    const bounds = frame.actors[event.targetSeat].bodyBounds;
    const { rects, transforms } = paint(stage)[0];
    near(transforms[0][1] + rects[6] / 2, (bounds.left + bounds.right) / 2);
    near(transforms[0][2] + rects[7] / 2, (bounds.top + bounds.bottom) / 2);
    assert.ok(rects[6] >= bounds.right - bounds.left);
    assert.ok(rects[7] >= bounds.bottom - bounds.top);
    if (stage === 'expire') assert.equal(paint('status').length, 0);
  }
});

test('双向昏雷反射用原画束线挂点，护壁接触前无反弹、返程结束前无命中', () => {
  for (const leftSeat of ['a', 'b']) {
    const scenario = makeShowcaseScenario('shield', { leftSeat });
    const flash = { contact: [174, 128], fitOrigin: [32, 40], fitCorner: [224, 200] };
    const { track, events, sample } = capture('stun', {
      flight: { beamStart: [42, 100], beamEnd: [204, 100] },
      blocked: flash, impact: flash,
    }, scenario);
    const p = Director.createPlayback({ events, endTick: track.endTick(), speed: 1 });
    const release = events.find(event => event.type === 'release' && event.spell === 'stun');
    const blocked = events.find(event => event.type === 'blocked' && event.spell === 'stun');
    const bounce = events.find(event => event.type === 'reflect' && event.spell === 'stun');
    const hit = events.find(event => event.type === 'hit' && event.spell === 'stun');
    const from = event => p.eventMediaMs(event.eventId);
    const incoming = sample(p.seekMedia(from(release) + 60), p);
    assert.equal(incoming.paint('blocked').length, 0);
    assert.equal(incoming.paint('impact').length, 0);
    const contact = sample(p.seekMedia(from(blocked)), p);
    const contactEffect = contact.frame.fx.find(effect => effect.eventId === blocked.eventId && effect.stage === 'blocked');
    const shieldBody = contact.frame.actors[blocked.targetSeat].bodyBounds;
    const shieldCenterX = (shieldBody.left + shieldBody.right) / 2;
    const direction = Math.sign(blocked.aim[0] - blocked.from[0]);
    assert.ok((shieldCenterX - contactEffect.contactScreen[0]) * direction > (shieldBody.right - shieldBody.left) / 4);
    const blockDraws = contact.paint('blocked');
    assert.equal(blockDraws.length, 1);
    const blockTransform = blockDraws[0].transforms;
    assert.deepEqual(blockTransform[0].slice(1), contactEffect.contactScreen);
    assert.equal(blockTransform.at(-1)[1], -23);
    assert.equal(blockTransform.some(op => op[0] === 'scale' && op[1] === -1), blocked.from[0] > blocked.aim[0]);
    assert.equal(contact.paint('flight').length, 0);
    const outgoing = sample(p.seekMedia(from(bounce) + 45), p);
    const beam = outgoing.frame.fx.find(effect => effect.eventId === bounce.eventId);
    assert.deepEqual(beam.flightFromScreen, contactEffect.contactScreen);
    const draw = outgoing.paint('flight')[0];
    const length = Math.hypot(beam.toScreen[0] - beam.fromScreen[0], beam.toScreen[1] - beam.fromScreen[1]);
    near(draw.rects[4] + draw.rects[6] * 10 / 192, 0);
    near(draw.rects[4] + draw.rects[6] * 172 / 192, length);
    near(draw.rects[5] + draw.rects[7] * 60 / 160, 0);
    assert.equal(outgoing.paint('impact').length, 0);
    assert.equal(sample(p.seekMedia(from(hit)), p).paint('impact').length, 1);
  }
});
