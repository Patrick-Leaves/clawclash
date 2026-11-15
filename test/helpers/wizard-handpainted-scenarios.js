'use strict';

const Engine = require('../../games/wizard/engine/engine');
const { captureReplay } = require('./wizard-full-scenarios');

// 瞄准点定义射线方向，无须落在对手身上。相对自身取点可在拉开站位时保留五档角度。
const AIM_HEIGHTS = { up: 6, 'up-mid': 3.4, flat: 3, 'down-mid': 2.6, down: 0 };
const SPELLS = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];

function makeAimScenario(band, seat = 'a', options = {}) {
  if (!Object.hasOwn(AIM_HEIGHTS, band)) throw new Error('未知瞄准档位：' + band);
  if (!['a', 'b'].includes(seat)) throw new Error('施法座位必须是a或b');
  const leftSeat = options.leftSeat ?? 'a';
  if (!['a', 'b'].includes(leftSeat)) throw new Error('左席必须是a或b');
  const bots = {};
  for (const actor of ['a', 'b']) {
    bots[actor] = { onTurn(me, _opponent, game) {
      // 一次决定保留三帧移动，两人从正式出生点各前进0.9格后站定。
      return { move: game.tick < 3 ? [1, 0] : null,
        cast: actor === seat && game.tick === 45
          ? { spell: 'fireball', aim: [me.pos[0] + 0.8, AIM_HEIGHTS[band]] } : undefined };
    } };
  }
  const replay = Engine.playMatch(bots, 7, { version: 2, leftSeat, maxTicks: 75,
    spells: { a: SPELLS, b: SPELLS }, timing: false, log: true });
  return { replay, ...captureReplay(replay) };
}

module.exports = { makeAimScenario };
