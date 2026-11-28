'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const Codec = require('../games/wizard/public/resource-codec');
const Spellbook = require('../games/wizard/engine/spellbook');
const Visual = require('../games/wizard/public/visual');
const {decodeRgba} = require('../tools/wizard-art/frame-dictionary');
const {resourceIndex, readResource} = require('./helpers/wizard-art-catalog');
const {makeSpellScenario, makeShowcaseScenario, makeVisualReplay} = require('./helpers/wizard-full-scenarios');
const {streamedPlayerHarness} = require('./helpers/wizard-streamed-player');

function assertNear(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' / ' + expected);
}

function observePaint(harness) {
  const ctx = harness.canvas.getContext('2d');
  const stack = [], draws = [];
  let transforms = [];
  ctx.save = () => stack.push(transforms.slice());
  ctx.restore = () => { transforms = stack.pop(); };
  for (const operation of ['translate', 'rotate', 'scale']) {
    ctx[operation] = (...args) => transforms.push([operation, ...args]);
  }
  const drawImage = ctx.drawImage.bind(ctx);
  ctx.drawImage = (image, ...rect) => {
    drawImage(image, ...rect);
    draws.push({url: image.url, rect, transforms: transforms.slice()});
  };
  return draws;
}

async function capture(t, scenario) {
  const h = streamedPlayerHarness({staged: true});
  const draws = observePaint(h);
  let frame;
  const player = h.replay({onFrame: value => { frame = value; }}, makeVisualReplay(scenario.replay));
  t.after(() => { player.destroy(); h.transport.destroy(); h.pool.destroy(); });
  await h.until(() => frame);
  return async sceneMs => {
    const previous = frame;
    draws.length = 0;
    player.seekTime(sceneMs);
    await h.until(() => frame !== previous && frame.position.sceneMs === sceneMs);
    assert.deepEqual(h.errors, []);
    return {frame, drawn: (effect) => draws.filter(draw => draw.url === effect.motion.url)};
  };
}

function sourceToScreen(draw, motion, point) {
  assert.deepEqual(draw.rect.slice(0, 4), Array.from(motion.rect));
  assert.equal(motion.mirror, false);
  const [, x, y] = draw.transforms[0];
  const [, , trimWidth, trimHeight] = motion.trim;
  return [
    x + draw.rect[4] + (point[0] - motion.trim[0]) * draw.rect[6] / trimWidth,
    y + draw.rect[5] + (point[1] - motion.trim[1]) * draw.rect[7] / trimHeight,
  ];
}

test('实际手绘图裁切保有透明轮廓，咒语之间不靠换颜色区分', () => {
  const silhouettes = new Set();
  for (const spell of Object.keys(Spellbook.book(2)).filter(id => id !== 'guardian')) {
    const spec = resourceIndex.groups['handpainted-spell-' + spell];
    const manifest = Visual.validateMotionManifest(Codec.decode(JSON.parse(readResource(spec.url))));
    const shape = createHash('sha256');
    for (const stage of ['cast', 'impact']) {
      const motion = Visual.sampleMotionFrame(manifest, stage, 100);
      const {width, height, rgba} = decodeRgba(readResource(motion.url));
      const alpha = rgba.filter((_, offset) => offset % 4 === 3);
      assert.ok(alpha.some(value => value < 4), spell + '/' + stage + '透明轮廓');
      assert.ok(alpha.some(value => value > 180), spell + '/' + stage + '可见笔画');
      shape.update(width + 'x' + height + ':');
      shape.update(alpha);
    }
    silhouettes.add(shape.digest('hex'));
  }
  assert.equal(silhouettes.size, 17);
});

