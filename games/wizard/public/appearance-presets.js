'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WizardAppearancePresets = factory();
})(globalThis, function () {
  const names = Object.freeze(['星辉学徒', '赤焰术士', '林语德鲁伊', '霜原先知', '夜影游侠', '晨曦修士', '雷鸣老者', '沙海旅人', '潮汐巫女', '齿轮发明家', '月下猫巫', '南瓜灯小鬼']);
  const isPreset = value => Number.isInteger(value) && value >= 1 && value <= names.length;
  const filename = preset => `wizard-handpainted-${String(isPreset(preset) ? preset : 1).padStart(2, '0')}.png`;
  return Object.freeze({ names, isPreset, filename });
});
