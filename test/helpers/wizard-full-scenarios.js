'use strict';

// 每个样例只通过合法脚本决定推进正式引擎。记录可以直接交给 createReplay。
const Engine = require('../../games/wizard/engine/engine');
const Spellbook = require('../../games/wizard/engine/spellbook');
const ReplayValidate = require('../../games/wizard/engine/replay_validate');

function loadout(required, version) {
  const book = Spellbook.book(version);
  for (const id of required) if (!book[id]) throw new Error('未知咒语：' + id);
  return [1, 2, 3].flatMap(level => {
    const chosen = required.filter(id => book[id].level === level);
    if (chosen.length > 2) throw new Error('每级最多选择两个样例咒语');
    return chosen.concat(Object.keys(book).filter(id => book[id].level === level && !chosen.includes(id))).slice(0, 2);
  });
}

// 采集阶段独立消费已经生成的决定日志，不再运行样例脚本，也不修改规则状态。
function captureReplay(replay) {
  ReplayValidate.validateReplayRecord(replay);
  const decisions = new Map(replay.decisionLog.map(([tick, seat, move, cast]) => [tick + ':' + seat,
    move === 'bid' ? { focus: cast } : { move, cast }]));
  const state = Engine.initMatchState({ version: replay.version, spells: replay.spells, leftSeat: replay.leftSeat,
    maxTicks: replay.maxTicks, rngLog: replay.seatDrawn === false ? replay.rngLog : replay.rngLog.slice(1),
    replay: decisions, capturePresentation: true });
  const initial = Engine.takePresentationStep(state);
  const steps = [], events = [];
  while (!state.over) {
    Engine.step(state, null);
    const record = Engine.takePresentationStep(state);
    steps.push(record);
    events.push(...record.events);
  }
  return { initial, steps, events };
}

function actorScript(schedule, options = {}) {
  return { onTurn(me, opponent, game) {
    if (game.clash) return { focus: options.bid || 0 };
    const move = game.tick < (options.approachUntil ?? 27) ? [options.direction ?? 1, 0] : null;
    const requested = schedule[game.tick];
    if (!requested) return { move };
    const spell = typeof requested === 'string' ? requested : requested.spell;
    const spec = Spellbook.book(options.version || 2)[spell];
    const cast = { spell };
    if (spec.type !== 'self' && spec.type !== 'summon') {
      cast.aim = typeof requested === 'object' && requested.miss ? [opponent.pos[0], 0.4] : opponent.pos;
    }
    return { move, cast };
  } };
}

function summarize(spell, replay) {
  const { events } = captureReplay(replay);
  const release = events.find(e => e.type === 'release' && e.actorSeat === 'a' && e.spell === spell);
  if (!release) throw new Error('样例没有真实释放：' + spell);
  const mainCast = release.castId;
  const contacts = events.filter(e => e.stepTick >= release.stepTick &&
    (e.castId === mainCast || e.type === 'reflect') && ['hit', 'burn', 'blocked', 'reflect', 'statusChanged'].includes(e.type));
  const physicalContact = contacts.find(e => ['hit', 'burn', 'blocked', 'reflect'].includes(e.type));
  const contactTick = physicalContact?.stepTick ?? contacts[0]?.stepTick ?? release.stepTick;
  const ends = events.filter(e => e.stepTick >= contactTick && (e.castId === mainCast && e.type === 'entityEnd' ||
    e.type === 'statusChanged' && Object.values(e.statusDelta || {}).some(delta => delta.before && (delta.after === 0 || delta.after === null))));
  const endTick = Math.max(contactTick, ...ends.map(e => e.stepTick));
  const checkpoints = [{ tick: release.startTick, label: '准备施法', stage: 'cast' },
    { tick: release.stepTick, label: '咒语释放', stage: 'release' },
    { tick: contactTick, label: '生效或接触', stage: 'contact' },
    { tick: endTick, label: '效果结束', stage: 'end' }];
  for (const e of events) if (e.castId === mainCast && ['charge', 'bleed', 'burn', 'entityMove'].includes(e.type)) {
    checkpoints.push({ tick: e.stepTick, label: { charge: '守护兽冲撞', bleed: '流血跳伤', burn: '魔焰跳伤', entityMove: '魔焰蔓延' }[e.type], stage: e.type });
  }
  checkpoints.sort((a, b) => a.tick - b.tick);
  for (const point of checkpoints) point.completedSteps = point.tick + 1;
  return { spell, replay, events, releaseTick: release.stepTick, contactTick, endTick, checkpoints };
}

function match(spell, schedules, options = {}, movement = {}) {
  const version = options.version ?? 2;
  const spells = {};
  const bots = {};
  for (const seat of ['a', 'b']) {
    const required = [...new Set(Object.values(schedules[seat]).map(value => typeof value === 'string' ? value : value.spell))];
    spells[seat] = loadout(required, version);
    bots[seat] = actorScript(schedules[seat], { version, ...movement[seat] });
  }
  const replay = Engine.playMatch(bots, options.seed ?? 5, { version, leftSeat: options.leftSeat ?? 'a',
    maxTicks: options.maxTicks ?? 120, spells, log: true, timing: false });
  return summarize(spell, replay);
}

function makeSpellScenario(spell, options = {}) {
  if (!Spellbook.book(options.version ?? 2)[spell]) throw new Error('未知咒语：' + spell);
  const schedules = { a: { 30: { spell, miss: !!options.miss } }, b: {} };
  // 自身类咒语由真实对手制造需要处理的事件，方便浏览器观察其实际效果。
  if (spell === 'shield') schedules.b[30] = 'stun';
  if (spell === 'dispel') schedules.b[18] = 'silence';
  return match(spell, schedules, options);
}

