'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const hall = require('../../games/wizard/public/visual').HANDPAINTED_HALL;
const presets = require('../../games/wizard/public/appearance-presets');
const { makeFullReplay } = require('../巫师对决全量手绘_2026-11-26/performance-workload.cjs');
const { captureReplay } = require('../../test/helpers/wizard-full-scenarios');
const { startLoopback } = require('../巫师对决手绘试玩分步提速_2026-11-28/loopback.cjs');

process.argv.push('--native', '--layout=desktop', '--completion-full-art', '--browser-image-cache',
  '--handpainted-only', '--long-only', '--only=handpainted');
const harness = require('../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');
const layout = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
const steps = 245;

async function preparePage(browser, service) {
  const page = await browser.newPage(layout);
  const opened = {};
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await harness.openPage(page, service, opened);
  assert.equal(await page.locator('#wzPlayLow, #wzRpLow').count(), 0);
  await harness.instrument(page);
  await page.evaluate(hall => {
    const resources = window.WizardBoundedTransport;
    const imageUrls = new WeakMap();
    window.WizardBoundedTransport = { ...resources, createTransport(...args) {
      const transport = resources.createTransport(...args);
      return { ...transport, async loadImage(spec, options) {
        const image = await transport.loadImage(spec, options);
        imageUrls.set(image, spec.url);
        return image;
      } };
    } };
    const draws = { wzPlayCanvas: [], wzReplayCanvas: [] };
    const prototype = CanvasRenderingContext2D.prototype;
    const drawImage = prototype.drawImage;
    prototype.drawImage = function (image, ...args) {
      const url = imageUrls.get(image);
      const operations = draws[this.canvas.id];
      if (operations && hall.includes(url)) operations.push({ url, args, smooth: this.imageSmoothingEnabled });
      return drawImage.call(this, image, ...args);
    };
    window.__resourceQa.onPaintedFrame = (frame, canvas) => {
      const { width, height } = canvas;
      const { sceneMs, mediaMs } = frame.position;
      const identities = Object.fromEntries(Object.entries(frame.actors).map(([seat, actor]) =>
        [seat, { pos: actor.pos, screen: actor.screen, artStyle: actor.motion?.artStyle, sourceSize: actor.motion?.sourceSize }]));
      window.__resourceQa.visual = { width, height, sceneMs, mediaMs, identities,
        background: draws[canvas.id].splice(0),
        guardians: frame.view.game.guardians.map(guardian => ({ id: guardian.guardianId, state: guardian.state,
          castId: guardian.castId, artStyle: guardian.motion?.artStyle })) };
    };
  }, hall);
  return { page, opened, errors };
}

