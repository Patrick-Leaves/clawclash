'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require('../../test/helpers/app');

async function main() {
  const cleanup = [];
  const raw = path.join(__dirname, 'raw');
  fs.mkdirSync(raw, { recursive: true });
  const service = await startApp({ after(callback) { cleanup.push(callback); } });
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const probe = globalThis.__wizardAudioProbe = {
        contexts: 0, oscillators: 0, buffers: 0, starts: 0, stops: 0, gains: [],
      };
      const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Audio) return;
      const createOscillator = Audio.prototype.createOscillator;
      const createBufferSource = Audio.prototype.createBufferSource;
      const createGain = Audio.prototype.createGain;
      Audio.prototype.createGain = function createProbedGain(...args) {
        const gain = createGain.apply(this, args);
        probe.gains.push(gain);
        return gain;
      };
      Audio.prototype.createOscillator = function createProbedOscillator(...args) {
        const source = createOscillator.apply(this, args);
        probe.oscillators++;
        const start = source.start.bind(source);
        const stop = source.stop.bind(source);
        source.start = (...times) => { probe.starts++; return start(...times); };
        source.stop = (...times) => { probe.stops++; return stop(...times); };
        return source;
      };
      Audio.prototype.createBufferSource = function createProbedBufferSource(...args) {
        const source = createBufferSource.apply(this, args);
        probe.buffers++;
        const start = source.start.bind(source);
        const stop = source.stop.bind(source);
        source.start = (...times) => { probe.starts++; return start(...times); };
        source.stop = (...times) => { probe.stops++; return stop(...times); };
        return source;
      };
      const Original = globalThis.AudioContext;
      globalThis.AudioContext = class ProbedAudioContext extends Original {
        constructor(...args) {
          super(...args);
          probe.contexts++;
        }
      };
    });

    await page.goto(service.base + '/g/wizard', { waitUntil: 'domcontentloaded' });
    const buttons = page.locator('[data-wz-audio]');
    await buttons.first().waitFor({ state: 'visible' });
    assert.equal(await buttons.count(), 2, '试玩和回放应各有一个音效开关');
    const musicButtons = page.locator('[data-wz-music]');
    assert.equal(await musicButtons.count(), 2, '试玩和回放应各有一个 BGM 开关');
    await page.screenshot({ path: path.join(raw, 'audio-controls.png'), fullPage: false });

    const beforeMatch = await page.evaluate(() => ({ ...globalThis.__wizardAudioProbe }));
    await page.locator('#wzStartBtn').click();
    await page.waitForFunction(() => document.querySelector('#wzPlayStatus')?.textContent.includes('对局中'), null,
      { timeout: 20000 });
    await page.waitForFunction(started => globalThis.__wizardAudioProbe.starts > started, beforeMatch.starts,
      { timeout: 5000 });
    const musicProbe = await page.evaluate(() => {
      const { gains, ...probe } = globalThis.__wizardAudioProbe;
      return probe;
    });
    const busLevels = await page.evaluate(() => globalThis.__wizardAudioProbe.gains
      .slice(0, 2).map(gain => gain.gain.value));
    assert.ok(busLevels[1] >= .35, 'BGM master bus should be clearly audible');
    assert.ok(busLevels[1] < busLevels[0], 'BGM master bus should remain below combat effects');

    await musicButtons.first().click();
    assert.equal(await musicButtons.first().getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('clawclash.wizard.music')), 'off');
    await page.waitForFunction(stopped => globalThis.__wizardAudioProbe.stops > stopped, musicProbe.stops,
      { timeout: 5000 });
    const beforeMusicRestart = await page.evaluate(() => globalThis.__wizardAudioProbe.starts);
    await musicButtons.first().click();
    assert.equal(await musicButtons.first().getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('clawclash.wizard.music')), 'on');
    await page.waitForFunction(started => globalThis.__wizardAudioProbe.starts > started, beforeMusicRestart,
      { timeout: 5000 });

    await buttons.first().click();
    assert.equal(await buttons.first().getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('clawclash.wizard.audio')), 'off');
    assert.equal(await buttons.nth(1).getAttribute('aria-pressed'), 'false');

    await buttons.first().click();
    assert.equal(await buttons.first().getAttribute('aria-pressed'), 'true');
    const beforeCast = await page.evaluate(() => ({ ...globalThis.__wizardAudioProbe }));
    await page.locator('#wzPlayCanvas').focus();
    await page.keyboard.press('Digit1');
    await page.waitForFunction(before => globalThis.__wizardAudioProbe.starts > before.starts, beforeCast,
      { timeout: 5000 });
    const matchAudio = await page.evaluate(() => ({
      status: document.querySelector('#wzPlayStatus')?.textContent,
      probe: (() => { const { gains, ...probe } = globalThis.__wizardAudioProbe; return probe; })(),
    }));
    await page.screenshot({ path: path.join(raw, 'live-audio.png'), fullPage: false });
    const beforeLeave = await page.evaluate(() => globalThis.__wizardAudioProbe.stops);
    await page.locator('[data-navkey="wzleaderboard"]').click();
    await page.waitForFunction(stopped => globalThis.__wizardAudioProbe.stops > stopped, beforeLeave,
      { timeout: 5000 });

    const result = await page.evaluate(async () => {
      const audio = globalThis.WizardAudio.create();
      const unlocked = await audio.unlock();
      const snapshot = () => {
        const { gains, ...probe } = globalThis.__wizardAudioProbe;
        return probe;
      };
      const before = snapshot();
      audio.playEvents([
        { type: 'release', spell: 'fireball' },
        { type: 'hit', spell: 'fireball', damage: 20 },
        { type: 'blocked', reason: 'shield' },
        { type: 'clash', spell: 'stun' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 80));
      const played = snapshot();
      audio.stop();
      const stopped = snapshot();
      audio.setEnabled(false);
      audio.playEvents([{ type: 'release', spell: 'frost' }]);
      const muted = snapshot();
      audio.setEnabled(true);
      audio.playEvents([{ type: 'release', spell: 'frost' }]);
      const resumed = snapshot();
      audio.stop();
      return { unlocked, before, played, stopped, muted, resumed };
    });

    assert.equal(result.unlocked, true, '真实桌面 Chrome 应成功开启声音');
    assert.ok(result.played.starts > result.before.starts, '战斗事件应创建并启动真实 Web Audio 声源');
    assert.ok(result.played.oscillators > result.before.oscillators, '应启动合成音调');
    assert.ok(result.played.buffers > result.before.buffers, '应启动合成噪声');
    assert.ok(result.stopped.stops > result.played.stops, '暂停或离场应停止正在播放的声音');
    assert.equal(result.muted.starts, result.stopped.starts, '静音后不得再启动声源');
    assert.ok(result.resumed.starts > result.muted.starts, '重新开启后应恢复声源');

    console.log(JSON.stringify({
      chrome: browser.version(),
      toggles: await buttons.count(),
      musicToggles: await musicButtons.count(),
      preference: await page.evaluate(() => localStorage.getItem('clawclash.wizard.audio')),
      musicPreference: await page.evaluate(() => localStorage.getItem('clawclash.wizard.music')),
      musicProbe,
      busLevels,
      liveMatch: matchAudio,
      probe: result,
    }, null, 2));
  } finally {
    await browser?.close();
    for (const callback of cleanup.reverse()) await callback();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
