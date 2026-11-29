'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { createAudioLabServer } = require('./audio-lab.cjs');

async function main() {
  const raw = path.join(__dirname, 'raw');
  fs.mkdirSync(raw, { recursive: true });
  const server = createAudioLabServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.addInitScript(() => {
      const probe = globalThis.__wizardAudioLabProbe = { starts: 0, stops: 0, oscillators: 0, buffers: 0 };
      const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
      const oscillator = Audio.prototype.createOscillator;
      const buffer = Audio.prototype.createBufferSource;
      function probeSource(source, kind) {
        probe[kind]++;
        const start = source.start.bind(source);
        const stop = source.stop.bind(source);
        source.start = (...args) => { probe.starts++; return start(...args); };
        source.stop = (...args) => { probe.stops++; return stop(...args); };
        return source;
      }
      Audio.prototype.createOscillator = function (...args) {
        return probeSource(oscillator.apply(this, args), 'oscillators');
      };
      Audio.prototype.createBufferSource = function (...args) {
        return probeSource(buffer.apply(this, args), 'buffers');
      };
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => typeof globalThis.WizardAudio?.create), 'function', errors.join('\n'));
    assert.equal(await page.locator('#music').count(), 1);
    assert.equal(await page.locator('#spells .row').count(), 18);
    assert.equal(await page.locator('#guardians .row').count(), 6);
    await page.screenshot({ path: path.join(raw, 'audio-lab.png'), fullPage: true });

    const runButton = async (locator, label) => {
      const before = await page.evaluate(() => globalThis.__wizardAudioLabProbe.starts);
      await locator.click();
      try {
        await page.waitForFunction(started => globalThis.__wizardAudioLabProbe.starts > started, before,
          { timeout: 3000 });
      } catch (error) {
        throw new Error(`${label} did not start audio${errors.length ? ': ' + errors.join('\n') : ''}`, { cause: error });
      }
      const after = await page.evaluate(() => globalThis.__wizardAudioLabProbe.starts);
      assert.ok(after > before, `${label} should start real Web Audio sources`);
    };

    const beforeMusic = await page.evaluate(() => ({ ...globalThis.__wizardAudioLabProbe }));
    await page.locator('#musicStart').click();
    try {
      await page.waitForFunction(started => globalThis.__wizardAudioLabProbe.starts > started, beforeMusic.starts,
        { timeout: 3000 });
    } catch (error) {
      const state = await page.evaluate(pageErrors => ({
        enabled: globalThis.__audioLabAudio.musicEnabled(),
        playing: globalThis.__audioLabAudio.musicPlaying(),
        status: document.querySelector('#status').textContent,
        errors: pageErrors,
      }), errors);
      throw new Error('BGM did not start: ' + JSON.stringify(state), { cause: error });
    }
    await page.waitForTimeout(1200);
    const musicPlaying = await page.evaluate(() => ({ ...globalThis.__wizardAudioLabProbe }));
    assert.ok(musicPlaying.starts > beforeMusic.starts, 'BGM should create a real looping phrase');
    await page.locator('#musicStop').click();
    const musicStopped = await page.evaluate(() => ({ ...globalThis.__wizardAudioLabProbe }));
    assert.ok(musicStopped.stops > musicPlaying.stops, 'stopping BGM should close scheduled voices');

    for (const row of await page.locator('#spells .row').all()) {
      const label = await row.locator('.name').textContent();
      const buttons = await row.locator('button').all();
      await runButton(buttons[0], label + ' 释放');
      await runButton(buttons[1], label + ' 命中');
    }
    for (const row of await page.locator('#guardians .row').all()) {
      const label = await row.locator('.name').textContent();
      const buttons = await row.locator('button').all();
      await runButton(buttons[0], label + ' 召唤');
      await runButton(buttons[1], label + ' 命中');
      await runButton(buttons[2], label + ' 拦截');
      await runButton(buttons[3], label + ' 冲撞');
    }
    const result = await page.evaluate(() => ({
      ...globalThis.__wizardAudioLabProbe,
      music: true,
      spells: document.querySelectorAll('#spells .row').length,
      guardians: document.querySelectorAll('#guardians .row').length,
    }));
    console.log(JSON.stringify({ chrome: browser.version(), ...result }, null, 2));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
