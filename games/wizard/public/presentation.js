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
        allEvents.push(event);
      }
      return api;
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
      let aim = actor.casting?.aim ? actor.casting.aim.map(value => value * 1000) : opponent;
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
      if (actor.hp <= 0) {
        state = 'defeated';
        ageMs = tailMs;
        name = `defeated.${facing}`;
      } else if (interrupt && sceneMs - interrupt.sceneMs < 300) {
        state = 'interrupt';
        ageMs = sceneMs - interrupt.sceneMs;
        name = `interrupt.${facing}`;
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
        name = `cast.move.${direction}.${facing}.${aimBand}`;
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
        ageMs = gaitPhase * (duration(clip) || 400);
      }
      if (manifest && !manifest.clips[name]) {
        const candidates = [`${state}.${facing}`, `${state}.${facing}.flat`, `${state.split('.')[0]}.${facing}`, `idle.${facing}`];
        name = candidates.find(candidate => manifest.clips[candidate]) || Object.keys(manifest.clips).find(candidate => candidate.startsWith(state + '.')) || `idle.${facing}`;
      }
      const action = { state, clip: name, ageMs, facing, aimBand, gaitPhase, castStage };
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
        guardian: raw.guardian ? { time: Math.max(0, raw.guardian.expire - sceneMs / STEP_MS) / 10, charges: raw.guardian.charges } : null };
      actor.action = actionFor(seat, actor, sceneMs, tailMs, index, assetSelection);
      return actor;
    }

    function projectilesAt(sceneMs, index, assetSelection) {
      const fraction = sceneMs / STEP_MS - index;
      const current = snapshots[index].projectiles || [];
      if (index >= steps.length) return current.map(item => projectileView(item, item.pos, flightScreen(item, item.pos, sceneMs, assetSelection)));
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
        out.push(projectileView(item, pos, screen));
      }
      return out;
    }

    function projectileView(item, pos, screen) {
      const from = item.from || pos;
      const aim = item.aim || pos;
      const length = distance(from, aim) || 1;
      return { ...clone(item), ownerSeat: item.owner, owner: item.owner === display.left ? 'me' : 'opponent',
        worldPos: pos.slice(), pos: grid(pos), screen, from: grid(from), aim: grid(aim),
        vel: subtract(aim, from).map(value => value / length * finite(item.speed) / 100),
        radius: finite(item.radius) / 1000, rangeLeft: (finite(item.range) - finite(item.dist)) / 1000 };
    }

    function screenSocket(seat, at, assetSelection, action, socketName) {
      const manifest = assetSelection?.actors?.[seat]?.manifest;
      if (manifest?.clips?.[action.clip]) {
        const motion = Visual.sampleMotionFrame(manifest, action.clip, action.ageMs);
        const socket = motion.sockets[socketName] || motion.sockets[socketName === 'wand' ? 'wandTip' : 'hitCenter'];
        if (socket) return add(project(at), socket);
      }
      const pixel = project(at);
      return socketName === 'wand' ? [pixel[0] + (action.facing === 'left' ? -14 : 14), pixel[1] - 26] : [pixel[0], pixel[1] - 26];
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
      const wand = screenSocket(spawn.actorSeat, spawn.from, assetSelection, actor.action, 'wand');
      const offset = subtract(wand, add(project(spawn.from), [0, -26]));
      return add(base, offset.map(value => value * clamp(1 - (sceneMs - spawn.sceneMs) / STEP_MS, 0, 1)));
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
          if (item.at) item.contactScreen = add(project(item.at.map(value => value * 1000)), [0, -26]);
          if (item.from) {
            const frameActor = eventActor(event, caster, assetSelection);
            item.fromScreen = screenSocket(caster, from, assetSelection, frameActor.action, 'wand');
          }
          if (item.to) item.toScreen = effect.contactEvent ? contactScreen(effect.contactEvent, assetSelection)
            : add(project(item.to.map(value => value * 1000)), subtract(item.fromScreen, project(from)));
          if (isContact(event) && event.targetSeat) item.contactScreen = contactScreen(event, assetSelection);
          if (effect.type === 'fireball-cast') item.contactScreen = item.fromScreen;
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
          if (event.spell === 'fireball') addEffect({ type: 'fireball-cast', at: grid(from), from: grid(from), side }, 180);
          else if (spec.type === 'beam' || segment) addEffect({ type: 'beam', spell: event.spell, from: grid(segment?.[0] || from), to: grid(to), contactEvent: hit, side });
          else if (spec.type === 'cone') {
            const vector = Visual.projectVector(grid(subtract(to, from)));
            addEffect({ type: 'cone', spell: event.spell, from: grid(from), to: grid(to), ang: Math.atan2(vector[1], vector[0]), side });
          } else if (spec.type === 'self' || spec.type === 'summon') addEffect({ type: 'self', spell: event.spell, at: grid(from), side });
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
          addEffect({ type: 'burst', spell: event.spell, at });
          if (event.spell === 'fireball') addEffect({ type: 'fireball-impact', at }, 360);
          if (target) flash[sideOf(target)] = Math.max(flash[sideOf(target)], 120 - age, 0);
          if (event.type === 'hit' && age < 300) edge = { color: '#ff3b3b', time: age, life: 300, eventId: event.eventId };
        }
        if (event.type === 'interrupt') {
          const at = actors[caster].pos;
          addEffect({ type: 'burst', at });
          addEffect({ type: 'text', at, text: '打断' }, 1200);
        }
        const caption = captionFor(event);
        const captionSide = event.type === 'blocked' && event.targetSeat ? sideOf(event.targetSeat) : side;
        if (caption) captions.push({ eventId: event.eventId, slot: captionSide, text: caption, time: age, until: anchor + 1200 });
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
      const zones = (snapshot.zones || []).map(zone => ({ ...clone(zone), ownerSeat: zone.owner,
        owner: zone.owner === display.left ? 'me' : 'opponent', center: grid(zone.center), radius: finite(zone.radius) / 1000,
        landsIn: zone.land == null ? 0 : Math.max(0, zone.land - sceneMs / STEP_MS) / 10,
        timeLeft: Math.max(0, (zone.end ?? zone.land ?? 0) - sceneMs / STEP_MS) / 10 }));
      const clash = snapshot.clash ? { ...clone(snapshot.clash), myTotal: snapshot.clash.total[display.left], oppTotal: snapshot.clash.total[display.right] } : null;
      const view = { me: actors[display.left], opponent: actors[display.right], display: { ...display },
        game: { tick: index, time: sceneMs / 1000,
          projectiles: projectilesAt(sceneMs, index, assetSelection), zones, clash, spellbook, events: [] } };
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
