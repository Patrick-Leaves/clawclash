'use strict';

// Only the isolated Chrome harness serves these replacement script buffers.
function install(patch) {
  patch('director', 'advance, setSpeed, seekMedia, position, extend, endMediaMs, sceneToMedia, snapshot, restore,',
    `advance, setSpeed, seekMedia, position, extend, endMediaMs, sceneToMedia, snapshot, restore,
      qaPeek(at) {
        return { ...sample(at), mediaMs: at, planRevision, phase: 'playing', pauseReason: null };
      },`);

  patch('frame-residency', 'function prepare(specs, { signal, generation } = {}) {',
    'function prepare(specs, { signal, generation, qaSpareOnly = false } = {}) {');
  patch('frame-residency', 'const cold = [...entries.values()].filter',
    `if (qaSpareOnly && imageBytes + extra > maxBytes - 8 * MiB) return Promise.resolve(null);
        const cold = qaSpareOnly ? [] : [...entries.values()].filter`);
  patch('frame-residency', 'get imageBytes() { return imageBytes; }',
    'qaHasImage: url => entries.has(url), get imageBytes() { return imageBytes; }');

  patch('streamed-assets', 'async function fillStages(wanted, work) {\n    const ownerCheck = () => checkWork(work);',
    `async function fillStages(wanted, work, qaOwnerCheck) {
    const ownerCheck = qaOwnerCheck || (() => checkWork(work));`);
  patch('streamed-assets', 'if (pinned + peakGrowth > stageLimit)',
    `if (qaOwnerCheck && stageBytes + peakGrowth > stageLimit - 512 * 1024) return false;
    if (pinned + peakGrowth > stageLimit)`);
  patch('streamed-assets', '  function destroy() {',
    `  let qaWork = null;
  function qaStopPrefetch() {
    qaWork?.controller.abort();
  }
  async function qaPrefetch(sampleFuture, fromMs, futureMs, metrics, stillPlaying) {
    if (destroyed || qaWork || pending || staging) return;
    const work = { controller: new AbortController(), token: Object.freeze({}), revision: selection.revision, metrics };
    qaWork = work;
    const ownerCheck = () => {
      check();
      if (work.controller.signal.aborted || work.revision !== selection.revision || !stillPlaying()) throw aborted();
    };
    const sample = () => {
      const start = performance.now();
      const frame = sampleFuture();
      metrics.sampleCpuMs.push(performance.now() - start);
      return frame;
    };
    metrics.jobs++;
    try {
      ownerCheck();
      let frame = sample();
      const wanted = wantedStages(frame);
      const missing = [...wanted.keys()].filter(key => !stageEntries.has(key));
      if (missing.length) {
        if (await fillStages(wanted, work, ownerCheck) === false) {
          metrics.skips++;
          return;
        }
        metrics.stages += missing.length;
        ownerCheck();
        frame = sample();
      }
      // A foreground wait may have started while a manifest was being decoded.
      if (pending) return;
      const cold = collectFrameImages(frame).filter(spec => !pool.qaHasImage(spec.url));
      if (!cold.length) return;
      const result = await pool.prepare(cold, {
        signal: work.controller.signal, generation: work.token, qaSpareOnly: true,
      });
      if (!result) {
        metrics.skips++;
        return;
      }
      const count = result.images.size;
      result.images.clear();
      pool.releaseLease(result.lease);
      ownerCheck();
      metrics.images += count;
      if (metrics.examples.length < 20) metrics.examples.push({
        fromMs, futureMs, finishedAtMediaMs: root.__resourceQa?.frame?.mediaMs,
        stages: missing, images: cold.map(spec => spec.url),
      });
    } catch (error) {
      if (error.name !== 'AbortError' && !work.controller.signal.aborted && metrics.failures.length < 20) {
        metrics.failures.push(error.message);
      }
    } finally {
      qaWork = null;
    }
  }
  function destroy() {`);
  patch('streamed-assets', '    destroyed = true;\n    controller.abort();',
    '    destroyed = true;\n    qaStopPrefetch();\n    controller.abort();');
  patch('streamed-assets', 'Object.assign(selection,{prepareFrame,acquireReady,',
    'Object.assign(selection,{qaPrefetch,qaStopPrefetch,prepareFrame,acquireReady,');
  patch('streamed-assets', '    while (staging) {\n      await waitUntil',
    `    if (staging && !qaOwnerCheck && qaWork) {
      qaWork.metrics.metadataOverlap = (qaWork.metrics.metadataOverlap || 0) + 1;
    }
    while (staging) {
      await waitUntil`);

  patch('render', '    function paint(sample, position, fit, { seeking, advancing }) {',
    `    let qaBucket = -1;
    function qaWarmNext(position) {
      const q = root.__resourceQa;
      if (!q?.sample || q.prefetch?.mode !== 'next' || !playingIntent || speed !== 1) return;
      const bucket = Math.floor(position.mediaMs / 100);
      if (bucket === qaBucket) return;
      qaBucket = bucket;
      const futureMs = position.mediaMs + 300;
      if (futureMs >= playback.endMediaMs()) return;
      const revision = position.planRevision;
      void selection.qaPrefetch(
        () => track.sample(playback.qaPeek(futureMs), selection, playback),
        position.mediaMs, futureMs, q.prefetch,
        () => !!q.sample && playingIntent && speed === 1 && playback.position().planRevision === revision,
      );
    }
    function paint(sample, position, fit, { seeking, advancing }) {`);
  patch('render', '        const outcomeMediaMs = outcomeEventId == null',
    '        qaWarmNext(position);\n        const outcomeMediaMs = outcomeEventId == null');
  patch('render', '    function afterSeek() {',
    '    function afterSeek() {\n      selection?.qaStopPrefetch?.();\n      qaBucket = -1;');
  patch('render', "      pause() { playingIntent = false; last = null; if (playback) playback.pause(); redraw(); },",
    "      pause() { selection?.qaStopPrefetch?.(); playingIntent = false; last = null; if (playback) playback.pause(); redraw(); },");
  patch('render', "      if (playback) playback.pause('hidden');",
    "      selection?.qaStopPrefetch?.();\n      if (playback) playback.pause('hidden');");
}

module.exports = { install };
