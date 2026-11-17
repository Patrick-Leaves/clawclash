(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root, require('./visual'));
  else root.WizardAssets = factory(root, root.WizardVisual);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root, visual) {
  'use strict';
  const caches = new WeakMap();
  const ROOT = '/games/wizard/sprites/';
  const DEFAULT_TIMEOUT = 2500;
  let revision = 0;

  function abortError() {
    const error = new Error('Asset preparation aborted');
    error.name = 'AbortError';
    return error;
  }
  function checkAbort(signal) {
    if (signal && signal.aborted) throw abortError();
  }
  function imageSize(image) {
    return [image.naturalWidth || image.width, image.naturalHeight || image.height];
  }
  function acquire(ImageCtor, url) {
    let cache = caches.get(ImageCtor);
    if (!cache) { cache = new Map(); caches.set(ImageCtor, cache); }
    let entry = cache.get(url);
    if (!entry) {
      const image = new ImageCtor();
      entry = { image, refs: 0, promise: null };
      entry.promise = new Promise((resolve, reject) => {
        image.onload = async function () {
          try {
            if (typeof image.decode === 'function') await image.decode();
            const size = imageSize(image);
            if (!size.every(value => Number.isInteger(value) && value > 0)) throw new Error('Invalid decoded image size');
            resolve(image);
          } catch (error) { reject(error); }
        };
        image.onerror = () => reject(new Error(`Image unavailable: ${url}`));
        image.src = url;
      });
      // All consumers can time out while an image remains in flight.
      entry.promise.catch(() => {});
      cache.set(url, entry);
    }
    entry.refs++;
    let released = false;
    return {
      entry,
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        if (entry.refs === 0) {
          if (cache.get(url) === entry) cache.delete(url);
          entry.image.onload = null;
          entry.image.onerror = null;
        }
      },
    };
  }
  function waitFor(promise, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      const onAbort = () => finish(reject, abortError());
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finish(reject, new Error('Image preparation timed out')), timeoutMs);
      if (signal && signal.aborted) onAbort();
      promise.then(value => finish(resolve, value), error => finish(reject, error));
    });
  }
  function defaultProbe(image, spec) {
    if (!root.document || typeof root.document.createElement !== 'function') return;
    const canvas = root.document.createElement('canvas');
    canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable for image probe');
    const rect = spec.probeRect || [0, 0, 1, 1];
    context.drawImage(image, rect[0], rect[1], rect[2], rect[3], 0, 0, 1, 1);
  }
  function spec(url, width, height, extra) {
    return Object.assign({ url, width, height }, extra);
  }
  function findMotion(collection, preset) {
    if (!collection) return null;
    if (typeof collection.manifestForPreset === 'function') return collection.manifestForPreset(preset);
    if (collection.presets) return collection.presets[preset] || collection.presets[String(preset).padStart(2, '0')];
    if (collection.schemaVersion) return collection.preset === preset ? collection : null;
    return collection[preset] || collection[String(preset).padStart(2, '0')];
  }
  async function prepare(request = {}, options = {}) {
    // Explicit schema1 manifests retain the historical loader. Production v2 opts in with the small index.
    const streamedIndex = request.resourceIndex || (!(request.motionManifest || request.spellEffects || request.handpaintedManifest) && root.WizardResourceIndex);
    if (streamedIndex) {
      const streamed = typeof module === 'object' && module.exports ? require('./streamed-assets') : root.WizardStreamedAssets;
      if (!streamed) throw new Error('Streamed assets module unavailable');
      return streamed.prepare({ ...request, resourceIndex: streamedIndex }, options);
    }
    const signal = options.signal;
    checkAbort(signal);
    const ImageCtor = options.ImageCtor || root.Image;
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT;
    const drawProbe = options.drawProbe || defaultProbe;
    const runtimeQuality = request.quality === 'low' ? 'low' : 'high';
    // Runtime quality controls canvas/particle/environment presentation only.
    // Budget tiers are a separate report/guardrail input and never follow low quality.
    const budgetTier = request.budgetTier === 'compact' ? 'compact' : 'standard';
    const limit = (budgetTier === 'compact' ? 64 : 96) * 1024 * 1024;
    const images = new Map();
    const retained = [];
    let memoryBytes = 0;
    let released = false;
    let motionAllowed = true;
    const artStyle = request.artStyle === 'handpainted' ? 'handpainted' : 'pixel';
    const handpainted = artStyle === 'handpainted' ? request.handpaintedManifest || root.WizardHandPainted : null;
    const sampleGroups = new Set(['wizard:1', 'guardian:deer', 'spell:fireball', 'spell:shield', 'spell:blast']);
    const selection = {
      revision: ++revision, runtimeQuality, budgetTier, assetMode: { scene: 'legacy', wizard: ['legacy', 'legacy'], fireball: 'legacy' },
      artStyle, handpainted: { loaded: [], fallback: [] },
      images, actors: {}, spells: {}, guardians: {}, motionManifest: { a: null, b: null }, memoryBytes: 0,
      frameVariants: new Map(), variantMemoryBytes: 0, variantBudgetBytes: 2 * 1024 * 1024,
      release() {
        if (released) return;
        released = true;
        retained.splice(0).forEach(handle => handle.release());
        images.clear();
        selection.frameVariants.clear();
        selection.variantMemoryBytes = 0;
      },
    };
    async function loadGroup(specs) {
      checkAbort(signal);
      if (typeof ImageCtor !== 'function') throw new Error('Image constructor unavailable');
      const expected = new Map(specs.filter(item => !images.has(item.url)).map(item => [item.url, item]));
      let knownBytes = 0;
      for (const item of expected.values()) {
        if (item.width && item.height) knownBytes += item.width * item.height * 4;
      }
      // Reject known oversized groups before creating Image objects or decoding.
      if (memoryBytes + knownBytes + selection.variantBudgetBytes > limit) throw new Error('Decoded image budget exceeded');
      const handles = [];
      try {
        const loaded = await Promise.all(specs.map(async item => {
          const handle = acquire(ImageCtor, item.url);
          handles.push(handle);
          const image = await waitFor(handle.entry.promise, timeoutMs, signal);
          const [width, height] = imageSize(image);
          if ((item.width != null && width !== item.width) || (item.height != null && height !== item.height)) throw new Error(`Image dimensions differ: ${item.url}`);
          if (width > 8192 || height > 8192) throw new Error('Image exceeds safe decoded dimensions');
          await waitFor(Promise.resolve().then(() => drawProbe(image, item)), timeoutMs, signal);
          return [item.url, image];
        }));
        checkAbort(signal);
        const unique = new Map(loaded);
        let addedBytes = 0;
        for (const [url, image] of unique) {
          if (!images.has(url)) { const [width, height] = imageSize(image); addedBytes += width * height * 4; }
        }
        if (memoryBytes + addedBytes + selection.variantBudgetBytes > limit) throw new Error('Decoded image budget exceeded');
        for (const [url, image] of unique) images.set(url, image);
        memoryBytes += addedBytes;
        retained.push(...handles);
        return unique;
      } catch (error) {
        handles.forEach(handle => handle.release());
        throw error;
      }
    }
    async function tryGroup(specs) {
      try { return await loadGroup(specs); }
      catch (error) { if (error.name === 'AbortError') throw error; return null; }
    }
    async function scene() {
      const formal = Object.values(visual.formalManifest().scene);
      if (await tryGroup(formal)) return 'formal';
      const horizontal = [spec(`${ROOT}hall-horizontal-back.png`, 640, 360), spec(`${ROOT}hall-horizontal-front.png`, 640, 360)];
      return await tryGroup(horizontal) ? 'horizontal' : 'legacy';
    }
    async function actor(seat) {
      const appearance = request.appearances && request.appearances[seat] || { kind: 'preset', preset: seat === 'a' ? 1 : 2 };
      if (appearance.kind === 'upload') {
        const loaded = typeof appearance.spriteUrl === 'string' && appearance.spriteUrl ? await tryGroup([spec(appearance.spriteUrl)]) : null;
        if (!loaded) return { kind: 'procedural', mode: 'legacy', appearance, sourceSize: [32, 48], rootAnchor: [16, 46] };
        const size = imageSize(loaded.get(appearance.spriteUrl));
        // Existing uploads are 128×48 four-cell sheets. Keep the identity's first cell for single-frame compatibility.
        const sourceSize = size[0] === 128 && size[1] === 48 ? [32, 48] : size;
        return { kind: 'single', mode: 'legacy', url: appearance.spriteUrl, appearance, sourceSize, rootAnchor: [sourceSize[0] / 2, sourceSize[1] - 2], frameWidth: sourceSize[0], frameHeight: sourceSize[1], frames: 1 };
      }
      const preset = Number.isInteger(appearance.preset) && appearance.preset >= 1 && appearance.preset <= 12 ? appearance.preset : seat === 'a' ? 1 : 2;
      const motion = await chooseMotion(`wizard:${preset}`, findMotion(request.motionManifest || root.WizardMotion, preset), motionAllowed);
      if (motion) {
        selection.motionManifest[seat] = motion;
        return { kind: 'motion', mode: 'motion', preset, manifest: motion, sourceSize: motion.sourceSize.slice(), rootAnchor: motion.rootAnchor.slice() };
      }
      const formal = visual.formalManifest().wizard[preset - 1];
      if (preset <= 2 && await tryGroup([formal])) return { kind: 'atlas', mode: 'formal', preset, url: formal.url, sourceSize: [96, 96], rootAnchor: formal.anchor.slice(), frameWidth: 96, frameHeight: 96, frames: 8 };
      const urls = visual.asset('wizard', preset);
      if (await tryGroup([spec(urls.hd, 256, 96)])) return { kind: 'atlas', mode: 'hd', preset, url: urls.hd, sourceSize: [64, 96], rootAnchor: [32, 92], frameWidth: 64, frameHeight: 96, frames: 4 };
      if (await tryGroup([spec(urls.legacy, 128, 48)])) return { kind: 'atlas', mode: 'legacy', preset, url: urls.legacy, sourceSize: [32, 48], rootAnchor: [16, 46], frameWidth: 32, frameHeight: 48, frames: 4 };
      return { kind: 'procedural', mode: 'legacy', preset, appearance, sourceSize: [32, 48], rootAnchor: [16, 46] };
    }
    function equippedSpells(seat) {
      const equipped = request.spells && request.spells[seat];
      return Array.isArray(equipped) ? equipped.map(spell => typeof spell === 'string' ? spell : spell && spell.id).filter(id => typeof id === 'string') : [];
    }
    function guardianId(seat) {
      const appearance = request.appearances && request.appearances[seat];
      const id = appearance && appearance.guardian;
      return /^(deer|wolf|fox|owl|hare|otter)$/.test(id) ? id : 'deer';
    }
    async function motionGroup(manifest) {
      if (!manifest) return false;
      try {
        visual.validateMotionManifest(manifest);
        const probes = new Map();
        for (const frame of Object.values(manifest.frames)) if (!probes.has(frame.page)) probes.set(frame.page, frame.rect);
        return !!await tryGroup(manifest.pages.map(page => spec(page.url, page.size[0], page.size[1], { probeRect: probes.get(page.id) })));
      } catch (error) { if (error.name === 'AbortError') throw error; return false; }
    }
    function paintedManifest(key) {
      if (!handpainted) return null;
      const [type, id] = key.split(':');
      if (type === 'spell' && handpainted.spells?.[id]) return handpainted.spells[id];
      if (!sampleGroups.has(key)) return null;
      if (type === 'wizard') return findMotion(handpainted, Number(id));
      return handpainted[type === 'spell' ? 'spells' : 'guardians']?.[id];
    }
    function preferredMotion(key, fallback) {
      const painted = paintedManifest(key);
      try { if (painted) return visual.validateMotionManifest(painted); } catch { /* Try the same identity's existing animation. */ }
      return fallback;
    }
    async function chooseMotion(key, fallback, allowed = true) {
      const painted = paintedManifest(key);
      if (allowed && painted && await motionGroup(painted)) {
        if (!selection.handpainted.loaded.includes(key)) selection.handpainted.loaded.push(key);
        return painted;
      }
      if (artStyle === 'handpainted' && (sampleGroups.has(key) || (key.startsWith('spell:') && handpainted?.spells?.[key.slice(6)])) && !selection.handpainted.fallback.includes(key)) selection.handpainted.fallback.push(key);
      return allowed && await motionGroup(fallback) ? fallback : null;
    }
    async function spellGroups() {
      const collection = request.spellEffects || root.WizardSpellEffects;
      const ids = new Set(['a', 'b'].flatMap(equippedSpells));
      for (const id of ids) {
        const manifest = await chooseMotion(`spell:${id}`, collection?.spells?.[id]);
        if (manifest) selection.spells[id] = { manifest };
      }
    }
    async function guardianGroups() {
      const collection = request.motionManifest || root.WizardMotion;
      const ids = new Set();
      for (const seat of ['a', 'b']) {
        if (equippedSpells(seat).includes('guardian')) ids.add(guardianId(seat));
      }
      for (const id of ids) {
        const manifest = await chooseMotion(`guardian:${id}`, collection?.guardians?.[id]);
        if (manifest) selection.guardians[id] = { manifest };
        else await tryGroup([spec(`${ROOT}guardian-${id}.png`, 144, 32)]);
      }
    }
    async function fireball() {
      if (selection.handpainted.loaded.includes('spell:fireball')) return 'legacy';
      const equipped = request.spells;
      if (equipped && !['a', 'b'].some(seat => Array.isArray(equipped[seat]) && equipped[seat].some(spell => spell === 'fireball' || spell && spell.id === 'fireball'))) return 'legacy';
      const formal = Object.values(visual.formalManifest().fireball);
      if (await tryGroup(formal)) return 'formal';
      return await tryGroup(formal.map(item => spec(item.fallback, item.width, item.height))) ? 'hd' : 'legacy';
    }
    function combinationBytes() {
      const pages = new Map();
      const add = item => pages.set(item.url, item.width * item.height * 4);
      const addManifest = manifest => {
        if (!manifest) return;
        try {
          visual.validateMotionManifest(manifest);
          for (const page of manifest.pages) add({ url: page.url, width: page.size[0], height: page.size[1] });
        } catch { /* Invalid groups are handled by identity-preserving fallbacks. */ }
      };
      for (const item of Object.values(visual.formalManifest().scene)) add(item);
      const collection = request.motionManifest || root.WizardMotion;
      const effects = request.spellEffects || root.WizardSpellEffects;
      for (const seat of ['a', 'b']) {
        const appearance = request.appearances && request.appearances[seat] || {};
        if (appearance.kind !== 'upload') {
          const preset = Number.isInteger(appearance.preset) && appearance.preset >= 1 && appearance.preset <= 12 ? appearance.preset : seat === 'a' ? 1 : 2;
          addManifest(preferredMotion(`wizard:${preset}`, findMotion(collection, preset)));
        }
        const spells = equippedSpells(seat);
        for (const id of spells) addManifest(preferredMotion(`spell:${id}`, effects?.spells?.[id]));
        if (spells.includes('guardian')) {
          const id = guardianId(seat);
          addManifest(preferredMotion(`guardian:${id}`, collection?.guardians?.[id]));
        }
      }
      const paintedFireball = ['a', 'b'].some(seat => equippedSpells(seat).includes('fireball')) && preferredMotion('spell:fireball', null);
      if (!paintedFireball && (!request.spells || ['a', 'b'].some(seat => equippedSpells(seat).includes('fireball')))) {
        for (const item of Object.values(visual.formalManifest().fireball)) add(item);
      }
      return [...pages.values()].reduce((sum, bytes) => sum + bytes, selection.variantBudgetBytes);
    }
    try {
      // A complete pair is budgeted before either character starts decoding.
      const plannedBytes = combinationBytes();
      motionAllowed = plannedBytes <= limit;
      selection.budgetPlan = { plannedBytes, limitBytes: limit, motionAllowed };
      selection.assetMode.scene = await scene();
      for (const seat of ['a', 'b']) selection.actors[seat] = await actor(seat);
      await spellGroups();
      await guardianGroups();
      selection.assetMode.wizard = [selection.actors.a.mode, selection.actors.b.mode];
      selection.assetMode.fireball = await fireball();
      selection.memoryBytes = memoryBytes;
      checkAbort(signal);
      return selection;
    } catch (error) { selection.release(); throw error; }
  }
  return Object.freeze({ prepare });
}));
