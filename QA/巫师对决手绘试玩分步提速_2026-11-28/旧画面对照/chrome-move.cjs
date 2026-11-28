'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startLoopback } = require('../loopback.cjs');
const { makeVisualReplay } = require('../../../test/helpers/wizard-full-scenarios');
const presentation = require('../../../games/wizard/public/presentation');
const { fixtures, source, digest, wizard } = require('./compare-values.cjs');

process.argv.push('--native');
const harness = require('../../巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

async function sample(context, service, style, leftSeat, folder) {
  const replay = makeVisualReplay(fixtures.replayFor('dense900', leftSeat));
  const events = fixtures.build(presentation, replay).events();
  const moves = events.filter(event => event.spell === 'hellfire' && event.type === 'entityMove');
  const move = moves[0];
  const spawn = events.find(event => event.type === 'entitySpawn' && event.entityId === move.entityId);
  const ended = events.find(event => event.type === 'entityEnd' && event.entityId === move.entityId);
  harness.setReplay(replay);
  await harness.install(context, service);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const pageEvidence = {};
  await harness.openPage(page, service, pageEvidence);
  await harness.instrument(page);
  await page.evaluate(() => {
    const draws = [];
    const transport = window.WizardBoundedTransport;
    const urls = new WeakMap();
    window.WizardBoundedTransport = { ...transport, createTransport(...args) {
      const next = transport.createTransport(...args);
      return { ...next, async loadImage(spec, options) {
        const image = await next.loadImage(spec, options);
        urls.set(image, spec.url);
        return image;
      } };
    } };
    const prototype = CanvasRenderingContext2D.prototype;
    const drawImage = prototype.drawImage;
    prototype.drawImage = function (image, ...args) {
      if (this.canvas.id === 'wzReplayCanvas' && urls.has(image)) draws.push({ url: urls.get(image), args });
      return drawImage.call(this, image, ...args);
    };
    const ellipse = prototype.ellipse;
    prototype.ellipse = function (x, y, radiusX, ...args) {
      if (this.canvas.id === 'wzReplayCanvas' && this.strokeStyle === 'rgba(255, 143, 53, 0.65)') {
        draws.push({ ellipse: [x, y, radiusX] });
      }
      return ellipse.call(this, x, y, radiusX, ...args);
    };
    window.__resourceQa.onPaintedFrame = (frame, canvas) => {
      const q = window.__resourceQa;
      q.zones = frame.view.game.zones.filter(zone => zone.spell === 'hellfire')
        .map(({ id, center, screen, motion }) => ({ id, center, screen, motion: motion?.url, rect: motion?.rect }));
      q.hellfireProjectiles = frame.view.game.projectiles.filter(item => item.spell === 'hellfire').length;
      q.draws = draws.splice(0);
    };
  });
  await harness.openReplay(page, style);
  await page.evaluate(() => window.__resourceQa.player.pause());
  const points = [];
  for (const [name, event, delta] of [
    ['before-spawn', spawn, -1], ['spawn', spawn, 0],
    ['move-start', move, -100], ['move-middle', move, -50],
    ['move-before', move, -1], ['move-end', move, 0],
    ['expired', ended, 0],
  ]) {
    const scene = event.sceneMs + delta;
    await page.evaluate(ms => window.__resourceQa.player.seekTime(ms), scene);
    await page.waitForFunction(ms => Math.abs(window.__resourceQa.frame.sceneMs - ms) < .001 &&
      !window.__resourceQa.resources.pending, scene, { timeout: 10_000 }).catch(async error => {
      const state = await harness.state(page);
      throw Error(`${style} ${leftSeat} ${name}: 请求 ${scene}ms，实际 ${JSON.stringify(state.position)}，资源 ${JSON.stringify(state.resources)}，错误 ${state.errors}`, { cause: error });
    });
    const observed = await page.evaluate(save => {
      const q = window.__resourceQa;
      return { position: q.frame, zones: q.zones, hellfireProjectiles: q.hellfireProjectiles,
        draws: q.draws.filter(draw => draw.ellipse || q.zones.some(zone => zone.motion === draw.url)),
        png: save ? document.getElementById('wzReplayCanvas').toDataURL('image/png') : null };
    }, leftSeat === 'a' && ['move-start', 'move-middle', 'move-end'].includes(name));
    if (observed.png) {
      const data = Buffer.from(observed.png.split(',')[1], 'base64');
      delete observed.png;
      observed.pngFile = style + '-' + name + '.png';
      observed.pngSha256 = digest(data);
      fs.writeFileSync(path.join(folder, observed.pngFile), data, { flag: 'wx' });
    } else delete observed.png;
    points.push({ name, eventId: event.eventId, ...observed });
  }
  const state = await harness.state(page);
  assert.deepEqual(errors, []);
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.debug.residency.faults, []);
  const centers = ['move-start', 'move-middle', 'move-before', 'move-end'].map(name =>
    points.find(point => point.name === name).zones.find(zone => zone.id === move.entityId).center);
  assert.deepEqual(centers[0], move.beforePos.map(v => v / 1000));
  assert.deepEqual(centers[3], move.afterPos.map(v => v / 1000));
  for (const name of ['spawn', 'move-start', 'move-middle', 'move-before', 'move-end']) {
    const frame = points.find(point => point.name === name);
    const zone = frame.zones.find(zone => zone.id === move.entityId);
    assert.ok(zone, name);
    assert.equal(frame.hellfireProjectiles, 0);
    if (style === 'handpainted') assert.ok(frame.draws.some(draw => draw.url === zone.motion &&
      zone.rect.every((coordinate, index) => coordinate === draw.args[index])), name + ' 绘制魔焰姿态');
    else assert.ok(frame.draws.some(draw => draw.ellipse &&
      zone.screen.every((coordinate, index) => coordinate === draw.ellipse[index])), name + ' 绘制像素火区');
  }
  assert.ok(!points.find(point => point.name === 'before-spawn').zones.some(zone => zone.id === move.entityId));
  assert.ok(!points.find(point => point.name === 'expired').zones.some(zone => zone.id === move.entityId));
  const expectedCenters = [0, 0.5, 0.99, 1].map(fraction => move.beforePos.map((value, axis) =>
    (value + (move.afterPos[axis] - value) * fraction) / 1000));
  return { style, leftSeat, endHash: replay.endHash, move, points, centers, expectedCenters,
    allCentersMatch: centers.every((center, index) => center.every((v, axis) => Math.abs(v - expectedCenters[index][axis]) < 1e-8)),
    presentationSha256: pageEvidence.native.sha256['/games/wizard/presentation.js'],
    errors, faults: state.debug.residency.faults };
}

