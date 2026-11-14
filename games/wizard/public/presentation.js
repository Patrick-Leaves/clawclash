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
  const manifestOf = item => item?.manifest || item;
  const hangingHeights = new WeakMap();

  // Apply the exact same root-relative transform to pixels and attachment points.
  function transformed(point, transform) {
    if (!transform) return point.slice();
    const x = point[0] * transform.scale[0], y = point[1] * transform.scale[1];
    const cos = Math.cos(transform.rotation), sin = Math.sin(transform.rotation);
    return [x * cos - y * sin + transform.offset[0], x * sin + y * cos + transform.offset[1]];
  }

  // The track owns immutable value copies. Sampling only reads these indices and explicit clocks.
  function createTrack(initialRecord, options = {}) {
    if (!initialRecord || initialRecord.kind !== 'initial' || !initialRecord.finalSnapshot?.actors) {
      throw new Error('表现轨迹缺少初始状态');
    }
    const initial = clone(initialRecord);
    const leftSeat = initial.leftSeat === 'b' ? 'b' : 'a';
    const display = { left: leftSeat, right: leftSeat === 'a' ? 'b' : 'a' };
    const sideOf = seat => seat === display.left ? 'left' : 'right';
    const other = seat => seat === 'a' ? 'b' : 'a';
    const snapshots = [initial.finalSnapshot];
    const steps = [];
    const allEvents = [];
    const groups = { a: new Map(), b: new Map() };
    const casts = new Map();
    const statusTransitions = { a: new Map(), b: new Map() };
    const defeatedAt = Object.fromEntries(SEATS.map(seat => [seat, initial.finalSnapshot.actors[seat].hp <= 0 ? 0 : null]));
    const travel = { a: [0], b: [0] };
    const movement = { a: [], b: [] };
    const spellbook = options.spellbook || {};
    const spellName = id => options.names?.[id] || spellbook[id]?.name || id;

    function movementAt(index, seat) {
      const record = steps[index];
      if (!record) return snapshots[index].actors[seat].pos;
      const movement = record.phases?.find(phase => phase.phase === 'movement');
      if (movement?.actors?.[seat]) return movement.actors[seat].pos;
      const contact = record.events.find(event => event.targetSeat === seat && Array.isArray(event.beforePos));
      return contact?.beforePos || record.finalSnapshot.actors[seat].pos;
    }

    function rootAt(seat, sceneMs, tailMs = 0) {
      const bounded = clamp(sceneMs, 0, steps.length * STEP_MS);
      const index = Math.floor(bounded / STEP_MS);
      const fraction = (bounded - index * STEP_MS) / STEP_MS;
      const base = index < steps.length
        ? mix(snapshots[index].actors[seat].pos, movementAt(index, seat), fraction)
        : snapshots[index].actors[seat].pos.slice();
      const group = groups[seat].get(index);
      if (!group) return base;
      const age = sceneMs - group.at + tailMs;
      return add(base, group.offset.map(value => value * Math.max(0, 1 - age / STEP_MS)));
    }

    function append(record) {
      if (!record || record.kind !== 'step' || record.stepTick !== steps.length || record.completedSteps !== steps.length + 1) {
        throw new Error('表现记录必须按连续顺序追加');
      }
      if (!record.finalSnapshot?.actors) throw new Error('表现记录缺少最终状态');
      const owned = clone(record);
      owned.events = owned.events || [];
      owned.phases = owned.phases || [];
      const boundary = owned.completedSteps;
      steps.push(owned);
      snapshots.push(owned.finalSnapshot);
      for (const seat of SEATS) {
        if (defeatedAt[seat] == null && owned.finalSnapshot.actors[seat].hp <= 0) defeatedAt[seat] = boundary * STEP_MS;
        const affected = owned.events.filter(event => event.targetSeat === seat && Array.isArray(event.beforePos) && Array.isArray(event.afterPos));
        if (affected.length) {
          const visible = movementAt(boundary - 1, seat).slice();
          const final = owned.finalSnapshot.actors[seat].pos;
          groups[seat].set(boundary, { at: boundary * STEP_MS, root: visible, offset: subtract(visible, final) });
        }
        const delta = subtract(movementAt(boundary - 1, seat), snapshots[boundary - 1].actors[seat].pos);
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
        if (event.type === 'outcome') event.over = event.over || event.outcome || owned.finalSnapshot.over;
        if (event.castId != null && ['chant', 'release', 'interrupt'].includes(event.type)) {
          const cast = casts.get(event.castId) || {};
          cast[event.type] = event;
          casts.set(event.castId, cast);
        }
        if (event.type === 'statusChanged' && event.targetSeat) {
          for (const [key, delta] of Object.entries(event.statusDelta || {})) {
            if (!STATUS_SPELL[key]) continue;
            const before = delta.before, after = delta.after;
            const starts = typeof after === 'number' ? after > finite(before)
              : after && (!before || (key === 'bleed' && event.castId != null) || after.expire > before.expire);
            const ends = before && !after;
            if (!starts && !ends) continue;
            const entries = statusTransitions[event.targetSeat].get(key) || [];
            const previous = entries.at(-1);
            entries.push({ event, starts: !!starts, spell: starts ? (event.spell && event.spell !== 'dispel' ? event.spell : STATUS_SPELL[key]) : previous?.spell || STATUS_SPELL[key],
              castId: starts ? event.castId : previous?.castId });
            statusTransitions[event.targetSeat].set(key, entries);
          }
        }
        allEvents.push(event);
      }
      return api;
    }

    function transitionAt(seat, key, sceneMs) {
      return statusTransitions[seat].get(key)?.findLast(item => item.event.sceneMs <= sceneMs);
    }

    function actorTransform(seat, sceneMs, tailMs = 0, assetSelection) {
      const selected = assetSelection?.actors?.[seat];
      const manifest = selected?.manifest;
      let lift = (selected?.rootAnchor?.[1] || 46) + 8;
      if (manifest) {
        if (!hangingHeights.has(manifest)) {
          const frames = ['hang.left', 'hang.right'].flatMap(name => manifest.clips[name]?.frames || []);
          const height = frames.length ? Math.max(...frames.map(ref => manifest.rootAnchor[1] - manifest.frames[ref.id].trim[1])) : manifest.rootAnchor[1];
          hangingHeights.set(manifest, height + 8);
        }
        lift = hangingHeights.get(manifest);
      }
      const transition = transitionAt(seat, 'hang', sceneMs);
      if (!transition) return snapshots[0].actors[seat].status?.hang > 0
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
      const before = event.beforePos || snapshots[boundary].actors[event.targetSeat].pos;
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

    function actionFor(seat, actor, sceneMs, tailMs, index, assetSelection) {
      const opponent = rootAt(other(seat), sceneMs, tailMs);
      const own = actor.worldPos;
      const clashBeam = snapshots[index].clash?.beam?.[seat];
      let aim = clashBeam?.aim || (actor.casting?.aim ? actor.casting.aim.map(value => value * 1000) : opponent);
      const recent = eventsInRange(sceneMs - 300, sceneMs).filter(event => event.actorSeat === seat || event.targetSeat === seat);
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
      const move = movement[seat][index];
      const moving = move?.length > 0;
      const delta = move?.delta || [0, 0];
      const direction = Math.abs(delta[0]) >= Math.abs(delta[1])
        ? (Math.sign(delta[0]) === (facing === 'right' ? 1 : -1) ? 'forward' : 'back') : delta[1] > 0 ? 'far' : 'near';
      const travelled = travel[seat][index] + (move?.length || 0) * (sceneMs / STEP_MS - index);
      let gaitPhase = travelled / 0.9;
      let state = 'idle';
      let ageMs = sceneMs;
      let name = `idle.${facing}`;
      const controlled = ['petrify', 'hang', 'stun', 'dance', 'disarm'].find(key => actor.status[key] > 0);
      if (actor.hp <= 0) {
        state = 'defeated';
        ageMs = tailMs;
        name = `defeated.${facing}`;
      } else if (controlled) {
        state = controlled;
        ageMs = Math.max(0, sceneMs - (transitionAt(seat, controlled, sceneMs)?.event.sceneMs || 0));
        name = `${controlled}.${facing}`;
      } else if (interrupt && sceneMs - interrupt.sceneMs < 300) {
        state = 'interrupt';
        ageMs = sceneMs - interrupt.sceneMs;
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
      } else if (release && sceneMs - release.sceneMs < 300) {
        state = 'cast.release';
        ageMs = sceneMs - release.sceneMs;
        const releaseDuration = duration(manifest?.clips?.[`cast.release.${facing}.${aimBand}`]) || 150;
        if (ageMs >= releaseDuration) { state = 'cast.recover'; ageMs -= releaseDuration; }
        name = `${state}.${facing}.${aimBand}`;
      } else if (hit && sceneMs - hit.sceneMs < 250) {
        const pushed = hit.beforePos && hit.afterPos && distance(hit.beforePos, hit.afterPos) > 0;
        state = pushed || hit.damage >= 15 ? 'hurt.heavy' : 'hurt.light';
        ageMs = sceneMs - hit.sceneMs;
        name = `${state}.${facing}`;
      } else if (block && sceneMs - block.sceneMs < 250) {
        state = 'guard'; ageMs = sceneMs - block.sceneMs; name = `guard.${facing}`;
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
        const previous = movement[seat][index - 1];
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

    function actorAt(seat, sceneMs, tailMs, index, assetSelection) {
      const raw = snapshots[index].actors[seat];
      const worldPos = rootAt(seat, sceneMs, tailMs);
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
        visualTransform: actorTransform(seat, sceneMs, tailMs, assetSelection),
        guardian: raw.guardian ? { time: Math.max(0, raw.guardian.expire + 1 - sceneMs / STEP_MS) / 10, charges: raw.guardian.charges, castId: raw.guardian.castId } : null };
      actor.action = actionFor(seat, actor, sceneMs, tailMs, index, assetSelection);
      return actor;
    }

    function projectilesAt(sceneMs, index, assetSelection) {
      const fraction = sceneMs / STEP_MS - index;
      const current = snapshots[index].projectiles || [];
      if (index >= steps.length) return current.map(item => projectileView(item, item.pos, flightScreen(item, item.pos, sceneMs, assetSelection), sceneMs, assetSelection));
      const next = snapshots[index + 1].projectiles || [];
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
      const manifest = manifestOf(assetSelection?.spells?.[item.spell]);
      const motion = manifest?.clips?.flight ? Visual.sampleMotionFrame(manifest, 'flight', ageMs) : null;
      return { ...clone(item), ownerSeat: item.owner, owner: item.owner === display.left ? 'me' : 'opponent', ageMs, motion,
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
      const projectile = snapshots[event.stepTick]?.projectiles?.find(item => item.id === event.entityId);
      const caster = eventActor(event, event.actorSeat, assetSelection);
      const from = projectile ? flightScreen(projectile, event.segment[0], event.stepTick * STEP_MS, assetSelection)
        : screenSocket(event.actorSeat, event.from || event.segment[0], assetSelection, caster.action, 'wand');
      const offset = subtract(candidate, from);
      const forward = offset[0] * direction[0] + offset[1] * direction[1];
      // Keep beam geometry on its true ray. A close target can sit behind the extended wand.
      // Projectile contacts retain their body socket unless it would reverse their final segment.
      if (projectile && forward >= 1) return candidate;
      return add(from, direction.map(value => value * Math.max(1, forward)));
    }

    function flightScreen(item, pos, sceneMs, assetSelection) {
      const base = add(project(pos), [0, -26]);
      const spawn = allEvents.find(event => event.type === 'entitySpawn' && event.entityKind === 'projectile' && event.entityId === item.id);
      if (!spawn || sceneMs >= spawn.sceneMs + STEP_MS) return base;
      const actor = eventActor(spawn, spawn.actorSeat, assetSelection);
      const wand = item.spell === 'guardian' ? add(project(spawn.from), [spawn.actorSeat === display.left ? 22 : -22, -12])
        : screenSocket(spawn.actorSeat, spawn.from, assetSelection, actor.action, 'wand');
      const offset = subtract(wand, add(project(spawn.from), [0, -26]));
      return add(base, offset.map(value => value * clamp(1 - (sceneMs - spawn.sceneMs) / STEP_MS, 0, 1)));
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
      const identity = seat => options.appearances?.[seat]?.guardian || assetSelection?.actors?.[seat]?.appearance?.guardian || 'deer';
      const push = (seat, state, ageMs, screen, data = {}) => {
        const guardianId = identity(seat);
        const manifest = manifestOf(assetSelection?.guardians?.[guardianId]);
        result.push({ ownerSeat: seat, guardianId, state, ageMs, charges: 0, screen,
          angle: seat === display.left ? 0 : Math.PI, ...data,
          motion: manifest?.clips?.[state] ? Visual.sampleMotionFrame(manifest, state, ageMs) : null });
      };
      for (const seat of SEATS) {
        const actor = actors[seat];
        const history = transitionAt(seat, 'guardian', position.sceneMs);
        const side = seat === display.left ? 1 : -1;
        const screen = add(actor.screen, [side * 22, -12]);
        if (actor.guardian) {
          const ageMs = Math.max(0, position.sceneMs - (history?.event.sceneMs || 0));
          const blocked = allEvents.findLast(event => event.sceneMs <= position.sceneMs && event.type === 'blocked' && event.reason === 'guardian' && event.targetSeat === seat);
          const blockAge = blocked ? position.mediaMs - eventAnchor(blocked, timeline) : Infinity;
          const intercept = blockAge >= 0 && blockAge < 360;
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
        const velocity = Visual.projectVector(projectile.vel);
        push(projectile.ownerSeat, 'charge', projectile.ageMs, projectile.screen,
          { castId: projectile.castId, entityId: projectile.id, angle: Math.atan2(velocity[1], velocity[0]) });
      }
      for (const event of allEvents) {
        if (event.spell !== 'guardian' || event.type !== 'entityEnd' || event.sceneMs > position.sceneMs) continue;
        const ageMs = position.mediaMs - eventAnchor(event, timeline);
        if (ageMs >= 0 && ageMs < 360) {
          const hit = allEvents.find(item => item.stepTick === event.stepTick && isContact(item) && item.entityId === event.entityId);
          push(event.actorSeat, 'end', ageMs, hit ? contactScreen(hit, assetSelection) : add(project(event.contact), [0, -26]),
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
      for (const event of allEvents) {
        if (event.sceneMs > position.sceneMs) continue;
        const anchor = eventAnchor(event, timeline);
        const age = position.mediaMs - anchor;
        if (age < 0 || age >= 1200) continue;
        const target = event.targetSeat || (event.type === 'hit' ? other(event.actorSeat || event.seat || 'a') : event.actorSeat || event.seat);
        const caster = event.actorSeat || event.seat || 'a';
        const contact = visibleContact(event) || (target ? rootAt(target, event.sceneMs) : null);
        const from = event.from || rootAt(caster, event.sceneMs);
        const color = options.colors?.[event.spell] || '#ffffff';
        const side = sideOf(caster);
        const addEffect = (effect, life = 450) => {
          if (age >= life) return;
          const item = { ...effect, color: effect.color || color, eventId: event.eventId, castId: event.castId, time: age, life };
          if (item.at && !item.contactScreen) item.contactScreen = add(project(item.at.map(value => value * 1000)), effect.ground ? [0, 0] : [0, -26]);
          if (item.from) {
            const frameActor = eventActor(event, caster, assetSelection);
            item.fromScreen = screenSocket(caster, from, assetSelection, frameActor.action, 'wand');
          }
          if (item.to) item.toScreen = effect.contactEvent ? contactScreen(effect.contactEvent, assetSelection)
            : add(project(item.to.map(value => value * 1000)), subtract(item.fromScreen, project(from)));
          if (isContact(event) && event.targetSeat) item.contactScreen = contactScreen(event, assetSelection);
          if (effect.type === 'fireball-cast') item.contactScreen = item.fromScreen;
          if (effect.stage && effect.spell) {
            const manifest = manifestOf(assetSelection?.spells?.[effect.spell]);
            if (manifest?.clips?.[effect.stage]) item.motion = Visual.sampleMotionFrame(manifest, effect.stage, age);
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
          const spec = spellbook[event.spell] || {};
          const hit = allEvents.find(item => item.stepTick === event.stepTick && ['hit', 'blocked'].includes(item.type)
            && item.castId != null && item.castId === event.castId && item.actorSeat === caster
            && (event.targetSeat == null || item.targetSeat === event.targetSeat)
            && (item.entityId ?? null) === (event.entityId ?? null));
          const segment = event.segment;
          const to = hit ? visibleContact(hit) : segment?.[1] || event.aim || from;
          addEffect({ type: 'spell-phase', spell: event.spell, stage: 'cast', at: grid(from), from: grid(from), attach: 'wand', side }, 360);
          if (event.spell === 'fireball') addEffect({ type: 'fireball-cast', at: grid(from), from: grid(from), side, replacedBySpell: true }, 180);
          else if (spec.type === 'beam' || segment) {
            const clash = allEvents.some(item => item.stepTick === event.stepTick && item.type === 'clash');
            if (!clash) addEffect({ type: 'beam', spell: event.spell, stage: 'flight', from: grid(segment?.[0] || from), to: grid(to), contactEvent: hit, side });
          }
          else if (spec.type === 'cone') {
            const aim = event.aim || to;
            const vector = Visual.projectVector(grid(subtract(aim, from)));
            const direction = subtract(aim, from);
            const angle = Math.atan2(direction[1], direction[0]);
            const radius = finite(spec.radius, 5);
            const points = Array.from({ length: 17 }, (_, i) => {
              const a = angle - Math.PI / 6 + i / 16 * Math.PI / 3;
              return add(project(from), Visual.projectVector([Math.cos(a) * radius, Math.sin(a) * radius]));
            });
            addEffect({ type: 'cone', spell: event.spell, stage: 'flight', radius, polygon: [project(from), ...points],
              from: grid(from), to: grid(aim), ang: Math.atan2(vector[1], vector[0]), side });
          } else if (spec.type === 'self' || spec.type === 'summon') {
            addEffect({ type: 'self', spell: event.spell, stage: 'cast', radius: finite(spec.radius), at: grid(from), ground: event.spell === 'dispel', side });
          }
        }
        if (isContact(event)) {
          const at = ['burn', 'bleed'].includes(event.type) && target ? actors[target].pos : grid(contact || from);
          if (event.damage > 0) addEffect({ type: 'text', at, text: '-' + event.damage, color: '#ff7a1a' }, 1200);
          let line = 0;
          for (const [key, delta] of Object.entries(event.statusDelta || {})) {
            if (!options.statusText?.[key] || finite(delta.after) <= finite(delta.before)) continue;
            addEffect({ type: 'text', at, text: options.statusText[key], dy: 10 + line++ * 10 }, 1200);
          }
          if (event.type === 'blocked') addEffect({ type: 'text', at, text: '挡下' }, 1200);
          addEffect({ type: 'spell-phase', spell: event.spell, stage: event.type === 'blocked' ? 'blocked' : 'impact', at, side,
            contactKind: event.type, defense: event.reason });
          if (event.type === 'blocked' && event.reason === 'shield') addEffect({ type: 'spell-phase', spell: 'shield', stage: 'blocked', at, side });
          addEffect({ type: 'burst', spell: event.spell, at, replacedBySpell: true });
          if (event.spell === 'fireball' && event.type !== 'blocked') addEffect({ type: 'fireball-impact', at, replacedBySpell: true }, 360);
          if (event.damage > 0 && target) flash[sideOf(target)] = Math.max(flash[sideOf(target)], 120 - age, 0);
          if (event.type === 'hit' && event.damage > 0 && age < 300) edge = { color: '#ff3b3b', time: age, life: 300, eventId: event.eventId };
        }
        if (event.type === 'interrupt') {
          const at = actors[caster].pos;
          addEffect({ type: 'spell-phase', spell: event.spell, stage: 'end', at });
          addEffect({ type: 'text', at, text: '打断' }, 1200);
        }
        if (event.type === 'entityEnd' && !['hit', 'blocked'].includes(event.endReason)) {
          const at = grid(event.contact || event.from || from);
          const stage = event.endReason === 'landed' ? 'impact' : event.entityKind === 'zone' ? 'expire' : 'end';
          addEffect({ type: 'spell-phase', spell: event.spell, stage, at, ground: event.entityKind === 'zone',
            radius: finite(event.radius) / 1000, endReason: event.endReason, entityId: event.entityId }, 450);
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
          const active = key === 'slowT' ? actor.status.slow.time : key === 'shield' ? actor.shield : actor.status[key];
          if (!(active > 0)) continue;
          const start = transitionAt(seat, key, position.sceneMs);
          const spell = start?.spell || STATUS_SPELL[key];
          const ageMs = Math.max(0, position.sceneMs - (start?.event.sceneMs || 0));
          const manifest = manifestOf(assetSelection?.spells?.[spell]);
          fx.push({ type: 'spell-phase', spell, stage: 'status', stateKey: key, at: actor.pos,
            contactScreen: ['slowT', 'shield'].includes(key) ? actor.screen : add(actor.screen, transformed([0, -26], actor.visualTransform)),
            time: ageMs, life: Infinity, remaining: active, color: options.colors?.[spell] || '#cdeaff',
            castId: start?.castId, motion: manifest?.clips?.status ? Visual.sampleMotionFrame(manifest, 'status', ageMs) : null });
        }
        if (actor.casting) {
          const spell = actor.casting.spell;
          const manifest = manifestOf(assetSelection?.spells?.[spell]);
          const ageMs = actor.action.ageMs;
          fx.push({ type: 'spell-phase', spell, stage: 'cast', time: ageMs, life: Infinity, intensity: actor.casting.progress,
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
      for (const seat of SEATS) actors[seat] = actorAt(seat, sceneMs, tailMs, index, assetSelection);
      const snapshot = snapshots[index];
      const zones = (snapshot.zones || []).map(zone => {
        const spawn = allEvents.find(event => event.type === 'entitySpawn' && event.entityId === zone.id);
        const next = snapshots[index + 1]?.zones?.find(item => item.id === zone.id);
        const center = next ? mix(zone.center, next.center, sceneMs / STEP_MS - index) : zone.center;
        const ageMs = Math.max(0, sceneMs - (spawn?.sceneMs || 0));
        const landsAt = zone.land == null ? null : (zone.land + 1) * STEP_MS;
        const progress = landsAt == null ? 1 : clamp(ageMs / Math.max(1, landsAt - (spawn?.sceneMs || 0)), 0, 1);
        const from = spawn?.from || zone.center;
        const flightRoot = mix(from, zone.center, progress);
        const caster = actorAt(zone.owner, spawn?.sceneMs || sceneMs, 0, Math.min(steps.length, Math.floor((spawn?.sceneMs || sceneMs) / STEP_MS)), assetSelection);
        const wandOffset = subtract(screenSocket(zone.owner, from, assetSelection, caster.action, 'wand'), project(from));
        const flightScreen = add(project(flightRoot), [wandOffset[0] * (1 - progress), wandOffset[1] * (1 - progress) - Math.sin(Math.PI * progress) * 55]);
        const manifest = manifestOf(assetSelection?.spells?.[zone.spell]);
        return { ...clone(zone), ownerSeat: zone.owner, owner: zone.owner === display.left ? 'me' : 'opponent',
          center: grid(center), screen: project(center), radius: finite(zone.radius) / 1000, ageMs,
          flightScreen, flightGroundScreen: project(flightRoot), progress,
          motion: manifest?.clips?.[zone.spell === 'blast' ? 'flight' : 'status'] ? Visual.sampleMotionFrame(manifest, zone.spell === 'blast' ? 'flight' : 'status', ageMs) : null,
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

    const api = { append, events: () => clone(allEvents),
      eventsBetween: (afterSceneMs, throughSceneMs) => clone(eventsInRange(afterSceneMs, throughSceneMs)),
      endTick: () => steps.length,
      outcome: () => clone(snapshots[snapshots.length - 1].over), sample };
    return api;
  }

  return { createTrack };
}));
