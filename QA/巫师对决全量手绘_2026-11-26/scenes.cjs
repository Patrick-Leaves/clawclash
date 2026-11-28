'use strict';

const assert = require('node:assert/strict');
const Engine = require('../../games/wizard/engine/engine');
const Spellbook = require('../../games/wizard/engine/spellbook');
const { names: NAMES } = require('../../games/wizard/public/appearance-presets');
const Visual = require('../../games/wizard/public/visual');
const {
  captureReplay, makeVisualReplay, makeShowcaseScenario, makeShowcaseInteractionScenarios,
} = require('../../test/helpers/wizard-full-scenarios');
const firstBatch = require('../巫师对决三咒手绘小样_2026-11-24/scenes.cjs');
const secondBatch = require('../巫师对决第二组三咒手绘_2026-11-25/scenes.cjs');

const spells = ['disarm', 'tickle', 'impede', 'silence', 'dance', 'shatter', 'shadowblade', 'hang'];
const statuses = { disarm: 'disarm', tickle: 'stun', impede: 'slowT', silence: 'silence',
  dance: 'dance', shadowblade: 'bleed', hang: 'hang' };
const guardians = { deer: '鹿', wolf: '狼', fox: '狐', owl: '猫头鹰', hare: '野兔', otter: '水獭' };
const book = Spellbook.book(2);
const approach = tick => tick < 6 ? [1, 0] : null;
const padded = preset => String(preset).padStart(2, '0');
const spellCounterparts = {
  disarm: [2, 3], tickle: [4, 5], impede: [6, 7], silence: [8, 9],
  dance: [10, 11], shatter: [12, 2], shadowblade: [3, 9], hang: [5, 11],
};

function deck(required) {
  return [1, 2, 3].flatMap(level => {
    const picked = [...new Set(required)].filter(id => book[id].level === level);
    assert.ok(picked.length <= 2, '每级最多两咒');
    return [...new Set([...picked, ...Object.keys(book).filter(id => book[id].level === level)])].slice(0, 2);
  });
}

const liveProfiles = [
  { id: 'live-red', name: '缴杖、阻滞与碎裂试玩', wizard: '赤焰术士', preset: 2, guardian: 'wolf',
    spells: deck(['disarm', 'tickle', 'impede', 'silence', 'shatter', 'guardian']) },
  { id: 'live-tide', name: '乱舞、无影刃与倒悬试玩', wizard: '潮汐巫女', preset: 9, guardian: 'otter',
    spells: deck(['fireball', 'frost', 'dance', 'dispel', 'shadowblade', 'hang']) },
  ...[3, 4, 5, 6, 7, 8, 10, 11, 12].map((preset, index) => ({
    id: 'live-preset-' + padded(preset), preset, wizard: NAMES[preset - 1],
    name: NAMES[preset - 1] + ' · ' + guardians[Object.keys(guardians)[index % 6]],
    guardian: Object.keys(guardians)[index % 6], spells: deck(['fireball', 'frost', 'shield', 'dispel', 'blast', 'guardian']),
  })),
];

function play(a, b, { moveA = approach, moveB = approach, focusA = 0, focusB = 0, maxTicks = 95 } = {}) {
  function fighter(schedule, move, focus) {
    const spellList = deck(Object.values(schedule).map(value => typeof value === 'string' ? value : value.spell));
    return { spellList, script: { onTurn(me, opponent, game) {
      if (game.clash) return { focus };
      const request = schedule[game.tick];
      const vector = move(game.tick);
      if (!request) return { move: vector };
      const { spell, offset, aim } = typeof request === 'string' ? { spell: request } : request;
      const cast = { spell };
      if (!['self', 'summon'].includes(book[spell].type)) {
        cast.aim = offset ? me.pos.map((value, axis) => value + offset[axis]) : aim || opponent.pos;
      }
      return { move: vector, cast };
    } } };
  }
  const left = fighter(a, moveA, focusA), right = fighter(b, moveB, focusB);
  return Engine.playMatch({ a: left.script, b: right.script }, 5, { version: 2, leftSeat: 'a', maxTicks,
    spells: { a: left.spellList, b: right.spellList }, log: true, timing: false });
}