function makeInteractionScenarios(options = {}) {
  const version = options.version ?? 2;
  const attacks = version === 1 ? { 42: 'fireball', 66: 'fireball', 90: 'fireball' } : { 42: 'fireball', 66: 'fireball' };
  return {
    shieldReflection: makeSpellScenario('shield', options),
    guardianExhaustion: match('guardian', { a: { 30: 'guardian' }, b: attacks }, options),
    guardianCharge: makeSpellScenario('guardian', options),
    dispelStatus: makeSpellScenario('dispel', options),
    dispelProjectile: match('dispel', { a: { 33: 'dispel' }, b: { 30: 'fireball' } }, options,
      { a: { approachUntil: 15 }, b: { approachUntil: 15 } }),
    wallKnockback: match('impede', { a: { 30: 'impede' }, b: {} }, options, { b: { direction: -1 } }),
    clashWin: match('stun', { a: { 30: 'stun' }, b: { 30: 'disarm' } }, options, { a: { bid: 3 } }),
    clashTie: match('stun', { a: { 30: 'stun' }, b: { 30: 'disarm' } }, options),
  };
}

// 验收录像从正式出生点移动到观赏位置，所有命中仍由正式引擎结算。
function makeShowcaseScenario(spell, options = {}) {
  const version = options.version ?? 2;
  if (!Spellbook.book(version)[spell]) throw new Error('未知咒语：' + spell);
  let approachUntil = 6;
  if (spell === 'cleave') approachUntil = 12;
  if (spell === 'shadowblade' && version === 1) approachUntil = 9;
  const schedules = { a: { 30: { spell, miss: !!options.miss } }, b: {} };
  if (spell === 'shield') schedules.b[30] = 'stun';
  if (spell === 'dispel') schedules.b[18] = 'silence';
  return match(spell, schedules, options, { a: { approachUntil }, b: { approachUntil } });
}

function makeShowcaseInteractionScenarios(options = {}) {
  const version = options.version ?? 2;
  const movement = { a: { approachUntil: 6 }, b: { approachUntil: 6 } };
  // 飞弹跨越8.4格后抵达，拦截须发生在守护兽到期之前。
  const attacks = version === 1 ? { 33: 'fireball', 57: 'fireball', 81: 'fireball' } : { 33: 'fireball', 57: 'fireball' };
  return {
    shieldReflection: makeShowcaseScenario('shield', options),
    guardianExhaustion: match('guardian', { a: { 30: 'guardian' }, b: attacks }, options, movement),
    guardianCharge: makeShowcaseScenario('guardian', options),
    dispelStatus: makeShowcaseScenario('dispel', options),
    dispelProjectile: match('dispel', { a: { 39: 'dispel' }, b: { 30: 'fireball' } }, options, movement),
    wallKnockback: match('impede', { a: { 30: 'impede' }, b: {} }, options,
      { a: movement.a, b: { approachUntil: 9, direction: -1 } }),
    clashWin: match('stun', { a: { 30: 'stun' }, b: { 30: 'disarm' } }, options,
      { a: { approachUntil: 6, bid: 3 }, b: movement.b }),
    clashTie: match('stun', { a: { 30: 'stun' }, b: { 30: 'disarm' } }, options, movement),
  };
}

function makeDenseScenario(options = {}) {
  const version = options.version ?? 2;
  const ids = ['fireball', 'frost', 'shield', 'dispel', 'blast', 'hellfire'];
  const makeBot = () => {
    let next = 0;
    return { onTurn(me, opponent) {
      if (me.casting || me.shield > 0) return {};
      const available = new Set(me.spells.filter(spell => spell.cooldown === 0).map(spell => spell.id));
      for (let offset = 0; offset < ids.length; offset++) {
        const index = (next + offset) % ids.length;
        const spell = ids[index];
        if (!available.has(spell)) continue;
        next = (index + 1) % ids.length;
        const spec = Spellbook.book(version)[spell];
        const cast = { spell };
        // 从原出生点向空地交替释放飞弹和区域，双方持续活到完整长局尾段。
        if (spec.type === 'area') cast.aim = [9, 0.4];
        if (spec.type === 'proj') cast.aim = [opponent.pos[0], 0.4];
        return { cast };
      }
      return {};
    } };
  };
  const replay = Engine.playMatch({ a: makeBot(), b: makeBot() }, options.seed ?? 5,
    { version, leftSeat: options.leftSeat ?? 'a', maxTicks: options.maxTicks ?? 900,
      spells: { a: ids, b: ids }, log: true, timing: false });
  return summarize('fireball', replay);
}

// 支持 makeVisualReplay('guardian', options) 或 makeVisualReplay(scenario.replay, options)。
function makeVisualReplay(source = 'fireball', options = {}) {
  const replay = structuredClone(typeof source === 'string' ? makeSpellScenario(source, options).replay : source);
  const guardians = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
  const appearance = (preset, guardian) => {
    if (!Number.isInteger(preset) || preset < 1 || preset > 12) throw new Error('外观预设必须在1到12之间');
    if (!guardians.includes(guardian)) throw new Error('未知守护兽：' + guardian);
    return { kind: 'preset', preset, guardian };
  };
  replay.appearances = { a: appearance(options.presetA ?? 1, options.guardianA ?? 'deer'),
    b: appearance(options.presetB ?? 2, options.guardianB ?? 'wolf') };
  replay.names = { a: '样例巫师甲', b: '样例巫师乙' };
  return replay;
}

module.exports = { makeSpellScenario, makeInteractionScenarios, makeShowcaseScenario, makeShowcaseInteractionScenarios,
  makeVisualReplay, makeDenseScenario, captureReplay };
