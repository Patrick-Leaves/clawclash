(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WizardFrameResidency = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MiB = 1048576;
  const LIMITS = Object.freeze({
    imageBytes: 24 * MiB,
    variantBytes: 2 * MiB,
    responseBytes: 2 * MiB,
    auxiliaryJsBytes: 48 * MiB,
    totalBytes: 192 * MiB,
  });
  const PREFETCH_HEADROOM = 8 * MiB;
  const RECENT_FRAME_WINDOW = 120;
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  function normalize(spec) {
    if (!spec || typeof spec.url !== 'string' || !spec.url) throw new Error('image URL required');
    if (!Array.isArray(spec.size) || spec.size.length !== 2 || !spec.size.every(n => integer(n) && n > 0)) {
      throw new Error(`known image size required: ${spec.url}`);
    }
    const decodedBytes = spec.size[0] * spec.size[1] * 4;
    if (!integer(decodedBytes) || (spec.decodedBytes !== undefined && spec.decodedBytes !== decodedBytes)) {
      throw new Error(`invalid decoded size: ${spec.url}`);
    }
    if (!integer(spec.compressedBytes) || spec.compressedBytes <= 0) throw new Error(`known input bound required: ${spec.url}`);
    return Object.freeze({ ...spec, size: Object.freeze(spec.size.slice()), decodedBytes });
  }
  function same(a, b) {
    return a.size[0] === b.size[0] && a.size[1] === b.size[1] && a.compressedBytes === b.compressedBytes
      && a.sha256 === b.sha256;
  }
  function unique(specs) {
    if (!Array.isArray(specs)) throw new Error('image specs must be an array');
    const result = new Map();
    for (const input of specs) {
      const s = normalize(input), old = result.get(s.url);
      if (old && !same(old, s)) throw new Error(`conflicting image metadata: ${s.url}`);
      result.set(s.url, s);
    }
    return [...result.values()];
  }

  // loadImage(spec, {signal,inputLimitBytes}) must bound *all* retained compressed
  // input by inputLimitBytes, validate headers before decode, and settle only after
  // transport/blob/decode input cleanup. Abort alone is not cleanup acknowledgement.
  // Resolve an image or {image,dispose}; dimensions are checked here. Rejection must
  // dispose any unreturned image. No DOM loader is implicit; Task3 supplies transport.
  function createPool({ maxBytes = LIMITS.imageBytes, maxConcurrent = 2, maxResponseBytes = LIMITS.responseBytes,
    prefetchHeadroomBytes = PREFETCH_HEADROOM, timeoutMs = 15000, loadImage, onState } = {}) {
    if (!integer(maxBytes) || maxBytes <= 0 || maxBytes > LIMITS.imageBytes
      || !integer(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 2
      || !integer(maxResponseBytes) || maxResponseBytes <= 0 || maxResponseBytes > LIMITS.responseBytes
      || !integer(prefetchHeadroomBytes) || prefetchHeadroomBytes > PREFETCH_HEADROOM
      || !integer(timeoutMs) || timeoutMs <= 0) throw new Error('invalid pool limits');
    if (typeof loadImage !== 'function') throw new Error('bounded loadImage adapter required');
    const entries = new Map(), requests = new Set(), leases = new Map();
    let destroyed = false, clock = 0, activeLoads = 0, responseBytes = 0;
    let imageBytes = 0, peakImageBytes = 0, peakResponseBytes = 0;
    let speculation = null;
    let visibleFrame = 0;
    function snapshot() {
      let pendingBytes = 0, readyBytes = 0, coldBytes = 0, leasedBytes = 0;
      const images = [];
      for (const e of entries.values()) {
        const bytes = e.spec.decodedBytes;
        if (e.status !== 'ready') pendingBytes += bytes;
        else { readyBytes += bytes; if (!e.refs && !e.users.size) coldBytes += bytes; }
        if (e.refs) leasedBytes += bytes;
        images.push({ url: e.spec.url, size: e.spec.size.slice(), decodedBytes: bytes,
          compressedBytes: e.spec.compressedBytes, status: e.status, abandoned: e.abandoned,
          leaseCount: e.refs, waiterCount: e.users.size });
      }
      return { destroyed, imageBytes, readyBytes, pendingBytes, coldBytes, leasedBytes, responseBytes,
        activeLoads, leaseCount: leases.size, requestCount: requests.size, peakImageBytes, peakResponseBytes,
        maxBytes, maxConcurrent, maxResponseBytes, images };
    }
    function emit() {
      peakImageBytes = Math.max(peakImageBytes, imageBytes);
      peakResponseBytes = Math.max(peakResponseBytes, responseBytes);
      if (typeof onState === 'function') { try { onState(snapshot()); } catch (_) { /* observers cannot own allocations */ } }
    }
    function dispose(result) {
      if (!result) return true;
      try {
        let outcome;
        if (result.image && typeof result.dispose === 'function') outcome = result.dispose();
        else {
          const img = result.image || result;
          if (typeof img.close === 'function') outcome = img.close();
          else if ('src' in img) { img.onload = null; img.onerror = null; img.src = ''; }
          else return false;
        }
        // This interface acknowledges synchronous disposal only. A promise cannot
        // release the reservation, even if it eventually fulfills. Observe its
        // rejection so an invalid adapter cannot produce an unhandled rejection.
        if (outcome != null && typeof outcome.then === 'function') {
          Promise.resolve(outcome).catch(() => {});
          return false;
        }
        return true;
      } catch (_) { return false; }
    }
    function remove(e) {
      clearTimeout(e.timer);
      if (!dispose(e.result)) { e.status = 'release-failed'; return false; }
      if (entries.get(e.spec.url) === e) {
        entries.delete(e.spec.url);
        imageBytes -= e.spec.decodedBytes;
      }
      e.result = null; e.image = null;
      return true;
    }
    function orphan(e) {
      if (e.users.size || e.refs) return;
      if (e.status === 'queued') remove(e);
      else if (e.status === 'loading') {
        e.abandoned = true; clearTimeout(e.timer); e.controller.abort();
      } else if (destroyed) remove(e);
    }
    function detach(r) {
      requests.delete(r); r.signal?.removeEventListener('abort', r.abort);
      for (const e of r.entries) e.users.delete(r);
      for (const e of r.entries) orphan(e);
    }
    function reject(r, error) { detach(r); r.reject(error); }
    function hold(list, generation, speculative = false) {
      const lease = Object.freeze({});
      const images = new Map();
      if (!speculative) visibleFrame++;
      for (const e of list) {
        e.refs++;
        e.used = ++clock;
        if (!speculative) {
          if (e.visibleAt && (e.visibleAt < visibleFrame - 1 || e.reusedAt)) e.reusedAt = visibleFrame;
          e.visibleAt = visibleFrame;
        }
        images.set(e.spec.url, e.image);
      }
      leases.set(lease, { entries: list, generation });
      return { images, lease };
    }
    function readyRequests() {
      for (const r of [...requests]) {
        if (r.entries.every(e => e.status === 'ready')) {
          const result = hold(r.entries, r.generation, r.speculative); detach(r); r.resolve(result);
        }
      }
    }
    function failEntry(e, error) {
      // A caller may leave immediately; a running loader still owns its reservation.
      for (const r of [...e.users]) reject(r, error);
    }
    function settled(e, result, error) {
      clearTimeout(e.timer); activeLoads--; responseBytes -= e.spec.compressedBytes;
      e.speculation = null;
      if (!error && !e.abandoned && !destroyed) {
        const img = result?.image || result;
        const w = img?.naturalWidth ?? img?.width, h = img?.naturalHeight ?? img?.height;
        if (w !== e.spec.size[0] || h !== e.spec.size[1]) error = new Error(`image dimensions mismatch: ${e.spec.url}`);
        else { e.result = result; e.image = img; e.status = 'ready'; e.used = ++clock; }
      }
      if (error || e.abandoned || destroyed) {
        e.result = result; failEntry(e, error || new Error('image load cancelled')); remove(e);
      } else readyRequests();
      emit(); pump();
    }
    function speculativeOnly(e) {
      if (!e?.speculation || e.status !== 'loading' || e.refs) return false;
      for (const request of e.users) if (request.signal !== e.speculation.controller.signal) return false;
      return true;
    }
    function yieldImage(e) {
      if (!speculativeOnly(e) || e.speculation.controller.signal.aborted) return false;
      e.speculation.controller.abort();
      return true;
    }
    function pump() {
      if (destroyed) return;
      for (const e of entries.values()) {
        if (activeLoads >= maxConcurrent) break;
        if (e.status !== 'queued' || responseBytes + e.spec.compressedBytes > maxResponseBytes) continue;
        e.status = 'loading'; activeLoads++; responseBytes += e.spec.compressedBytes;
        e.controller = new AbortController();
        e.timer = setTimeout(() => { failEntry(e, new Error(`image timeout: ${e.spec.url}`)); emit(); pump(); }, timeoutMs);
        emit();
        let operation;
        try { operation = loadImage(e.spec, { signal: e.controller.signal, inputLimitBytes: e.spec.compressedBytes,
          yieldForForeground: e.speculation ? () => yieldImage(e) : undefined }); }
        catch (error) { operation = Promise.reject(error); }
        e.done = Promise.resolve(operation).then(result => settled(e, result), error => settled(e, null, error));
      }
      const speculativeEntry = speculation?.entry;
      if (speculativeOnly(speculativeEntry)) {
        // A foreground load might fit the decoded cache but need this slot
        // or compressed input. Keep the reservation until the adapter settles.
        for (const waiting of entries.values()) {
          if (waiting.status === 'queued' && waiting.users.size
            && waiting.spec.compressedBytes <= maxResponseBytes - responseBytes + speculativeEntry.spec.compressedBytes) {
            yieldImage(speculativeEntry);
            break;
          }
        }
      }
    }
    function validate(specs, allowAbandoned = false) {
      if (destroyed) throw new Error('pool destroyed');
      const list = unique(specs);
      for (const s of list) {
        if (s.compressedBytes > maxResponseBytes) throw new Error(`input capacity exceeded: ${s.url}`);
        const e = entries.get(s.url);
        // The synchronous probe must not turn outstanding cancellation cleanup
        // into a fatal render error. Asynchronous prepare still requires cleanup.
        if (allowAbandoned && e?.abandoned && e.status === 'loading') continue;
        if (e && (!same(e.spec, s) || e.abandoned || e.status === 'release-failed')) {
          throw new Error(`conflicting, cancelled or failed cleanup image metadata: ${s.url}`);
        }
      }
      return list;
    }
    function acquireReady(specs, { generation, signal } = {}) {
      const list = validate(specs, true);
      if (signal?.aborted) return null;
      const found = list.map(s => entries.get(s.url));
      if (found.some(e => !e || e.status !== 'ready')) return null;
      const result = hold(found, generation); emit(); return result;
    }
    function afterCleanup(entry, signal) {
      return new Promise((resolve, reject) => {
        const abort = () => finish(new Error('image request aborted'));
        const timer = setTimeout(() => finish(new Error('Image cleanup not confirmed before timeout')), timeoutMs);
        function finish(error) {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve();
        }
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        entry.done.then(() => finish(), finish);
      });
    }
    function idleEntries(wanted) {
      return [...entries.values()].filter(e => e.status === 'ready' && !e.refs && !e.users.size && !wanted.has(e.spec.url));
    }
    function prioritizeIdle(cold) {
      const recent = e => e.reusedAt > 0 && visibleFrame - e.reusedAt <= RECENT_FRAME_WINDOW;
      return cold.sort((a, b) => Number(recent(a)) - Number(recent(b)) || a.used - b.used);
    }
    function prepare(specs, options = {}) {
      try {
        const { signal, generation } = options;
        const spare = signal && signal === speculation?.controller.signal;
        const list = validate(specs, !spare);
        if (signal?.aborted) throw new Error('image request aborted');
        const reclaim = spare && speculation.reclaimIdle;
        const wanted = reclaim ? speculation.wanted : new Set(list.map(s => s.url));
        const abandoned = list.map(s => entries.get(s.url)).find(e => e?.abandoned && e.done);
        if (abandoned) return afterCleanup(abandoned, signal).then(() => prepare(specs, options));
        const extra = list.reduce((sum, s) => sum + (entries.has(s.url) ? 0 : s.decodedBytes), 0);
        if (spare && !reclaim && imageBytes + extra > maxBytes - prefetchHeadroomBytes) return Promise.resolve(null);
        let required = imageBytes + extra - maxBytes;
        const cold = reclaim || (!spare && required > 0) ? idleEntries(wanted) : [];
        const reclaimable = cold.reduce((sum, e) => sum + e.spec.decodedBytes, 0);
        if (reclaim && required + prefetchHeadroomBytes > reclaimable) return Promise.resolve(null);
        if (required > reclaimable) {
          // Only unrelated speculation may be preempted. A shared decode keeps
          // its foreground waiters and its input/decoded reservations.
          const item = [...entries.values()].find(e => speculativeOnly(e) && !wanted.has(e.spec.url));
          if (!spare && item && required <= reclaimable + item.spec.decodedBytes) {
            yieldImage(item);
            return afterCleanup(item, signal).then(() => prepare(specs, options));
          }
          throw new Error('image capacity exceeded');
        }
        if (required > 0) for (const e of prioritizeIdle(cold)) {
          if (required <= 0) break;
          if (remove(e)) required -= e.spec.decodedBytes;
        }
        if (imageBytes + extra > maxBytes) throw new Error('image capacity exceeded after failed cleanup');
        const frameEntries = list.map(s => {
          let e = entries.get(s.url);
          if (!e) {
            e = { spec: s, status: 'queued', users: new Set(), refs: 0, used: ++clock, abandoned: false,
              speculation: spare ? speculation : null, speculativeOrigin: !!spare };
            entries.set(s.url, e);
            imageBytes += s.decodedBytes;
            if (spare) speculation.entry = e;
          }
          return e;
        });
        return new Promise((resolve, rejectPromise) => {
          const r = { entries: frameEntries, signal, generation, speculative: !!spare, resolve, reject: rejectPromise };
          r.abort = () => { reject(r, new Error('image request aborted')); emit(); pump(); };
          requests.add(r); frameEntries.forEach(e => e.users.add(r));
          signal?.addEventListener('abort', r.abort, { once: true });
          readyRequests(); emit(); pump();
        });
      } catch (error) { return Promise.reject(error); }
    }
    async function prefetch(specs, { signal, canStart = () => true, reclaimIdle = false } = {}) {
      if (speculation || destroyed || activeLoads || requests.size || signal?.aborted || !canStart()) return false;
      const work = { controller: new AbortController(), reclaimIdle };
      const abort = () => work.controller.abort();
      speculation = work;
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const upcoming = validate(specs);
        const needed = upcoming.filter(spec => !entries.has(spec.url));
        const bytes = needed.reduce((sum, spec) => sum + spec.decodedBytes, 0);
        if (!needed.length) return false;
        work.wanted = new Set(upcoming.map(spec => spec.url));
        // Foreground room includes idle images that it can reclaim safely.
        const reclaimable = reclaimIdle ? idleEntries(work.wanted).reduce((sum, entry) => sum + entry.spec.decodedBytes, 0) : 0;
        if (imageBytes + bytes - reclaimable > maxBytes - prefetchHeadroomBytes) return false;
        for (const spec of needed) {
          // Admit a single image at a time. A foreground request may join that
          // image or start immediately, but any remaining speculative images yield.
          if (work.controller.signal.aborted || activeLoads || requests.size || !canStart()) return false;
          const result = await prepare([spec], { signal: work.controller.signal });
          if (!result) return false;
          result.images.clear();
          releaseLease(result.lease);
        }
        return !work.controller.signal.aborted;
      } catch {
        return false;
      } finally {
        signal?.removeEventListener('abort', abort);
        speculation = null;
      }
    }
    function releaseLease(lease) {
      const record = leases.get(lease); if (!record) return;
      leases.delete(lease);
      for (const e of record.entries) { e.refs--; e.used = ++clock; orphan(e); }
      emit();
    }
    function cancel(generation) {
      for (const r of [...requests]) if (r.generation === generation) reject(r, new Error('image generation cancelled'));
      for (const [lease, r] of leases) if (r.generation === generation) releaseLease(lease);
      emit(); pump();
    }
    function trim() {
      for (const entry of entries.values()) {
        if (entry.status === 'ready' && !entry.refs && !entry.users.size) remove(entry);
      }
      emit();
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const r of [...requests]) reject(r, new Error('pool destroyed'));
      for (const lease of [...leases.keys()]) releaseLease(lease);
      for (const e of [...entries.values()]) orphan(e);
      emit();
    }
    emit();
    function hasAbandonedForeground() {
      for (const entry of entries.values()) if (entry.abandoned && !entry.speculativeOrigin) return true;
      return false;
    }
    return { prepare, prefetch, acquireReady, releaseLease, cancel, trim, snapshot, destroy, hasAbandonedForeground,
      get imageBytes() { return imageBytes; } };
  }

  // resources is a bounded URL->page-metadata Map or descriptor array supplied by
  // the caller's selected groups. Static/fallback/upload/compatibility branches
  // must be passed explicitly; the collector neither guesses sizes nor scans a library.
  function collectFrameImages(frame, { resources = [], stageResources, staticImages = [], compatibilityImages = [] } = {}) {
    const metadata = resources instanceof Map ? resources : new Map(resources.map(s => [s.url, s]));
    const selected = [], seen = new Set();
    function motion(item) {
      const m = item?.motion;
      if (!m || seen.has(m)) return;
      seen.add(m);
      const descriptor = metadata.get(m.url) || stageResources?.get(m.url);
      if (!descriptor) throw new Error(`missing image metadata: ${m.url}`);
      selected.push(descriptor);
    }
    motion(frame?.actors?.a); motion(frame?.actors?.b);
    motion(frame?.view?.me); motion(frame?.view?.opponent);
    for (const name of ['projectiles', 'zones', 'guardians']) for (const item of frame?.view?.game?.[name] || []) motion(item);
    for (const item of frame?.fx || []) motion(item);
    return unique([...selected, ...staticImages, ...compatibilityImages]);
  }
  function measureResidencyBudget({ imageBytes, variantBytes, canvasPixels, metadataBytes, responseBytes, profile = 'compact' } = {}) {
    const values = { imageBytes, variantBytes, canvasPixels, metadataBytes, responseBytes };
    const issues = [];
    for (const [name, value] of Object.entries(values)) {
      if (!integer(value) || (name === 'canvasPixels' && value === 0)) { issues.push(`unknown or invalid ${name}`); values[name] = null; }
    }
    const items = { imageBytes: values.imageBytes, variantBytes: values.variantBytes,
      canvasBytes: values.canvasPixels === null ? null : values.canvasPixels * 4,
      metadataBytes: values.metadataBytes, responseBytes: values.responseBytes };
    // The existing variant cache always owns a two-MiB budget reservation,
    // including when currently empty; its modeled graphics copy reserves the same.
    const reservations = { variantBytes: LIMITS.variantBytes };
    const graphicsCopies = { imageBytes: items.imageBytes, canvasBytes: items.canvasBytes, variantBytes: reservations.variantBytes };
    const known = !Object.values(items).includes(null);
    const totalBytes = known ? Object.values(items).reduce((a, b) => a + b, 0) - items.variantBytes + reservations.variantBytes
      + Object.values(graphicsCopies).reduce((a, b) => a + b, 0) : null;
    for (const [name, limit] of Object.entries({ imageBytes: LIMITS.imageBytes, variantBytes: LIMITS.variantBytes,
      metadataBytes: LIMITS.auxiliaryJsBytes, responseBytes: LIMITS.responseBytes })) {
      if (values[name] !== null && values[name] > limit) issues.push(`${name} exceeds ${limit}`);
    }
    const profiles = {};
    for (const [name, limits] of Object.entries({ compact: [LIMITS.totalBytes, 3686400], standard: [LIMITS.totalBytes, 8294400] })) {
      const reasons = issues.slice();
      if (values.canvasPixels !== null && values.canvasPixels > limits[1]) reasons.push('canvasPixels exceeds profile');
      if (totalBytes !== null && totalBytes > limits[0]) reasons.push('total exceeds profile');
      profiles[name] = { limitBytes: limits[0], maxCanvasPixels: limits[1], pass: reasons.length === 0,
        headroomBytes: totalBytes === null ? null : limits[0] - totalBytes, issues: reasons };
    }
    const selected = profiles[profile];
    if (!selected) issues.push('unknown profile');
    return { profile, items, reservations, graphicsCopies, totalBytes, profiles, pass: !!selected?.pass,
      headroomBytes: selected?.headroomBytes ?? null, issues: selected ? selected.issues : issues };
  }
  return { createPool, collectFrameImages, measureResidencyBudget, LIMITS };
});
