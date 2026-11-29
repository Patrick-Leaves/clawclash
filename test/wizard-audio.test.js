'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const WizardAudio = require('../games/wizard/public/audio');
const { book } = require('../games/wizard/engine/spellbook');

function fakeBrowser() {
  const contexts = [];
  const preferences = new Map();
  const intervals = new Map();
  let nextInterval = 1;
  const localStorage = {
    getItem: key => preferences.get(key) ?? null,
    setItem: (key, value) => preferences.set(key, value),
  };
  function parameter() {
    const changes = [];
    return { changes, setValueAtTime: (value, at) => changes.push([value, at]),
      linearRampToValueAtTime: (value, at) => changes.push([value, at]),
      exponentialRampToValueAtTime: (value, at) => changes.push([value, at]) };
  }
  function node() {
    return { connected: false, connect(target) { this.connected = true; this.target = target; },
      disconnect() { this.connected = false; } };
  }
  class AudioContext {
    constructor() {
      this.currentTime = 10;
      this.sampleRate = 44100;
      this.destination = node();
      this.gainNodes = [];
      this.state = 'suspended';
      this.sources = [];
      contexts.push(this);
    }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createGain() {
      const gain = { ...node(), gain: parameter() };
      this.gainNodes.push(gain);
      return gain;
    }
    createBuffer(channels, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBiquadFilter() { return { ...node(), type: '', frequency: parameter(), Q: parameter() }; }
    createDelay() { return { ...node(), delayTime: parameter() }; }
    createOscillator() { return this.createSource({ type: 'sine', frequency: parameter() }); }
    createBufferSource() { return this.createSource({ buffer: null }); }
    createSource(fields) {
      const source = { ...node(), ...fields,
        start(at) { this.startTime = at; }, stop(at) { this.stopTime = at; } };
      this.sources.push(source);
      return source;
    }
  }
  const host = {
    AudioContext,
    localStorage,
    setInterval(callback, delay) {
      const id = nextInterval++;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
  };
  return {
    host,
    contexts,
    intervals,
    fireIntervals() { for (const entry of intervals.values()) entry.callback(); },
  };
}

function played(context) {
  return context.sources.filter(source => source.startTime !== undefined);
}

function playbackSignature(sources) {
  return JSON.stringify(sources.map(source => [source.type, source.startTime, source.stopTime,
    source.frequency?.changes ?? source.target?.frequency?.changes,
    source.target?.type, source.target?.Q?.changes]));
}

const release = spell => ({ type: 'release', actorSeat: 'a', spell });

test('audio waits for a gesture and remembers mute across players without replaying skipped events', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  assert.equal(audio.supported(), true);
  assert.equal(audio.enabled(), true);
  audio.playEvents([release('fireball')]);
  assert.equal(contexts.length, 0);

  assert.equal(await audio.unlock(), true);
  const [context] = contexts;
  assert.equal(played(context).length, 0);
  audio.playEvents([release('fireball')]);
  const oldSounds = played(context);
  assert.ok(oldSounds.length > 0);

  audio.setEnabled(false);
  assert.ok(oldSounds.every(source => !source.connected));
  audio.playEvents([release('frost')]);
  assert.equal(played(context).length, oldSounds.length);
  assert.equal(WizardAudio.create(host).enabled(), false);

  audio.setEnabled(true);
  assert.equal(played(context).length, oldSounds.length);
  audio.playEvents([release('frost')]);
  assert.ok(played(context).length > oldSounds.length);
});

test('all eighteen spells have individually distinguishable release cues', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const signatures = new Set();
  for (const spell of Object.keys(book(3))) {
    const before = context.sources.length;
    audio.playEvents([release(spell)]);
    const next = played(context).slice(before);
    assert.ok(next.length > 0, `missing ${spell} release`);
    signatures.add(playbackSignature(next));
    audio.stop();
  }
  assert.equal(signatures.size, 18);
});

test('every spell is a layered sound rather than a generic pitch or single noise sweep', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  for (const spell of Object.keys(book(3))) {
    const before = context.sources.length;
    audio.playEvents([release(spell)]);
    const sources = played(context).slice(before);
    assert.ok(sources.length >= 3, `${spell} should combine at least three layers`);
    audio.stop();
  }
});

