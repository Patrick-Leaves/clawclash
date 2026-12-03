(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./visual'));
  else root.WizardPresentation = factory(root.WizardVisual);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Visual) {
  'use strict';

  const STEP_MS = 100;
  const SEATS = ['a', 'b'];
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const grid = point => [point[0] / 1000, point[1] / 1000];
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const project = point => Visual.projectWorld(grid(point));
  const duration = clip => clip ? clip.frames.reduce((total, frame) => total + frame.durationMs, 0) : 0;
  const isContact = event => ['hit', 'blocked', 'burn', 'bleed'].includes(event.type);
  const STATUS_SPELL = { stun: 'stun', disarm: 'disarm', petrify: 'petrify', silence: 'silence', dance: 'dance', hang: 'hang', slowT: 'frost', bleed: 'shadowblade', shield: 'shield', guardian: 'guardian' };
  const manifestOf = (item, stage) => item?.stages ? item.stages.get(stage) : item?.manifest || (item?.frames ? item : null);
  const hangingHeights = new WeakMap();
  const motionBounds = new WeakMap();

  function boundsOf(points) {
    return { left: Math.min(...points.map(point => point[0])), top: Math.min(...points.map(point => point[1])),
      right: Math.max(...points.map(point => point[0])), bottom: Math.max(...points.map(point => point[1])) };
  }

  function rectanglePoints(bounds) {
    return [[bounds.left, bounds.top], [bounds.right, bounds.top], [bounds.right, bounds.bottom], [bounds.left, bounds.bottom]];
  }

  function actorFallbackBounds(selected) {
    const [width, height] = selected?.sourceSize || [selected?.frameWidth || 32, selected?.frameHeight || 48];
    const [rootX, rootY] = selected?.rootAnchor || [width / 2, height - 2];
    const density = Visual.motionPixelsPerUnit(selected?.manifest || selected);
    return { left: -rootX / density, top: -rootY / density, right: (width - rootX) / density, bottom: (height - rootY) / density };
  }

  function sampleBounds(motion, screen, transform) {
    const [x, y, width, height] = motion.draw;
    const mirror = motion.mirror ? -1 : 1;
    return boundsOf([[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
      .map(point => add(screen, transformed([point[0] * mirror, point[1]], transform))));
  }

  function manifestBounds(manifest, fallback) {
    if (!manifest) return fallback;
    if (!motionBounds.has(manifest)) {
      const points = [];
      const density = Visual.motionPixelsPerUnit(manifest);
      for (const frame of Object.values(manifest.frames)) {
        const [x, y, width, height] = frame.trim;
        if (width <= 1 && height <= 1) continue;
        const left = x - manifest.rootAnchor[0], top = y - manifest.rootAnchor[1];
        // trim is already in the restored source orientation. Atlas mirroring only changes image storage.
        points.push([left / density, top / density], [(left + width) / density, (top + height) / density]);
      }
      motionBounds.set(manifest, points.length ? boundsOf(points) : fallback);
    }
    return motionBounds.get(manifest);
  }

  // Apply the exact same root-relative transform to pixels and attachment points.
  function transformed(point, transform) {
    if (!transform) return point.slice();
    const x = point[0] * transform.scale[0], y = point[1] * transform.scale[1];
    const cos = Math.cos(transform.rotation), sin = Math.sin(transform.rotation);
    return [x * cos - y * sin + transform.offset[0], x * sin + y * cos + transform.offset[1]];
  }

  function spellBodyAnchor(actor, spell) {
    if (!actor) return undefined;
    const sockets = actor.motion?.sockets;
    const bounds = actor.bodyBounds;
    const centerX = (bounds.left + bounds.right) / 2;
    if (spell === 'silence') {
      if (sockets?.mouth) return add(actor.screen, transformed(sockets.mouth, actor.visualTransform));
      const facing = actor.action.facing === 'left' ? -1 : 1;
      return [centerX + facing * (bounds.right - bounds.left) * .12, bounds.top + (bounds.bottom - bounds.top) * .23];
    }
    if (spell === 'disarm') {
      if (sockets?.hand) return add(actor.screen, transformed(sockets.hand, actor.visualTransform));
      return [centerX, bounds.top + (bounds.bottom - bounds.top) * .55];
    }
    if (spell === 'hang') {
      if (sockets?.footNear) return add(actor.screen, transformed(sockets.footNear, actor.visualTransform));
      return [centerX, actor.screen[1] + actor.visualTransform.offset[1]];
    }
    if (spell === 'tickle') return [centerX, bounds.top + 8];
    return undefined;
  }

  // Both trees are already owned by this track. Reuse only exactly equal
  // subtrees, without a long-lived dictionary or retaining serialization keys.
  // Never use this for events: append normalizes their fields afterwards.
  function shareSnapshot(value, previous) {
    if (Object.is(value, previous)) return previous;
    if (!value || !previous || typeof value !== 'object' || typeof previous !== 'object'
      || Array.isArray(value) !== Array.isArray(previous)) return value;
    const keys = Object.keys(value), previousKeys = Object.keys(previous);
    let equal = keys.length === previousKeys.length;
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      value[key] = shareSnapshot(value[key], previous[key]);
      if (key !== previousKeys[index] || !Object.is(value[key], previous[key])) equal = false;
    }
    return equal ? previous : value;
  }

  // The track owns immutable value copies. Sampling only reads these indices and explicit clocks.
  function createTrack(initialRecord, options = {}) {
    if (!initialRecord || initialRecord.kind !== 'initial' || !initialRecord.finalSnapshot?.actors) {
      throw new Error('表现轨迹缺少初始状态');
    }
    const initial = clone({ leftSeat: initialRecord.leftSeat, finalSnapshot: initialRecord.finalSnapshot });
    const leftSeat = initial.leftSeat === 'b' ? 'b' : 'a';
    const display = { left: leftSeat, right: leftSeat === 'a' ? 'b' : 'a' };
    const sideOf = seat => seat === display.left ? 'left' : 'right';
    const other = seat => seat === 'a' ? 'b' : 'a';
    const archive = options.createSnapshotHistory?.(initial.finalSnapshot);
    const snapshots = archive ? null : [initial.finalSnapshot];
    const snapshotAt = index => archive ? archive.at(index) : snapshots[index];
    const steps = [];
    const allEvents = [];
    const groups = { a: new Map(), b: new Map() };
    const casts = new Map();
    const statusTransitions = { a: new Map(), b: new Map() };
    const guardianBlocks = { a: [], b: [] };
    const projectilePaths = new WeakMap();
    const fallbackPaths = new Map();
    const defeatedAt = Object.fromEntries(SEATS.map(seat => [seat, initial.finalSnapshot.actors[seat].hp <= 0 ? 0 : null]));
    const travel = { a: [0], b: [0] };
    const movement = { a: [], b: [] };
    const spellbook = options.spellbook || {};
    const spellName = id => options.names?.[id] || spellbook[id]?.name || id;

    function movementAt(index, seat) {
      const record = steps[index];
      if (!record) return snapshotAt(index).actors[seat].pos;
      if (record.movement?.[seat]) return record.movement[seat].pos;
      const contact = record.events.find(event => event.targetSeat === seat && Array.isArray(event.beforePos));
      return contact?.beforePos || snapshotAt(index + 1).actors[seat].pos;
    }

    function rootAt(seat, sceneMs, tailMs = 0, mediaMs = Infinity, timeline) {
      const bounded = clamp(sceneMs, 0, steps.length * STEP_MS);
      const index = Math.floor(bounded / STEP_MS);
      const fraction = (bounded - index * STEP_MS) / STEP_MS;
      const base = index < steps.length
        ? mix(snapshotAt(index).actors[seat].pos, movementAt(index, seat), fraction)
        : snapshotAt(index).actors[seat].pos.slice();
      const group = groups[seat].get(index);
      if (!group) return base;
      if (timeline && group.eventIds?.some(id => {
        const event = allEvents.find(item => item.eventId === id);
        return event && eventAnchor(event, timeline) > mediaMs;
      })) return base;
      const age = sceneMs - group.at + tailMs;
      return add(base, group.offset.map(value => value * Math.max(0, 1 - age / STEP_MS)));
    }

    function append(record) {
      if (!record || record.kind !== 'step' || record.stepTick !== steps.length || record.completedSteps !== steps.length + 1) {
        throw new Error('表现记录必须按连续顺序追加');
      }
      if (!record.finalSnapshot?.actors) throw new Error('表现记录缺少最终状态');
      // Capture still contains every engine phase. The private playback index
      // only needs movement roots, final state, events and consecutive clocks.
      const movementPhase = record.phases?.find(phase => phase.phase === 'movement');
      const previousSnapshot = snapshotAt(steps.length);
      const finalSnapshot = archive ? archive.append(record.finalSnapshot)
        : shareSnapshot(clone(record.finalSnapshot), previousSnapshot);
      const owned = {
        stepTick: record.stepTick, completedSteps: record.completedSteps,
        movement: clone(Object.fromEntries(SEATS.filter(seat => movementPhase?.actors?.[seat])
          .map(seat => [seat, { pos: movementPhase.actors[seat].pos }]))),
        events: clone(record.events || []),
      };
      const boundary = owned.completedSteps;
      steps.push(owned);
      if (snapshots) snapshots.push(finalSnapshot);
      for (const seat of SEATS) {
        if (defeatedAt[seat] == null && finalSnapshot.actors[seat].hp <= 0) defeatedAt[seat] = boundary * STEP_MS;
        const affected = owned.events.filter(event => event.targetSeat === seat && Array.isArray(event.beforePos) && Array.isArray(event.afterPos));
        if (affected.length) {
          const visible = movementAt(boundary - 1, seat).slice();
          const final = finalSnapshot.actors[seat].pos;
          groups[seat].set(boundary, { at: boundary * STEP_MS, root: visible, offset: subtract(visible, final),
            eventIds: affected.map(event => event.eventId) });
        }
        const delta = subtract(movementAt(boundary - 1, seat), previousSnapshot.actors[seat].pos);
        const length = distance(delta, [0, 0]) / 1000;
        const previous = movement[seat][boundary - 2];
        movement[seat].push({ delta, length,
          startMs: length && previous?.length ? previous.startMs : (boundary - 1) * STEP_MS,
          stopMs: !length && previous && !previous.length ? previous.stopMs : (boundary - 1) * STEP_MS });
        travel[seat].push(travel[seat][boundary - 1] + length);
      }
      for (const event of owned.events) {
        event.stepTick = owned.stepTick;
        event.tick = owned.stepTick;
        event.side = sideOf(event.actorSeat || event.targetSeat || event.seat || 'a');
        event.sceneMs = boundary * STEP_MS;
        if (event.type === 'outcome') event.over = event.over || event.outcome || finalSnapshot.over;
        if (event.castId != null && ['chant', 'release', 'interrupt'].includes(event.type)) {
          const cast = casts.get(event.castId) || {};
          cast[event.type] = event;
          casts.set(event.castId, cast);
        }
        if (event.type === 'statusChanged' && event.targetSeat) {
          const guardian = event.statusDelta?.guardian;
          const blocked = allEvents.at(-1);
          if (guardian && blocked?.type === 'blocked' && blocked.reason === 'guardian'
              && blocked.sceneMs === event.sceneMs && blocked.targetSeat === event.targetSeat
              && blocked.castId === event.castId && blocked.entityId === event.entityId) {
            const before = guardian.before?.charges;
            const after = guardian.after === null ? 0 : guardian.after?.charges;
            if (Number.isInteger(before) && Number.isInteger(after) && after >= 0 && before - after === 1) {
              guardianBlocks[event.targetSeat].push({ event: blocked, charges: after });
            }
          }
          for (const [key, delta] of Object.entries(event.statusDelta || {})) {
            if (!STATUS_SPELL[key]) continue;
            const before = delta.before, after = delta.after;
            const starts = typeof after === 'number' ? after > finite(before)
              : after && (!before || (key === 'bleed' && event.castId != null) || after.expire > before.expire);
            const ends = before && !after;
            if (!starts && !ends) continue;
            const entries = statusTransitions[event.targetSeat].get(key) || [];
            const previous = entries.at(-1);
            const source = allEvents.findLast(item => item.sceneMs === event.sceneMs && isContact(item)
              && item.targetSeat === event.targetSeat && item.actorSeat === event.actorSeat
              && item.castId === event.castId && item.entityId === event.entityId && item.statusDelta?.[key]);
            entries.push({ event, starts: !!starts, spell: starts ? (event.spell && event.spell !== 'dispel' ? event.spell : source?.spell || previous?.spell || STATUS_SPELL[key]) : previous?.spell || STATUS_SPELL[key],
              castId: starts ? event.castId : previous?.castId });
            statusTransitions[event.targetSeat].set(key, entries);
          }
        }
        allEvents.push(event);
      }
      return api;
    }

    function transitionAt(seat, key, sceneMs, mediaMs = Infinity, timeline) {
      return statusTransitions[seat].get(key)?.findLast(item => item.event.sceneMs <= sceneMs
        && eventAnchor(item.event, timeline) <= mediaMs);
    }

    function defeatMediaMs(seat, timeline) {
      const boundary = defeatedAt[seat];
      const hit = allEvents.findLast(event => event.sceneMs === boundary && event.type === 'hit' && event.targetSeat === seat);
      return hit ? eventAnchor(hit, timeline) : boundary;
    }

    function actorTransform(seat, sceneMs, tailMs = 0, assetSelection, mediaMs = Infinity, timeline) {
      const selected = assetSelection?.actors?.[seat];
      const manifest = selected?.manifest;
      const density = Visual.motionPixelsPerUnit(manifest || selected);
      let lift = (selected?.rootAnchor?.[1] || 46) / density + 8;
      if (manifest) {
        if (!hangingHeights.has(manifest)) {
          const frames = ['hang.left', 'hang.right'].flatMap(name => manifest.clips[name]?.frames || []);
          const height = frames.length ? Math.max(...frames.map(ref => manifest.rootAnchor[1] - manifest.frames[ref.id].trim[1])) : manifest.rootAnchor[1];
          hangingHeights.set(manifest, height / density + 8);
        }
        lift = hangingHeights.get(manifest);
      }
      const transition = transitionAt(seat, 'hang', sceneMs, mediaMs, timeline);
      if (!transition) return initial.finalSnapshot.actors[seat].status?.hang > 0
        ? { offset: [0, -lift], scale: [1, -1], rotation: Math.sin(sceneMs / 230) * .045 }
        : { offset: [0, 0], scale: [1, 1], rotation: 0 };
      const age = Math.max(0, sceneMs - transition.event.sceneMs + tailMs);
      const deathAge = defeatedAt[seat] != null && sceneMs >= defeatedAt[seat] ? sceneMs - defeatedAt[seat] + tailMs : null;
      const landing = deathAge == null ? 1 : Math.max(0, 1 - deathAge / 200);
      const amount = (transition.starts ? Math.min(1, age / 160) : Math.max(0, 1 - age / 200)) * landing;
      if (!amount) return { offset: [0, 0], scale: [1, 1], rotation: 0 };
      return { offset: [0, -lift * amount], scale: [1, 1 - 2 * amount], rotation: amount * Math.sin(sceneMs / 230) * .045 };
    }

    function visibleContact(event) {
      const raw = event.contact || event.beforePos;
      if (!raw) return null;
      if (!event.targetSeat) return raw.slice();
      const boundary = event.stepTick + 1;
      const group = groups[event.targetSeat].get(boundary);
      const root = group?.root || rootAt(event.targetSeat, event.sceneMs);
      const before = event.beforePos || snapshotAt(boundary).actors[event.targetSeat].pos;
      return add(root, subtract(raw, before));
    }

    function eventAnchor(event, timeline) {
      const planned = timeline?.eventMediaMs(event.eventId);
      return Number.isFinite(planned) ? planned : event.sceneMs;
    }

    function eventBoundary(sceneMs) {
      let low = 0;
      let high = allEvents.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (allEvents[middle].sceneMs <= sceneMs) low = middle + 1;
        else high = middle;
      }
      return low;
    }

    function eventsInRange(afterSceneMs, throughSceneMs) {
      return allEvents.slice(eventBoundary(afterSceneMs), eventBoundary(throughSceneMs));
    }

    function actionFor(seat, actor, sceneMs, tailMs, index, assetSelection, position, timeline) {
      const ageOf = event => timeline ? position.mediaMs - eventAnchor(event, timeline) : sceneMs - event.sceneMs;
      const opponent = rootAt(other(seat), sceneMs, tailMs, position?.mediaMs, timeline);
      const own = actor.worldPos;
      const clashBeam = snapshotAt(index).clash?.beam?.[seat];
      let aim = clashBeam?.aim || (actor.casting?.aim ? actor.casting.aim.map(value => value * 1000) : opponent);
      const recent = eventsInRange(sceneMs - 300, sceneMs).filter(event => (event.actorSeat === seat || event.targetSeat === seat)
        && ageOf(event) >= 0 && ageOf(event) < 300);
      const release = recent.findLast(event => event.type === 'release' && event.actorSeat === seat);
      if (!actor.casting && release && sceneMs - release.sceneMs < 300) aim = release.aim || opponent;
      const vector = Visual.projectVector(grid(subtract(aim, own)));
      const facing = vector[0] < 0 ? 'left' : 'right';
      const angle = Math.atan2(vector[1], Math.abs(vector[0]) || 0.001) * 180 / Math.PI;
      const aimBand = angle < -45 ? 'up' : angle < -15 ? 'up-mid' : angle > 45 ? 'down' : angle > 15 ? 'down-mid' : 'flat';
      const hit = recent.findLast(event => event.targetSeat === seat && event.type === 'hit');
      const interrupt = recent.findLast(event => event.actorSeat === seat && event.type === 'interrupt');
      const block = recent.findLast(event => event.targetSeat === seat && event.type === 'blocked');
      const manifest = assetSelection?.actors?.[seat]?.manifest;
      // A completed boundary owns its incoming movement. Future appended steps cannot change its pose or sockets.
      const movementIndex = sceneMs % STEP_MS === 0 ? index - 1 : index;
      const move = movement[seat][movementIndex];
      const moving = move?.length > 0;
      const delta = move?.delta || [0, 0];
      const direction = Math.abs(delta[0]) >= Math.abs(delta[1])
        ? (Math.sign(delta[0]) === (facing === 'right' ? 1 : -1) ? 'forward' : 'back') : delta[1] > 0 ? 'far' : 'near';
      const travelled = travel[seat][index] + (move?.length || 0) * (sceneMs / STEP_MS - index);
      let gaitPhase = travelled / 0.9;
      let state = 'idle';
      let ageMs = sceneMs;
      let name = `idle.${facing}`;
      const controlled = ['petrify', 'hang', 'stun', 'dance', 'disarm'].find(key => (actor.visualStatus || actor.status)[key] > 0);
      if (actor.visualDefeated ?? actor.hp <= 0) {
        state = 'defeated';
        ageMs = timeline ? Math.max(0, position.mediaMs - defeatMediaMs(seat, timeline)) : tailMs;
        name = `defeated.${facing}`;
      } else if (controlled) {
        state = controlled;
        const started = transitionAt(seat, controlled, sceneMs, position?.mediaMs, timeline);
        ageMs = started ? Math.max(0, ageOf(started.event)) : sceneMs;
        name = `${controlled}.${facing}`;
      } else if (interrupt && sceneMs - interrupt.sceneMs < 300) {
        state = 'interrupt';
        ageMs = ageOf(interrupt);
        name = `interrupt.${facing}`;
      } else if (clashBeam) {
        state = 'cast.hold';
        ageMs = sceneMs - (allEvents.findLast(event => event.type === 'clash' && event.sceneMs <= sceneMs)?.sceneMs || 0);
        name = `cast.hold.${facing}.${aimBand}`;
      } else if (actor.casting) {
        state = 'cast.prepare';
        const cast = casts.get(actor.casting.castId);
        const start = cast?.chant?.sceneMs ?? (finite(actor.casting.startTick, index - 1) + 1) * STEP_MS;
        ageMs = Math.max(0, sceneMs - start);
        const prepareClip = manifest?.clips?.[`cast.prepare.${facing}.${aimBand}`];
        const prepareDuration = duration(prepareClip) || Math.min(150, actor.casting.chantMs);
        if (ageMs >= prepareDuration) { state = 'cast.hold'; ageMs -= prepareDuration; }
        name = `${state}.${facing}.${aimBand}`;
      } else if (release && ageOf(release) < 300) {
        state = 'cast.release';
        ageMs = ageOf(release);
        const releaseDuration = duration(manifest?.clips?.[`cast.release.${facing}.${aimBand}`]) || 150;
        if (ageMs >= releaseDuration) { state = 'cast.recover'; ageMs -= releaseDuration; }
        name = `${state}.${facing}.${aimBand}`;
      } else if (hit && ageOf(hit) < 250) {
        const pushed = hit.beforePos && hit.afterPos && distance(hit.beforePos, hit.afterPos) > 0;
        state = pushed || hit.damage >= 15 ? 'hurt.heavy' : 'hurt.light';
        ageMs = ageOf(hit);
        name = `${state}.${facing}`;
      } else if (block && ageOf(block) < 250) {
        state = 'guard'; ageMs = ageOf(block); name = `guard.${facing}`;
      } else if (moving) {
        state = 'move';
        name = `move.${direction}.${facing}`;
      }
      const castStage = state.startsWith('cast.') ? state : null;
      if (moving && (actor.casting || state === 'cast.release' || state === 'cast.recover')) {
        state = 'cast.move';
        const stage = castStage?.split('.')[1] || 'hold';
        const staged = `cast.move.${stage}.${direction}.${facing}.${aimBand}`;
        name = manifest?.clips?.[staged] ? staged : `cast.move.${direction}.${facing}.${aimBand}`;
      } else if (state === 'move' && sceneMs - move.startMs < (duration(manifest?.clips?.[`start.${facing}`]) || 200)) {
        state = 'start';
        name = `start.${facing}`;
        ageMs = sceneMs - move.startMs;
      } else if (state === 'idle') {
        const previous = movement[seat][movementIndex - 1];
        const stoppedAt = move?.stopMs ?? (previous?.length ? index * STEP_MS : previous?.stopMs);
        if (stoppedAt > 0 && sceneMs - stoppedAt < (duration(manifest?.clips?.[`stop.${facing}`]) || 200)) {
          state = 'stop';
          name = `stop.${facing}`;
          ageMs = sceneMs - stoppedAt;
        }
      }
      if (state === 'move' || state === 'cast.move') {
        const clip = manifest?.clips?.[name];
        gaitPhase = travelled / (clip?.cycleDistance || 0.9);
        const staged = castStage && name.startsWith(`cast.move.${castStage.split('.')[1]}.`);
        // Legs retain their travelled phase. Non-looping upper-body stages use this cast's own clock.
        if (state === 'move' || !staged || castStage === 'cast.hold') ageMs = gaitPhase * (duration(clip) || 400);
      }
      if (manifest && !manifest.clips[name]) {
        const candidates = [`${state}.${facing}`, `${state}.${facing}.flat`, `${state.split('.')[0]}.${facing}`, `idle.${facing}`];
        name = candidates.find(candidate => manifest.clips[candidate]) || Object.keys(manifest.clips).find(candidate => candidate.startsWith(state + '.')) || `idle.${facing}`;
      }
      const action = { state, clip: name, ageMs, facing, aimBand, gaitPhase, castStage, sceneMs };
      if (manifest?.clips[name]) actor.motion = Visual.sampleMotionFrame(manifest, name, ageMs);
      return action;
    }

    function actorAt(seat, sceneMs, tailMs, index, assetSelection, position, timeline) {
      const raw = snapshotAt(index).actors[seat];
      const worldPos = rootAt(seat, sceneMs, tailMs, position?.mediaMs, timeline);
      const status = {};
      for (const [key, value] of Object.entries(raw.status || {})) {
        if (typeof value === 'number' && key !== 'slowF' && key !== 'slowT') status[key] = value / 10;
      }
      for (const key of ['stun', 'hang', 'dance', 'disarm', 'silence', 'petrify', 'bleed']) status[key] = status[key] || 0;
      if (raw.bleed) status.bleed = Math.max(0, raw.bleed.next + (raw.bleed.left - 1) * raw.bleed.every - sceneMs / STEP_MS) / 10;
      status.slow = { factor: raw.status?.slowT > 0 ? finite(raw.status.slowF, 1000) / 1000 : 1, time: finite(raw.status?.slowT) / 10 };
      let casting = null;
      if (raw.casting) {
        const c = raw.casting;
        const chant = casts.get(c.castId)?.chant;
        const start = chant?.sceneMs ?? (c.startTick + 1) * STEP_MS;
        const end = (c.releaseTick + 1) * STEP_MS;
        const chantMs = Math.max(0, end - start);
        casting = { ...clone(c), aim: c.aim ? grid(c.aim) : null, releaseIn: Math.max(0, end - sceneMs) / 1000,
          progress: chantMs ? clamp((sceneMs - start) / chantMs, 0, 1) : 1, chantMs };
      }
      const actor = { seat, worldPos, pos: grid(worldPos), screen: project(worldPos), hp: raw.hp, focus: raw.focus,
        spells: (raw.spells || []).map(item => {
          const id = typeof item === 'string' ? item : item.id;
          return { id, name: spellName(id), level: spellbook[id]?.level || item.level || 1, cooldown: finite(raw.cooldowns?.[id]) / 10 };
        }), status, casting, shield: finite(raw.shield) / 10,
        visualTransform: actorTransform(seat, sceneMs, tailMs, assetSelection, position?.mediaMs, timeline),
        guardian: raw.guardian ? { time: Math.max(0, raw.guardian.expire + 1 - sceneMs / STEP_MS) / 10, charges: raw.guardian.charges, castId: raw.guardian.castId } : null };
      if (timeline) {
        // The engine snapshot already contains the complete rule result for
        // this boundary. Keep that logical value on `hp`, but hold damage in
        // the visual projection until the hit's media anchor is reached.
        const delayedDamage = allEvents
          .filter(event => event.sceneMs === sceneMs && event.type === 'hit'
            && event.targetSeat === seat && finite(event.damage) > 0
            && position.mediaMs < eventAnchor(event, timeline))
          .reduce((sum, event) => sum + finite(event.damage), 0);
        actor.visualHp = Math.min(100, finite(actor.hp) + delayedDamage);
        actor.visualDefeated = actor.hp <= 0 && position.mediaMs >= defeatMediaMs(seat, timeline);
        let visualStatus = null;
        let visualShield = actor.shield;
        for (const key of Object.keys(STATUS_SPELL)) {
          const logical = transitionAt(seat, key, sceneMs);
          const visible = transitionAt(seat, key, sceneMs, position.mediaMs, timeline);
          if (logical === visible) continue;
          if (!visualStatus) visualStatus = { ...status };
          const value = visible?.starts ? .1 : finite(initial.finalSnapshot.actors[seat].status?.[key]) / 10;
          if (key === 'shield') visualShield = visible?.starts ? .1 : finite(initial.finalSnapshot.actors[seat].shield) / 10;
          else visualStatus[key] = value;
        }
        if (visualStatus) {
          actor.visualStatus = visualStatus;
          actor.logicalStatus = { ...status };
          actor.visualShield = visualShield;
        }
      }
      actor.action = actionFor(seat, actor, sceneMs, tailMs, index, assetSelection, position, timeline);
      actor.statusSpells = Object.fromEntries(Object.keys(STATUS_SPELL).filter(key => transitionAt(seat, key, sceneMs)?.starts)
        .map(key => [key, transitionAt(seat, key, sceneMs).spell]));
      const selected = assetSelection?.actors?.[seat];
      const fallback = actorFallbackBounds(selected);
      actor.bodyBounds = actor.motion ? sampleBounds(actor.motion, actor.screen, actor.visualTransform)
        : boundsOf(rectanglePoints(fallback).map(point => add(actor.screen, transformed(point, actor.visualTransform))));
      return actor;
    }

    function projectilesAt(sceneMs, index, assetSelection) {
      const fraction = sceneMs / STEP_MS - index;
      const current = snapshotAt(index).projectiles || [];
      if (index >= steps.length) return current.map(item => projectileView(item, item.pos, flightScreen(item, item.pos, sceneMs, assetSelection), sceneMs, assetSelection));
      const next = snapshotAt(index + 1).projectiles || [];
      const out = [];
      // New entities become visible at their own completed-step boundary.
      for (const item of current) {
        const to = next.find(value => value.id === item.id);
        const ended = steps[index].events.find(event => event.type === 'entityEnd' && event.entityKind === 'projectile' && event.entityId === item.id);
        const hit = ended && steps[index].events.find(event => isContact(event) && event.entityId === item.id);
        const end = hit ? visibleContact(hit) : ended?.contact;
        const begin = item.pos;
        const finish = end || to?.pos || begin;
        const pos = mix(begin, finish, fraction);
        const screen = hit ? mix(flightScreen(item, begin, index * STEP_MS, assetSelection), contactScreen(hit, assetSelection), fraction)
          : flightScreen(item, pos, sceneMs, assetSelection);
        out.push(projectileView(item, pos, screen, sceneMs, assetSelection));
      }
      return out;
    }

    function projectileView(item, pos, screen, sceneMs, assetSelection) {
      const from = item.from || pos;
      const aim = item.aim || pos;
      const length = distance(from, aim) || 1;
      const ageMs = Math.max(0, sceneMs - (finite(item.born) + 1) * STEP_MS);
      const manifest = manifestOf(assetSelection?.spells?.[item.spell], 'flight');
      const motion = manifest?.clips?.flight ? Visual.sampleMotionFrame(manifest, 'flight', ageMs) : null;
      const path = projectilePath(item, assetSelection);
      const screenDirection = subtract(path.end, path.start);
      const screenVelocity = screenDirection.map(value => value * finite(item.speed) * 10 / length);
      return { ...clone(item), ownerSeat: item.owner, owner: item.owner === display.left ? 'me' : 'opponent', ageMs, motion,
        flightAngle: Math.atan2(screenDirection[1], screenDirection[0]), screenVelocity,
        worldPos: pos.slice(), pos: grid(pos), screen, from: grid(from), aim: grid(aim),
        vel: subtract(aim, from).map(value => value / length * finite(item.speed) / 100),
        radius: finite(item.radius) / 1000, rangeLeft: (finite(item.range) - finite(item.dist)) / 1000 };
    }

    function screenSocket(seat, at, assetSelection, action, socketName) {
      const manifest = assetSelection?.actors?.[seat]?.manifest;
      if (manifest?.clips?.[action.clip]) {
        const motion = Visual.sampleMotionFrame(manifest, action.clip, action.ageMs);
        const socket = motion.sockets[socketName] || motion.sockets[socketName === 'wand' ? 'wandTip' : 'hitCenter'];
        if (socket) return add(project(at), transformed(socket, actorTransform(seat, action.sceneMs || 0, 0, assetSelection)));
      }
      const pixel = project(at);
      const local = socketName === 'wand' ? [action.facing === 'left' ? -14 : 14, -26] : [0, -26];
      return add(pixel, transformed(local, actorTransform(seat, action.sceneMs || 0, 0, assetSelection)));
    }

    function eventActor(event, seat, assetSelection) {
      return actorAt(seat, event.sceneMs, 0, Math.min(event.stepTick + 1, steps.length), assetSelection);
    }

    function contactScreen(event, assetSelection) {
      const contact = visibleContact(event) || event.from;
      const projectile = snapshotAt(event.stepTick)?.projectiles?.find(item => item.id === event.entityId);
      if (projectile) {
        const path = projectilePath(projectile, assetSelection);
        const progress = pathProgress(path, contact);
        if (!event.targetSeat) return mix(path.start, path.end, progress);
        const actor = eventActor(event, event.targetSeat, assetSelection);
        const vector = subtract(path.end, path.start);
        let enter = 0, leave = Infinity;
        for (const [axis, low, high] of [[0, actor.bodyBounds.left, actor.bodyBounds.right], [1, actor.bodyBounds.top, actor.bodyBounds.bottom]]) {
          if (Math.abs(vector[axis]) < .000001) {
            if (path.start[axis] < low || path.start[axis] > high) return mix(path.start, path.end, progress);
          } else {
            const one = (low - path.start[axis]) / vector[axis], two = (high - path.start[axis]) / vector[axis];
            enter = Math.max(enter, Math.min(one, two));
            leave = Math.min(leave, Math.max(one, two));
          }
        }
        return mix(path.start, path.end, leave >= enter ? clamp(progress, enter, leave) : progress);
      }
      if (!event.targetSeat) return add(project(contact), [0, -26]);
      const actor = eventActor(event, event.targetSeat, assetSelection);
      const root = groups[event.targetSeat].get(event.stepTick + 1)?.root || actor.worldPos;
      const hit = screenSocket(event.targetSeat, root, assetSelection, actor.action, 'hit');
      const candidate = add(hit, Visual.projectVector(grid(subtract(contact, root))));
      if (!event.segment || !event.actorSeat) return candidate;
      const vector = Visual.projectVector(grid(subtract(event.segment[1], event.segment[0])));
      const length = distance(vector, [0, 0]);
      if (!length) return candidate;
      const direction = vector.map(value => value / length);
      const caster = eventActor(event, event.actorSeat, assetSelection);
      const from = screenSocket(event.actorSeat, event.from || event.segment[0], assetSelection, caster.action, 'wand');
      const offset = subtract(candidate, from);
      const forward = offset[0] * direction[0] + offset[1] * direction[1];
      if (['stun', 'disarm'].includes(event.spell) && event.type === 'blocked' && event.reason === 'shield'
        && assetSelection?.artStyle === 'handpainted' && assetSelection.spells?.[event.spell]?.stages) {
        // Map the rule's center contact to the painted shield face along the same incoming ray.
        const { left, right, top, bottom } = actor.bodyBounds;
        const rx = (right - left + 14) / 2;
        const ry = (bottom - top + 12) / 2;
        const x = (from[0] - (left + right) / 2) / rx;
        const y = (from[1] - (top + bottom) / 2) / ry;
        const u = direction[0] / rx;
        const v = direction[1] / ry;
        const a = u * u + v * v;
        const b = x * u + y * v;
        const discriminant = b * b - a * (x * x + y * y - 1);
        if (discriminant >= 0) {
          const entry = (-b - Math.sqrt(discriminant)) / a;
          if (entry >= 1 && entry <= forward) return add(from, direction.map(value => value * entry));
        }
      }
      // Keep beam geometry on its true ray. A close target can sit behind the extended wand.
      return add(from, direction.map(value => value * Math.max(1, forward)));
    }

    function guardianIdentity(seat, assetSelection) {
      return options.appearances?.[seat]?.guardian || assetSelection?.actors?.[seat]?.appearance?.guardian || 'deer';
    }

    function guardianAnchor(seat, actor, assetSelection) {
      const selected = assetSelection?.actors?.[seat];
      const body = manifestBounds(selected?.manifest, actorFallbackBounds(selected));
      const actorEnvelope = boundsOf(rectanglePoints(body).map(point => transformed(point, actor.visualTransform)));
      const guardian = assetSelection?.guardians?.[guardianIdentity(seat, assetSelection)];
      const beast = guardian?.bodyBounds || manifestBounds(manifestOf(guardian),
        { left: -24, top: -24, right: 24, bottom: 12 });
      const halfWidth = Math.max(Math.abs(beast.left), Math.abs(beast.right));
      const side = seat === display.left ? 1 : -1;
      const candidates = [side, -side].map(direction => {
        const edge = direction > 0 ? actorEnvelope.right : actorEnvelope.left;
        return actor.screen[0] + edge + direction * (halfWidth + 8);
      });
      const x = candidates.find(value => value >= 48 + halfWidth && value <= 592 - halfWidth);
      return [x ?? clamp(candidates[0], 48 + halfWidth, 592 - halfWidth),
        clamp(actor.screen[1] + 14, 92 - beast.top, 300 - beast.bottom)];
    }

    function projectilePath(item, assetSelection) {
      let paths = fallbackPaths;
      if (assetSelection) {
        let cached = projectilePaths.get(assetSelection);
        // A same-identity fallback can replace a wand socket or beast envelope.
        if (!cached || cached.revision !== assetSelection.revision) {
          cached = { revision: assetSelection.revision, paths: new Map() };
          projectilePaths.set(assetSelection, cached);
        }
        paths = cached.paths;
      }
      if (paths.has(item.id)) return paths.get(item.id);
      const spawn = allEvents.find(event => event.type === 'entitySpawn' && event.entityKind === 'projectile' && event.entityId === item.id);
      const from = spawn?.from || item.from || item.pos;
      const aim = spawn?.aim || item.aim || add(from, [1, 0]);
      let start = add(project(from), [0, -26]), end = add(project(aim), [0, -26]);
      if (spawn) {
        const caster = eventActor(spawn, spawn.actorSeat, assetSelection);
        const targetSeat = other(spawn.actorSeat);
        const target = eventActor(spawn, targetSeat, assetSelection);
        start = item.spell === 'guardian' ? guardianAnchor(spawn.actorSeat, caster, assetSelection)
          : screenSocket(spawn.actorSeat, from, assetSelection, caster.action, 'wand');
        end = screenSocket(targetSeat, aim, assetSelection, target.action, 'hit');
      }
      const projected = Visual.projectVector(grid(subtract(aim, from)));
      const projectedLength = Math.hypot(...projected);
      if (item.spell !== 'guardian' && projectedLength > 0) {
        const direction = projected.map(value => value / projectedLength);
        const delta = subtract(end, start);
        const forward = delta[0] * direction[0] + delta[1] * direction[1];
        // A close opponent can stand behind an extended wand. Keep the short
        // visible flight forward, matching the existing close-range beam rule.
        if (forward < 1) end = add(start, direction);
      }
      const path = { from: from.slice(), aim: aim.slice(), start, end };
      paths.set(item.id, path);
      return path;
    }

    function pathProgress(path, pos) {
      const direction = subtract(path.aim, path.from), offset = subtract(pos, path.from);
      return (offset[0] * direction[0] + offset[1] * direction[1]) / (direction[0] ** 2 + direction[1] ** 2 || 1);
    }

    function flightScreen(item, pos, sceneMs, assetSelection) {
      const path = projectilePath(item, assetSelection);
      // One immutable ray maps all ground samples, including misses that travel beyond the aimed point.
      return mix(path.start, path.end, pathProgress(path, pos));
    }

    function projectileEndScreen(event, assetSelection) {
      const previous = snapshotAt(event.stepTick)?.projectiles?.find(item => item.id === event.entityId);
      const point = event.contact || event.from || previous?.pos;
      const item = previous || { id: event.entityId, spell: event.spell, pos: point, from: point, aim: point };
      return flightScreen(item, point, event.sceneMs, assetSelection);
    }

    function clashGeometry(beam, sceneMs, assetSelection, totals) {
      beam = beam || {};
      const a = beam.a?.segment, b = beam.b?.segment;
      if (!a || !b) return { meeting: [9000, 3000], meetingScreen: add(project([9000, 3000]), [0, -26]), beams: {} };
      const r = subtract(a[1], a[0]), s = subtract(b[1], b[0]), between = subtract(b[0], a[0]);
      const cross = (u, v) => u[0] * v[1] - u[1] * v[0];
      const denominator = cross(r, s);
      let meeting;
      if (Math.abs(denominator) > .001) {
        const t = cross(between, s) / denominator, u = cross(between, r) / denominator;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) meeting = add(a[0], r.map(value => value * t));
      } else if (Math.abs(cross(between, r)) < .001) {
        const length = Math.hypot(...r) || 1;
        const axis = r.map(value => value / length);
        const along = point => { const v = subtract(point, a[0]); return v[0] * axis[0] + v[1] * axis[1]; };
        const bStart = along(b[0]), bEnd = along(b[1]);
        const overlapLow = Math.max(0, Math.min(bStart, bEnd));
        const overlapHigh = Math.min(length, Math.max(bStart, bEnd));
        if (overlapHigh >= overlapLow) {
          const low = Math.max(overlapLow, Math.min(0, bStart));
          const high = Math.min(overlapHigh, Math.max(0, bStart));
          const sharedLow = high >= low ? low : overlapLow, sharedHigh = high >= low ? high : overlapHigh;
          const center = clamp(bStart / 2, sharedLow, sharedHigh);
          const sum = finite(totals?.a) + finite(totals?.b);
          const pressure = sum ? (finite(totals?.a) - finite(totals?.b)) / sum : 0;
          const shift = pressure * (sharedHigh - sharedLow) * .4 * Math.sign(bStart);
          const at = clamp(center + shift, sharedLow, sharedHigh);
          meeting = add(a[0], axis.map(value => value * at));
        }
      }
      if (!meeting) {
        const closest = (p, segment) => {
          const v = subtract(segment[1], segment[0]), w = subtract(p, segment[0]);
          const t = clamp((w[0] * v[0] + w[1] * v[1]) / (v[0] ** 2 + v[1] ** 2 || 1), 0, 1);
          return add(segment[0], v.map(value => value * t));
        };
        const pairs = [...a.map(p => [p, closest(p, b)]), ...b.map(p => [closest(p, a), p])];
        pairs.sort((one, two) => distance(...one) - distance(...two));
        meeting = mix(pairs[0][0], pairs[0][1], .5);
      }
      const beams = {};
      for (const seat of SEATS) {
        const actor = actorAt(seat, sceneMs, 0, Math.min(steps.length, Math.floor(sceneMs / STEP_MS)), assetSelection);
        beams[seat] = { ...clone(beam[seat]), fromScreen: screenSocket(seat, beam[seat].from, assetSelection, actor.action, 'wand') };
      }
      return { meeting, meetingScreen: add(project(meeting), [0, -26]), beams };
    }

    function guardiansAt(position, actors, projectiles, assetSelection, timeline) {
      const result = [];
      const push = (seat, state, ageMs, screen, data = {}) => {
        const guardianId = guardianIdentity(seat, assetSelection);
        const manifest = manifestOf(assetSelection?.guardians?.[guardianId], state);
        const motion = manifest?.clips?.[state] ? Visual.sampleMotionFrame(manifest, state, ageMs) : null;
        const angle = data.angle ?? (seat === display.left ? 0 : Math.PI);
        const direction = state === 'charge' ? Math.cos(angle) < 0 ? -1 : 1 : seat === display.left ? 1 : -1;
        const rotation = state === 'charge' ? Math.atan2(Math.sin(angle), Math.abs(Math.cos(angle))) : 0;
        const transform = { scale: [direction, 1], rotation: rotation * direction, offset: [0, 0] };
        const bodyBounds = motion ? sampleBounds(motion, screen, transform)
          : boundsOf(rectanglePoints({ left: -24, top: -24, right: 24, bottom: 12 }).map(point => add(screen, transformed(point, transform))));
        result.push({ ownerSeat: seat, guardianId, state, ageMs, charges: 0, screen, bodyBounds,
          angle: seat === display.left ? 0 : Math.PI, ...data,
          motion });
      };
      for (const seat of SEATS) {
        const actor = actors[seat];
        const history = transitionAt(seat, 'guardian', position.sceneMs);
        const screen = guardianAnchor(seat, actor, assetSelection);
        const artwork = assetSelection?.guardians?.[guardianIdentity(seat, assetSelection)];
        const extended = artwork?.stages ? artwork.artStyle === 'handpainted'
          : !!manifestOf(artwork)?.clips?.exhaust;
        if (extended && history) {
          const block = guardianBlocks[seat].findLast(({ event }) => event.sceneMs <= position.sceneMs
            && eventAnchor(event, timeline) <= position.mediaMs);
          const blockTime = block?.event.sceneMs ?? -Infinity;
          const sameGuardian = history.starts ? blockTime >= history.event.sceneMs : blockTime === history.event.sceneMs;
          if (sameGuardian) {
            const age = position.mediaMs - eventAnchor(block.event, timeline);
            const stages = block.charges === 0
              ? [['intercept', 130], ['hit', 170], ['exhaust', 250], ['end', 360]]
              : [['intercept', 130], ['hit', 170]];
            let start = 0;
            const current = stages.find(([, duration]) => {
              if (age < start + duration) return true;
              start += duration;
              return false;
            });
            if (current) {
              const [state] = current;
              const contact = contactScreen(block.event, assetSelection);
              const approach = Math.max(0, 1 - Math.abs(age - 130) / 170) * .55;
              push(seat, state, age - start, mix(screen, contact, approach), {
                castId: history.castId, eventId: block.event.eventId, charges: block.charges, contactScreen: contact,
              });
              continue;
            }
            if (block.charges === 0) continue;
          }
        }
        if (actor.guardian) {
          const ageMs = Math.max(0, position.sceneMs - (history?.event.sceneMs || 0));
          const blocked = allEvents.findLast(event => event.sceneMs <= position.sceneMs && event.type === 'blocked' && event.reason === 'guardian' && event.targetSeat === seat);
          const blockAge = blocked ? position.mediaMs - eventAnchor(blocked, timeline) : Infinity;
          const intercept = blockAge >= 0 && blockAge < (extended ? 300 : 360);
          push(seat, intercept ? 'intercept' : ageMs < 360 ? 'form' : 'guard', intercept ? blockAge : ageMs,
            screen, { castId: actor.guardian.castId || history?.castId, charges: actor.guardian.charges });
        } else if (history && !history.starts) {
          const ageMs = position.mediaMs - eventAnchor(history.event, timeline);
          const charging = allEvents.some(event => event.type === 'charge' && event.actorSeat === seat && event.sceneMs === history.event.sceneMs);
          const blocked = allEvents.findLast(event => event.type === 'blocked' && event.reason === 'guardian' && event.targetSeat === seat && event.sceneMs === history.event.sceneMs);
          if (!charging && ageMs >= 0 && ageMs < (blocked ? 540 : 360)) {
            const intercept = blocked && ageMs < 180;
            push(seat, intercept ? 'intercept' : 'end', intercept ? ageMs : Math.max(0, ageMs - (blocked ? 180 : 0)), screen,
              { castId: history.castId, charges: 0 });
          }
        }
      }
      for (const projectile of projectiles.filter(item => item.spell === 'guardian')) {
        push(projectile.ownerSeat, 'charge', projectile.ageMs, projectile.screen,
          { castId: projectile.castId, entityId: projectile.id, angle: projectile.flightAngle });
      }
      for (const event of allEvents) {
        if (event.spell !== 'guardian' || event.type !== 'entityEnd' || event.sceneMs > position.sceneMs) continue;
        const ageMs = position.mediaMs - eventAnchor(event, timeline);
        if (ageMs >= 0 && ageMs < 360) {
          const hit = allEvents.find(item => item.stepTick === event.stepTick && isContact(item) && item.entityId === event.entityId);
          push(event.actorSeat, 'end', ageMs, hit ? contactScreen(hit, assetSelection) : projectileEndScreen(event, assetSelection),
            { castId: event.castId, entityId: event.entityId, endReason: event.endReason });
        }
      }
      return result;
    }

    function effectsAt(position, actors, timeline, assetSelection) {
      const fx = [];
      const captions = [];
      const flash = { left: 0, right: 0 };
      let edge = null;
      let particleCount = 0;
      const groundedHellfire = assetSelection?.artStyle === 'handpainted' && !!assetSelection.spells?.hellfire?.stages;
      for (const event of allEvents) {
        if (event.sceneMs > position.sceneMs) continue;
        const anchor = eventAnchor(event, timeline);
        const age = position.mediaMs - anchor;
        if (age < 0 || age >= 1200) continue;
        const caster = event.actorSeat || event.seat || 'a';
        // Captions and effects with an explicit contact do not need to
        // reconstruct a historical position merely for a fallback.
        let from = event.from;
        const color = options.colors?.[event.spell] || '#ffffff';
        const side = sideOf(caster);
        const addEffect = (effect, life = 450) => {
          if (age >= life || assetSelection?.handpaintedOnly && effect.spell === 'guardian') return;
          const attachedSeat = event.targetSeat || caster;
          const attachedActor = isContact(event) && event.targetSeat ? eventActor(event, event.targetSeat, assetSelection) : actors[attachedSeat];
          const item = { ...effect, color: effect.color || color, eventId: event.eventId, castId: event.castId, time: age, life,
            actorSeat: caster, targetSeat: attachedSeat, bodyBounds: attachedActor?.bodyBounds };
          if (item.at && !item.contactScreen) item.contactScreen = add(project(item.at.map(value => value * 1000)), effect.ground ? [0, 0] : [0, -26]);
          if (item.from && !item.fromScreen) {
            const frameActor = eventActor(event, caster, assetSelection);
            item.fromScreen = screenSocket(caster, from, assetSelection, frameActor.action, 'wand');
          }
          if (item.to && !item.toScreen) item.toScreen = effect.contactEvent ? contactScreen(effect.contactEvent, assetSelection)
            : add(project(item.to.map(value => value * 1000)), subtract(item.fromScreen, project(from)));
          if (isContact(event) && event.targetSeat) item.contactScreen = contactScreen(event, assetSelection);
          if (effect.type === 'fireball-cast') item.contactScreen = item.fromScreen;
          if (effect.stage && effect.spell && !effect.replacedBySpell) {
            const manifest = manifestOf(assetSelection?.spells?.[effect.spell], effect.stage);
            if (manifest?.clips?.[effect.stage]) {
              item.motion = Visual.sampleMotionFrame(manifest, effect.stage, age);
              if (Array.isArray(manifest.contact)) item.motion.contact = manifest.contact.slice();
              item.motion.stage = effect.stage;
              if (item.motion.artStyle === 'handpainted' && (effect.stage === 'expire' || effect.contactKind === 'hit')) {
                item.contactScreen = spellBodyAnchor(attachedActor, effect.spell) || item.contactScreen;
              }
              if (effect.contactKind && item.motion.sockets.fitOrigin) {
                const [incomingFrom, incomingTo] = event.segment || [event.from, event.aim];
                if (incomingFrom && incomingTo) {
                  const [dx, dy] = Visual.projectVector(grid(subtract(incomingTo, incomingFrom)));
                  item.flipContact = dx < 0;
                  item.angle = Math.atan2(item.flipContact ? -dy : dy, Math.abs(dx));
                }
              }
            }
          }
          if (effect.flightMs) {
            item.flightFromScreen = item.fromScreen.slice();
            item.flightToScreen = item.toScreen.slice();
            const progress = clamp(age / effect.flightMs, 0, 1);
            item.fromScreen = mix(item.flightFromScreen, item.flightToScreen, Math.max(0, progress - .22));
            item.toScreen = mix(item.flightFromScreen, item.flightToScreen, progress);
          }
          delete item.contactEvent;
          if (effect.type === 'burst') {
            const count = Math.min(10, 96 - particleCount);
            item.particles = Array.from({ length: count }, (_, i) => {
              const angle = i * Math.PI * 2 / 10 + age / 450 * 1.4;
              const radius = (5 + age / 450 * 14) * (0.45 + i % 3 * 0.3);
              return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.7, size: 2, color: i % 3 ? color : '#ffffff' };
            });
            particleCount += count;
          }
          fx.push(item);
        };
        if (event.type === 'release' || event.type === 'reflect') {
          from ||= rootAt(caster, event.sceneMs);
          const spec = spellbook[event.spell] || {};
          const flight = timeline?.beamFlight?.(event.eventId);
          const hit = allEvents.find(item => item.stepTick === event.stepTick && ['hit', 'blocked'].includes(item.type)
            && item.castId != null && item.castId === event.castId && item.actorSeat === caster
            && (event.targetSeat == null || item.targetSeat === event.targetSeat)
            && (item.entityId ?? null) === (event.entityId ?? null));
          const segment = event.segment;
          const to = hit ? visibleContact(hit) : segment?.[1] || event.aim || from;
          const selectedSpell = assetSelection?.spells?.[event.spell];
          const paintedDispel = event.spell === 'dispel'
            && (selectedSpell?.artStyle ?? selectedSpell?.manifest?.artStyle) === 'handpainted';
          if (spec.type !== 'cone' && !paintedDispel && !(groundedHellfire && event.spell === 'hellfire') && !flight?.fromEventId) {
            addEffect({ type: 'spell-phase', spell: event.spell, stage: 'cast', at: grid(from), from: grid(from), attach: 'wand', side }, 360);
          }
          if (event.spell === 'fireball') addEffect({ type: 'fireball-cast', at: grid(from), from: grid(from), side, replacedBySpell: true }, 180);
          else if (spec.type === 'beam' || segment) {
            const clash = allEvents.some(item => item.stepTick === event.stepTick && item.type === 'clash');
            const reflectedFrom = flight?.fromEventId && allEvents.find(item => item.eventId === flight.fromEventId);
            if (!clash) addEffect({ type: 'beam', spell: event.spell, stage: 'flight', from: grid(segment?.[0] || from), to: grid(to),
              contactEvent: hit, side, ...(flight ? { flightMs: flight.flightMs, traveling: true,
                ...(reflectedFrom ? { fromScreen: contactScreen(reflectedFrom, assetSelection) } : {}) } : {}) }, flight?.flightMs || 450);
          }
          else if (spec.type === 'cone') {
            const aim = event.aim || to;
            const vector = Visual.projectVector(grid(subtract(aim, from)));
            const direction = subtract(aim, from);
            const angle = Math.atan2(direction[1], direction[0]);
            const radius = finite(spec.radius, 5);
            const casterActor = eventActor(event, caster, assetSelection);
            const originScreen = screenSocket(caster, from, assetSelection, casterActor.action, 'wand');
            const elevation = subtract(originScreen, project(from));
            const points = Array.from({ length: 17 }, (_, i) => {
              const a = angle - Math.PI / 6 + i / 16 * Math.PI / 3;
              return add(project(from), Visual.projectVector([Math.cos(a) * radius, Math.sin(a) * radius]));
            });
            const rangeGroundPolygon = [project(from), ...points];
            const polygon = rangeGroundPolygon.map(point => add(point, elevation));
            addEffect({ type: 'cone', spell: event.spell, stage: 'flight', radius, polygon, rangeGroundPolygon,
              originScreen, centerScreen: polygon[9], attachment: 'wand-plane',
              from: grid(from), to: grid(aim), ang: Math.atan2(vector[1], vector[0]), side });
          } else if (spec.type === 'self' || spec.type === 'summon') {
            if (paintedDispel) {
              addEffect({ type: 'self', spell: event.spell, stage: 'impact', at: actors[caster].pos, attachment: 'body', side });
            } else {
              addEffect({ type: 'self', spell: event.spell, stage: 'cast', radius: finite(spec.radius), at: grid(from), ground: event.spell === 'dispel', side });
            }
          }
        }
        if (groundedHellfire && event.type === 'entitySpawn' && event.entityKind === 'zone' && event.spell === 'hellfire') {
          // The ground pass plays the formation poses as the beginning of this one zone.
          addEffect({ type: 'spell-phase', spell: 'hellfire', stage: 'cast', at: grid(event.center), ground: true,
            entityId: event.entityId, replacedBySpell: true }, 360);
        }
        if (isContact(event)) {
          const target = event.targetSeat || (event.type === 'hit' ? other(caster) : event.actorSeat || event.seat);
          const at = ['burn', 'bleed'].includes(event.type) && target ? actors[target].pos
            : grid(visibleContact(event) || (target ? rootAt(target, event.sceneMs) : from || rootAt(caster, event.sceneMs)));
          if (event.damage > 0) addEffect({ type: 'text', at, text: '-' + event.damage, color: '#ff7a1a' }, 1200);
          let line = 0;
          for (const [key, delta] of Object.entries(event.statusDelta || {})) {
            if (!options.statusText?.[key] || finite(delta.after) <= finite(delta.before)) continue;
            addEffect({ type: 'text', at, text: options.statusText[key], dy: 10 + line++ * 10 }, 1200);
          }
          if (event.type === 'blocked') addEffect({ type: 'text', at, text: '挡下' }, 1200);
          const groundExplosion = event.spell === 'blast' && allEvents.some(item => item.sceneMs === event.sceneMs
            && item.type === 'entityEnd' && item.entityKind === 'zone' && item.entityId === event.entityId && item.endReason === 'landed');
          const paintedBleed = event.type === 'bleed' && assetSelection?.spells?.shadowblade?.stages
            && assetSelection.spells.shadowblade.artStyle === 'handpainted';
          const stage = event.type === 'blocked' ? 'blocked' : paintedBleed ? 'status' : 'impact';
          addEffect({ type: 'spell-phase', spell: event.spell, stage, at, side,
            attachment: 'body', contactKind: event.type, defense: event.reason, suppressMainEffect: groundExplosion });
          if (event.type === 'blocked' && event.reason === 'shield') addEffect({ type: 'spell-phase', spell: 'shield', stage: 'blocked', at, side });
          addEffect({ type: 'burst', spell: event.spell, at, replacedBySpell: true, suppressMainEffect: groundExplosion });
          if (event.spell === 'fireball' && event.type !== 'blocked') addEffect({ type: 'fireball-impact', at, replacedBySpell: true }, 360);
          if (event.damage > 0 && target) flash[sideOf(target)] = Math.max(flash[sideOf(target)], 120 - age, 0);
          if (event.type === 'hit' && event.damage > 0 && age < 300) edge = { color: '#ff3b3b', time: age, life: 300, eventId: event.eventId };
        }
        if (event.type === 'interrupt') {
          const at = actors[caster].pos;
          if (!(groundedHellfire && event.spell === 'hellfire')) {
            addEffect({ type: 'spell-phase', spell: event.spell, stage: 'end', at });
          }
          addEffect({ type: 'text', at, text: '打断' }, 1200);
        }
        if (event.type === 'entityEnd' && !['hit', 'blocked'].includes(event.endReason)) {
          const landing = event.contact || from || rootAt(caster, event.sceneMs);
          const at = grid(landing);
          const stage = event.endReason === 'landed' ? 'impact' : event.entityKind === 'zone' ? 'expire' : 'end';
          let blastBodyBounds;
          if (event.spell === 'blast' && event.endReason === 'landed') {
            const hits = allEvents.filter(item => item.stepTick === event.stepTick && item.type === 'hit'
              && item.entityId === event.entityId && item.targetSeat);
            hits.sort((one, two) => distance(one.beforePos || one.contact, landing) - distance(two.beforePos || two.contact, landing));
            blastBodyBounds = hits.length ? eventActor(hits[0], hits[0].targetSeat, assetSelection).bodyBounds : actors[caster].bodyBounds;
          }
          addEffect({ type: 'spell-phase', spell: event.spell, stage, at, ground: event.entityKind === 'zone',
            contactScreen: event.entityKind === 'projectile' ? projectileEndScreen(event, assetSelection) : undefined,
            radius: finite(event.radius) / 1000, endReason: event.endReason, entityId: event.entityId, blastBodyBounds }, 450);
        }
        if (event.type === 'statusChanged' && event.targetSeat) {
          for (const key of Object.keys(event.statusDelta || {})) {
            const transition = transitionAt(event.targetSeat, key, event.sceneMs);
            if (!transition || transition.event.eventId !== event.eventId || transition.starts) continue;
            const at = actors[event.targetSeat].pos;
            addEffect({ type: 'spell-phase', spell: transition.spell, stage: 'expire', at, stateKey: key,
              ground: ['slowT', 'hang'].includes(key) }, 360);
          }
        }
        if (event.type === 'clashEnd' && event.beam) {
          const geometry = clashGeometry(event.beam, event.sceneMs, assetSelection, event.total);
          addEffect({ type: 'clash-end', spell: event.spell || 'stun', stage: 'impact', at: grid(geometry.meeting),
            contactScreen: geometry.meetingScreen, geometry, reason: event.reason, winner: event.actorSeat, total: event.total }, 450);
        }
        const caption = captionFor(event);
        const captionSide = event.type === 'blocked' && event.targetSeat ? sideOf(event.targetSeat) : side;
        if (caption) captions.push({ eventId: event.eventId, slot: captionSide, text: caption, time: age, until: anchor + 1200 });
      }
      for (const seat of SEATS) {
        const actor = actors[seat];
        for (const key of Object.keys(STATUS_SPELL)) {
          if (key === 'guardian') continue;
          const visualStatus = actor.visualStatus || actor.status;
          const active = key === 'slowT' ? visualStatus.slow.time : key === 'shield' ? actor.visualShield ?? actor.shield : visualStatus[key];
          if (!(active > 0)) continue;
          const start = transitionAt(seat, key, position.sceneMs, position.mediaMs, timeline);
          const spell = start?.spell || STATUS_SPELL[key];
          const ageMs = start ? Math.max(0, timeline ? position.mediaMs - eventAnchor(start.event, timeline)
            : position.sceneMs - start.event.sceneMs) : position.sceneMs;
          const manifest = manifestOf(assetSelection?.spells?.[spell], 'status');
          const bodyAnchor = manifest?.artStyle === 'handpainted' ? spellBodyAnchor(actor, spell) : undefined;
          fx.push({ type: 'spell-phase', spell, stage: 'status', stateKey: key, at: actor.pos,
            actorSeat: start?.event.actorSeat || seat, targetSeat: seat, bodyBounds: actor.bodyBounds, attachment: 'body',
            contactScreen: bodyAnchor || (['slowT', 'shield'].includes(key) ? actor.screen : add(actor.screen, transformed([0, -26], actor.visualTransform))),
            time: ageMs, life: Infinity, remaining: active, color: options.colors?.[spell] || '#cdeaff',
            castId: start?.castId, motion: manifest?.clips?.status ? Visual.sampleMotionFrame(manifest, 'status', ageMs) : null });
        }
        if (actor.casting && !(groundedHellfire && actor.casting.spell === 'hellfire')
          && !(assetSelection?.handpaintedOnly && actor.casting.spell === 'guardian')) {
          const spell = actor.casting.spell;
          const manifest = manifestOf(assetSelection?.spells?.[spell], 'cast');
          const ageMs = actor.action.ageMs;
          fx.push({ type: 'spell-phase', spell, stage: 'cast', time: ageMs, life: Infinity, intensity: actor.casting.progress,
            actorSeat: seat, targetSeat: seat, bodyBounds: actor.bodyBounds,
            at: actor.pos, fromScreen: screenSocket(seat, actor.worldPos, assetSelection, actor.action, 'wand'), attach: 'wand',
            color: options.colors?.[spell] || '#ffffff', motion: manifest?.clips?.cast ? Visual.sampleMotionFrame(manifest, 'cast', ageMs % 360) : null });
        }
      }
      return { fx, captions, flash, edge };
    }

    function captionFor(event) {
      const name = spellName(event.spell);
      if (event.type === 'chant') return `吟唱${name}`;
      if (event.type === 'release') return `释放${name}`;
      if (event.type === 'interrupt') return `${name}被打断`;
      if (event.type === 'blocked') return `挡下${name}`;
      if (event.type === 'hit') return `${name}${event.damage > 0 ? `造成${event.damage}伤害` : '命中'}`;
      if (event.type === 'clash') return '魔咒角力';
      if (event.type === 'clashEnd') return '角力结束';
      return null;
    }

    function sample(position, assetSelection, timeline) {
      const sceneMs = Math.max(0, finite(position?.sceneMs));
      const mediaMs = finite(position?.mediaMs, sceneMs);
      const tailMs = Math.max(0, finite(position?.tailMs));
      const at = { ...position, sceneMs, mediaMs, tailMs };
      const index = Math.min(steps.length, Math.floor(sceneMs / STEP_MS));
      const actors = {};
      for (const seat of SEATS) actors[seat] = actorAt(seat, sceneMs, tailMs, index, assetSelection, at, timeline);
      const snapshot = snapshotAt(index);
      const zones = (snapshot.zones || []).map(zone => {
        const spawn = allEvents.find(event => event.type === 'entitySpawn' && event.entityId === zone.id);
        const ageMs = Math.max(0, sceneMs - (spawn?.sceneMs || 0));
        // Hand-painted fire changes center at the spread event. Pixel fire blends between rule steps.
        if (zone.spell === 'hellfire' && assetSelection?.artStyle === 'handpainted') {
          const manifest = manifestOf(assetSelection.spells?.hellfire, 'status');
          return { ...clone(zone), ownerSeat: zone.owner, owner: zone.owner === display.left ? 'me' : 'opponent',
            center: grid(zone.center), screen: project(zone.center), radius: finite(zone.radius) / 1000, ageMs,
            motion: manifest?.clips?.status ? Visual.sampleMotionFrame(manifest, 'status', ageMs) : null,
            timeLeft: Math.max(0, ((zone.end ?? -1) + 1) * STEP_MS - sceneMs) / 1000 };
        }
        const next = snapshotAt(index + 1)?.zones?.find(item => item.id === zone.id);
        const center = next ? mix(zone.center, next.center, sceneMs / STEP_MS - index) : zone.center;
        const landsAt = zone.land == null ? null : (zone.land + 1) * STEP_MS;
        const progress = landsAt == null ? 1 : clamp(ageMs / Math.max(1, landsAt - (spawn?.sceneMs || 0)), 0, 1);
        const from = spawn?.from || zone.center;
        const flightRoot = mix(from, zone.center, progress);
        const caster = actorAt(zone.owner, spawn?.sceneMs || sceneMs, 0, Math.min(steps.length, Math.floor((spawn?.sceneMs || sceneMs) / STEP_MS)), assetSelection);
        const wandOffset = subtract(screenSocket(zone.owner, from, assetSelection, caster.action, 'wand'), project(from));
        const flightScreen = add(project(flightRoot), [wandOffset[0] * (1 - progress), wandOffset[1] * (1 - progress) - Math.sin(Math.PI * progress) * 55]);
        const stage = zone.spell === 'blast' ? 'flight' : 'status';
        const manifest = manifestOf(assetSelection?.spells?.[zone.spell], stage);
        return { ...clone(zone), ownerSeat: zone.owner, owner: zone.owner === display.left ? 'me' : 'opponent',
          center: grid(center), screen: project(center), radius: finite(zone.radius) / 1000, ageMs,
          flightScreen, flightGroundScreen: project(flightRoot), progress,
          motion: manifest?.clips?.[stage] ? Visual.sampleMotionFrame(manifest, stage, ageMs) : null,
          landsIn: landsAt == null ? 0 : Math.max(0, landsAt - sceneMs) / 1000,
          timeLeft: Math.max(0, ((zone.end ?? zone.land ?? -1) + 1) * STEP_MS - sceneMs) / 1000 };
      });
      const clash = snapshot.clash ? { ...clone(snapshot.clash), myTotal: snapshot.clash.total[display.left], oppTotal: snapshot.clash.total[display.right],
        round: Math.min(5, snapshot.clash.round + 1),
        geometry: clashGeometry(snapshot.clash.beam, sceneMs, assetSelection, snapshot.clash.total), leftSeat: display.left, rightSeat: display.right } : null;
      const projectiles = projectilesAt(sceneMs, index, assetSelection);
      const guardians = guardiansAt(at, actors, projectiles, assetSelection, timeline);
      const view = { me: actors[display.left], opponent: actors[display.right], display: { ...display },
        game: { tick: index, time: sceneMs / 1000,
          projectiles, zones, guardians, clash, spellbook, events: [] } };
      return { tick: index, position: at, display: { ...display }, actors, view, over: clone(snapshot.over), ...effectsAt(at, actors, timeline, assetSelection) };
    }

    function artworkSpells() {
      const ids = new Set();
      for (const event of allEvents) {
        if (event.spell) ids.add(event.spell);
        for (const status of Object.keys(event.statusDelta ?? {})) {
          if (STATUS_SPELL[status]) ids.add(STATUS_SPELL[status]);
        }
        if (event.type === 'blocked' && event.reason === 'shield') ids.add('shield');
        if (event.type === 'clashEnd' && event.beam && !event.spell) ids.add('stun');
      }
      return ids;
    }

    const api = { append, events: () => clone(allEvents), artworkSpells,
      eventsBetween: (afterSceneMs, throughSceneMs) => clone(eventsInRange(afterSceneMs, throughSceneMs)),
      endTick: () => steps.length,
      snapshotStorage: () => archive?.stats() || null,
      outcome: () => clone(snapshotAt(steps.length).over), sample };
    return api;
  }

  return { createTrack };
}));