function required(events, predicate, name) {
  const event = events.find(predicate);
  assert.ok(event, '规则事件缺失。' + name);
  return event;
}

function scene(id, group, material, name, watch, source, pointsFor, appearance) {
  const [presetA, presetB] = group === 'spell' ? spellCounterparts[material] : [1, 1];
  const replay = makeVisualReplay(source, { presetA, presetB, ...appearance });
  assert.ok(replay.ticks < 200, id + ' 必须是短段');
  assert.equal(Engine.replayFrom(replay).endHash, replay.endHash, id);
  const { events } = captureReplay(replay);
  const points = pointsFor(events);
  const anchorIds = new Set(points.flatMap(point => point.event ? [point.event.eventId] : []));
  const matchId = id.replaceAll('-', '');
  assert.match(matchId, /^[a-z0-9]+$/);
  return { id, matchId, group, material, name, watch, replay, points,
    events: events.filter(event => anchorIds.has(event.eventId) ||
      ['chant', 'release', 'hit', 'blocked', 'reflect', 'interrupt', 'invalidCast', 'bleed', 'clash', 'clashEnd',
        'entitySpawn', 'entityEnd', 'charge', 'outcome'].includes(event.type)) };
}

function spellPoint(name, spell, stage, event, at = 40, details = {}) {
  return { name, type: 'spell', material: spell, stage, event, at, ...details };
}

function statusEnd(event, key) {
  const delta = event.statusDelta?.[key];
  return event.type === 'statusChanged' && delta?.before && !delta.after;
}

