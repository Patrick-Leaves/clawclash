'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');
const { replayRecord, SPELLS } = require('./wizard-animation-player');
const { indexScripts, readResource } = require('./wizard-art-catalog');
const { bitmapSize } = require('./wizard-png');

const ROOT = path.join(__dirname, '../../games/wizard');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function streamedPlayerHarness({staged = false} = {}) {
  const raf = new Map(), seenUrls = new Map(), requests = [], draws = [], errors = [], variants = [];
  const deferred = [], bitmaps = [];
  const battleCaches = new Map();
  let nextRaf = 0, now = 1000, resize, selection;
  function context(target) {
    return new Proxy({
      measureText: () => ({ width: 20 }),
      clearRect() { target.clears++; },
      drawImage(image, ...rect) {
        if (image.url && (image.closed || selection?.images.get(image.url) !== image)) {
          throw new Error(`Drawing unowned image ${image.url}`);
        }
        draws.push({ target, url: image.url, rect });
      },
      getImageData(x, y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
    }, { get(target, key) { return key in target ? target[key] : () => {}; } });
  }
  const canvas = { clientWidth: 960, width: 111, height: 63, clears: 0, getContext: () => ctx };
  const ctx = context(canvas);
  const harness = { canvas, requests, draws, errors, bitmaps, variants, deferred, trackAppends: 0, fetchTrackAppends: [],
    slow: () => false, fail: () => false,
    pump(ms = 0) {
      now += ms;
      const pending = [...raf.values()];
      raf.clear();
      for (const callback of pending) callback(now);
    },
    resize(width) { canvas.clientWidth = width; resize?.(); },
    flushImages() { deferred.splice(0).forEach(resolve => resolve()); },
    async until(predicate, { pump = true } = {}) {
      const limit = Date.now() + 6000;
      while (!predicate()) {
        if (errors.length) throw errors[0];
        if (Date.now() >= limit) throw new Error('Timed out waiting for player condition');
        await new Promise(resolve => setTimeout(resolve, 5));
        if (pump) harness.pump();
      }
    },
    queuedFrames: () => raf.size,
    selection: () => selection,
  };
  const sandbox = vm.createContext({ console, AbortController, AbortSignal, Blob, Response, Uint8Array, TextDecoder,
    crypto: webcrypto, setTimeout, clearTimeout, devicePixelRatio: 2,
    caches: {
      async open(name) {
        const assets = new Map();
        battleCaches.set(name, assets);
        return {
          async put(url, response) {
            assets.set(url, { bytes: await response.arrayBuffer(), headers: response.headers });
          },
          async match(url) {
            const asset = assets.get(url);
            if (asset) return new Response(asset.bytes, { headers: asset.headers });
          },
        };
      },
      async delete(name) { return battleCaches.delete(name); },
    },
    performance: { now: () => now },
    document: { createElement() {
      const target = { width: 0, height: 0, clears: 0, getContext: () => context(target) };
      variants.push(target);
      return target;
    } },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { resize = this.callback; }
      disconnect() { if (resize === this.callback) resize = null; }
    },
    Image: class { constructor() { throw new Error('Streamed players must not use HTMLImage'); } },
    requestAnimationFrame(fn) { const id = ++nextRaf; raf.set(id, fn); return id; },
    cancelAnimationFrame(id) { raf.delete(id); },
    async fetch(url) {
      requests.push(url);
      harness.fetchTrackAppends.push(harness.trackAppends);
      if (harness.fail(url)) return new Response(null, { status: 404 });
      if (url.includes('/stages/')) await harness.beforeStage?.(url);
      const bytes = readResource(url);
      if (/\.(?:png|webp)$/.test(url)) seenUrls.set(digest(bytes), url);
      return new Response(new Uint8Array(bytes));
    },
    async createImageBitmap(blob) {
      const bytes = Buffer.from(await blob.arrayBuffer());
      const url = seenUrls.get(digest(bytes));
      if (harness.slow(url)) await new Promise(resolve => deferred.push(resolve));
      const [width, height] = bitmapSize(bytes);
      const bitmap = { url, width, height, closed: 0,
        close() { this.closed++; } };
      bitmaps.push(bitmap);
      return bitmap;
    },
  });
  const scripts = ['engine/fixed', 'engine/spellbook', 'engine/replay_validate', 'engine/engine',
    'public/visual', ...indexScripts.map(script => 'public/' + script), 'public/resource-codec', 'public/frame-residency',
    'public/battle-store', 'public/bounded-transport', 'public/streamed-assets', 'public/assets', 'public/presentation',
    'public/director', 'public/render'];
  for (const script of scripts) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, script + '.js'), 'utf8'), sandbox, { filename: script + '.js' });
  }
  if (!staged) delete sandbox.WizardStageIndex;
  const presentation = sandbox.WizardPresentation;
  sandbox.WizardPresentation = { ...presentation, createTrack(...args) {
    const track = presentation.createTrack(...args);
    return { ...track, append(...records) { harness.trackAppends++; return track.append(...records); } };
  } };
  const transport = sandbox.WizardBoundedTransport.createTransport();
  const pool = sandbox.WizardFrameResidency.createPool({ loadImage: transport.loadImage });
  function observe(hooks) {
    return { artStyle: 'handpainted', assetOptions: { pool, transport }, ...hooks,
      onAssets(assets) { selection = assets; hooks.onAssets?.(assets); },
      onError(error) { errors.push(error); hooks.onError?.(error); } };
  }
  harness.replay = (hooks = {}, record = replayRecord()) => sandbox.WizardRender.createReplay(canvas, record, observe(hooks));
  harness.live = (hooks = {}, options = {}) => sandbox.WizardRender.createLive(canvas, {
    artStyle: 'handpainted', mySpells: SPELLS, bot: { spells: SPELLS, make: () => ({ onTurn: () => ({}) }) }, ...options,
  }, observe(hooks));
  return Object.assign(harness, { pool, transport, sandbox, observe, battleCaches });
}

module.exports = { streamedPlayerHarness };
