'use strict';

// The ordinary player still owns loading, validation, rendering and budgets.
async function attachResourceTrace(page) {
  await page.evaluate(() => {
    const trace = window.__causeTrace;
    const { loads, json, evictions, prefetch } = trace.resources;
    const stamp = () => performance.now();
    const resident = new WeakMap();
    const bitmapPhases = new WeakMap();
    const transportApi = window.WizardBoundedTransport;
    const residencyApi = window.WizardFrameResidency;
    const address = input => new URL(typeof input === 'string' ? input : input.url ?? input.href, location.href).href;

    window.WizardBoundedTransport = { ...transportApi, createTransport(options = {}) {
      const fetcher = options.fetch ?? window.fetch.bind(window);
      const bitmap = options.createImageBitmap ?? window.createImageBitmap.bind(window);
      const pendingByUrl = new Map();

      async function measuredFetch(input, init) {
        const pending = pendingByUrl.get(address(input));
        const row = pending?.find(item => item.fetchAt === undefined);
        if (!row) return fetcher(input, init);
        row.fetchAt = stamp();
        const response = await fetcher(input, init);
        row.headersAt = stamp();
        row.status = response.status;
        const body = response.body;
        if (typeof body?.getReader === 'function') {
          const getReader = body.getReader;
          body.getReader = function (...args) {
            const reader = getReader.apply(this, args);
            const read = reader.read;
            reader.read = async function (...readArgs) {
              const chunk = await read.apply(this, readArgs);
              if (chunk.done) row.bodyAt = stamp();
              else row.bodyBytes += chunk.value.byteLength;
              return chunk;
            };
            return reader;
          };
        }
        return response;
      }

      async function measuredBitmap(blob, ...args) {
        const bitmapAt = stamp();
        const image = await bitmap(blob, ...args);
        bitmapPhases.set(image, { bitmapAt, bitmapDoneAt: stamp() });
        return image;
      }

      const transport = transportApi.createTransport({
        ...options, fetch: measuredFetch, createImageBitmap: measuredBitmap,
      });
      async function measure(spec, requestOptions, kind) {
        const isImage = kind === 'image';
        const identity = { url: spec.url, fileBytes: spec.fileBytes,
          decodedBytes: spec.decodedBytes ?? (isImage ? spec.size[0] * spec.size[1] * 4 : null) };
        const row = trace.active ? {
          ...identity, speculative: typeof requestOptions?.yieldForForeground === 'function',
          queuedAt: stamp(), bodyBytes: 0,
        } : null;
        const key = row ? address(spec.url) : null;
        let pending;
        if (row) {
          pending = pendingByUrl.get(key) ?? [];
          pending.push(row);
          pendingByUrl.set(key, pending);
          (isImage ? loads : json).push(row);
        }
        try {
          const result = await (isImage ? transport.loadImage(spec, requestOptions) : transport.loadJson(spec, requestOptions));
          if (row) {
            row.outcome = 'ok';
            if (isImage && row.fetchAt === undefined) row.reusedPng = true;
          }
          if (isImage) {
            const image = result.image ?? result;
            resident.set(image, identity);
            if (row) Object.assign(row, bitmapPhases.get(image));
            bitmapPhases.delete(image);
          }
          return result;
        } catch (error) {
          if (row) row.outcome = error.name === 'AbortError' ? 'aborted' : 'error';
          throw error;
        } finally {
          if (row) {
            row.doneAt = stamp();
            pending.splice(pending.indexOf(row), 1);
            if (!pending.length) pendingByUrl.delete(key);
          }
        }
      }
      return { ...transport,
        loadImage: (spec, requestOptions) => measure(spec, requestOptions, 'image'),
        loadJson: (spec, requestOptions) => measure(spec, requestOptions, 'json'),
      };
    } };

    const closeBitmap = ImageBitmap.prototype.close;
    ImageBitmap.prototype.close = function (...args) {
      const result = closeBitmap.apply(this, args);
      const identity = resident.get(this);
      if (identity) {
        if (trace.active) evictions.push({ ...identity, at: stamp() });
        resident.delete(this);
      }
      return result;
    };

    window.WizardFrameResidency = { ...residencyApi, createPool(options) {
      const pool = residencyApi.createPool(options);
      const fetchAhead = pool.prefetch;
      pool.prefetch = async function (specs, requestOptions) {
        if (!trace.active) return fetchAhead(specs, requestOptions);
        const startAt = stamp();
        // Playback attempts prefetch at most once per media bucket. The
        // separate ready-frame path doesn't copy any pool diagnostics.
        const state = pool.snapshot();
        const existing = new Set(state.images.map(image => image.url));
        const unique = new Map(specs.map(spec => [spec.url, spec.decodedBytes ?? spec.size[0] * spec.size[1] * 4]));
        let specBytes = 0, missingBytes = 0;
        for (const [url, bytes] of unique) {
          specBytes += bytes;
          if (!existing.has(url)) missingBytes += bytes;
        }
        const row = { startAt, imageBytes: state.imageBytes, maxBytes: state.maxBytes, specBytes, missingBytes,
          activeLoads: state.activeLoads, requestCount: state.requestCount };
        prefetch.push(row);
        try {
          const result = await fetchAhead(specs, requestOptions);
          row.outcome = result ? 'ok' : 'declined';
          const reclaim = requestOptions?.reclaimIdle;
          const reclaimable = reclaim ? (state.encodedBytes ?? 0) + state.images
            .filter(image => image.status === 'ready' && !image.leaseCount && !image.waiterCount && !unique.has(image.url))
            .reduce((sum, image) => sum + image.decodedBytes, 0) : 0;
          row.headroomBlocked = !result && missingBytes > 0 && !state.activeLoads && !state.requestCount
            && state.imageBytes + missingBytes - reclaimable > state.maxBytes - 8 * 1024 * 1024;
          return result;
        } catch (error) {
          row.outcome = 'error';
          throw error;
        } finally { row.doneAt = stamp(); }
      };
      return pool;
    } };
  });
}

module.exports = { attachResourceTrace };