async function main() {
  const [stage] = process.argv.slice(2);
  assert.match(stage || '', /^(before|after)(?:-[a-z0-9-]+)?$/);
  const folder = path.join(__dirname, 'chrome-' + stage);
  fs.mkdirSync(folder);
  const layout = { viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 };
  const report = { stage, layout, cases: [] };
  let browser, service;
  try {
    service = await startLoopback();
    browser = await chromium.launch({
      executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
    });
    report.chrome = browser.version();
    for (const leftSeat of ['a', 'b']) for (const style of ['pixel', 'handpainted']) {
      const context = await browser.newContext(layout);
      try {
        const result = await sample(context, service, style, leftSeat, folder);
        assert.equal(result.presentationSha256, digest(source('working', wizard + 'presentation.js')));
        const shouldInterpolate = stage.startsWith('after') && style === 'pixel';
        assert.equal(result.allCentersMatch, shouldInterpolate);
        if (!shouldInterpolate) {
          assert.deepEqual(result.centers.slice(0, 3), Array(3).fill(result.centers[0]));
        }
        report.cases.push(result);
        console.log(style, leftSeat, JSON.stringify(result.centers));
      } finally { await context.close(); }
    }
  } catch (error) {
    report.error = error.stack;
    throw error;
  } finally {
    if (browser) await browser.close();
    if (service) await service.stop();
    fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
