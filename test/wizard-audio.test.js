'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const WizardAudio = require('../games/wizard/public/audio');
const { book } = require('../games/wizard/engine/spellbook');

function fakeBrowser() {
  const contexts = [];
  const preferences = new Map();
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
      this.state = 'suspended';
      this.sources = [];
      contexts.push(this);
    }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createGain() { return { ...node(), gain: parameter() }; }
    createBuffer(channels, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBiquadFilter() { return { ...node(), type: '', frequency: parameter(), Q: parameter() }; }
    createOscillator() { return this.createSource({ type: 'sine', frequency: parameter() }); }
    createBufferSource() { return this.createSource({ buffer: null }); }
    createSource(fields) {
      const source = { ...node(), ...fields,
        start(at) { this.startTime = at; }, stop(at) { this.stopTime = at; } };
      this.sources.push(source);
      return source;
    }
  }
  return { host: { AudioContext, localStorage }, contexts };
}

function played(context) {
  return context.sources.filter(source => source.startTime !== undefined);
}

function playbackSignature(sources) {
  return JSON.stringify(sources.map(source => [source.type, source.startTime, source.stopTime,
    source.frequency?.changes ?? source.target?.frequency?.changes]));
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
