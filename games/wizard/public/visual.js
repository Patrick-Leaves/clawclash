(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WizardVisual = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ARENA = Object.freeze({ left: 48, right: 592, back: 120, front: 276 });
  const LAYERS = Object.freeze([
    'background', 'arena', 'ground-effects', 'shadows',
    'actors', 'impacts', 'foreground', 'hud',
  ]);
  const ROOT = '/games/wizard/sprites/';

  function finite(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
  }
  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, finite(value, min)));
  }
  function clampLogical(point) {
    if (!Array.isArray(point)) throw new TypeError('logical coordinate must be [x, y]');
    return [clamp(point[0], 0, 18), clamp(point[1], 0, 6)];
  }
  function project(point) {
    const [x, y] = clampLogical(point);
    return [
      ARENA.left + x / 18 * (ARENA.right - ARENA.left),
      ARENA.front - y / 6 * (ARENA.front - ARENA.back),
    ];
  }
  function pad2(value) {
    if (!Number.isInteger(value) || value < 1 || value > 12) {
      throw new Error(`invalid wizard asset id: expected integer 1..12, got ${String(value)}`);
    }
    return String(value).padStart(2, '0');
  }
  function asset(kind, id) {
    if (kind === 'wizard') {
      const file = `wizard-${pad2(id)}.png`;
      return { hd: `${ROOT}wizard-hd-${pad2(id)}.png`, legacy: `${ROOT}${file}` };
    }
    if (kind === 'guardian') {
      const name = String(id || '').toLowerCase();
      if (!/^(deer|wolf|fox|owl|hare|otter)$/.test(name)) throw new Error('unknown guardian asset');
      return { hd: `${ROOT}guardian-hd-${name}.png`, legacy: `${ROOT}guardian-${name}.png` };
    }
    if (kind === 'fireball') return { hd: `${ROOT}spell-fireball-hd.png`, legacy: `${ROOT}spell-fireball.png` };
    if (kind === 'impact') return { hd: `${ROOT}impact-fireball-hd.png`, legacy: `${ROOT}impact-fireball.png` };
    throw new Error(`unknown visual asset kind: ${kind}`);
  }
  function frame(kind, state, timeMs, channel) {
    const legacy = channel === 'legacy' || kind === 'wizard-legacy' || kind === 'legacy' || kind === 'wizard-upload';
    const width = legacy ? 32 : 64;
    const height = legacy ? 48 : 96;
    const anchor = legacy ? [16, 46] : [32, 92];
    const normalized = String(state || 'idle').toLowerCase();
    const index = normalized === 'defeated' || normalized === 'down' ? 3
      : normalized === 'hit' || normalized === 'hurt' ? 2
      : normalized === 'casting' || normalized === 'cast' || normalized === 'spell' ? 1
      : Math.floor(Math.max(0, finite(timeMs, 0)) / 125) % 4;
    return { index, width, height, anchor };
  }
  function fireballFrame(stage, progress) {
    const normalized = String(stage || '').toLowerCase();
    const p = clamp(progress, 0, 1);
    if (normalized === 'flight' || normalized === 'fly' || normalized === 'cast') {
      return { atlas: `${ROOT}spell-fireball-hd.png`, index: Math.min(7, Math.floor(p * 8)), pivot: [32, 32] };
    }
    if (normalized === 'impact' || normalized === 'hit') {
      return { atlas: `${ROOT}impact-fireball-hd.png`, index: Math.min(5, Math.floor(p * 6)), pivot: [48, 64] };
    }
    throw new Error(`invalid fireball stage: ${stage}`);
  }
  return Object.freeze({ ARENA, clampLogical, project, asset, frame, layerOrder: () => LAYERS.slice(), fireballFrame });
}));

