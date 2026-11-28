'use strict';

const assert = require('node:assert/strict');

const prefix = '/games/wizard/resources/';
const imagePath = /^\/games\/wizard\/resources\/(runtime-v1-[a-f0-9]{64})\/frames\/f-\d+x\d+-[a-f0-9]{64}\.png$/;
const cacheControl = 'private, max-age=300';
const observationOptions = { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 };
const MiB = 1024 * 1024;
const publicDir = '../../games/wizard/public/';
const purePaintedIndexes = ['handpainted-samples-index', 'handpainted-expansion-index',
  'handpainted-completion-spells-index', 'handpainted-completion-guardians-index', 'handpainted-completion-presets-index'];

// Use registered exact PNG lengths offline so cancelled requests can contribute to the payload ceiling.
function registeredCachePayloads() {
  return new Map(purePaintedIndexes.map(name => {
    const { resources } = require(publicDir + name);
    assert.ok(Object.keys(resources.groups).length > 0 &&
      Object.keys(resources.groups).every(group => group.startsWith('handpainted-')) &&
      Object.keys(resources.staticImages).length === 0, name + ' 必须是已登记的纯手绘包');
    const { files } = require(publicDir + 'resources/' + resources.version + '/http-whitelist.json');
    return [resources.version, files];
  }));
}

function header(headers, name) {
  return typeof headers[name] === 'string' ? headers[name] :
    Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

function bodyBytes(headers) {
  const value = Number(header(headers, 'content-length'));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

// Observe normal HTTP traffic from outside the page, with no route(), cache override, or page-side entries.
async function observeBrowserImageCache(page, base) {
  const targetPrefix = new URL(base).origin + prefix;
  const cdp = await page.context().newCDPSession(page);
  const inFlight = new Map();
  const requests = [];
  const checkpoints = [];
  const epoch = Date.now();

  cdp.on('Network.requestWillBeSent', ({ requestId, request, wallTime, redirectResponse }) => {
    if (redirectResponse && inFlight.has(requestId)) {
      const previous = inFlight.get(requestId);
      previous.failure = `redirected: ${redirectResponse.status}`;
      inFlight.delete(requestId);
    }
    if (request.method !== 'GET' || !request.url.startsWith(targetPrefix)) return;
    const path = new URL(request.url).pathname;
    if (!imagePath.test(path)) return;
    const row = { path, startedEpochMs: Math.round(wallTime * 1000), completed: false, servedFromCache: false };
    requests.push(row);
    inFlight.set(requestId, row);
  });
  cdp.on('Network.requestServedFromCache', ({ requestId }) => {
    const row = inFlight.get(requestId);
    if (row) row.servedFromCache = true;
  });
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const row = inFlight.get(requestId);
    if (!row) return;
    row.response = {
      status: response.status,
      cacheControl: header(response.headers, 'cache-control') ?? null,
      contentLength: bodyBytes(response.headers),
      fromDiskCache: response.fromDiskCache === true,
      fromPrefetchCache: response.fromPrefetchCache === true,
      fromServiceWorker: response.fromServiceWorker === true,
    };
  });
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const row = inFlight.get(requestId);
    if (!row) return;
    row.completed = true;
    row.transferBytes = encodedDataLength;
    row.finishedEpochMs = Date.now();
    inFlight.delete(requestId);
  });
  cdp.on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
    const row = inFlight.get(requestId);
    if (!row) return;
    row.failure = errorText;
    row.canceled = canceled === true;
    inFlight.delete(requestId);
  });
  await cdp.send('Network.enable', observationOptions);

  return {
    checkpoint(label) {
      assert.equal(typeof label, 'string');
      assert.ok(!checkpoints.some(point => point.label === label), '重复的图片缓存观察位置');
      checkpoints.push({ label, epochMs: Date.now(), requestCount: requests.length, pendingCount: inFlight.size });
    },
    report() {
      return { source: 'chrome-cdp-network-events', observationOptions, attachedEpochMs: epoch, checkpoints, requests };
    },
  };
}

function isSuccess(row) {
  return row.completed && row.response?.status === 200;
}

function isHit(row) {
  return row.response && !row.response.fromServiceWorker && !row.response.fromPrefetchCache &&
    (row.servedFromCache || row.response.fromDiskCache);
}

