(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.WizardAudio = factory(root);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const PREFERENCE = 'clawclash.wizard.audio';
  const MAX_CUES = 8;
  const SILENCE = .0001;
  const tone = (wave, from, to, duration, volume, delay = 0) => ({ wave, from, to, duration, volume, delay });
  const noise = (from, to, duration, volume, delay = 0) => ({ from, to, duration, volume, delay });

  // 原创音色。滑音给出咒语的走向，扫频噪声给爆裂、风和砂石增加质感。
  const RELEASE = {
    stun: [tone('triangle', 510, 170, .13, .13), noise(2600, 760, .15, .19)],
    disarm: [tone('sine', 925, 435, .14, .15), tone('triangle', 1450, 770, .19, .08, .03)],
    tickle: [tone('sine', 450, 790, .10, .10), tone('sine', 620, 1020, .11, .10, .055)],
    fireball: [tone('triangle', 215, 76, .25, .18), noise(1700, 350, .24, .30)],
    frost: [tone('sine', 1360, 960, .29, .12), tone('sine', 1920, 1260, .21, .07, .025), noise(4500, 1850, .15, .13)],
    cleave: [noise(860, 4500, .25, .29), noise(3700, 520, .15, .18, .08)],
    shield: [tone('sine', 440, 495, .28, .11), tone('sine', 660, 742, .34, .10, .035), tone('sine', 990, 1110, .33, .07, .08)],
    petrify: [tone('triangle', 190, 75, .25, .14), noise(1050, 450, .33, .24), noise(2100, 540, .18, .13, .08)],
    impede: [tone('triangle', 270, 420, .16, .11), tone('sine', 188, 79, .27, .16, .07), noise(1300, 280, .22, .11)],
    silence: [noise(2750, 750, .25, .18), tone('sine', 755, 170, .19, .15, .07)],
    dispel: [tone('sine', 630, 315, .24, .15), tone('sine', 1010, 505, .30, .09, .025), noise(3000, 1450, .09, .11)],
    dance: [tone('sine', 523, 528, .12, .10), tone('sine', 659, 662, .12, .10, .065), tone('triangle', 784, 917, .19, .08, .13)],
    shatter: [tone('triangle', 230, 58, .32, .20), noise(5900, 1450, .18, .31), noise(3450, 810, .30, .15, .08)],
    blast: [noise(730, 4100, .30, .24), tone('triangle', 115, 415, .36, .16)],
    shadowblade: [noise(5200, 780, .22, .27), tone('triangle', 510, 108, .24, .10)],
    guardian: [tone('sine', 250, 330, .42, .13), tone('sine', 375, 495, .48, .12, .05), tone('sine', 750, 990, .51, .07, .105)],
    hang: [tone('triangle', 150, 540, .24, .17), tone('sine', 440, 710, .31, .09, .045)],
    hellfire: [tone('triangle', 95, 54, .43, .21), noise(1900, 440, .45, .28), noise(850, 250, .34, .19, .12)],
  };

  const CHANT = {
    shatter: [noise(480, 1350, .39, .16), tone('triangle', 82, 152, .39, .10)],
    blast: [tone('sine', 130, 210, .35, .10), noise(390, 1340, .36, .13)],
    shadowblade: [noise(1200, 2400, .34, .15), tone('sine', 245, 325, .28, .09)],
    guardian: [tone('sine', 210, 250, .40, .11), tone('sine', 420, 500, .41, .065, .07)],
    hang: [tone('triangle', 121, 260, .36, .09), noise(410, 1420, .32, .13)],
    hellfire: [tone('sine', 54, 92, .41, .16), noise(290, 980, .40, .18)],
  };

  const IMPACT = [tone('sine', 150, 62, .16, .17), noise(1850, 730, .12, .22)];
  const CONTROL_HIT = [tone('sine', 735, 405, .20, .12), noise(2450, 1100, .10, .14)];
  const SHIELD_BLOCK = [tone('sine', 1140, 980, .30, .18), tone('triangle', 1830, 1300, .18, .10)];
  const GUARDIAN_BLOCK = [noise(1230, 480, .20, .25), tone('triangle', 370, 168, .22, .14)];
  const REFLECT = [tone('triangle', 390, 940, .18, .12, .045), noise(1400, 3800, .18, .20, .045)];
  const INTERRUPT = [tone('triangle', 355, 65, .16, .14), noise(2780, 1400, .085, .19)];
  const CLASH = [tone('triangle', 80, 165, .37, .16), noise(1540, 3950, .28, .27)];
  const CLASH_END = [tone('triangle', 166, 56, .28, .20), noise(2360, 410, .29, .27)];
  const CHARGE = [noise(520, 2260, .28, .25), tone('triangle', 110, 210, .25, .17)];
  const EXPLOSION = [tone('sine', 105, 42, .43, .22), noise(2710, 390, .42, .33), noise(1000, 210, .32, .14, .11)];
  const OUTCOME = [tone('sine', 330, 330, .29, .12), tone('sine', 415, 415, .33, .1, .11), tone('triangle', 494, 494, .42, .08, .23)];
  const DRAW = [tone('sine', 370, 370, .40, .12), tone('sine', 277, 277, .45, .10, .14)];

  function cueFor(event) {
    switch (event?.type) {
      case 'release': return Object.hasOwn(RELEASE, event.spell) ? RELEASE[event.spell] : null;
      case 'chant': return Object.hasOwn(CHANT, event.spell) ? CHANT[event.spell] : null;
      // 爆燃落地时本身已有爆炸声，即使没命中也照常播放。
      case 'hit': return event.spell === 'blast' ? null : event.damage === 0 ? CONTROL_HIT : IMPACT;
      case 'blocked': return event.reason === 'guardian' ? GUARDIAN_BLOCK : SHIELD_BLOCK;
      case 'reflect': return REFLECT;
      case 'interrupt': return INTERRUPT;
      case 'clash': return CLASH;
      case 'clashEnd': return CLASH_END;
      case 'charge': return CHARGE;
      case 'entityEnd': return event.spell === 'blast' && event.endReason === 'landed' ? EXPLOSION : null;
      case 'outcome': return event.over?.winner === 'draw' ? DRAW : OUTCOME;
      default: return null;
    }
  }

  function create(host = root) {
    const AudioContext = host.AudioContext || host.webkitAudioContext;
    const activeCues = new Set();
    let enabled = true;
    let context = null;
    let master = null;
    let noiseBuffer = null;
    try { enabled = host.localStorage?.getItem(PREFERENCE) !== 'off'; } catch {}

    function stop() {
      for (const cue of activeCues) for (const cancel of cue) cancel();
      activeCues.clear();
    }

    function setEnabled(value) {
      enabled = Boolean(value);
      if (!enabled) stop();
      try { host.localStorage?.setItem(PREFERENCE, enabled ? 'on' : 'off'); } catch {}
    }

    function disconnect(node) {
      try { node?.disconnect(); } catch {}
    }

    async function close() {
      stop();
      const previous = context;
      context = null;
      disconnect(master);
      master = null;
      noiseBuffer = null;
      try { await previous?.close(); } catch {}
    }

    async function unlock() {
      if (!enabled || typeof AudioContext !== 'function') return false;
      let current = context;
      try {
        if (!current) {
          current = context = new AudioContext();
          master = current.createGain();
          master.gain.value = .5;
          master.connect(current.destination);
        }
        if (current.state !== 'running') await current.resume();
        return context === current && enabled && current.state === 'running';
      } catch {
        if (context === current) await close();
        return false;
      }
    }

    function bufferForNoise() {
      if (noiseBuffer) return noiseBuffer;
      const length = Math.ceil(context.sampleRate * .55);
      const buffer = context.createBuffer(1, length, context.sampleRate);
      const data = buffer.getChannelData(0);
      let seed = 347;
      for (let index = 0; index < data.length; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        data[index] = seed / 2147483648 - 1;
      }
      noiseBuffer = buffer;
      return buffer;
    }

    function playLayer(layer, when, cue) {
      const start = when + layer.delay;
      const end = start + layer.duration;
      let source, filter, gain;

      function release() {
        if (source) source.onended = null;
        disconnect(source);
        disconnect(filter);
        disconnect(gain);
        cue.delete(cancel);
        if (!cue.size) activeCues.delete(cue);
      }

      function cancel() {
        try { source?.stop(); } catch {}
        release();
      }

      try {
        gain = context.createGain();
        gain.gain.setValueAtTime(SILENCE, start);
        gain.gain.linearRampToValueAtTime(layer.volume, start + Math.min(.026, layer.duration * .14));
        gain.gain.exponentialRampToValueAtTime(SILENCE, end);
        gain.connect(master);

        let frequency;
        if (layer.wave) {
          source = context.createOscillator();
          source.type = layer.wave;
          frequency = source.frequency;
          source.connect(gain);
        } else {
          source = context.createBufferSource();
          source.buffer = bufferForNoise();
          filter = context.createBiquadFilter();
          filter.type = 'bandpass';
          filter.Q.value = .7;
          frequency = filter.frequency;
          source.connect(filter);
          filter.connect(gain);
        }
        frequency.setValueAtTime(layer.from, start);
        frequency.exponentialRampToValueAtTime(layer.to, end);
        source.onended = release;
        cue.add(cancel);
        source.start(start);
        source.stop(end);
      } catch (error) {
        cancel();
        throw error;
      }
    }

    function playEvents(events) {
      if (!enabled || context?.state !== 'running' || !Array.isArray(events)) return;
      for (const event of events) {
        const layers = cueFor(event);
        if (!layers) continue;
        if (activeCues.size >= MAX_CUES) {
          const oldest = activeCues.values().next().value;
          for (const cancel of oldest) cancel();
        }
        const cue = new Set();
        try {
          const when = context.currentTime + .005;
          for (const layer of layers) playLayer(layer, when, cue);
          activeCues.add(cue);
        } catch {
          for (const cancel of cue) cancel();
        }
      }
    }

    return { supported: () => typeof AudioContext === 'function', enabled: () => enabled,
      setEnabled, unlock, playEvents, stop, close };
  }

  return { create };
}));