function spellScenes() {
  const output = [];
  for (const id of spells) {
    const name = book[id].name;
    const story = makeShowcaseScenario(id, { maxTicks: 95 });
    output.push(scene(id, 'spell', id, name + '命中', '看左侧杖尖的蓄力与释放，再看命中、持续和自然结束。',
      story.replay, events => {
        const event = type => required(events, row => row.type === type && row.spell === id, id + '/' + type);
        const points = [spellPoint('chant', id, 'cast', event('chant')), spellPoint('release', id, 'flight', event('release')),
          spellPoint('hit', id, 'impact', event('hit'))];
        const key = statuses[id];
        if (key) {
          points.push(spellPoint('status', id, 'status', event('hit'), 160, { stateKey: key }));
          const end = required(events, row => row.targetSeat === 'b' && statusEnd(row, key), id + '/' + key + '/end');
          points.push(spellPoint('natural-end', id, 'expire', end, 45, { stateKey: key }));
        }
        if (id === 'shadowblade') {
          const ticks = events.filter(row => row.type === 'bleed' && row.spell === id);
          assert.equal(ticks.length, 4, '无影刃自然结算四次伤害');
          points.push(spellPoint('bleed', id, 'status', ticks[0], 40, { requiresEventId: true }));
        }
        return points;
      }));

    const contact = story.events.find(event => event.type === 'hit' && event.spell === id);
    const shieldTick = Math.floor(contact.stepTick / 3) * 3;
    output.push(scene(id + '-shield', 'spell', id, name + (id === 'disarm' ? '反射' : '护壁拦截'),
      id === 'disarm' ? '护壁接触后，金红束线从接触点返回原施术者。' : '看真实接触位置与挡下效果，对照正常命中场景。',
      play({ 30: id }, { [shieldTick]: 'shield' }), events => {
        const block = required(events, row => row.type === 'blocked' && row.spell === id && row.reason === 'shield', id + '/block');
        const points = [spellPoint('blocked', id, 'blocked', block)];
        if (id === 'disarm') {
          const release = required(events, row => row.type === 'release' && row.castId === block.castId, id + '/incoming');
          const reflection = required(events, row => row.type === 'reflect' && row.castId === block.castId, id + '/reflect');
          const returned = required(events, row => row.type === 'hit' && row.castId === block.castId && row.targetSeat === 'a', id + '/returned');
          assert.ok(release.eventId < block.eventId && block.eventId < reflection.eventId && reflection.eventId < returned.eventId);
          assert.deepEqual(reflection.from, block.contact);
          points.unshift(spellPoint('incoming', id, 'flight', release, 40, { seat: 'a' }));
          points.push(spellPoint('reflection', id, 'flight', reflection, 20, { seat: 'b' }));
          points.push(spellPoint('reflected-hit', id, 'impact', returned, 30, { seat: 'b' }));
        } else {
          assert.ok(!events.some(row => row.type === 'reflect' && row.castId === block.castId), id + ' 护壁只挡下');
        }
        return points;
      }));
  }

  for (const id of ['disarm', 'silence', 'shadowblade']) {
    const name = book[id].name;
    const key = statuses[id];
    const clearAt = 36 + book[id].chant;
    const response = { [clearAt]: 'dispel' };
    if (id !== 'shadowblade') response[clearAt - 3] = 'fireball';
    output.push(scene(id + '-cleanse', 'spell', id, '止咒令解除' + name, id === 'shadowblade'
      ? '无影刃先跳一次伤害。右侧展开止咒令后，伤痕收回且后续跳伤停止。'
      : '先看控制如何附在受术者身上，再看金幕出现和控制消退。',
    play({ 30: id }, response), events => {
      const hit = required(events, row => row.type === 'hit' && row.spell === id, id + '/hit');
      const clear = required(events, row => row.spell === 'dispel' && row.targetSeat === 'b' &&
        statusEnd(row, key), id + '/dispel');
      const release = required(events, row => row.type === 'release' && row.castId === clear.castId, id + '/dispel-release');
      assert.equal(release.stepTick, clear.stepTick);
      assert.ok(hit.stepTick < clear.stepTick);
      if (id === 'shadowblade') {
        const ticks = events.filter(row => row.type === 'bleed' && row.spell === id);
        assert.ok(ticks.length === 1 && ticks[0].stepTick < clear.stepTick, '止咒令必须终止后续跳伤');
      } else {
        required(events, row => row.type === 'invalidCast' && row.actorSeat === 'b' &&
          row.spell === 'fireball' && row.reason === 'silenced', id + '/ordinary-cast-denied');
      }
      return [spellPoint('affliction', id, 'status', hit, 160, { stateKey: key }),
        spellPoint('dispel', 'dispel', 'impact', release, 75),
        spellPoint('cleanse', id, 'expire', clear, 80, { stateKey: key })];
    }));
  }

  for (const id of ['tickle', 'impede', 'dance', 'shatter']) {
    output.push(scene(id + '-miss', 'spell', id, book[id].name + '飞空', '向空地施放，看飞弹自然消失，没有命中效果。',
      play({ 30: { spell: id, aim: [4.8, 5.9] } }, {}), events => {
        const end = required(events, row => row.type === 'entityEnd' && row.spell === id &&
          ['range', 'outOfBounds'].includes(row.endReason), id + '/miss');
        assert.ok(!events.some(row => row.type === 'hit' && row.castId === end.castId));
        return [spellPoint('miss-end', id, 'end', end)];
      }));
  }
  const clears = { tickle: [3, 39], impede: [9, 42], dance: [6, 42], shatter: [12, 48] };
  for (const [id, [walkTicks, dispelTick]] of Object.entries(clears)) {
    const name = book[id].name;
    output.push(scene(id + '-clear', 'spell', id, '止咒令清除' + name,
      '左侧飞弹接近右方时被金幕清除。观察接触前的飞行、清除后的残影和右侧无伤。',
      play({ 30: id }, { [dispelTick]: 'dispel' }, {
        moveB: tick => tick < walkTicks ? [1, 0] : null, maxTicks: 70,
      }), events => {
        const end = required(events, row => row.type === 'entityEnd' && row.spell === id &&
          row.entityKind === 'projectile' && row.endReason === 'cleared', id + '/clear');
        const spawn = required(events, row => row.type === 'entitySpawn' && row.entityId === end.entityId, id + '/incoming');
        const dispel = required(events, row => row.type === 'release' && row.spell === 'dispel' &&
          row.actorSeat === end.targetSeat && row.stepTick === end.stepTick, id + '/dispel');
        assert.equal(end.targetSeat, 'b');
        assert.ok(spawn.stepTick < end.stepTick);
        assert.ok(!events.some(row => ['hit', 'blocked'].includes(row.type) && row.entityId === end.entityId));
        return [spellPoint('incoming', id, 'flight', spawn), spellPoint('dispel', 'dispel', 'impact', dispel, 70),
          spellPoint('clear-end', id, 'end', end, 55, { requiresEventId: true, absentProjectile: end.entityId })];
      }));
  }
  for (const id of ['disarm', 'tickle', 'impede', 'silence', 'dance', 'shatter', 'shadowblade', 'hang']) {
    output.push(scene(id + '-interrupt', 'spell', id, book[id].name + '被打断',
      '左侧蓄力时承受来袭，吟唱中断。留意杖尖光效如何止住。',
      play({ 30: id }, { 18: 'fireball' }), events => {
        const end = required(events, row => row.type === 'interrupt' && row.spell === id, id + '/interrupt');
        assert.ok(!events.some(row => row.type === 'release' && row.castId === end.castId));
        return [spellPoint('interrupt', id, 'end', end)];
      }));
  }
  output.push(scene('impede-wall', 'spell', 'impede', '阻滞撞墙',
    '右侧已在墙边。命中时贴住墙面并受额外伤害，结尾看减速解除。',
    makeShowcaseInteractionScenarios().wallKnockback.replay, events => {
      const hit = required(events, row => row.type === 'hit' && row.spell === 'impede', '阻滞撞墙');
      assert.equal(hit.damage, book.impede.dmg + book.impede.wallBonus);
      assert.deepEqual(hit.afterPos, hit.beforePos);
      return [spellPoint('wall-impact', 'impede', 'impact', hit)];
    }));
  output.push(scene('shatter-wolf', 'spell', 'shatter', '狼挡下碎裂',
    '右侧狼拦下碎裂咒。看第一击震动，主人未受伤，随后还能护卫一次。',
    play({ 30: 'shatter' }, { 30: 'guardian' }, { maxTicks: 83 }), events => {
      const block = required(events, row => row.type === 'blocked' && row.spell === 'shatter' &&
        row.targetSeat === 'b' && row.reason === 'guardian', '狼/拦截碎裂');
      const end = required(events, row => row.type === 'entityEnd' && row.entityId === block.entityId &&
        row.endReason === 'blocked', '碎裂/被拦截后结束');
      const charges = required(events, row => row.type === 'statusChanged' && row.targetSeat === 'b' &&
        row.stepTick === block.stepTick && row.statusDelta?.guardian, '狼/扣减护卫次数');
      assert.equal(charges.statusDelta.guardian.before.charges, 2);
      assert.equal(charges.statusDelta.guardian.after.charges, 1);
      assert.ok(!events.some(row => row.type === 'hit' && row.entityId === end.entityId));
      const wolf = (name, stage, at) => ({ name, type: 'guardian', material: 'wolf', stage,
        event: block, at, seat: 'b', requiresEventId: true, charges: 1 });
      return [spellPoint('guardian-blocked', 'shatter', 'blocked', block, 40, { requiresEventId: true }),
        wolf('wolf-intercept', 'intercept', 40), wolf('wolf-hit', 'hit', 170)];
    }, { guardianB: 'wolf' }));
  output.push(scene('disarm-clash', 'spell', 'disarm', '缴杖角力获胜',
    '双方束线相遇后进入角力。看左侧施法动作和角力结束时对手被缴械。',
    play({ 30: 'disarm' }, { 30: 'stun' }, { focusA: 3 }), events => {
      const chant = required(events, row => row.type === 'chant' && row.spell === 'disarm', '缴杖角力/蓄力');
      const end = required(events, row => row.type === 'clashEnd' && row.spell === 'disarm' && row.reason === 'win',
        '缴杖角力/胜利');
      const hit = required(events, row => row.type === 'hit' && row.castId === end.castId, '缴杖角力/命中');
      return [spellPoint('chant', 'disarm', 'cast', chant), spellPoint('clash-win', 'disarm', 'impact', hit),
        spellPoint('disarmed', 'disarm', 'status', hit, 165, { stateKey: 'disarm' })];
    }));
  return output;
}

