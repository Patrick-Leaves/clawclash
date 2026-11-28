'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual: same } = require('node:util');
const { gunzipSync } = require('node:zlib');
const full = require('../巫师对决全量手绘_2026-11-26/performance-summary.cjs');
const { summarizeBrowserImageCache } = require('./browser-image-cache.cjs');

const archive = path.join(__dirname, 'raw', 'formal');
const candidate = '5ce196b49a5d69f9a68085a0341d7f23e158c0e8';
const unpack = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const finalShort = unpack(path.join(__dirname, 'raw', 'final.json.gz'));

function assessCache(record, mode, modeledTotalMiB) {
  const repeated = mode === 'repeated';
  const row = repeated ? record.rows?.[0] : record.cases?.[0];
  const evidence = summarizeBrowserImageCache(row?.browserImageCache, modeledTotalMiB);
  const native = repeated ? row.native : record.native;
  const { apiFixtureTransport, browserRouting, resourceRoutesSha256 } = native;
  const expectedMarks = repeated
    ? [1, 2, 3].flatMap(game => ['before', 'end', 'exit'].map(phase => `game-${game}-${phase}`))
    : ['before-play', 'after-play', 'after-exit'];
  const checks = {
    fixtureDoesNotInterceptCache: apiFixtureTransport === 'loopback-server' && browserRouting === false,
    candidate: (repeated ? record.commit : native.commit) === candidate &&
      record.chrome === finalShort.chrome && same(row.native.sha256, finalShort.native.sha256),
    resourceRoutesDigest: resourceRoutesSha256 === finalShort.resourceRoutesSha256,
    requestedImagesObserved: evidence.successful > 0,
    cachePolicyObserved: evidence.eligibleSuccessful > 0 && evidence.cachedOutsidePolicy === 0 &&
      evidence.serviceWorkerResponses === 0 && evidence.prefetchCacheResponses === 0,
    cacheHitObservedWhenExpected: mode === 'replay' || evidence.repeatCacheHits > 0 && evidence.zeroTransferCacheHits > 0,
    checkpointsPresent: expectedMarks.every(label => evidence.windows.some(point => point.label === label)),
    encodedPayloadKnown: evidence.completeBodyScope,
  };
  return { passed: Object.values(checks).every(Boolean), checks, resourceRoutesSha256, ...evidence };
}

function inspectCache(file, mode, modeledTotalMiB) {
  try {
    return assessCache(unpack(file), mode, modeledTotalMiB);
  } catch (error) {
    return { passed: false, error: error.message };
  }
}

function summarize() {
  const result = full.summarizeDirectory(archive, undefined, __dirname);
  const caches = Object.fromEntries(['live', 'replay', 'repeated'].map(mode => {
    const row = result[mode];
    const record = row.file ? path.resolve(__dirname, row.file) : path.join(archive, mode + '-long.json.gz');
    return [mode, inspectCache(record, mode, row.modeledTotalMiB)];
  }));
  const sameRoutes = Boolean(caches.live.resourceRoutesSha256) &&
    [caches.replay, caches.repeated].every(row => row.resourceRoutesSha256 === caches.live.resourceRoutesSha256);
  return { ...result, passed: result.passed && sameRoutes && Object.values(caches).every(row => row.passed),
    establishedThresholdsPassed: result.passed, sameRoutes, browserImageCache: caches };
}

function inspectPreflight() {
  const directory = path.join(archive, 'preflight');
  const drawing = full.inspectPreflight(directory);
  const caches = Object.fromEntries(['live', 'replay'].map(mode =>
    [mode, inspectCache(path.join(directory, mode + '-long.json.gz'), mode)]));
  return { passed: Object.values(drawing).every(row => row.passed) && Object.values(caches).every(row => row.passed),
    drawing, browserImageCache: caches };
}

module.exports = { summarize, inspectPreflight };
if (require.main === module) {
  const result = process.argv.includes('--preflight') ? inspectPreflight() : summarize();
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
