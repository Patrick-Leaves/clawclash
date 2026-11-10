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
  const FORMAL_ROOT = ROOT;
  const FORMAL_SCENE = Object.freeze({
    back: Object.freeze({ url: `${FORMAL_ROOT}hall-formal-back.png`, width: 640, height: 360, frames: 1, fallback: `${ROOT}hall-horizontal-back.png` }),
    arena: Object.freeze({ url: `${FORMAL_ROOT}hall-formal-arena.png`, width: 640, height: 360, frames: 1, fallback: `${ROOT}hall-horizontal-back.png` }),
    environment: Object.freeze({ url: `${FORMAL_ROOT}hall-formal-environment.png`, width: 640, height: 360, frames: 1, fallback: `${ROOT}hall-horizontal-back.png` }),
    front: Object.freeze({ url: `${FORMAL_ROOT}hall-formal-front.png`, width: 640, height: 360, frames: 1, fallback: `${ROOT}hall-horizontal-front.png` }),
  });
  const FORMAL_FIREBALL = Object.freeze({
    flight: Object.freeze({ url: `${FORMAL_ROOT}spell-fireball-formal.png`, width: 512, height: 64, frames: 8, frameWidth: 64, frameHeight: 64, pivot: [32, 32], fallback: `${ROOT}spell-fireball-hd.png` }),
    impact: Object.freeze({ url: `${FORMAL_ROOT}impact-fireball-formal.png`, width: 576, height: 96, frames: 6, frameWidth: 96, frameHeight: 96, pivot: [48, 64], fallback: `${ROOT}impact-fireball-hd.png` }),
  });

  function formalWizardManifestItem(id) {
    const code = pad2(id);
    return Object.freeze({
      id,
      url: `${FORMAL_ROOT}wizard-formal-${code}.png?v=pixel-repack-1`,
      width: 512,
      height: 96,
      frames: 8,
      frameWidth: 64,
      frameHeight: 96,
      anchor: [32, 92],
      fallback: `${ROOT}wizard-hd-${code}.png`,
      legacyFallback: `${ROOT}wizard-${code}.png`,
    });
  }
  const FORMAL_WIZARDS = Object.freeze(Array.from({ length: 12 }, (_, i) => formalWizardManifestItem(i + 1)));
  function deepFreeze(value) {
    if (!value || typeof value !== 'object') return value;
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
    return value;
  }
  const FORMAL_MANIFEST = deepFreeze({ scene: FORMAL_SCENE, wizard: FORMAL_WIZARDS, fireball: FORMAL_FIREBALL });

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
  function formalManifest() {
    return FORMAL_MANIFEST;
  }
  function sceneAssetGroup() {
    return {
      back: FORMAL_SCENE.back.url,
      arena: FORMAL_SCENE.arena.url,
      environment: FORMAL_SCENE.environment.url,
      front: FORMAL_SCENE.front.url,
      fallback: {
        back: FORMAL_SCENE.back.fallback,
        arena: FORMAL_SCENE.arena.fallback,
        environment: FORMAL_SCENE.environment.fallback,
        front: FORMAL_SCENE.front.fallback,
      },
    };
  }
  function formalWizardFrame(state, timeMs, channel = 'formal') {
    const legacy = channel === 'legacy';
    const width = legacy ? 32 : 64;
    const height = legacy ? 48 : 96;
    const anchor = legacy ? [16, 46] : [32, 92];
    const normalized = String(state || 'idle').toLowerCase();
    const t = Math.max(0, finite(timeMs, 0));
    let index;
    let holdMs;
    if (normalized === 'defeated' || normalized === 'down') { index = legacy ? 3 : 7; holdMs = 0; }
    else if (normalized === 'hit' || normalized === 'hurt') { index = legacy ? 2 : 6; holdMs = 120; }
    else if (normalized === 'casting' || normalized === 'cast' || normalized === 'spell') {
      // 正式施法在 250ms 内完成 4→5，之后停留在第 5 帧；旧单帧通道保持原有帧号。
      index = legacy ? 1 : (t < 125 ? 4 : 5); holdMs = legacy ? 125 : (index === 4 ? 125 : 250);
    } else {
      index = legacy ? Math.floor(t / 125) % 4 : Math.floor(t / 125) % 4;
      holdMs = 125;
    }
    return { index, width, height, anchor, holdMs };
  }
  function formalFireballFrame(stage, progress) {
    const normalized = String(stage || '').toLowerCase();
    const p = clamp(progress, 0, 1);
    if (normalized === 'flight' || normalized === 'fly' || normalized === 'cast') {
      return { atlas: FORMAL_FIREBALL.flight.url, index: Math.min(7, Math.floor(p * 8)), pivot: FORMAL_FIREBALL.flight.pivot.slice() };
    }
    if (normalized === 'impact' || normalized === 'hit') {
      return { atlas: FORMAL_FIREBALL.impact.url, index: Math.min(5, Math.floor(p * 6)), pivot: FORMAL_FIREBALL.impact.pivot.slice() };
    }
    throw new Error(`invalid fireball stage: ${stage}`);
  }
  return Object.freeze({
    ARENA, clampLogical, project, asset, frame, layerOrder: () => LAYERS.slice(), fireballFrame,
    formalManifest, formalWizardFrame, formalFireballFrame, sceneAssetGroup,
  });
}));