function actorPoint(name, preset, stage, { event, at = 50, seat = 'a', aimBand, facing, direction, pose, leg } = {}) {
  return { name, type: 'actor', material: preset, stage, event, at, seat, aimBand, facing, direction, pose, leg };
}

function actorScenes() {
  const angles = [
    ['up', [0.25, 2]], ['up-mid', [2, 2]], ['flat', [4, -0.8]], ['down-mid', [2, -2]], ['down', [0.25, -2]],
  ];
  const skillshot = Object.fromEntries(angles.map(([, offset], index) =>
    [12 + index * 24, { spell: 'fireball', offset }]));
  skillshot[123] = 'shatter';
  const gait = tick => {
    if (tick < 6) return [1, 0];
    if (tick >= 36 && tick < 48) return [0, 1];
    if (tick >= 60 && tick < 69) return [0, -1];
    if (tick >= 84 && tick < 96) return [-1, 0];
    if (tick >= 120 && tick < 138) return [1, 0];
    return null;
  };
  const movement = play(skillshot, {}, { moveA: gait, maxTicks: 147 });
  const reactions = play({ 12: 'shatter', 30: 'fireball', 60: 'dance', 108: 'fireball',
    126: 'shatter', 150: 'fireball', 174: 'fireball' }, {}, { maxTicks: 190 });
  const controls = play({ 12: 'disarm', 42: 'petrify', 72: 'hang' }, {}, { maxTicks: 118 });
  const otherReactions = play({ 12: 'fireball', 36: 'fireball', 66: 'stun' },
    { 15: 'shatter', 42: 'shield' }, { maxTicks: 82 });
  // 巫师的动作方向与瞄准档从规则位置推导。目标偏移仍通过正常输入边界校验。
  const expectedAimBand = event => {
    const [dx, dy] = Visual.projectVector(event.aim.map((value, axis) => (value - event.from[axis]) / 1000));
    const angle = Math.atan2(dy, Math.abs(dx) || 0.001) * 180 / Math.PI;
    return angle < -45 ? 'up' : angle < -15 ? 'up-mid' : angle > 45 ? 'down' : angle > 15 ? 'down-mid' : 'flat';
  };
  return NAMES.slice(1).flatMap((name, index) => {
    const preset = index + 2, id = 'preset-' + padded(preset);
    return [
      scene(id, 'actor', preset, name + '步态与施法', '看左侧巫师的轮廓、脚步、五档杖尖、移动施法和收势。', movement, events => {
        const points = [actorPoint('idle', preset, 'idle', { at: 0, facing: 'right' }),
          actorPoint('start', preset, 'start', { at: 30, facing: 'right' }),
          actorPoint('walk-forward', preset, 'move', { at: 500, direction: 'forward' }),
          actorPoint('stop', preset, 'stop', { at: 675, facing: 'right' }),
          actorPoint('walk-far', preset, 'move', { at: 4340, direction: 'far' }),
          actorPoint('walk-near', preset, 'move', { at: 6810, direction: 'near' }),
          actorPoint('walk-back', preset, 'move', { at: 9400, direction: 'back' })];
        const chants = events.filter(event => event.type === 'chant' && event.actorSeat === 'a' && event.spell === 'fireball');
        assert.deepEqual(chants.map(expectedAimBand), angles.map(([band]) => band));
        for (const [i, event] of chants.entries()) {
          const aimBand = angles[i][0];
          const moving = [1, 2, 3].includes(i);
          points.push(actorPoint('aim-' + aimBand, preset, moving ? 'cast.move' : 'cast.prepare',
            { event, at: 190, aimBand, pose: 'prepare.' + aimBand }));
          const release = required(events, row => row.type === 'release' && row.castId === event.castId, '外观五档施法/' + aimBand);
          points.push(actorPoint('release-' + aimBand, preset, moving ? 'cast.move' : 'cast.release',
            { event: release, at: 140, aimBand, pose: 'release.' + aimBand }));
        }
        const release = required(events, row => row.type === 'release' && row.castId === chants[0].castId, '外观施法');
        points.push(actorPoint('recover', preset, 'cast.recover', { event: release, at: 220 }));
        points.push(actorPoint('hold', preset, ['cast.hold', 'cast.move'], { event: chants[0], at: 235, aimBand: 'up' }));
        const movingCast = required(events, row => row.type === 'chant' && row.spell === 'shatter', '移动施法六步态');
        const strideOffsets = [530, 615, 700, 780, 375, 450];
        for (const [index, at] of strideOffsets.entries()) {
          points.push(actorPoint('cast-walk-' + index, preset, 'cast.move', {
            event: movingCast, at, aimBand: 'flat', pose: 'hold.flat', leg: 'walk.' + index,
          }));
        }
        return points;
      }, { presetA: preset }),
      scene(id + '-reactions', 'actor', preset, name + '轻重受击与倒地', '看右侧巫师的轻重受击、乱舞和倒地。', reactions, events => {
        const hit = spell => required(events, row => row.type === 'hit' && row.spell === spell && row.targetSeat === 'b', '外观受击/' + spell);
        const outcome = required(events, row => row.type === 'outcome' && row.over.reason === 'ko' && row.over.winner === 'a', '外观倒地');
        return [actorPoint('heavy', preset, 'hurt.heavy', { seat: 'b', event: hit('shatter'), at: 55 }),
          actorPoint('light', preset, 'hurt.light', { seat: 'b', event: hit('fireball'), at: 55 }),
          actorPoint('dance', preset, 'dance', { seat: 'b', event: hit('dance'), at: 160 }),
          actorPoint('kneel', preset, 'defeated', { seat: 'b', event: outcome, at: 130, pose: 'defeat.kneel' }),
          actorPoint('fall', preset, 'defeated', { seat: 'b', event: outcome, at: 220, pose: 'defeat.fall' }),
          actorPoint('down', preset, 'defeated', { seat: 'b', event: outcome, at: 900, pose: 'defeat.down' })];
      }, { presetB: preset }),
      scene(id + '-controls', 'actor', preset, name + '缴械、石化与倒悬', '看右侧巫师失去法杖、身体石化、倒转升起与回落。', controls, events =>
        ['disarm', 'petrify', 'hang'].map(id => actorPoint(id, preset, id, { seat: 'b', at: 220,
          event: required(events, row => row.type === 'hit' && row.spell === id, '外观控制/' + id) })), { presetB: preset }),
      scene(id + '-guard', 'actor', preset, name + '打断与护壁', '看右侧巫师的吟唱打断、护壁受力，以及被昏雷控制。', otherReactions, events => {
        const interrupted = required(events, e => e.type === 'interrupt' && e.actorSeat === 'b', '外观打断');
        const blocked = required(events, e => e.type === 'blocked' && e.targetSeat === 'b' && e.reason === 'shield', '外观护壁');
        const stunned = required(events, e => e.type === 'hit' && e.targetSeat === 'b' && e.statusDelta?.stun, '外观昏雷');
        return [actorPoint('interrupt', preset, 'interrupt', { seat: 'b', event: interrupted, at: 75 }),
          actorPoint('guard', preset, 'guard', { seat: 'b', event: blocked, at: 80 }),
          actorPoint('stun', preset, 'stun', { seat: 'b', event: stunned, at: 140 })];
      }, { presetB: preset }),
    ];
  });
}

