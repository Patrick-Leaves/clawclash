'use strict';

// Runs in the page after its original scripts have loaded. The observer attaches
// to promises without replacing them, so callers keep the original continuations.
function installTrace() {
  const trace = window.__liveWaitTrace = {
    active: false, waits: [], loads: [], releases: [], prefetch: [], clock: [], ambiguities: [],
  };
  const now = () => performance.now();
  const pendingFetches = new Map();
  const imageLoads = new WeakMap();
  const bitmapTimes = new WeakMap();
  const lastRelease = new Map();
  let current = null;
  let drawing = null;
  let poolScope = null;
  let launch = null;
  let raf = null;

  const watch = (promise, ok, fail = () => {}) => {
    promise.then(ok, fail).catch(error => trace.ambiguities.push(String(error)));
    return promise;
  };

  const wrappedRaf = window.requestAnimationFrame;
  window.requestAnimationFrame = callback => wrappedRaf.call(window, timestamp => {
    const before = raf;
    raf = timestamp;
    try { callback(timestamp); }
    finally { raf = before; }
  });
  const director = window.WizardDirector;
  window.WizardDirector = { ...director, createPlayback(...args) {
    const playback = director.createPlayback(...args);
    const advance = playback.advance;
    playback.advance = function (dt) {
      const position = advance.call(this, dt);
      if (trace.active) trace.clock.push([raf, dt, position.sceneMs, position.mediaMs]);
      return position;
    };
    return playback;
  } };

  const stageUrls = new Map();
  for (const [group, { stages }] of Object.entries(window.WizardStageIndex.groups)) {
    for (const [stage, spec] of Object.entries(stages)) stageUrls.set(spec.url, [group, stage]);
  }
  const bounded = window.WizardBoundedTransport;
  window.WizardBoundedTransport = { ...bounded, createTransport(options = {}) {
    const fetcher = options.fetch || window.fetch.bind(window);
    const bitmap = options.createImageBitmap || window.createImageBitmap.bind(window);
    const transport = bounded.createTransport({
      ...options,
      fetch(url, init) {
        const matches = pendingFetches.get(url);
        const row = matches?.find(item => item.fetch == null);
        if (!row) return fetcher(url, init);
        if (matches.filter(item => item.fetch == null).length > 1) trace.ambiguities.push(['fetch', url]);
        row.fetch = now();
        return watch(fetcher(url, init), response => {
          row.headers = now();
          row.http = response.status;
          const body = response.body;
          if (!body?.getReader) return;
          const getReader = body.getReader;
          body.getReader = function (...args) {
            const reader = getReader.apply(this, args);
            const read = reader.read;
            reader.read = function (...readArgs) {
              return watch(read.apply(this, readArgs), chunk => {
                if (chunk.done) row.body = now();
              });
            };
            return reader;
          };
        });
      },
      createImageBitmap(...args) {
        const decode = now();
        return watch(bitmap(...args), image => bitmapTimes.set(image, [decode, now()]));
      },
    });
    const measure = kind => (spec, request) => {
      if (!trace.active) return transport[kind](spec, request);
      const image = kind === 'loadImage';
      const row = {
        id: trace.loads.length + 1, url: spec.url, kind: image ? 'image' : 'manifest',
        stage: image ? null : stageUrls.get(spec.url) ?? null,
        bytes: spec.fileBytes, queued: now(),
        speculative: !!request?.yieldForForeground,
        foreground: !image && !request?.yieldForForeground ? current?.generation : undefined,
        poolStart: image ? launch?.at : undefined,
        poolScope: image ? launch?.scope : undefined,
        release: image ? lastRelease.get(spec.url)?.id : undefined,
      };
      trace.loads.push(row);
      const pending = pendingFetches.get(spec.url) || [];
      pendingFetches.set(spec.url, pending);
      pending.push(row);
      function finish(outcome) {
        row.done = now();
        row.outcome = outcome;
        pending.splice(pending.indexOf(row), 1);
        if (!pending.length) pendingFetches.delete(spec.url);
      }
      return watch(transport[kind](spec, request), result => {
        if (image) {
          [row.decode, row.decoded] = bitmapTimes.get(result) || [];
          imageLoads.set(result, row);
        } else if (!row.stage && result.audit?.stage) {
          row.stage = [result.audit.group, result.audit.stage];
        }
        finish('ok');
      }, error => finish(error.name));
    };
    return { ...transport, loadImage: measure('loadImage'), loadJson: measure('loadJson') };
  } };

  const close = ImageBitmap.prototype.close;
  ImageBitmap.prototype.close = function () {
    const result = close.call(this);
    const load = imageLoads.get(this);
    if (trace.active && load) {
      const row = { id: trace.releases.length + 1, url: load.url, load: load.id, at: now(), scope: poolScope };
      trace.releases.push(row);
      lastRelease.set(row.url, row);
    }
    return result;
  };

  const residency = window.WizardFrameResidency;
  window.WizardFrameResidency = { ...residency, createPool(options) {
    const pool = residency.createPool({ ...options, loadImage(spec, request) {
      if (!trace.active) return options.loadImage(spec, request);
      const previous = launch;
      launch = { at: now(), scope: poolScope };
      try { return options.loadImage(spec, request); }
      finally { launch = previous; }
    } });
    const { prepare, prefetch, hasAbandonedForeground } = pool;
    pool.prepare = function (specs, options) {
      if (!trace.active || !current) return prepare(specs, options);
      const row = { at: now() };
      const state = pool.snapshot();
      const wanted = new Map(specs.map(spec => [spec.url, spec]));
      const present = new Map(state.images.filter(image => wanted.has(image.url)).map(image => [image.url, image]));
      row.images = [...wanted].map(([url, spec]) => ({
        url, state: present.get(url)?.status ?? 'absent', abandoned: present.get(url)?.abandoned ?? false,
        decodedBytes: spec.size[0] * spec.size[1] * 4,
      }));
      row.imageBytes = state.imageBytes;
      row.activeLoads = state.activeLoads;
      row.responseBytes = state.responseBytes;
      row.probed = now();
      current.pools.push(row);
      const previous = poolScope;
      poolScope = current.generation;
      try {
        const promise = prepare(specs, options);
        row.returned = now();
        return watch(promise, () => { row.done = now(); }, error => { row.error = error.message; });
      } finally { poolScope = previous; }
    };
    pool.prefetch = function (specs, options) {
      if (!trace.active) return prefetch(specs, options);
      const row = { at: now(), imageBytes: pool.imageBytes, count: specs.length };
      trace.prefetch.push(row);
      const previous = poolScope;
      poolScope = 'prefetch';
      try {
        return watch(prefetch(specs, options), result => {
          row.done = now();
          row.ok = result;
        });
      } finally { poolScope = previous; }
    };
    pool.hasAbandonedForeground = function () {
      const blocked = hasAbandonedForeground();
      if (blocked && trace.active && current) current.cleanup = true;
      return blocked;
    };
    return pool;
  } };

  function subjects(frame, selection) {
    const rows = [];
    function add(kind, id, stage, item, seat) {
      if (!id || !stage) return;
      const staged = kind === 'spell' ? selection.spells[id]?.stages
        : kind === 'guardian' ? selection.guardians[id]?.stages : null;
      const motion = item.motion;
      rows.push({
        kind, id, stage, seat, cast: item.castId, entity: item.entityId ?? item.id, event: item.eventId,
        frame: motion?.id, url: motion?.url, rect: motion?.rect, art: motion?.artStyle,
        stageCached: staged?.has(stage),
      });
    }
    for (const seat of ['a', 'b']) {
      const actor = frame.actors[seat];
      if (actor) add('actor', selection.actors[seat]?.preset, actor.action?.clip || actor.action?.state, actor, seat);
    }
    const game = frame.view.game;
    for (const item of game.guardians) add('guardian', item.guardianId, item.state, item, item.ownerSeat);
    for (const item of game.projectiles) add('spell', item.spell, 'flight', item, item.ownerSeat);
    for (const item of game.zones) add('spell', item.spell, item.spell === 'blast' ? 'flight' : 'status', item, item.ownerSeat);
    for (const item of frame.fx) {
      if (!item.replacedBySpell) add('spell', item.spell, item.stage, item, item.actorSeat);
    }
    return rows;
  }

  const assets = window.WizardAssets;
  window.WizardAssets = { ...assets, prepare(...args) {
    return watch(assets.prepare(...args), selection => {
      trace.selection = { art: selection.artStyle, quality: selection.runtimeQuality, tier: selection.budgetTier };
      const { prepareFrame, acquireReady, commitFrame } = selection;
      selection.prepareFrame = function (frame, options) {
        if (!trace.active) return prepareFrame.call(this, frame, options);
        if (current?.generation !== options.generation) {
          current = { generation: options.generation, start: now(), raf, clock: trace.clock.length - 1,
            tick: frame.tick, attempts: [], pools: [], draws: [] };
          trace.waits.push(current);
        }
        const wait = current;
        const attempt = { at: now(), subjects: subjects(frame, selection) };
        wait.attempts.push(attempt);
        return watch(prepareFrame.call(this, frame, options), prepared => {
          attempt.done = now();
          attempt.status = prepared.status;
          if (prepared.status === 'ready') wait.ready = attempt.done;
        }, error => { attempt.error = error.message; });
      };
      selection.acquireReady = function (frame, options) {
        const hit = acquireReady.call(this, frame, options);
        if (trace.active && hit && current?.generation === options.generation) {
          current.ready = now();
          current.resampleHit = true;
        }
        return hit;
      };
      selection.commitFrame = function (record) {
        if (trace.active && current?.generation === record.generation) {
          drawing = current;
          drawing.submit = now();
          drawing.subjects = subjects(record.frame, selection);
        }
        return commitFrame.call(this, record);
      };
    });
  } };

  const drawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (image, ...coords) {
    const result = drawImage.call(this, image, ...coords);
    if (drawing && this.canvas.id === 'wzPlayCanvas' && this.globalAlpha > 0) {
      const at = now();
      drawing.firstDraw ??= at;
      const load = imageLoads.get(image);
      if (load) drawing.draws.push([load.id, at, coords.length === 8 ? coords.slice(0, 4) : null, this.imageSmoothingEnabled]);
    }
    return result;
  };

  const render = window.WizardRender;
  window.WizardRender = { ...render, createLive(canvas, input, hooks) {
    return render.createLive(canvas, input, {
      ...hooks,
      onFrame(frame) {
        if (trace.active) {
          const at = now();
          trace.first ??= at;
          if (drawing) {
            drawing.painted = at;
            drawing.position = [frame.tick, frame.position.sceneMs, frame.position.mediaMs];
            drawing.events = frame.view.game.events.map(event => event.eventId);
          }
        }
        drawing = null;
        hooks.onFrame?.(frame);
      },
      onFrameMetrics(metrics) {
        if (trace.active && metrics.cold && current?.painted != null) {
          current.nativeWait = metrics.waitMs;
          current = null;
        }
        hooks.onFrameMetrics?.(metrics);
        if (trace.active && window.__resourceQa.liveRuleEnd != null) {
          trace.active = false;
          trace.end = now();
          trace.endpoint = window.__resourceQa.live.state();
        }
      },
    });
  } };
}

module.exports = { installTrace };