test('long chant skills announce their own elemental or physical motion', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const chants = ['petrify', 'impede', 'silence', 'dance', 'shatter', 'blast',
    'shadowblade', 'guardian', 'hang', 'hellfire'];
  const signatures = new Set();
  for (const spell of chants) {
    const before = context.sources.length;
    audio.playEvents([{ type: 'chant', actorSeat: 'a', spell }]);
    const sources = played(context).slice(before);
    assert.ok(sources.length > 0, `${spell} is missing its chant cue`);
    signatures.add(playbackSignature(sources));
    audio.stop();
  }
  assert.equal(signatures.size, chants.length);
});

test('hits carry fire, ice, electricity, stone, wind, shadow and control identities', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const hits = [
    ['fireball', 10], ['frost', 10], ['stun', 3], ['petrify', 0],
    ['cleave', 11], ['shadowblade', 14], ['tickle', 7], ['silence', 0], ['hang', 4],
  ];
  const signatures = new Set();
  for (const [spell, damage] of hits) {
    const before = context.sources.length;
    audio.playEvents([{ type: 'hit', actorSeat: 'a', spell, damage }]);
    const sources = played(context).slice(before);
    assert.ok(sources.length > 0, `${spell} hit is missing its feedback`);
    signatures.add(playbackSignature(sources));
    audio.stop();
  }
  assert.equal(signatures.size, hits.length);
});

test('six guardian species keep distinct chant, summon, hit, interception and charge voices', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const species = ['wolf', 'owl', 'otter', 'hare', 'fox', 'deer'];
  for (const type of ['chant', 'release', 'blocked', 'charge', 'hit']) {
    const signatures = new Set();
    for (const guardian of species) {
      const before = context.sources.length;
      audio.playEvents([{ type, actorSeat: 'a', spell: 'guardian', reason: 'guardian' }],
        { guardians: { a: guardian, b: 'deer' } });
      const sources = played(context).slice(before);
      assert.ok(sources.length > 0, `${guardian} is missing ${type}`);
      signatures.add(playbackSignature(sources));
      audio.stop();
    }
    assert.equal(signatures.size, species.length, `${type} must distinguish all six species`);
  }

  const before = context.sources.length;
  audio.playEvents([{ type: 'release', actorSeat: 'b', spell: 'guardian' }],
    { guardians: { a: 'wolf' } });
  const fallback = played(context).slice(before);
  audio.stop();
  const dice = context.sources.length;
  audio.playEvents([{ type: 'release', actorSeat: 'b', spell: 'guardian' }],
    { guardians: { b: 'deer' } });
  const explicitDeer = played(context).slice(dice);
  audio.stop();
  assert.equal(playbackSignature(fallback), playbackSignature(explicitDeer));
});

test('battle feedback includes blocks, reflections, clashes and outcomes without noisy repeat damage', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const feedback = [
    { type: 'chant', spell: 'shatter' }, { type: 'hit', spell: 'fireball', damage: 10 },
    { type: 'blocked', reason: 'shield' }, { type: 'blocked', reason: 'guardian' },
    { type: 'reflect', spell: 'stun' }, { type: 'interrupt', spell: 'hellfire' },
    { type: 'clash', spell: 'stun' }, { type: 'clashEnd', reason: 'tie' },
    { type: 'charge', spell: 'guardian' }, { type: 'entityEnd', spell: 'blast', entityKind: 'zone', endReason: 'landed' },
    { type: 'outcome', over: { winner: 'draw' } },
  ];
  const signatures = new Set();
  for (const event of feedback) {
    const before = context.sources.length;
    audio.playEvents([event]);
    const next = played(context).slice(before);
    assert.ok(next.length > 0, `missing ${event.type} ${event.reason ?? ''}`);
    signatures.add(playbackSignature(next));
    audio.stop();
  }
  assert.equal(signatures.size, feedback.length);
  const count = context.sources.length;
  audio.playEvents([{ type: 'burn', spell: 'hellfire' }, { type: 'bleed', spell: 'shadowblade' },
    { type: 'invalidCast', spell: 'fireball' }, { type: 'hit', spell: 'blast', damage: 22 }]);
  assert.equal(context.sources.length, count);
});

test('playing many events keeps the number of simultaneous voices bounded and stopping disconnects them', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  for (let i = 0; i < 100; i++) audio.playEvents([release('hellfire')]);
  const active = context.sources.filter(source => source.connected);
  assert.ok(active.length > 0 && active.length <= 32);
  active[0].onended();
  assert.equal(active[0].connected, false);
  audio.stop();
  assert.ok(context.sources.every(source => !source.connected));
  await audio.close();
  assert.equal(context.state, 'closed');
});