function guardianScenes() {
  const { guardianCharge, guardianExhaustion } = makeShowcaseInteractionScenarios({ maxTicks: 98 });
  const point = (name, id, stage, event, at) => ({ name, type: 'guardian', material: id, stage, event, at, seat: 'a' });
  return Object.entries(guardians).flatMap(([id, name]) => [
    scene(id, 'guardian', id, name + '成形、护卫与冲撞', '左侧守护兽现身后先独立护卫，仍有护卫次数时到期向对手冲撞，再消散。',
      guardianCharge.replay, events => {
        const find = type => required(events, row => row.type === type && row.spell === 'guardian', id + '/' + type);
        return [point('form', id, 'form', find('release'), 45),
          point('guard', id, 'guard', find('release'), 950),
          point('charge', id, 'charge', find('charge'), 290),
          point('end', id, 'end', find('entityEnd'), 70)];
      }, { guardianA: id, presetA: 2 }),
    scene(id + '-exhausted', 'guardian', id, name + '拦截、受击与耗尽', '两次来袭分别用掉两次护卫。看第一击后还能护卫，第二击后力竭离场。',
      guardianExhaustion.replay, events => {
        const hits = events.filter(e => e.type === 'blocked' && e.targetSeat === 'a' && e.reason === 'guardian');
        assert.equal(hits.length, 2, id + '/blocked');
        for (const [index, hit] of hits.entries()) {
          const change = required(events, row => row.type === 'statusChanged' && row.targetSeat === 'a' &&
            row.stepTick === hit.stepTick && row.statusDelta?.guardian, id + '/charges');
          assert.equal(change.statusDelta.guardian.after?.charges || 0, 1 - index);
        }
        assert.ok(!events.some(e => e.type === 'charge' && e.actorSeat === 'a'));
        return [point('intercept', id, 'intercept', hits[0], 35),
          point('hit', id, 'hit', hits[0], 160),
          point('exhaust', id, 'exhaust', hits[1], 360),
          point('exhaust-end', id, 'end', hits[1], 625)];
      }, { guardianA: id, presetA: 2 }),
  ]);
}

