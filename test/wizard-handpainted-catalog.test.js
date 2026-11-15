'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { FULL_HANDPAINTED_CATALOG, FIRST_BATCH, SECOND_BATCH, GUARDIAN_IDS } = require('../tools/wizard-art/handpainted-full-catalog');

test('full hand-painted catalog follows live V2 registries', () => {
  assert.deepEqual(FULL_HANDPAINTED_CATALOG.spells, ['stun','disarm','tickle','fireball','frost','cleave','shield','petrify','impede','silence','dispel','dance','shatter','blast','shadowblade','guardian','hang','hellfire']);
  assert.deepEqual(FIRST_BATCH, ['stun','disarm','tickle','frost','cleave','petrify','impede','silence','dispel','dance','shatter','shadowblade','hang','hellfire']);
  assert.deepEqual(FULL_HANDPAINTED_CATALOG.appearances.map(item => item.name), ['星辉学徒','赤焰术士','林语德鲁伊','霜原先知','夜影游侠','晨曦修士','雷鸣老者','沙海旅人','潮汐巫女','齿轮发明家','月下猫巫','南瓜灯小鬼']);
  assert.deepEqual(SECOND_BATCH, [2,3,4,5,6,7,8,9,10,11,12]);
  assert.deepEqual(GUARDIAN_IDS, ['deer','wolf','fox','owl','hare','otter']);
  assert.ok(FULL_HANDPAINTED_CATALOG.completedBySample.spells.includes('guardian'));
  assert.ok(FULL_HANDPAINTED_CATALOG.completedBySample.guardians.includes('deer'));
});
