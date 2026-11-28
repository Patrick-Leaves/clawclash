'use strict';

// Passed verbatim into the browser by evaluate. Records only committed canvas
// frames and stops the drawImage observation as soon as coverage is obtained.
function drawObserver(options) {
  const monitor = window.__resourceQa;
  const { seats, urls, spells, untilStep } = options;
  const actors = {}, guardians = {}, drawnSpells = {};
  const proof = monitor.paintedDraw = {
    seats, actors, guardians, spells: drawnSpells, overlap: null, guardianOverlaps: {},
    provenance: 'committed-canvas-drawImage-url-rect', rules: [],
  };
  const canvases = new WeakMap();
  const sourceByImage = new WeakMap();
  const transport = window.WizardBoundedTransport;
  window.WizardBoundedTransport = { ...transport, createTransport(...args) {
    const result = transport.createTransport(...args);
    return { ...result, async loadImage(spec, context) {
      const image = await result.loadImage(spec, context);
      const groups = urls[spec.url];
      if (groups && spec.sha256 === groups.sha256) sourceByImage.set(image, { url: spec.url, ...groups });
      return image;
    } };
  } };
  let complete = false;
  const original = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (image, ...coords) {
    const result = original.call(this, image, ...coords);
    const source = sourceByImage.get(image);
    const canvas = this.canvas;
    if (source && this.imageSmoothingEnabled && this.globalAlpha > 0 &&
      (canvas.id === 'wzReplayCanvas' && monitor.sample || canvas.id === 'wzPlayCanvas' && monitor.liveSample)) {
      let queued = canvases.get(canvas);
      if (!queued) { queued = []; canvases.set(canvas, queued); }
      queued.push({ source, rect: coords.length === 8 ? coords.slice(0, 4) : null });
    }
    return result;
  };
  const eventTypes = new Set(['chant', 'release', 'hit', 'blocked', 'interrupt', 'entitySpawn', 'entityEnd', 'charge', 'outcome']);
  monitor.onPaintedFrame = function observe(frame, canvas, live) {
    if (live && frame.tick <= untilStep) {
      for (const event of frame.view.game.events) {
        if (eventTypes.has(event.type)) {
          const { stepTick, type, actorSeat, targetSeat, spell, eventId, castId, entityId, reason, endReason } = event;
          proof.rules.push({ stepTick, type, actorSeat, targetSeat, spell, eventId, castId, entityId, reason, endReason });
        }
      }
    }
    if (complete) return;
    const draws = canvases.get(canvas);
    if (!draws?.length) return;
    const { sceneMs, mediaMs } = frame.position;
    function match(type, id, seat, stage, motion, row = {}) {
      if (motion?.artStyle !== 'handpainted') return null;
      const draw = draws.find(item => item.source.url === motion.url && item.rect?.every((value, i) => value === motion.rect[i]) &&
        item.source.groups.includes('handpainted-' + (type === 'actor' ? 'wizard' : type) + '-' + id));
      if (!draw) return null;
      return { type, id, seat, stage, frameId: motion.id, url: motion.url, sha256: draw.source.sha256,
        rect: draw.rect, sceneMs, mediaMs, castId: row.castId, entityId: row.entityId ?? row.id,
        eventId: row.eventId };
    }
    for (const seat of ['a', 'b']) {
      const actor = frame.actors[seat];
      actors[seat] ??= match('actor', seats[seat].preset, seat, actor.action.state, actor.motion);
    }
    const guardianSamples = [];
    for (const row of frame.view.game.guardians) {
      if (row.guardianId !== seats[row.ownerSeat].guardian) continue;
      const distinct = match('guardian', row.guardianId, row.ownerSeat, row.state, row.motion, row);
      if (distinct) {
        guardians[row.ownerSeat] ??= distinct;
        guardianSamples.push(distinct);
      }
    }
    const simultaneous = {};
    const addEffect = (row, stage) => {
      if (!spells.includes(row.spell) || !['flight', 'impact', 'status'].includes(stage)) return;
      const exact = match('spell', row.spell, row.actorSeat ?? row.ownerSeat, stage, row.motion, row);
      if (!exact) return;
      simultaneous[row.spell] ??= exact;
      drawnSpells[row.spell] ??= exact;
    };
    for (const row of frame.fx) addEffect(row, row.stage);
    for (const row of frame.view.game.projectiles) addEffect(row, 'flight');
    for (const row of frame.view.game.zones) addEffect(row, row.motion?.stage || 'status');
    const effects = Object.values(simultaneous);
    if (effects.length >= 2) {
      proof.overlap ??= { sceneMs, mediaMs, effects };
      for (const guardian of guardianSamples) {
        proof.guardianOverlaps[guardian.seat] ??= { sceneMs, mediaMs, guardian, effects };
      }
    }
    draws.length = 0;
    if (actors.a && actors.b && proof.guardianOverlaps.a && proof.guardianOverlaps.b) {
      CanvasRenderingContext2D.prototype.drawImage = original;
      complete = true;
    }
  };
}

module.exports = { drawObserver };