test('实际手绘护壁套住身体，止咒令落在施法者的校准中心', async t => {
  for (const spell of ['shield', 'dispel']) {
    const scenario = makeSpellScenario(spell);
    const seek = await capture(t, scenario);
    const at = (scenario.releaseTick + 1) * 100;
    const {frame, drawn} = await seek(at);
    const stage = spell === 'shield' ? 'status' : 'impact';
    const effect = frame.fx.find(item => item.spell === spell && item.stage === stage && item.bodyBounds);
    assert.ok(effect?.motion?.artStyle === 'handpainted');
    const [draw] = drawn(effect);
    assert.equal(drawn(effect).length, 1, spell + '贴身姿态只画一次');
    const bounds = effect.bodyBounds;
    if (spell === 'shield') {
      const [fitX, fitY, fitWidth, fitHeight] = effect.motion.fitRect;
      const [left, top] = sourceToScreen(draw, effect.motion, [fitX, fitY]);
      const [right, bottom] = sourceToScreen(draw, effect.motion, [fitX + fitWidth, fitY + fitHeight]);
      assertNear(left, bounds.left - 7);
      assertNear(top, bounds.top - 6);
      assertNear(right, bounds.right + 7);
      assertNear(bottom, bounds.bottom + 6);
    } else {
      const socket = effect.motion.sockets.bodyCenter.map((value, index) =>
        value * effect.motion.pixelsPerUnit + effect.motion.rootAnchor[index]);
      const [x, y] = sourceToScreen(draw, effect.motion, socket);
      assertNear(x, (bounds.left + bounds.right) / 2);
      assertNear(y, (bounds.top + bounds.bottom) / 2);
      assert.equal(effect.targetSeat, effect.actorSeat);
    }
  }
});

test('实际手绘无影刃沿真实束线，左右座位都使用整张裁片', async t => {
  for (const leftSeat of ['a', 'b']) {
    const scenario = makeShowcaseScenario('shadowblade', {leftSeat});
    const seek = await capture(t, scenario);
    const {frame, drawn} = await seek((scenario.releaseTick + 1) * 100);
    const beam = frame.fx.find(item => item.spell === 'shadowblade' && item.type === 'beam');
    const {motion, fromScreen, toScreen} = beam;
    assert.equal(motion.artStyle, 'handpainted');
    const [draw] = drawn(beam);
    assert.equal(drawn(beam).length, 1);
    assert.deepEqual(draw.rect.slice(0, 4), Array.from(motion.rect));
    const dx = toScreen[0] - fromScreen[0], dy = toScreen[1] - fromScreen[1];
    assert.ok(Math.hypot(dx, dy) > 100, '测试束线需要可见长度');
    assert.deepEqual(draw.transforms[0], ['translate', ...fromScreen]);
    assertNear(draw.transforms[1][1], Math.atan2(dy, dx));
    const point = socket => motion.rootAnchor[0] + socket[0] * motion.pixelsPerUnit;
    const mapX = source => draw.rect[4] + (source - motion.trim[0]) * draw.rect[6] / motion.trim[2];
    assertNear(mapX(point(motion.sockets.beamStart)), 0);
    assertNear(mapX(point(motion.sockets.beamEnd)), Math.hypot(dx, dy));
    assert.ok(draw.rect[7] >= 40, '保留飞刀的纵向排布');
  }
});

test('真实爆燃只画一个主爆心，达到肩部且锚在落点', async t => {
  const scenario = makeSpellScenario('blast');
  const seek = await capture(t, scenario);
  const {frame, drawn} = await seek((scenario.contactTick + 1) * 100 + 50);
  const effects = frame.fx.filter(item => item.spell === 'blast' && item.stage === 'impact');
  const explosion = effects.find(item => item.ground);
  assert.ok(effects.some(item => item.suppressMainEffect), '同一步命中反馈不能重复画完整爆炸');
  assert.ok(explosion?.motion?.artStyle === 'handpainted', '使用真实落地区域事件');
  const [draw] = drawn(explosion);
  assert.equal(drawn(explosion).length, 1, '同落地只画一个主爆心');
  const bounds = explosion.blastBodyBounds;
  const [fitX, fitY, fitWidth, fitHeight] = explosion.motion.fitRect;
  const [left, top] = sourceToScreen(draw, explosion.motion, [fitX, fitY]);
  const [right, bottom] = sourceToScreen(draw, explosion.motion, [fitX + fitWidth, fitY + fitHeight]);
  assert.ok(top <= bounds.top + (bounds.bottom - bounds.top) * .23, '火浪上缘达到肩部以上');
  assert.ok(right - left >= (bounds.right - bounds.left) * 1.6, '火团宽度明显超过躯干');
  assertNear((left + right) / 2, explosion.contactScreen[0]);
  assertNear(bottom, explosion.contactScreen[1] + 4);
});