async function capture(page, canvasId, target, file) {
  const { png, visual } = await page.evaluate(id => ({
    png: document.getElementById(id).toDataURL('image/png'),
    visual: window.__resourceQa.visual,
  }), canvasId);
  assert.ok(visual.width > 640 && visual.height > 360);
  assert.deepEqual(visual.background.map(draw => draw.url), hall);
  assert.ok(visual.background.every(draw => draw.smooth));
  const { a, b } = visual.identities;
  assert.ok(a.artStyle === 'handpainted' && b.artStyle === 'handpainted');
  assert.notDeepEqual(a.screen, b.screen);
  const bytes = Buffer.from(png.split(',')[1], 'base64');
  fs.writeFileSync(path.join(target, file), bytes, { flag: 'wx' });
  return { ...visual, file, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function waitForRelease(page) {
  await page.waitForFunction(() => {
    const pool = window.__resourceQa.pool.snapshot();
    return pool.imageBytes === 0 && pool.activeLoads === 0 && pool.requestCount === 0;
  });
}

async function live(browser, service, target) {
  const { page, opened, errors } = await preparePage(browser, service);
  try {
    await harness.setDenseOpponent(page);
    await page.locator('#wzStartBtn').click();
    await page.waitForFunction(() => window.__resourceQa.visual && window.__resourceQa.liveFrame, null, { timeout: 20_000 });
    const screenshot = await capture(page, 'wzPlayCanvas', target, 'live-canvas.png');
    await page.locator('[data-navkey="wzguide"]').click();
    await waitForRelease(page);
    const exited = await harness.snapshotLive(page);
    harness.verifyRelease(exited);
    assert.deepEqual(errors, []);
    assert.deepEqual(opened.native.art.legacyRequests, []);
    return { screenshot, exited, native: opened.native };
  } finally { await page.close(); }
}

async function replay(browser, service, target) {
  const { page, opened, errors } = await preparePage(browser, service);
  try {
    const faultUrl = service.base + hall[0];
    let faults = 0;
    await page.route(faultUrl, async route => {
      if (faults++) return route.continue();
      await route.fulfill({ status: 503, body: '本机验证故障' });
    });
    await page.locator('[data-navkey="wzmybot"]').click();
    await page.locator('#wzGoDetail').click();
    await page.locator('[data-wz-detail-tab="matches"]').click();
    await page.locator('[data-wz-replay="local900"]').click();
    const retry = page.locator('#wzRpRetry');
    await retry.waitFor({ state: 'visible', timeout: 20_000 });
    await page.unroute(faultUrl);
    const failure = { message: await page.locator('#wzRpResult').textContent(), ...await harness.state(page) };
    assert.equal(faults, 1);
    assert.equal(failure.status, 'error');
    assert.equal(failure.frames, 0);
    assert.match(failure.message, /准备失败.*重试/);
    await retry.click();
    await page.waitForFunction(() => {
      const q = window.__resourceQa;
      return q.created === 2 && q.frames > 0 && q.resources?.ready;
    }, null, { timeout: 20_000 });
    await retry.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__resourceQa.player.pause());
    const fixture = makeFullReplay({ maxTicks: steps }).replay;
    const release = captureReplay(fixture).events.find(event => event.type === 'release' && event.spell === 'guardian');
    assert.ok(release);
    const sceneMs = (release.stepTick + 1) * 100 + 90;
    await page.evaluate(ms => window.__resourceQa.player.seekTime(ms), sceneMs);
    await page.waitForFunction(ms => {
      const { frame, resources } = window.__resourceQa;
      return Math.abs(frame?.sceneMs - ms) < .001 && !resources?.pending;
    }, sceneMs);
    const screenshot = await capture(page, 'wzReplayCanvas', target, 'replay-canvas.png');
    assert.ok(screenshot.guardians.some(beast => beast.artStyle === 'handpainted' && beast.state === 'form'));
    const recovered = await harness.state(page);
    assert.deepEqual(recovered.debug.residency.faults, []);
    assert.equal(recovered.errors.length, 1, '仅有本机注入的故障');
    assert.equal(recovered.debug.snapshotStorage.rows, fixture.ticks + 1);
    await page.locator('[data-navkey="wzplay"]').click();
    await waitForRelease(page);
    const exited = await harness.state(page);
    harness.verifyRelease(exited);
    assert.deepEqual(errors, []);
    assert.deepEqual(opened.native.art.legacyRequests, []);
    return { faultUrl: hall[0], failure, recovered, screenshot, exited, native: opened.native };
  } finally { await page.close(); }
}

async function picker(browser, service, target) {
  const page = await browser.newPage(layout);
  const writes = [];
  const errors = [];
  const opening = {};
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (!['GET', 'HEAD'].includes(request.method())) writes.push(new URL(request.url()).pathname);
  });
  await page.route(service.base + '/api/me', route => route.request().method() === 'GET' ? route.fulfill({
    json: { ok: true, account: { id: 1, nickname: '本机验收' }, players: {} },
  }) : route.continue());
  try {
    await harness.openPage(page, service, opening);
    await page.locator('[data-navkey="wzmybot"]').click();
    await page.locator('#wzCreateBtn2').click();
    const modal = page.locator('#wzAppearanceModal');
    await modal.waitFor({ state: 'visible' });
    assert.equal(await modal.locator('input[type="file"]').count(), 0);
    const images = modal.locator('[data-wz-preset] img');
    assert.equal(await images.count(), presets.names.length);
    const thumbnails = await images.evaluateAll(async elements => Promise.all(elements.map(async image => {
      await image.decode();
      const { width, height } = image.getBoundingClientRect();
      return { src: new URL(image.src).pathname, naturalSize: [image.naturalWidth, image.naturalHeight],
        visibleSize: [width, height] };
    })));
    const base = '/games/wizard/sprites/';
    assert.deepEqual(thumbnails.map(image => image.src), presets.names.map((_, i) => base + presets.filename(i + 1)));
    assert.ok(thumbnails.every(image => [...image.naturalSize, ...image.visibleSize].every(size => size > 0)));
    const names = await modal.locator('[data-wz-preset] span').allTextContents();
    assert.deepEqual(names, presets.names);
    const confirm = modal.locator('#wzAppearanceConfirm');
    assert.equal(await confirm.isEnabled(), false);
    await modal.locator('#wzAppearanceName').fill('画面验收巫师');
    assert.equal(await confirm.isEnabled(), false);
    const selected = modal.locator('[aria-pressed="true"]');
    const selectedPresets = [];
    for (const preset of [...presets.names.keys()].map(i => i + 1)) {
      await modal.locator(`[data-wz-preset="${preset}"]`).click();
      assert.equal(await selected.count(), 1);
      assert.equal(await selected.getAttribute('data-wz-preset'), String(preset));
      assert.equal(await confirm.isEnabled(), true);
      selectedPresets.push(preset);
    }
    await modal.locator('[data-wz-preset="8"]').click();
    const bytes = await modal.screenshot();
    const file = 'picker.png';
    fs.writeFileSync(path.join(target, file), bytes, { flag: 'wx' });
    await modal.locator('#wzAppearanceCancel').click();
    await modal.waitFor({ state: 'hidden' });
    await page.locator('#wzCreateBtn2').waitFor({ state: 'visible' });
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(opening.native.art.legacyRequests, []);
    return { fixture: 'GET /api/me，已登录并且尚无巫师', thumbnails, names, selectedPresets, writes,
      file, sha256: createHash('sha256').update(bytes).digest('hex'), native: opening.native };
  } finally { await page.close(); }
}

async function main() {
  const pickerOnly = process.argv.includes('--picker');
  const label = process.argv.slice(2).find(arg => !arg.startsWith('--'))
    || new Date().toISOString().replace(/[:.]/g, '-');
  assert.match(label, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  const raw = path.join(__dirname, 'raw');
  fs.mkdirSync(raw, { recursive: true });
  const target = path.join(raw, label);
  fs.mkdirSync(target);
  const report = {};
  let browser, service;
  try {
    service = await startLoopback(pickerOnly ? undefined : { replaySteps: steps });
    browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
    });
    report.chrome = browser.version();
    if (pickerOnly) report.picker = await picker(browser, service, target);
    else {
      report.live = await live(browser, service, target);
      report.replay = await replay(browser, service, target);
    }
  } catch (error) {
    report.error = error.stack;
    throw error;
  } finally {
    await browser?.close();
    await service?.stop();
    fs.writeFileSync(path.join(target, 'visual.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(target);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