test('unavailable audio and failed synthesis never interrupt the game', async () => {
  const unsupported = WizardAudio.create({});
  assert.equal(unsupported.supported(), false);
  assert.equal(await unsupported.unlock(), false);
  assert.doesNotThrow(() => unsupported.playEvents([release('fireball')]));

  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.unlock();
  const [context] = contexts;
  const oscillator = context.createOscillator.bind(context);
  context.createOscillator = () => {
    const source = oscillator();
    source.start = () => { throw new Error('sound device disappeared'); };
    return source;
  };
  assert.doesNotThrow(() => audio.playEvents([release('fireball')]));
  assert.ok(context.sources.length > 0);
  assert.ok(context.sources.every(source => !source.connected));
  context.createOscillator = oscillator;
  audio.playEvents([release('frost')]);
  assert.ok(played(context).length > 0);
});

test('background music waits for a gesture, loops once and keeps a separate persistent switch', async () => {
  const { host, contexts, intervals, fireIntervals } = fakeBrowser();
  const audio = WizardAudio.create(host);
  assert.equal(audio.musicEnabled(), true);
  assert.equal(contexts.length, 0);

  assert.equal(await audio.startMusic(), true);
  const [context] = contexts;
  assert.equal(context.state, 'running');
  assert.equal(intervals.size, 1);
  const firstLoopSources = context.sources.length;
  fireIntervals();
  assert.ok(context.sources.length > firstLoopSources, 'the loop timer should schedule another phrase');

  const musicSources = [...context.sources];
  audio.stop();
  assert.ok(musicSources.some(source => source.connected), 'stopping combat cues must not stop BGM');
  assert.equal(await audio.startMusic(), true);
  assert.equal(intervals.size, 1, 're-entering the same music must not add a second loop');

  audio.setMusicEnabled(false);
  assert.equal(audio.musicEnabled(), false);
  assert.equal(intervals.size, 0);
  assert.ok(musicSources.every(source => !source.connected));
  assert.equal(WizardAudio.create(host).musicEnabled(), false);

  audio.setMusicEnabled(true);
  assert.equal(await audio.startMusic(), true);
  assert.equal(intervals.size, 1);
  audio.stopMusic();
  assert.equal(intervals.size, 0);
  assert.ok(context.sources.every(source => !source.connected));
});

test('background music synthesis failure leaves no loop running and never interrupts the game', async () => {
  const { host, contexts, intervals } = fakeBrowser();
  const original = host.AudioContext;
  host.AudioContext = class FailingMusicContext extends original {
    createGain() {
      const gain = super.createGain();
      if (this.sources.length === 0 && this.state === 'running') {
        throw new Error('music device disappeared');
      }
      return gain;
    }
  };
  const audio = WizardAudio.create(host);
  assert.equal(await audio.startMusic(), false);
  assert.equal(audio.musicPlaying(), false);
  assert.equal(intervals.size, 0);
  await audio.close();
  assert.equal(contexts.at(-1).state, 'closed');
});

test('background music is clearly audible while its master bus stays below combat effects', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.startMusic();
  const [effectBus, musicBus] = contexts[0].gainNodes;
  assert.ok(musicBus.gain.value >= .35, 'BGM master should be high enough to hear comfortably');
  assert.ok(musicBus.gain.value < effectBus.gain.value, 'BGM must remain below combat effects');
});

test('cinematic fantasy BGM layers strings, horns, harp, celesta, choir and percussion', async () => {
  const { host, contexts } = fakeBrowser();
  const audio = WizardAudio.create(host);
  await audio.startMusic();
  const sources = contexts[0].sources.filter(source => source.startTime !== undefined);
  const tones = sources.filter(source => source.type);
  const lowNoise = sources.filter(source => source.target?.type === 'lowpass');
  assert.ok(tones.length >= 10, 'the opening phrase needs a full orchestral palette');
  assert.ok(tones.some(source => source.type === 'triangle'), 'horns and harp need warmer harmonics');
  assert.ok(tones.some(source => source.type === 'sine'), 'choir and celesta need pure bright layers');
  assert.ok(lowNoise.length >= 1, 'timpani and air need filtered transients');
});
