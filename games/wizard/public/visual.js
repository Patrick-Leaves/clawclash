(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./resource-index'));
  else root.WizardVisual = factory(() => root.WizardResourceIndex);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (publishedIndex) {
  'use strict';

  const ARENA = Object.freeze({ left: 48, right: 592, back: 120, front: 276 });
  const LAYERS = Object.freeze([
    'background', 'arena', 'ground-effects', 'shadows',
    'actors', 'impacts', 'foreground', 'hud',
  ]);
  const ROOT = '/games/wizard/sprites/';
  const HANDPAINTED_HALL_SOURCE = Object.freeze([0, 1, 2, 3].map(index => ROOT + 'hall-handpainted-' + index + '.png'));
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
      url: `${FORMAL_ROOT}wizard-formal-${code}.png?v=pixel-repack-3`,
      width: 768,
      height: 96,
      frames: 8,
      frameWidth: 96,
      frameHeight: 96,
      anchor: [48, 92],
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
  function coordinate(point) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) {
      throw new TypeError('coordinate must contain two finite numbers');
    }
    return point;
  }
  function projectVector(vector) {
    const [x, y] = coordinate(vector);
    return [x * (ARENA.right - ARENA.left) / 18, -y * (ARENA.front - ARENA.back) / 6];
  }
  function projectWorld(point) {
    const [x, y] = projectVector(point);
    return [ARENA.left + x, ARENA.front + y];
  }
  function positivePair(pair, name) {
    coordinate(pair);
    if (!pair.every(v => Number.isInteger(v) && v > 0)) throw new Error(`invalid ${name}`);
  }
  function pointInSource(point, size) {
    coordinate(point);
    if (point.some((value, axis) => value < 0 || value > size[axis])) throw new Error('point outside source');
  }
  function motionPixelsPerUnit(manifest) {
    const density = manifest?.pixelsPerUnit === undefined ? 1 : manifest.pixelsPerUnit;
    if (!Number.isFinite(density) || density <= 0) throw new Error('invalid pixelsPerUnit');
    return density;
  }
  function validateMotionManifest(manifest) {
    const m = manifest;
    if (!m || ![1, 2].includes(m.schemaVersion) || (m.schemaVersion === 2 && m.storage !== 'frame-dictionary-v1') || typeof m.assetRevision !== 'string' || !m.assetRevision) {
      throw new Error('invalid motion manifest version');
    }
    positivePair(m.sourceSize, 'sourceSize');
    motionPixelsPerUnit(m);
    pointInSource(m.rootAnchor, m.sourceSize);
    if (m.fitRect != null) {
      const rect = m.fitRect;
      if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)
        || rect[0] < 0 || rect[1] < 0 || rect[2] <= 0 || rect[3] <= 0
        || rect[0] + rect[2] > m.sourceSize[0] || rect[1] + rect[3] > m.sourceSize[1]) {
        throw new Error('invalid fitRect');
      }
    }
    if (!Array.isArray(m.pages) || !m.pages.length) throw new Error('missing motion pages');
    const pages = new Map();
    for (const page of m.pages) {
      if (!page || typeof page.id !== 'string' || !page.id || pages.has(page.id)
        || typeof page.url !== 'string' || !page.url) {
        throw new Error('invalid or duplicate motion page');
      }
      positivePair(page.size, 'page size');
      if (m.schemaVersion === 2 && (!/^[a-f0-9]{64}$/.test(page.sha256) || !Number.isSafeInteger(page.fileBytes ?? page.compressedBytes) || (page.fileBytes ?? page.compressedBytes) <= 0
        || !Number.isSafeInteger(page.compressedBytes) || page.compressedBytes <= 0 || page.size.some(edge => edge > 1024) || page.size[0] * page.size[1] * 4 > 1048576 || (page.inputBound !== undefined && (!Number.isSafeInteger(page.inputBound) || page.inputBound < (page.fileBytes ?? page.compressedBytes) * 3 + 65536)) || page.decodedBytes !== page.size[0] * page.size[1] * 4)) throw new Error('invalid dictionary page size/hash/bytes');
      pages.set(page.id, page);
    }
    if (!m.frames || !Object.keys(m.frames).length || !m.clips || !Object.keys(m.clips).length) throw new Error('missing motion frames or clips');
    for (const frame of Object.values(m.frames)) {
      if (!frame || frame.rotated) throw new Error('rotated atlas frames are unsupported');
      const page = pages.get(frame.page);
      if (!page) throw new Error('missing frame page');
      if (m.schemaVersion === 2 && (frame.rect?.[0] !== 0 || frame.rect?.[1] !== 0 || frame.rect?.[2] !== page.size[0] || frame.rect?.[3] !== page.size[1]
        || (frame.mirror !== undefined && typeof frame.mirror !== 'boolean'))) throw new Error('invalid dictionary frame geometry/mirror');
      for (const [rect, size] of [[frame.rect, page.size], [frame.trim, m.sourceSize]]) {
        if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isInteger)) {
          throw new Error('invalid frame rectangle');
        }
        const [x, y, width, height] = rect;
        if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > size[0] || y + height > size[1]) {
          throw new Error('frame rectangle outside image');
        }
      }
      if (frame.rect[2] !== frame.trim[2] || frame.rect[3] !== frame.trim[3]) throw new Error('trim and atlas dimensions differ');
      for (const point of Object.values(frame.sockets || {})) pointInSource(point, m.sourceSize);
    }
    for (const clip of Object.values(m.clips)) {
      if (!clip || !Array.isArray(clip.frames) || !clip.frames.length || typeof clip.loop !== 'boolean') throw new Error('invalid motion clip');
      let duration = 0;
      for (const ref of clip.frames) {
        if (!ref || typeof ref.id !== 'string' || !Object.hasOwn(m.frames, ref.id)
          || !Number.isFinite(ref.durationMs) || ref.durationMs <= 0) {
          throw new Error('invalid clip frame or durationMs');
        }
        duration += ref.durationMs;
      }
      if (clip.cycleDistance != null && (!Number.isFinite(clip.cycleDistance) || clip.cycleDistance <= 0)) throw new Error('invalid cycleDistance');
      for (const marker of Object.values(clip.markers || {})) {
        if (!Number.isFinite(marker) || marker < 0 || marker > duration) throw new Error('invalid clip marker');
      }
      if (clip.loopRange) {
        const range = clip.loopRange;
        if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)
          || range[0] < 0 || range[1] < range[0] || range[1] >= clip.frames.length) {
          throw new Error('invalid loopRange');
        }
      }
    }
    return m;
  }
  function sampleMotionFrame(manifest, clipName, timeMs, options = {}) {
    const clip = manifest.clips[clipName];
    if (!clip) throw new Error(`unknown motion clip: ${clipName}`);
    const total = clip.frames.reduce((sum, frame) => sum + frame.durationMs, 0);
    let t = Math.max(0, finite(timeMs, 0));
    if (clip.loop) {
      const range = clip.loopRange || [0, clip.frames.length - 1];
      const start = clip.frames.slice(0, range[0]).reduce((sum, frame) => sum + frame.durationMs, 0);
      const duration = clip.frames.slice(range[0], range[1] + 1).reduce((sum, frame) => sum + frame.durationMs, 0);
      if (t >= start) t = start + (t - start) % duration;
    } else t = Math.min(t, total);
    let index = 0;
    let elapsed = 0;
    while (index < clip.frames.length - 1 && t >= elapsed + clip.frames[index].durationMs) {
      elapsed += clip.frames[index].durationMs;
      index++;
    }
    const ref = clip.frames[index];
    const frame = manifest.frames[ref.id];
    const page = manifest.pages.find(item => item.id === frame.page);
    const sceneScale = options.scale == null ? 1 : options.scale;
    if (!Number.isFinite(sceneScale) || sceneScale <= 0) throw new Error('invalid motion scale');
    const pixelsPerUnit = motionPixelsPerUnit(manifest);
    const scale = sceneScale / pixelsPerUnit;
    const sign = options.mirror ? -1 : 1;
    const [rootX, rootY] = manifest.rootAnchor;
    const [x, y, width, height] = frame.trim;
    const imageMirror = !!frame.mirror !== !!options.mirror;
    const desiredX = (options.mirror ? rootX - x - width : x - rootX) * scale;
    const sockets = {};
    for (const [name, point] of Object.entries(frame.sockets || {})) {
      sockets[name] = [(point[0] - rootX) * scale * sign, (point[1] - rootY) * scale];
    }
    return {
      id: ref.id, index, page: frame.page, url: page.url, rect: frame.rect.slice(), trim: frame.trim.slice(),
      durationMs: ref.durationMs, elapsedMs: t - elapsed, sourceSize: manifest.sourceSize.slice(), rootAnchor: manifest.rootAnchor.slice(),
      pixelsPerUnit, sampling: manifest.sampling, artStyle: manifest.artStyle,
      ...(manifest.fitRect ? { fitRect: manifest.fitRect.slice() } : {}),
      draw: [imageMirror ? -desiredX - width * scale : desiredX, (y - rootY) * scale, width * scale, height * scale], sockets, mirror: imageMirror,
    };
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
    const width = legacy ? 32 : 96;
    const height = legacy ? 48 : 96;
    const anchor = legacy ? [16, 46] : [48, 92];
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
    ARENA, HANDPAINTED_HALL_SOURCE,
    get HANDPAINTED_HALL() { return publishedIndex()?.hallTiles || HANDPAINTED_HALL_SOURCE; },
    clampLogical, project, asset, frame, layerOrder: () => LAYERS.slice(), fireballFrame,
    formalManifest, formalWizardFrame, formalFireballFrame, sceneAssetGroup,
    projectWorld, projectVector, validateMotionManifest, sampleMotionFrame, motionPixelsPerUnit,
  });
}));
