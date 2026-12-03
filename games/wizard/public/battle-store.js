(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.WizardBattleStore = factory(root);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const RESOURCE = /^\/games\/wizard\/resources\/runtime-v1-[a-f0-9]{64}\/(?:groups\/[a-z0-9_-]+\.json|stages\/[a-z0-9_-]+\/[a-z0-9_-]+\.json|frames\/f-\d+x\d+-[a-f0-9]{64}\.png|hall\/hall-[0-3]-[a-f0-9]{64}\.webp)$/;
  const LEGACY_HALL = /^\/games\/wizard\/sprites\/hall-handpainted-[0-3]\.png$/;
  const SHA256 = /^[a-f0-9]{64}$/;
  const NAMESPACE = /^wizard-battle-(?:[a-z0-9-]{1,64}-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const aborted = () => Object.assign(new Error('Battle preparation aborted'), { name: 'AbortError' });

  function checkDescriptor(spec) {
    if (!(RESOURCE.test(spec?.url) || LEGACY_HALL.test(spec?.url)) || !SHA256.test(spec.sha256)
      || !Number.isSafeInteger(spec.fileBytes) || spec.fileBytes <= 0 || spec.allowShort) {
      throw new Error('Invalid battle resource descriptor');
    }
  }

  function matches(left, right) {
    return left.sha256 === right.sha256 && left.fileBytes === right.fileBytes;
  }

  async function acquireLock(locks, key) {
    if (!locks?.request) return null;
    let unlock;
    const holding = new Promise(resolve => { unlock = resolve; });
    const acquired = new Promise((resolve, reject) => {
      locks.request(key, {}, () => {
        resolve();
        return holding;
      }).catch(reject);
    });
    await acquired;
    return unlock;
  }

  async function reclaimAbandoned(cacheStorage, locks, current) {
    if (!locks?.request || !cacheStorage.keys) return;
    for (const key of await cacheStorage.keys()) {
      if (key === current || !NAMESPACE.test(key)) continue;
      // The owner holds this browser lock for its entire CacheStorage lifetime.
      await locks.request(key, { ifAvailable: true }, lock => {
        if (lock) return cacheStorage.delete(key);
      });
    }
  }

  async function open({ sessionId, signal, cacheStorage = root.caches, locks = root.navigator?.locks } = {}) {
    if (signal?.aborted) throw aborted();
    if (!cacheStorage?.open || !cacheStorage?.delete || !root.crypto?.randomUUID) {
      throw new Error('Local battle storage unavailable');
    }
    if (sessionId !== undefined && !/^[a-z0-9-]{1,64}$/i.test(sessionId)) throw new Error('Invalid battle session ID');
    const key = 'wizard-battle-' + (sessionId ? sessionId + '-' : '') + root.crypto.randomUUID();
    const unlock = await acquireLock(locks, key);
    let cache;
    try {
      await reclaimAbandoned(cacheStorage, locks, key);
      if (signal?.aborted) throw aborted();
      cache = await cacheStorage.open(key);
    } catch (error) {
      unlock?.();
      throw error;
    }
    const files = new Map(), writes = new Map();
    let sealed = false, closing = null, storedBytes = 0;

    function check() {
      if (closing || signal?.aborted) throw aborted();
    }

    function close() {
      if (!closing) {
        signal?.removeEventListener('abort', abort);
        closing = Promise.allSettled(writes.values()).then(() => cacheStorage.delete(key)).then(() => {
          files.clear();
          storedBytes = 0;
        }).finally(() => unlock?.());
      }
      return closing;
    }

    function abort() { void close().catch(() => {}); }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      await close();
      throw aborted();
    }

    function has(spec) {
      check();
      checkDescriptor(spec);
      const existing = files.get(spec.url);
      if (existing && !matches(existing, spec)) throw new Error('Conflicting local battle resource');
      return !!existing;
    }

    async function putVerified(spec, response) {
      check();
      checkDescriptor(spec);
      if (sealed) throw new Error('Battle resources already sealed');
      if (!response?.ok || !response.body || response.headers.get('content-length') !== String(spec.fileBytes)) {
        throw new Error('Invalid verified battle response');
      }
      if (has(spec)) return;
      if (writes.has(spec.url)) throw new Error('Concurrent battle resource write');
      const stored = { sha256: spec.sha256, fileBytes: spec.fileBytes };
      const writing = cache.put(spec.url, response);
      writes.set(spec.url, writing);
      try {
        await writing;
        check();
        files.set(spec.url, stored);
        storedBytes += stored.fileBytes;
      } finally {
        writes.delete(spec.url);
      }
    }

    async function seal(descriptors) {
      check();
      const urls = new Set();
      for (const spec of descriptors) {
        if (!has(spec)) throw new Error('Battle resource set incomplete: ' + spec.url);
        urls.add(spec.url);
      }
      if (writes.size || urls.size !== files.size) throw new Error('Battle resource set incomplete or inconsistent');
      sealed = true;
    }

    async function read(spec) {
      if (!has(spec)) {
        if (sealed) throw new Error('Missing local battle resource: ' + spec.url);
        return undefined;
      }
      const response = await cache.match(spec.url);
      if (closing || signal?.aborted) {
        if (response?.body) await response.body.cancel();
        throw aborted();
      }
      if (!response) throw new Error('Missing local battle resource: ' + spec.url);
      return response;
    }

    const snapshot = () => ({ files: files.size, storedBytes, sealed, closing: !!closing });
    return Object.freeze({ has, putVerified, seal, read, close, snapshot });
  }

  return Object.freeze({ open });
}));