function acceptedScenes() {
  const prior = [...firstBatch.makeScenes(), ...secondBatch.makeScenes()];
  const descriptions = [
    ['stun', 'stunleft'], ['frost', 'frost'], ['hellfire', 'hellfire'],
    ['cleave', 'cleaveright'], ['petrify', 'petrify'], ['dispel', 'dispelstatus'],
  ];
  const rows = descriptions.map(([id, oldId]) => {
    const previous = prior.find(row => row.id === oldId);
    assert.ok(previous, id + '/已验收回放');
    return scene('accepted-' + id, 'accepted', id, book[id].name, previous.watch,
      previous.replay, () => [], { presetA: 1, presetB: 1 });
  });
  for (const id of ['fireball', 'shield', 'blast']) {
    rows.push(scene('accepted-' + id, 'accepted', id, book[id].name,
      '回看片段使用此前验收的手绘版本。', makeShowcaseScenario(id).replay, () => []));
  }
  rows.push(scene('accepted-preset-01', 'accepted', 1, NAMES[0], '看左侧星辉学徒走近、瞄准和施法。',
    makeShowcaseScenario('fireball').replay, () => []));
  return rows;
}

function makeScenes() {
  const rows = [...spellScenes(), ...actorScenes(), ...guardianScenes(), ...acceptedScenes()];
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.equal(new Set(rows.map(row => row.matchId)).size, rows.length);
  const playerNames = new Map();
  return rows.map(row => {
    const group = row.group === 'accepted' ? 'accepted' : row.group + '/' + row.material;
    if (!playerNames.has(group)) playerNames.set(group, '样例' + (playerNames.size + 1));
    return { ...row, qaPlayerName: playerNames.get(group) };
  });
}

module.exports = { makeScenes, liveProfiles, guardians, spells };
