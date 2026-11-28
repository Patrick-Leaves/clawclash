'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function compatibilityImageSizes({ WizardVisual, WizardMotion, WizardSpellEffects }) {
  // The canvas double checks geometry and image ownership without retired bitmap files.
  const sizes = new Map();
  const { scene, wizard, fireball } = WizardVisual.formalManifest();
  for (const item of [...Object.values(scene), ...Object.values(fireball)]) {
    sizes.set(item.url, [item.width, item.height]);
    sizes.set(item.fallback, [item.width, item.height]);
  }
  for (const item of wizard) {
    sizes.set(item.url, [item.width, item.height]);
    sizes.set(item.fallback, [256, 96]);
    sizes.set(item.legacyFallback, [128, 48]);
  }
  for (const id of Object.keys(WizardMotion.guardians)) {
    sizes.set(WizardVisual.asset('guardian', id).legacy, [144, 32]);
  }
  const manifests = [WizardMotion.presets, WizardMotion.guardians, WizardSpellEffects.spells];
  for (const group of manifests) for (const manifest of Object.values(group)) {
    for (const page of manifest.pages) sizes.set(page.url, page.size);
  }
  return sizes;
}

function paintedImageSize(url) {
  const match = /^\/games\/wizard\/sprites\/([\w-]+\.png)(?:\?.*)?$/.exec(url);
  if (!match) throw new Error('Unexpected test image URL');
  const data = fs.readFileSync(path.join(__dirname, '../../games/wizard/public/sprites', match[1]));
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

function playerHarness(options = {}) {
  const draws = [], transforms = [], paths = [], requests = [], errors = [], pendingImages = [], canvases = [], pixelReads = [], selections = [];
  const eventReads = { all: 0, window: 0 };
  const listeners = new Map();
  let callback = null, now = 1000;
  function context2d() {
    return new Proxy({
      measureText: () => ({ width: 20 }),
      drawImage(...args) { draws.push(args); },
      translate(...args) { transforms.push(['translate', ...args]); },
      rotate(...args) { transforms.push(['rotate', ...args]); },
      moveTo(...args) { paths.push(['moveTo', ...args]); },
      lineTo(...args) { paths.push(['lineTo', ...args]); },
      getImageData(x, y, w, h) { pixelReads.push([w, h]); return { data: new Uint8ClampedArray(w * h * 4) }; },
    }, { get(target, key) { return key in target ? target[key] : () => {}; } });
  }
  const document = {
    hidden: false,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    createElement() { const canvas = { width: 0, height: 0, getContext: context2d }; canvases.push(canvas); return canvas; },
  };
  class Image {
    set src(url) {
      this.url = url;
      requests.push(url);
      const finish = () => {
        try {
          if (options.fail && options.fail(url)) throw new Error('Missing test image');
          const [width, height] = imageSizes.get(url) || paintedImageSize(url);
          this.width = this.naturalWidth = width;
          this.height = this.naturalHeight = height;
          this.onload?.();
        } catch { this.onerror?.(); }
      };
      if (options.slow) pendingImages.push(finish);
      else finish();
    }
    decode() { return Promise.resolve(); }
  }
  const sandbox = vm.createContext({ console, Image, document, AbortController, setTimeout, clearTimeout, atob,
    performance: { now: () => now }, devicePixelRatio: 1,
    requestAnimationFrame(fn) { callback = fn; return 1; },
    cancelAnimationFrame() { callback = null; },
    addEventListener() {}, removeEventListener() {},
  });
  const sources = ['engine/fixed', 'engine/spellbook', 'engine/replay_validate', 'engine/engine',
    'public/visual', 'public/motion', 'public/effects', 'public/assets', 'public/presentation', 'public/director', 'public/render'];
  for (const source of sources) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../games/wizard', source + '.js'), 'utf8'), sandbox, { filename: source + '.js' });
  }
  const imageSizes = compatibilityImageSizes(sandbox);
  const assets = sandbox.WizardAssets;
  sandbox.WizardAssets = { ...assets, async prepare(...args) { const selection = await assets.prepare(...args); selections.push(selection); return selection; } };
  const presentation = sandbox.WizardPresentation;
  sandbox.WizardPresentation = { ...presentation, createTrack(...args) {
    const track = presentation.createTrack(...args);
    return { ...track,
      events(...params) { eventReads.all++; return track.events(...params); },
      eventsBetween(...params) { eventReads.window++; return track.eventsBetween(...params); },
    };
  } };
  const ctx = context2d();
  const canvas = { width: 640, height: 360, clientWidth: 640, getContext: () => ctx };
  function pump(ms) { now += ms; const fn = callback; callback = null; fn?.(now); }
  async function run(ms, hz = 60) {
    pump(0);
    const count = Math.round(ms * hz / 1000);
    for (let index = 0; index < count; index++) pump(ms / count);
  }
  function live(hooks = {}) {
    return sandbox.WizardRender.createLive(canvas, { mySpells: SPELLS,
      bot: { spells: SPELLS, make: () => ({ onTurn: () => ({}) }) } }, { onError: error => errors.push(error), ...hooks });
  }
  return { sandbox, canvas, ctx, draws, transforms, paths, requests, errors, canvases, pixelReads, selections, eventReads, live, pump, run,
    hidden(value) { document.hidden = value; listeners.get('visibilitychange')?.(); },
    async flushImages() {
      for (let i = 0; i < 40; i++) { pendingImages.splice(0).forEach(fn => fn()); await new Promise(resolve => setImmediate(resolve)); }
    },
  };
}
const SPELLS = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];
function replayRecord(options = {}) {
  const E = require('../../games/wizard/engine/engine');
  return E.playMatch({ a: { onTurn: () => ({}) }, b: { onTurn: () => ({}) } }, 11,
    { version: 2, spells: { a: SPELLS, b: SPELLS }, maxTicks: 12, timing: false, log: true, ...options });
}
function duelRecord() {
  const E = require('../../games/wizard/engine/engine');
  const B = require('../../games/wizard/engine/training_bots');
  return E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, 11,
    { version: 2, spells: { a: SPELLS, b: ['disarm', 'frost', 'dispel', 'dance', 'shatter', 'shadowblade'] }, log: true, timing: false });
}
module.exports = { playerHarness, replayRecord, duelRecord, SPELLS };