function totals(requests, registry, startedAt = 0) {
  const firstSuccessfulRequest = new Map();
  const eligible = new Map();
  const potentiallyEligible = new Map();
  const missingLengths = new Set();
  const inconsistentLengths = new Set();
  const result = {
    requests: 0, successful: 0, canceled: 0, failed: 0, pending: 0,
    eligibleSuccessful: 0, cacheHits: 0, repeatCacheHits: 0, zeroTransferCacheHits: 0, diskCacheHits: 0, cachedOutsidePolicy: 0,
    eligibleTransferBytes: 0, eligibleCacheHitBodyBytes: 0, serviceWorkerResponses: 0, prefetchCacheResponses: 0,
    eligibleResponseMismatch: 0, cacheHitsPreviouslySeenBeforeWindow: 0,
  };
  for (const [index, row] of requests.entries()) {
    const inWindow = index >= startedAt;
    let fileBytes;
    if (inWindow) {
      result.requests++;
      const [version, filename] = row.path.slice(prefix.length).split('/frames/');
      fileBytes = registry.get(version)?.['frames/' + filename]?.fileBytes;
      if (Number.isSafeInteger(fileBytes) && fileBytes > 0) potentiallyEligible.set(row.path, fileBytes);
    }
    if (!isSuccess(row)) {
      if (inWindow) {
        if (row.canceled) result.canceled++;
        else if (row.failure || row.completed) result.failed++;
        else result.pending++;
      }
      continue;
    }
    const hit = isHit(row);
    const underPolicy = row.response.cacheControl === cacheControl;
    if (inWindow) {
      result.successful++;
      if (underPolicy !== Number.isSafeInteger(fileBytes) || (underPolicy && fileBytes !== row.response.contentLength)) {
        result.eligibleResponseMismatch++;
      }
      if (row.response.fromServiceWorker) result.serviceWorkerResponses++;
      if (row.response.fromPrefetchCache) result.prefetchCacheResponses++;
      if (hit) {
        result.cacheHits++;
        if (firstSuccessfulRequest.has(row.path)) result.repeatCacheHits++;
        if (firstSuccessfulRequest.get(row.path) < startedAt) result.cacheHitsPreviouslySeenBeforeWindow++;
        if (row.transferBytes === 0) result.zeroTransferCacheHits++;
        if (row.response.fromDiskCache) result.diskCacheHits++;
        if (!underPolicy) result.cachedOutsidePolicy++;
      }
      if (underPolicy) {
        result.eligibleSuccessful++;
        result.eligibleTransferBytes += row.transferBytes ?? 0;
        if (hit) result.eligibleCacheHitBodyBytes += row.response.contentLength ?? 0;
        if (row.response.contentLength === null) missingLengths.add(row.path);
        else if (eligible.has(row.path) && eligible.get(row.path) !== row.response.contentLength) inconsistentLengths.add(row.path);
        else eligible.set(row.path, row.response.contentLength);
      }
    }
    if (!firstSuccessfulRequest.has(row.path)) firstSuccessfulRequest.set(row.path, index);
  }
  const unmeasured = [...missingLengths].filter(path => !eligible.has(path));
  return { ...result, distinctEligibleImages: eligible.size + unmeasured.length,
    distinctEligibleBodyBytes: [...eligible.values()].reduce((total, bytes) => total + bytes, 0),
    distinctAttemptedEligibleImages: potentiallyEligible.size,
    distinctAttemptedEligibleBodyBytes: [...potentiallyEligible.values()].reduce((total, bytes) => total + bytes, 0),
    unknownLengthImages: unmeasured.length, inconsistentLengthImages: inconsistentLengths.size };
}

function summarizeBrowserImageCache(observation, appModeledTotalMiB) {
  assert.equal(observation?.source, 'chrome-cdp-network-events');
  const { requests, checkpoints } = observation;
  const registry = registeredCachePayloads();
  const measured = totals(requests, registry);
  const windows = checkpoints.map((point, index) => ({
    ...point,
    sincePrevious: totals(requests.slice(0, point.requestCount), registry, checkpoints[index - 1]?.requestCount ?? 0),
    cumulative: totals(requests.slice(0, point.requestCount), registry),
  }));
  const completeBodyScope = measured.unknownLengthImages === 0 && measured.inconsistentLengthImages === 0 &&
    measured.eligibleResponseMismatch === 0;
  const estimatedTotalWithEncodedPayloadMiB = Number.isFinite(appModeledTotalMiB) && completeBodyScope
    ? appModeledTotalMiB + measured.distinctAttemptedEligibleBodyBytes / MiB : null;
  return { ...measured, windows, completeBodyScope, appModeledTotalMiB,
    estimatedTotalWithEncodedPayloadMiB, eligibleResponseMaxAgeSeconds: 300,
    actualChromeCacheMemoryBytes: null, actualChromeCacheDiskBytes: null };
}

module.exports = { observeBrowserImageCache, summarizeBrowserImageCache };
