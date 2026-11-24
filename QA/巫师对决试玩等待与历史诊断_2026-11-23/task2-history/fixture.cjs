'use strict';

function installLiveFixture(page, { seed, actions, visual = false, visualTicks = [], eventLimit = 900 }) {
  return page.evaluate(({ seed, actions, visual, visualTicks, eventLimit }) => {
    const schedule = actions.map(([tick, key]) => [tick, String(key), 'keydown']);
    schedule.sort((a, b) => a[0] - b[0]);
    const labels = { 13: '盾咒施放后', 27: '火球施放后', 75: '霜冻施放后', 139: '爆燃阶段',
      187: '石化命中阶段', 243: '守护兽施放后', 283: '守护阶段切换', 571: '守护兽重施后',
      899: '最后一个规则步前', 900: '规则时钟到 900 步', 901: '结局收尾完成（非规则步）' };
    const fixture = window.__liveFixture = {
      seed, seedCalls: 0, inputs: [], eventCount: 0, eventTypeCounts: {}, eventHashA: 0x811c9dc5,
      eventHashB: 0x9e3779b9, allEvents: visual ? [] : null, visualPending: [],
      jobs: [], errors: [], final: null, frameStats: null,
    };
    window.__task2RuleStep = (events, rng, decisionLog, step) => {
      if (step > eventLimit) return;
      for (const event of events) {
        const text = JSON.stringify(event);
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          fixture.eventHashA = Math.imul(fixture.eventHashA ^ code, 0x01000193) >>> 0;
          fixture.eventHashB = Math.imul(fixture.eventHashB ^ (code + fixture.eventCount), 0x85ebca6b) >>> 0;
        }
        fixture.eventHashA = Math.imul(fixture.eventHashA ^ 0xff, 0x01000193) >>> 0;
        fixture.eventHashB = Math.imul(fixture.eventHashB ^ 0xff, 0xc2b2ae35) >>> 0;
        fixture.eventCount++;
        fixture.eventTypeCounts[event.type] = (fixture.eventTypeCounts[event.type] || 0) + 1;
        if (visual) fixture.allEvents.push(event);
      }
      if (step === 900) fixture.rng = rng.slice();
      if (visual && decisionLog) fixture.decisionLog = decisionLog;
    };
    const render = window.WizardRender;
    window.WizardRender = { ...render, createLive(canvas, opts, hooks) {
      let player, actionIndex = 0;
      const captured = new Set();
      const originalRandom = Math.random;
      Math.random = () => {
        fixture.seedCalls++;
        Math.random = originalRandom;
        return (fixture.seed + 0.25) / 1e9;
      };
      try {
        player = render.createLive(canvas, opts, {
          ...hooks,
          onFrame(frame) {
            hooks.onFrame?.(frame);
            const tick = player.state().simulationTick;
            if (visual && frame.position && frame.status !== 'loading') {
              const sceneMs = frame.position.sceneMs;
              for (const targetTick of visualTicks) {
                if (captured.has(targetTick) || (targetTick === 901
                  ? frame.position.phase !== 'ended' : sceneMs + 0.001 < targetTick * 100)) continue;
                captured.add(targetTick);
                const target = {
                  targetTick, semanticLabel: labels[targetTick] || '同 tick 状态核对', observedTick: Math.round(sceneMs / 100), sceneMs,
                  mediaMs: frame.position.mediaMs, tailMs: frame.position.tailMs, phase: frame.position.phase,
                  width: canvas.width, height: canvas.height,
                };
                try {
                  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                  const pending = crypto.subtle.digest('SHA-256', pixels).then(buffer => {
                    const hash = Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
                    return window.__task2VisualCapture({ ...target, sha256: hash });
                  }).catch(error => { fixture.errors.push('canvas hash: ' + error.message); });
                  fixture.visualPending.push(pending);
                } catch (error) { fixture.errors.push('canvas read: ' + error.message); }
              }
            }
            while (actionIndex < schedule.length && schedule[actionIndex][0] <= tick) {
              const [scheduled, key, type] = schedule[actionIndex++];
              fixture.inputs.push({ scheduled, tick, key, type });
              document.body.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
            }
          },
          onEnd(end) {
            fixture.final = { over: end.over, hp: [end.view.me.hp, end.view.opponent.hp],
              focus: [end.view.me.focus, end.view.opponent.focus], pos: [end.view.me.pos, end.view.opponent.pos] };
            hooks.onEnd?.(end);
          },
        });
        window.__task2WaitVisual = () => Promise.all(fixture.visualPending);
        window.__task2RestoreLiveFixture = () => {
          fixture.inputs.length = 0;
          if (fixture.allEvents) fixture.allEvents.length = 0;
          fixture.visualPending.length = 0;
          fixture.jobs.length = fixture.errors.length = 0;
          fixture.eventTypeCounts = {};
          fixture.frameStats = null;
          fixture.final = null;
          window.WizardRender = render;
          window.__liveFixture = null;
          window.__task2RuleStep = null;
          window.__task2WaitVisual = null;
          window.__task2RestoreLiveFixture = null;
        };
        return player;
      } finally { Math.random = originalRandom; }
    } };
  }, { seed, actions, visual, visualTicks, eventLimit });
}

function clearFixture(fixture) {
  if (!fixture) return;
  fixture.inputs.length = 0;
  if (fixture.allEvents) fixture.allEvents.length = 0;
  fixture.visualPending.length = 0;
  fixture.jobs.length = 0;
  fixture.errors.length = 0;
  fixture.final = null;
  fixture.eventTypeCounts = {};
  fixture.frameStats = null;
}

module.exports = { installLiveFixture, clearFixture };
