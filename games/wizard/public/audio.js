(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.WizardAudio = factory(root);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const PREFERENCE = 'clawclash.wizard.audio';
  const MUSIC_PREFERENCE = 'clawclash.wizard.music';
  const MAX_CUES = 3;
  const SILENCE = .0001;
  const MUSIC_STEP_MS = 520;
  const MUSIC_GAIN = .42;
  const MUSIC_CHORDS = [
    { notes: [146.83, 174.61, 220.00, 293.66],
      horn: [293.66, 349.23, 440.00, 349.23],
      celesta: [1174.66, 1318.51, 1760.00] },
    { notes: [116.54, 146.83, 174.61, 233.08],
      horn: [233.08, 293.66, 349.23, 293.66],
      celesta: [932.33, 1174.66, 1396.91] },
    { notes: [87.31, 130.81, 174.61, 261.63],
      horn: [261.63, 349.23, 523.25, 349.23],
      celesta: [1046.50, 1396.91, 2093.00] },
    { notes: [130.81, 196.00, 261.63, 329.63],
      horn: [329.63, 392.00, 523.25, 392.00],
      celesta: [1046.50, 1567.98, 2093.00] },
    { notes: [98.00, 116.54, 146.83, 196.00],
      horn: [196.00, 233.08, 293.66, 233.08],
      celesta: [783.99, 932.33, 1174.66] },
    { notes: [110.00, 138.59, 164.81, 220.00],
      horn: [220.00, 277.18, 329.63, 277.18],
      celesta: [880.00, 1108.73, 1318.51] },
  ];
  const MUSIC_ARP_PATTERN = [0, 1, 2, 3, 2, 1, 0, 2, 1, 3, 2, 0, 1, 2, 3, 2];
  const tone = (wave, from, to, duration, volume, delay = 0) => ({ wave, from, to, duration, volume, delay });
  const noise = (filter, from, to, duration, volume, delay = 0, q = .7) =>
    ({ filter, from, to, duration, volume, delay, q });
  const cue = (...groups) => groups.flat();
  const notes = (wave, frequencies, step, duration, volume, delay = 0) =>
    frequencies.map((frequency, index) => tone(wave, frequency, frequency, duration, volume, delay + index * step));
  const crackles = (filter, frequencies, duration, volume, step = .026, delay = 0) =>
    frequencies.map((frequency, index) => noise(filter, frequency, frequency * .78, duration, volume, delay + index * step, 1.2));
  const impact = (from, to, duration, volume, delay = 0) => tone('sine', from, to, duration, volume, delay);

  // 原创三层声纹：先给动作方向，再用噪声或和声表现材质，最后由尾音确认结果。
  const RELEASE = {
    stun: cue(
      tone('sawtooth', 1900, 155, .16, .15),
      noise('highpass', 5200, 1700, .18, .27, 0, 1.1),
      crackles('bandpass', [4200, 6100, 3100, 7400], .045, .12),
      tone('square', 118, 48, .21, .07, .015),
    ),
    disarm: cue(
      tone('sine', 1380, 820, .18, .11),
      tone('triangle', 1970, 1250, .16, .09, .018),
      noise('highpass', 3600, 1900, .19, .20, 0, 1.5),
      tone('triangle', 620, 170, .24, .09, .055),
    ),
    tickle: cue(
      ...notes('sine', [440, 660, 880, 1170], .055, .085, .10),
      tone('triangle', 1320, 760, .15, .07, .17),
      noise('bandpass', 900, 1800, .10, .08, .07, 1.8),
      tone('sine', 220, 440, .18, .04, .09),
    ),
    fireball: cue(
      tone('triangle', 150, 54, .30, .15),
      noise('lowpass', 2100, 250, .34, .30, 0, .45),
      crackles('bandpass', [1700, 2800, 1200], .07, .11, .052, .02),
      noise('bandpass', 3500, 900, .18, .10, .11, 1.1),
    ),
    frost: cue(
      tone('sine', 1650, 1180, .30, .10),
      ...notes('sine', [2300, 2850, 3480], .045, .16, .07),
      noise('highpass', 4800, 2300, .28, .14, 0, .9),
      tone('triangle', 520, 930, .25, .06, .06),
    ),
    cleave: cue(
      noise('highpass', 650, 6200, .16, .30, 0, .8),
      noise('bandpass', 4100, 600, .23, .20, .025, 1.4),
      tone('triangle', 260, 90, .18, .08, .015),
    ),
    shield: cue(
      ...notes('sine', [440, 660, 990, 1320], .045, .34, .085),
      tone('triangle', 220, 330, .40, .07, .02),
      noise('bandpass', 2450, 3200, .28, .06, .04, 2.2),
    ),
    petrify: cue(
      impact(118, 42, .32, .19),
      noise('lowpass', 1250, 220, .40, .30, 0, .38),
      crackles('bandpass', [720, 1150, 430, 880], .08, .10, .055, .035),
      tone('square', 74, 55, .34, .06, .04),
    ),
    impede: cue(
      tone('sine', 280, 62, .32, .18),
      noise('lowpass', 950, 160, .38, .27, .02, .42),
      tone('triangle', 135, 86, .20, .11, .15),
      noise('bandpass', 420, 230, .17, .10, .10, 1.9),
    ),
    silence: cue(
      noise('bandpass', 3000, 360, .24, .24, 0, 1.0),
      tone('sine', 880, 115, .31, .14),
      tone('triangle', 440, 70, .20, .08, .10),
      noise('lowpass', 500, 90, .08, .15, .24, .5),
    ),
    dispel: cue(
      ...notes('sine', [330, 495, 660, 990], .047, .25, .085),
      tone('triangle', 760, 1520, .28, .08, .03),
      noise('bandpass', 600, 3300, .22, .13, .04, 1.3),
    ),
    dance: cue(
      ...notes('triangle', [523, 659, 784, 1046], .072, .14, .09),
      noise('bandpass', 800, 1600, .08, .08, .07, 2.4),
      tone('sine', 1318, 784, .22, .06, .22),
      tone('sine', 196, 392, .25, .035, .10),
    ),
    shatter: cue(
      impact(150, 38, .29, .20),
      noise('highpass', 6200, 1300, .24, .30, 0, .9),
      ...notes('sine', [2600, 3350, 4100, 2900], .025, .15, .065),
      noise('bandpass', 2100, 560, .34, .13, .07, .9),
    ),
    blast: cue(
      noise('bandpass', 520, 4200, .30, .20, 0, .9),
      tone('triangle', 110, 220, .28, .11),
      crackles('highpass', [2100, 3300, 4700], .05, .08, .05, .04),
      impact(92, 42, .24, .10, .16),
    ),
    shadowblade: cue(
      noise('highpass', 6100, 1050, .17, .28, 0, 1.0),
      tone('triangle', 680, 145, .25, .12),
      tone('sine', 92, 48, .30, .12, .02),
      noise('bandpass', 1400, 420, .22, .12, .11, .8),
    ),
    hang: cue(
      noise('bandpass', 220, 3400, .29, .20, 0, 1.0),
      tone('triangle', 85, 520, .31, .14),
      tone('sine', 1240, 310, .24, .08, .12),
      impact(120, 48, .18, .12, .23),
    ),
    hellfire: cue(
      tone('sawtooth', 96, 43, .50, .18),
      tone('triangle', 180, 64, .46, .14, .04),
      noise('lowpass', 1850, 270, .52, .31, 0, .42),
      crackles('bandpass', [2100, 950, 3300, 1450, 4400], .055, .09, .065, .03),
      noise('bandpass', 760, 180, .38, .14, .26, .65),
    ),
  };

  const CHANT = {
    petrify: cue(tone('sine', 72, 96, .46, .12), noise('lowpass', 320, 760, .42, .16, .02, .45)),
    impede: cue(tone('sine', 260, 150, .42, .09), noise('bandpass', 520, 260, .40, .12, 0, 1.4)),
    silence: cue(noise('bandpass', 2800, 320, .44, .16, 0, 1.1), tone('sine', 760, 120, .39, .07)),
    dance: cue(...notes('sine', [523, 659, 784, 659, 880], .055, .15, .08)),
    shatter: cue(noise('highpass', 1100, 5200, .45, .15), tone('sine', 260, 520, .40, .07)),
    blast: cue(noise('bandpass', 440, 2200, .40, .14, 0, .9), tone('triangle', 110, 250, .38, .08)),
    shadowblade: cue(noise('highpass', 1300, 5400, .37, .15, 0, 1.2), tone('triangle', 220, 90, .36, .07)),
    guardian: cue(
      tone('sine', 170, 260, .51, .10),
      tone('triangle', 85, 130, .50, .08, .02),
      noise('lowpass', 420, 920, .44, .12, .04, .55),
    ),
    hang: cue(noise('bandpass', 260, 2600, .43, .14, 0, 1.1), tone('sine', 110, 390, .40, .07)),
    hellfire: cue(
      tone('sawtooth', 54, 82, .48, .11),
      noise('lowpass', 260, 1250, .47, .19, 0, .45),
      crackles('bandpass', [900, 1500, 2300], .08, .06, .08, .04),
    ),
  };

  const HIT = {
    fireball: cue(tone('sawtooth', 140, 44, .20, .14), noise('lowpass', 2200, 240, .22, .25), crackles('bandpass', [1800, 2900], .06, .08)),
    blast: cue(impact(100, 36, .35, .18), noise('lowpass', 2700, 180, .34, .28), noise('highpass', 4600, 900, .16, .10)),
    hellfire: cue(tone('sawtooth', 88, 36, .28, .16), noise('lowpass', 1700, 180, .31, .25), crackles('bandpass', [800, 1500, 2300], .07, .08)),
    frost: cue(...notes('sine', [3200, 2600, 3900], .022, .13, .07), noise('highpass', 5200, 1600, .19, .18)),
    stun: cue(tone('sawtooth', 2400, 130, .14, .14), noise('highpass', 6100, 2200, .13, .20), crackles('bandpass', [3600, 5200], .035, .08)),
    petrify: cue(impact(105, 38, .26, .18), noise('lowpass', 980, 190, .27, .24)),
    cleave: cue(noise('highpass', 5200, 900, .13, .24), tone('triangle', 370, 120, .13, .07)),
    shadowblade: cue(noise('highpass', 6800, 1500, .12, .24), tone('triangle', 760, 120, .20, .10), tone('sine', 72, 40, .24, .10)),
    tickle: cue(...notes('sine', [780, 1040, 1380], .042, .12, .09), noise('bandpass', 1000, 2000, .08, .08)),
    silence: cue(noise('bandpass', 2800, 250, .17, .18), tone('sine', 620, 70, .17, .10), noise('lowpass', 420, 90, .07, .10, .15)),
    hang: cue(tone('triangle', 440, 75, .26, .13), noise('bandpass', 1900, 230, .20, .13), impact(90, 38, .18, .12, .12)),
    guardian: cue(impact(150, 48, .18, .14), noise('lowpass', 1600, 260, .18, .20), tone('triangle', 220, 90, .20, .08)),
    shield: cue(...notes('sine', [1280, 1720], .02, .18, .10), noise('highpass', 4200, 2000, .12, .12)),
    default: cue(impact(150, 62, .16, .15), noise('bandpass', 1850, 730, .12, .18)),
  };
  const GUARDIAN_HIT = {
    wolf: cue(impact(125, 38, .18, .16), noise('lowpass', 1200, 230, .18, .20), tone('triangle', 260, 95, .19, .08)),
    owl: cue(noise('highpass', 800, 3800, .16, .20), ...notes('sine', [640, 510], .045, .12, .07)),
    otter: cue(noise('bandpass', 1100, 3000, .17, .20), ...notes('sine', [920, 1280], .05, .09, .08)),
    hare: cue(impact(118, 52, .10, .18), noise('highpass', 1500, 4700, .12, .12), tone('sine', 1650, 980, .13, .07)),
    fox: cue(tone('triangle', 980, 430, .15, .13), noise('bandpass', 2700, 980, .14, .17), tone('sine', 310, 165, .16, .06)),
    deer: cue(impact(110, 42, .17, .16), noise('lowpass', 1500, 240, .18, .20), tone('triangle', 410, 185, .19, .08)),
  };

  const SHIELD_BLOCK = cue(
    ...notes('sine', [1140, 1710], .018, .30, .13),
    noise('highpass', 3800, 1800, .16, .13),
    tone('triangle', 570, 855, .25, .07),
  );
  const REFLECT = cue(
    tone('triangle', 390, 980, .22, .11),
    noise('highpass', 1200, 5200, .20, .17, .03, 1.2),
    tone('sine', 780, 1560, .18, .07, .04),
  );
  const INTERRUPT = cue(
    tone('triangle', 430, 58, .17, .14),
    noise('highpass', 4500, 800, .10, .18, 0, 1.1),
    impact(82, 40, .16, .08, .04),
  );
  const CLASH = cue(
    tone('sawtooth', 82, 170, .40, .12),
    noise('bandpass', 1700, 4200, .31, .24, 0, 1.0),
    ...notes('sine', [760, 1130], .03, .20, .06),
  );
  const CLASH_END = cue(
    impact(175, 42, .29, .18),
    noise('highpass', 3400, 420, .30, .24, 0, .8),
    tone('triangle', 880, 220, .24, .08),
  );
  const EXPLOSION = cue(
    impact(105, 34, .47, .21),
    noise('lowpass', 3300, 180, .45, .32, 0, .42),
    noise('highpass', 5800, 700, .24, .16, .02, .9),
    tone('sawtooth', 68, 32, .38, .08, .02),
  );
  const OUTCOME = cue(...notes('sine', [330, 415, 494], .11, .42, .10));
  const DRAW = cue(...notes('sine', [415, 330, 330], .13, .42, .09));

  const GUARDIAN_VOICE = {
    release: {
      wolf: cue(tone('sine', 150, 330, .55, .14), tone('sine', 240, 185, .44, .09, .22), noise('lowpass', 250, 760, .46, .16, 0, .55), tone('triangle', 98, 196, .32, .07, .12)),
      owl: cue(...notes('sine', [235, 205], .18, .24, .12), noise('bandpass', 520, 1500, .38, .17, .04, 1.1), noise('highpass', 3200, 1700, .10, .08, .34, 1.5), tone('triangle', 470, 620, .28, .06, .08)),
      otter: cue(...notes('sine', [780, 1050], .10, .13, .11), noise('bandpass', 1300, 2900, .29, .19, .04, 1.0), tone('triangle', 360, 540, .24, .07, .09), noise('highpass', 3800, 1900, .12, .07, .19, 1.4)),
      hare: cue(tone('sine', 105, 62, .13, .16), tone('sine', 105, 58, .12, .14, .15), noise('bandpass', 1600, 3200, .22, .12, .04, 1.6), tone('sine', 1450, 980, .17, .07, .11)),
      fox: cue(tone('triangle', 720, 1180, .18, .12), tone('triangle', 1040, 1480, .15, .10, .10), noise('bandpass', 1500, 2900, .25, .13, .02, 1.2), tone('sine', 260, 420, .26, .06, .08)),
      deer: cue(tone('triangle', 255, 310, .44, .12), tone('sine', 690, 830, .38, .09, .05), tone('sine', 1380, 1035, .34, .06, .12), noise('lowpass', 320, 720, .32, .09, .02, .7)),
    },
    blocked: {
      wolf: cue(tone('triangle', 260, 120, .20, .14), noise('lowpass', 1000, 280, .18, .20), noise('bandpass', 2400, 1300, .08, .07, .08, 1.4)),
      owl: cue(noise('highpass', 700, 3600, .20, .21), ...notes('sine', [520, 470], .05, .12, .08)),
      otter: cue(noise('bandpass', 900, 2900, .22, .22), ...notes('sine', [820, 1180], .055, .10, .10)),
      hare: cue(impact(125, 55, .12, .17), tone('sine', 1180, 720, .13, .08, .07), noise('bandpass', 1900, 800, .12, .10)),
      fox: cue(tone('triangle', 900, 460, .16, .14), noise('bandpass', 2600, 1100, .13, .17), tone('sine', 320, 180, .15, .06, .05)),
      deer: cue(impact(135, 50, .18, .16), noise('lowpass', 1200, 260, .18, .19), tone('triangle', 430, 210, .20, .08)),
    },
    charge: {
      wolf: cue(noise('lowpass', 360, 980, .25, .18), tone('sine', 160, 92, .24, .15), impact(105, 42, .14, .10, .12)),
      owl: cue(noise('highpass', 600, 3800, .24, .22), tone('sine', 390, 760, .20, .08), noise('bandpass', 3100, 1500, .09, .08, .12, 1.4)),
      otter: cue(noise('bandpass', 800, 2800, .26, .20), tone('triangle', 480, 860, .18, .09), noise('highpass', 4200, 1700, .10, .07, .10, 1.3)),
      hare: cue(impact(118, 58, .10, .14), impact(130, 55, .10, .13, .10), noise('highpass', 1300, 4600, .14, .12), tone('sine', 1700, 1150, .12, .06, .05)),
      fox: cue(tone('triangle', 620, 1320, .19, .11), noise('bandpass', 1400, 3600, .21, .15), tone('sine', 230, 380, .18, .05, .08)),
      deer: cue(noise('lowpass', 300, 1200, .28, .18), tone('triangle', 260, 150, .21, .11), impact(115, 48, .13, .12, .16)),
    },
  };

  function guardianFor(event, context) {
    const seat = event?.targetSeat || event?.actorSeat || event?.seat;
    const guardian = context?.guardians?.[seat];
    return Object.hasOwn(GUARDIAN_VOICE.release, guardian) ? guardian : 'deer';
  }

  function cueFor(event, context) {
    const guardian = guardianFor(event, context);
    switch (event?.type) {
      case 'release':
        return event.spell === 'guardian' ? GUARDIAN_VOICE.release[guardian]
          : Object.hasOwn(RELEASE, event.spell) ? RELEASE[event.spell] : null;
      case 'chant':
        return event.spell === 'guardian'
          ? cue(GUARDIAN_VOICE.release[guardian].slice(0, 2), CHANT.guardian.slice(0, 2))
          : Object.hasOwn(CHANT, event.spell) ? CHANT[event.spell] : null;
      case 'hit': {
        if (event.spell === 'blast') return null;
        if (event.spell === 'guardian') return GUARDIAN_HIT[guardian];
        const hit = HIT[event.spell];
        return hit || (event.damage === 0 ? HIT.silence : HIT.default);
      }
      case 'blocked': return event.reason === 'guardian'
        ? GUARDIAN_VOICE.blocked[guardian] : SHIELD_BLOCK;
      case 'reflect': return REFLECT;
      case 'interrupt': return INTERRUPT;
      case 'clash': return CLASH;
      case 'clashEnd': return CLASH_END;
      case 'charge': return event.spell === 'guardian' ? GUARDIAN_VOICE.charge[guardian] : null;
      case 'entityEnd': return event.spell === 'blast' && event.endReason === 'landed' ? EXPLOSION : null;
      case 'outcome': return event.over?.winner === 'draw' ? DRAW : OUTCOME;
      default: return null;
    }
  }

  function create(host = root) {
    const AudioContext = host.AudioContext || host.webkitAudioContext;
    const activeCues = new Set();
    const musicCues = new Set();
    let enabled = true;
    let musicOn = true;
    let context = null;
    let master = null;
    let musicBus = null;
    let musicDelay = null;
    let musicWet = null;
    let noiseBuffer = null;
    let musicTimer = null;
    let musicPlaying = false;
    let musicStep = 0;
    try { enabled = host.localStorage?.getItem(PREFERENCE) !== 'off'; } catch {}
    try { musicOn = host.localStorage?.getItem(MUSIC_PREFERENCE) !== 'off'; } catch {}

    function stop() {
      for (const cue of activeCues) for (const cancel of cue) cancel();
      activeCues.clear();
    }

    function setEnabled(value) {
      enabled = Boolean(value);
      if (!enabled) stop();
      try { host.localStorage?.setItem(PREFERENCE, enabled ? 'on' : 'off'); } catch {}
    }

    function setMusicEnabled(value) {
      musicOn = Boolean(value);
      if (!musicOn) stopMusic();
      try { host.localStorage?.setItem(MUSIC_PREFERENCE, musicOn ? 'on' : 'off'); } catch {}
    }

    function stopMusic() {
      if (musicTimer !== null) {
        try { (host.clearInterval || root.clearInterval)?.(musicTimer); } catch {}
        musicTimer = null;
      }
      for (const cue of musicCues) for (const cancel of cue) cancel();
      musicCues.clear();
      musicPlaying = false;
      musicStep = 0;
    }

    function disconnect(node) {
      try { node?.disconnect(); } catch {}
    }

    async function close() {
      stop();
      stopMusic();
      const previous = context;
      context = null;
      disconnect(master);
      disconnect(musicBus);
      disconnect(musicDelay);
      disconnect(musicWet);
      master = null;
      musicBus = null;
      musicDelay = null;
      musicWet = null;
      noiseBuffer = null;
      try { await previous?.close(); } catch {}
    }

    async function unlock() {
      if (typeof AudioContext !== 'function') return false;
      let current = context;
      try {
        if (!current) {
          current = context = new AudioContext();
          master = current.createGain();
          master.gain.value = .5;
          master.connect(current.destination);
          musicBus = current.createGain();
          musicBus.gain.value = MUSIC_GAIN;
          musicBus.connect(current.destination);
          musicDelay = current.createDelay(.5);
          musicDelay.delayTime.value = .27;
          musicWet = current.createGain();
          musicWet.gain.value = .13;
          musicBus.connect(musicDelay);
          musicDelay.connect(musicWet);
          musicWet.connect(current.destination);
        }
        if (current.state !== 'running') await current.resume();
        return context === current && current.state === 'running';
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

    function playLayer(layer, when, cue, bus = master, owner = activeCues) {
      const start = when + layer.delay;
      const end = start + layer.duration;
      let source, filter, gain;

      function release() {
        if (source) source.onended = null;
        disconnect(source);
        disconnect(filter);
        disconnect(gain);
        cue.delete(cancel);
        if (!cue.size) owner.delete(cue);
      }

      function cancel() {
        try { source?.stop(); } catch {}
        release();
      }

      try {
        gain = context.createGain();
        gain.gain.setValueAtTime(SILENCE, start);
        gain.gain.linearRampToValueAtTime(layer.volume, start + (layer.attack ?? Math.min(.026, layer.duration * .14)));
        gain.gain.exponentialRampToValueAtTime(SILENCE, end);
        gain.connect(bus);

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
          filter.type = layer.filter || 'bandpass';
          filter.Q.value = layer.q ?? .7;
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

    function scheduleMusic(layers, when) {
      const cue = new Set();
      musicCues.add(cue);
      for (const layer of layers) playLayer(layer, when, cue, musicBus, musicCues);
    }

    function musicTick() {
      if (!musicPlaying || !musicOn || context?.state !== 'running') return;
      try {
        const chordIndex = Math.floor(musicStep / 16) % MUSIC_CHORDS.length;
        const stepInChord = musicStep % 16;
        const chord = MUSIC_CHORDS[chordIndex];
        const when = context.currentTime + .035;
        if (stepInChord === 0) {
          const pad = chord.notes.flatMap((frequency, index) => [
            {
              wave: index < 2 ? 'triangle' : 'sine',
              from: frequency, to: frequency, duration: 8.18,
              volume: index < 2 ? .032 : .026, delay: index * .025, attack: .62,
            },
            {
              wave: 'sine', from: frequency / 2, to: frequency / 2,
              duration: 8.22, volume: index < 2 ? .014 : .008,
              delay: .035 + index * .018, attack: .78,
            },
          ]);
          pad.push({
            filter: 'bandpass', from: 420, to: 1500, duration: 1.8,
            volume: .018, delay: .12, q: .7,
          });
          scheduleMusic(pad, when);
        }
        scheduleMusic([{
          wave: 'sine',
          from: chord.notes[MUSIC_ARP_PATTERN[stepInChord]] * 2,
          to: chord.notes[MUSIC_ARP_PATTERN[stepInChord]] * 2,
          duration: .46, volume: .037, delay: .01, attack: .018,
        }], when);
        if (stepInChord % 4 === 0) {
          const horn = chord.horn[stepInChord / 4];
          scheduleMusic([
            { wave: 'triangle', from: horn, to: horn, duration: .84, volume: .026, delay: 0, attack: .055 },
            { wave: 'triangle', from: horn / 2, to: horn / 2, duration: .92, volume: .014, delay: .018, attack: .075 },
          ], when);
        }
        if (stepInChord === 0 || stepInChord === 8) {
          scheduleMusic([
            { wave: 'sine', from: 82, to: 42, duration: .42, volume: .026, delay: 0, attack: .012 },
            { filter: 'lowpass', from: 260, to: 90, duration: .24, volume: .014, delay: .012, q: .55 },
          ], when);
        }
        if (stepInChord === 6 || stepInChord === 14) {
          const sparkle = chord.celesta[(stepInChord === 6 ? 0 : 1) % chord.celesta.length];
          scheduleMusic([{
            wave: 'sine', from: sparkle, to: sparkle * 1.02,
            duration: .62, volume: .023, delay: .01, attack: .012,
          }], when);
        }
        musicStep = (musicStep + 1) % (MUSIC_CHORDS.length * 16);
      } catch {
        stopMusic();
      }
    }

    async function startMusic() {
      if (!musicOn) return false;
      if (!await unlock()) return false;
      if (!musicOn) return false;
      if (musicPlaying) return true;
      musicPlaying = true;
      musicStep = 0;
      musicTick();
      if (!musicPlaying) return false;
      musicTimer = (host.setInterval || root.setInterval).call(host, musicTick, MUSIC_STEP_MS);
      return true;
    }

    function playEvents(events, audioContext = null) {
      if (!enabled || context?.state !== 'running' || !Array.isArray(events)) return;
      for (const event of events) {
        const layers = cueFor(event, audioContext);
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

    return {
      supported: () => typeof AudioContext === 'function',
      enabled: () => enabled, setEnabled,
      musicEnabled: () => musicOn, setMusicEnabled,
      musicPlaying: () => musicPlaying,
      unlock, startMusic, stopMusic, playEvents, stop, close,
    };
  }

  return { create };
}));
