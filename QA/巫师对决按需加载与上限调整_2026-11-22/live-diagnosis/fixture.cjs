'use strict';

const { liveActions, liveSeed } = require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

async function attachLiveFixture(page, mode = 'off', movement = false) {
  await page.evaluate(({ mode, actions, movement, seed }) => {
    const schedule = actions.map(([tick, key]) => [tick, String(key), 'keydown']);
    if (movement) schedule.push([360, 'ArrowUp', 'keydown'], [363, 'ArrowUp', 'keyup'],
      [420, 'ArrowDown', 'keydown'], [423, 'ArrowDown', 'keyup']);
    schedule.sort((a, b) => a[0] - b[0]);
    const fixture = window.__liveFixture = { mode, seed, seedCalls: 0, inputs: [], events: [], jobs: [], errors: [] };
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, opts, hooks) {
      let player, selection, actionIndex = 0;
      const forecasts = new Set();
      const originalRandom = Math.random;
      // The normal createLive function draws its seed synchronously once.
      Math.random = () => {
        fixture.seedCalls++;
        Math.random = originalRandom;
        return (fixture.seed + 0.25) / 1e9;
      };
      try {
        player = render.createLive(canvas, opts, {
          ...hooks,
          onAssets(assets) {
            selection = assets;
            hooks.onAssets?.(assets);
          },
          onFrame(frame) {
            hooks.onFrame?.(frame);
            const tick = player.state().simulationTick;
            while (actionIndex < schedule.length && schedule[actionIndex][0] <= tick) {
              const [scheduled, key, type] = schedule[actionIndex++];
              fixture.inputs.push({ scheduled, tick, key, type });
              document.body.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
            }
            for (const event of frame.view.game.events) {
              if (['chant', 'release', 'interrupt', 'outcome'].includes(event.type)) {
                fixture.events.push([event.tick, event.eventId, event.type, event.seat, event.spell, event.castId]);
              }
              if (mode !== 'next' || event.type !== 'chant' || !['fireball', 'frost', 'blast'].includes(event.spell)
                || !event.castId || !selection?.prefetch || frame.status !== 'playing') continue;
              const key = event.castId + '/flight';
              if (forecasts.has(key)) continue;
              forecasts.add(key);
              prefetchFlight(frame.actors, event, tick, key).catch(error => fixture.errors.push(error.message));
            }
          },
          onEnd(end) {
            fixture.final = { over: end.over, hp: [end.view.me.hp, end.view.opponent.hp],
              focus: [end.view.me.focus, end.view.opponent.focus], pos: [end.view.me.pos, end.view.opponent.pos] };
            hooks.onEnd?.(end);
          },
        });
        return player;
      } finally {
        Math.random = originalRandom;
      }

      async function prefetchFlight(actors, event, tick, key) {
        const stage = 'flight';
        const before = selection.spells[event.spell]?.stages?.get(stage);
        // Existing foreground owns actors and scenery. Add only the first page
        // of this predictable phase, using the normal staged asset lookup.
        const job = { key, spell: event.spell, tick, at: performance.now(), stageAlreadyReady: Boolean(before), samples: 0 };
        fixture.jobs.push(job);
        job.loadedImage = await selection.prefetch(() => {
          job.samples++;
          const manifest = selection.spells[event.spell]?.stages?.get(stage);
          const motion = manifest?.clips?.flight ? window.WizardVisual.sampleMotionFrame(manifest, stage, 0) : null;
          if (motion) job.page = motion.url;
          return { actors, view: { game: {} }, fx: [{ type: 'spell-phase', spell: event.spell, stage, motion }] };
        });
        job.stageReady = !!selection.spells[event.spell]?.stages?.get(stage);
        job.finishedAt = performance.now();
      }
    } };
  }, { mode, actions: liveActions, movement, seed: liveSeed });
}

module.exports = { attachLiveFixture };
