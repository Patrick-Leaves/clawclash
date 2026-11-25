'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { makeScenes } = require('./scenes.cjs');

const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) || 'http://127.0.0.1:3003';
assert.match(base, /^http:\/\/127\.0\.0\.1:\d{4,5}$/);
const smoke = process.argv.includes('--smoke');
const sampleVersion = smoke ? null : require('../../games/wizard/public/handpainted-samples-index').resources.version;
const reportDir = smoke ? os.tmpdir() : path.join(__dirname, 'raw');
fs.mkdirSync(reportDir, { recursive: true });
const output = fs.mkdtempSync(path.join(reportDir, 'chrome-'));
const report = { startedAt: new Date().toISOString(), base, smoke, tests: [], replays: [], live: null,
  errors: [], screenshots: [], sampleVersion, noTimingBenchmark: true };
const check = (label, ok, details) => {
  report.tests.push({ label, passed: !!ok, ...(details === undefined ? {} : { details }) });
};
const sceneTime = event => (event.stepTick + 1) * 100;
const unique = values => [...new Set(values)];
let browser;

// 此探针只记录已提交帧和主画布 drawImage。资源、布局、规则、时间由普通页面自己处理。
async function monitor(page) {
  await page.evaluate(expectedVersion => {
    const q = window.__threeSpellQa = { sequence: 0, drawQueue: [], errors: [], events: {},
      resources: [], firstPaint: null, pending: true, selection: null, liveCapture: null };
    const urls = new WeakMap();
    const transport = window.WizardBoundedTransport;
    window.WizardBoundedTransport = { ...transport, createTransport(...args) {
      const result = transport.createTransport(...args);
      return { ...result, async loadImage(spec, options) {
        const image = await result.loadImage(spec, options);
        urls.set(image, spec.url);
        return image;
      }, async loadJson(spec, options) {
        const index = await result.loadJson(spec, options);
        if (!q.resources.includes(spec.url)) q.resources.push(spec.url);
        return index;
      } };
    } };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      const url = urls.get(image);
      if (url && ['wzReplayCanvas', 'wzPlayCanvas'].includes(this.canvas.id)) {
        const m = this.getTransform();
        q.drawQueue.push({ url, width: image.width, height: image.height, args,
          matrix: [m.a, m.b, m.c, m.d, m.e, m.f] });
      }
      return draw.call(this, image, ...args);
    };
    function compactMotion(motion) {
      if (!motion) return null;
      return { id: motion.id, artStyle: motion.artStyle, sourceSize: motion.sourceSize,
        url: motion.url, rect: motion.rect, sockets: motion.sockets, mirror: motion.mirror };
    }
    function effectSample(fx) {
      return { spell: fx.spell, stage: fx.stage, type: fx.type, motion: compactMotion(fx.motion),
        fromScreen: fx.fromScreen, toScreen: fx.toScreen, contactScreen: fx.contactScreen,
        from: fx.from, to: fx.to, at: fx.at, targetSeat: fx.targetSeat, contactKind: fx.contactKind };
    }
    function frameSample(frame, live, hooks) {
      const draws = q.drawQueue.splice(0);
      q.frame = { sequence: ++q.sequence, position: frame.position, playing: frame.playing,
        tick: frame.tick, display: frame.display,
        actors: Object.fromEntries(Object.entries(frame.actors).map(([seat, actor]) => [seat,
          { visualHp: actor.visualHp ?? actor.hp, visualStatus: actor.visualStatus ?? actor.status, screen: actor.screen }])),
        fx: frame.fx.filter(fx => fx.spell).map(effectSample),
        projectiles: frame.view.game.projectiles.map(p => ({ id: p.id, spell: p.spell, screen: p.screen, motion: compactMotion(p.motion) })),
        zones: frame.view.game.zones.map(z => ({ id: z.id, spell: z.spell, screen: z.screen, center: z.center, motion: compactMotion(z.motion) })),
        draws };
      q.firstPaint ??= performance.now() - q.createdAt;
      for (const event of frame.view.game.events) q.events[event.eventId] = event;
      hooks.onFrame?.(frame);
      const capture = q.liveCapture;
      if (!live || !capture || capture.frame) return;
      const release = Object.values(q.events).find(event => event.spell === capture.spell &&
        event.type === 'release' && event.actorSeat === 'a');
      if (!release) return;
      const matched = window.__threeSpellDrawn(q.frame, capture.spell, capture.acceptedSizes);
      if (matched.some(row => capture.stages.includes(row.stage))) {
        capture.frame = q.frame;
        capture.release = release;
        q.player.pause();
      }
    }
    window.__threeSpellDrawn = (frame, spell, acceptedSizes) => {
      const candidates = [
        ...frame.fx,
        ...frame.projectiles.map(p => ({ ...p, stage: 'flight', type: 'projectile' })),
        ...frame.zones.map(z => ({ ...z, stage: 'zone', type: 'zone' })),
      ];
      return candidates.filter(row => row.spell === spell && row.motion &&
        (acceptedSizes || row.motion.artStyle === 'handpainted' && Math.min(...row.motion.sourceSize) >= 192 &&
          row.motion.url.startsWith('/games/wizard/resources/' + expectedVersion + '/')) &&
        frame.draws.some(draw => draw.url === row.motion.url && (draw.args.length !== 8 ||
          draw.args.slice(0, 4).every((value, index) => value === row.motion.rect[index]))));
    };
    const render = window.WizardRender;
    function wrap(method, live, canvas, input, hooks) {
      Object.assign(q, { frame: null, pending: true, firstPaint: null, createdAt: performance.now(),
        selection: null, events: {}, drawQueue: [], resources: [], liveCapture: null, input });
      q.player = render[method](canvas, input, {
        ...hooks,
        onFrame: frame => frameSample(frame, live, hooks),
        onResourceState(state) {
          q.pending = state.pending;
          q.framesCommitted = state.committed;
          hooks.onResourceState?.(state);
        },
        onAssets(selection) {
          q.selection = selection;
          hooks.onAssets?.(selection);
        },
        onError(error) {
          q.errors.push(error.message);
          hooks.onError?.(error);
        },
      });
      return q.player;
    }
    window.WizardRender = {
      ...render,
      createReplay: (canvas, input, hooks) => wrap('createReplay', false, canvas, input, hooks),
      createLive: (canvas, input, hooks) => wrap('createLive', true, canvas, input, hooks),
    };
  }, sampleVersion);
}

async function committed(page, after = -1) {
  await page.waitForFunction(seq => {
    const q = window.__threeSpellQa;
    return q.frame?.sequence > seq && !q.pending;
  }, after);
}

async function move(page, method, value) {
  const before = await page.evaluate(({ method, value }) => {
    const q = window.__threeSpellQa;
    const sequence = q.sequence;
    q.player[method](value);
    return sequence;
  }, { method, value });
  await committed(page, before);
  return page.evaluate(() => window.__threeSpellQa.frame);
}

async function still(page, selector, file) {
  await page.locator(selector).screenshot({ path: path.join(output, file) });
  report.screenshots.push(file);
}

function replayPoints(scene, anchors) {
  if (scene.id.startsWith('reflect')) {
    const { release, blocked, reflect, hit } = anchors;
    return [
      ['incoming', 'media', (release + blocked) / 2, 'flight'],
      ['shield', 'media', blocked + 24, 'blocked'],
      ['return', 'media', (reflect + hit) / 2, 'flight'],
      ['hit', 'media', hit + 55, 'impact'],
    ];
  }
  if (scene.id === 'frost') {
    const release = scene.events.find(event => event.type === 'release');
    return [
      ['charge', 'scene', sceneTime(release) - 145, 'cast'],
      ['flight', 'media', anchors.release + 400, 'flight'],
      ['shatter', 'media', anchors.hit + 62, 'impact'],
      ['coat', 'media', anchors.hit + 750, 'status'],
      ['thaw', 'media', anchors.statusEnd + 56, 'expire'],
    ];
  }
  if (scene.id === 'hellfire') {
    const move = scene.events.find(event => event.type === 'entityMove');
    return [
      ['form', 'media', anchors.entitySpawn + 145, 'zone'],
      ['burn', 'media', anchors.burn + 75, 'impact'],
      ['move', 'scene', sceneTime(move) + 230, 'zone'],
      ['collapse', 'media', anchors.entityEnd + 235, 'expire'],
      ['fade', 'media', anchors.entityEnd + 390, 'expire'],
    ];
  }
  const release = scene.events.find(event => event.type === 'release');
  return [
    ['charge', 'scene', sceneTime(release) - 140, 'cast'],
    ['contact', 'media', anchors.hit + 95, 'impact'],
  ];
}

async function replay(page, scene) {
  await page.goto('about:blank');
  const response = await page.goto(base + '/g/wizard#leaderboard', { waitUntil: 'networkidle' });
  assert.equal(response.status(), 200);
  await monitor(page);
  const row = page.locator('#wzLeaderboardBody tr').filter({ hasText: scene.name });
  await row.locator('[data-lb-detail]').click();
  await page.locator('#wzRpArtStyle').evaluate(select => { select.value = 'handpainted'; });
  await page.locator('[data-wz-public-replay="' + scene.id + '"]').click();
  await committed(page);
  await move(page, 'pause');
  await page.locator('[data-wz-speed="1"]').click();
  const record = { id: scene.id, endHash: scene.replay.endHash, leftSeat: scene.leftSeat,
    ruleEvents: scene.events, firstPaintMs: await page.evaluate(() => window.__threeSpellQa.firstPaint),
    timeline: {}, points: [] };
  report.replays.push(record);
  const observed = await page.evaluate(() => ({
    endHash: window.__threeSpellQa.input.endHash,
    engine: new URL(document.querySelector('script[src*="wizard-engine.js"]').src).pathname,
    index: window.WizardResourceIndex.version,
    style: document.querySelector('#wzRpArtStyle').value,
  }));
  check(scene.id + ' 走普通页面并通过公开回放接口取得原局', observed.endHash === scene.replay.endHash &&
    observed.engine === '/wizard-engine.js' && observed.style === 'handpainted', observed);
  check(scene.id + ' 首幅提交不超过三秒', record.firstPaintMs <= 3000, record.firstPaintMs);
  const anchors = record.timeline;
  for (const event of unique(['release', 'blocked', 'reflect', 'hit', 'entitySpawn', 'burn', 'entityEnd'])
    .map(type => scene.events.find(event => event.type === type)).filter(Boolean)) {
    anchors[event.type] = (await move(page, 'seekEvent', event.eventId)).position.mediaMs;
  }
  if (scene.statusEnd) anchors.statusEnd = (await move(page, 'seekEvent', scene.statusEnd.eventId)).position.mediaMs;
  for (const [name, clock, time, stage] of replayPoints(scene, anchors)) {
    const frame = await move(page, clock === 'scene' ? 'seekTime' : 'seekMedia', time);
    const drawn = await page.evaluate(spell => {
      const q = window.__threeSpellQa;
      return window.__threeSpellDrawn(q.frame, spell, false);
    }, scene.spell);
    record.points.push({ name, expectedStage: stage, time, frame, drawn });
    if (!smoke) {
      check(scene.id + ' ' + name + ' 主画布实际绘制新手绘姿态', drawn.some(d => d.stage === stage),
        drawn.map(d => [d.stage, d.motion.id]));
      await still(page, '#wzReplayCanvas', scene.id + '-' + name + '.png');
    }
  }
  if (scene.id.startsWith('reflect')) {
    check(scene.id + ' 反射四段依次出现', anchors.release < anchors.blocked && anchors.blocked < anchors.reflect &&
      anchors.reflect < anchors.hit, anchors);
    const target = scene.events.find(event => event.type === 'hit').targetSeat;
    check(scene.id + ' 返程到达前不扣血、不显示昏雷命中状态',
      record.points.slice(0, 3).every(({ frame }) => frame.actors[target].visualHp === 100 &&
        frame.actors[target].visualStatus.stun === 0) &&
      record.points[3].frame.actors[target].visualHp < 100 && record.points[3].frame.actors[target].visualStatus.stun > 0);
    const start = await move(page, 'seekMedia', anchors.reflect + 1);
    const beam = start.fx.find(fx => fx.spell === 'stun' && fx.type === 'beam');
    const shield = record.points[1].frame.fx.find(fx => fx.spell === 'stun' && fx.stage === 'blocked');
    const incoming = record.points[0].frame.fx.find(fx => fx.spell === 'stun' && fx.type === 'beam');
    const sign = scene.id === 'reflectleft' ? 1 : -1;
    const delta = beam && shield ? Math.hypot(beam.fromScreen[0] - shield.contactScreen[0],
      beam.fromScreen[1] - shield.contactScreen[1]) : null;
    check(scene.id + ' 来袭方向正确，返程从护壁接触点起步', delta != null && delta < 3 &&
      (incoming.toScreen[0] - incoming.fromScreen[0]) * sign > 0 &&
      (beam.toScreen[0] - beam.fromScreen[0]) * sign < 0, { delta, beam, shield, incoming });
  }
  if (scene.id === 'frost') {
    const target = scene.events.find(event => event.type === 'hit').targetSeat;
    const [charge, flight, impact, coat, thaw] = record.points.map(point => point.frame);
    const slow = frame => frame.actors[target].visualStatus.slow.time;
    check('霜冻在命中前没有结霜，持续结霜后消退',
      slow(charge) === 0 && slow(flight) === 0 && slow(impact) > 0 && slow(coat) > 0 && slow(thaw) === 0);
  }
  if (scene.id === 'hellfire') {
    const form = record.points.find(point => point.name === 'form').frame;
    const after = record.points.find(point => point.name === 'move').frame;
    const fade = record.points.find(point => point.name === 'fade').frame;
    const moveEvent = scene.events.find(event => event.type === 'entityMove');
    const zones = frame => frame.zones.filter(zone => zone.spell === 'hellfire');
    check('魔焰保持一个区域，中心按规则移到新位置，结束后区域消失',
      zones(form).length === 1 && zones(after).length === 1 && zones(fade).length === 0 &&
      zones(form)[0].id === moveEvent.entityId && zones(after)[0].id === moveEvent.entityId &&
      JSON.stringify(zones(after)[0].center) === JSON.stringify(moveEvent.afterPos.map(value => value / 1000)));
    check('魔焰全程没有生成飞弹', record.points.every(({ frame }) => !frame.projectiles.some(p => p.spell === 'hellfire')));
    if (!smoke) {
      const id = zones(after)[0]?.motion?.url;
      const rect = zones(after)[0]?.motion?.rect;
      const drawn = after.draws.filter(draw => draw.url === id && rect?.every((value, index) => value === draw.args[index]));
      check('魔焰铺地只绘制一次完整姿态', drawn.length === 1, drawn);
    }
  }
  const controls = await checkControls(page, scene.id);
  record.controls = controls;
  const diagnostics = await page.evaluate(() => {
    const q = window.__threeSpellQa;
    return { faults: q.selection?.faults, resources: q.resources, errors: q.errors };
  });
  record.diagnostics = diagnostics;
  check(scene.id + ' 播放器无资源加载错误', !diagnostics.errors.length && !diagnostics.faults?.length, diagnostics.errors);
}

async function checkControls(page, id) {
  const playback = async speed => {
    await move(page, 'seekTime', 1000);
    await page.locator('[data-wz-speed="' + speed + '"]').click();
    const before = await page.evaluate(() => window.__threeSpellQa.frame.position.mediaMs);
    await page.locator('#wzRpPlay').click();
    await page.waitForFunction(ms => window.__threeSpellQa.frame.position.mediaMs > ms + 35, before);
    await page.locator('#wzRpPlay').click();
    await page.waitForFunction(() => window.__threeSpellQa.player.playing() === false);
    return page.evaluate(() => ({ frame: window.__threeSpellQa.frame.position,
      speed: window.__threeSpellQa.player.speed(), playing: window.__threeSpellQa.player.playing() }));
  };
  const normal = await playback(1);
  const slow = await playback(0.25);
  const paused = await page.evaluate(() => window.__threeSpellQa.player.mediaTime());
  await page.waitForTimeout(125);
  const stable = await page.evaluate(() => window.__threeSpellQa.player.mediaTime());
  await page.locator('#wzRpStep').click();
  await page.waitForFunction(previous => window.__threeSpellQa.player.mediaTime() > previous, stable);
  const step = await page.evaluate(() => ({ mediaMs: window.__threeSpellQa.player.mediaTime(),
    playing: window.__threeSpellQa.player.playing() }));
  check(id + ' 常速、四分之一慢放、暂停、逐帧', normal.speed === 1 && slow.speed === 0.25 &&
    !normal.playing && !slow.playing && paused === stable && step.mediaMs > stable && !step.playing);
  return { normal, slow, paused, stable, step };
}

async function live(page) {
  await page.goto('about:blank');
  await page.goto(base + '/g/wizard#play', { waitUntil: 'networkidle' });
  await monitor(page);
  await page.locator('#wzOppSel').selectOption('reckless');
  await page.locator('#wzPlayArtStyle').selectOption('handpainted');
  await page.locator('#wzStartBtn').click();
  await committed(page);
  const record = { checkpoints: [] };
  report.live = record;
  assert.match(await page.locator('#wzSpellLegend').textContent(), /1 · 昏雷咒.*2 · 霜冻咒.*5 · 魔焰/);
  const keyPlan = [['stun', '1', ['impact', 'status']], ['frost', '2', ['flight', 'impact']], ['hellfire', '5', ['zone']]];
  for (const [spell, key, stages] of keyPlan) {
    await page.evaluate(set => {
      window.__threeSpellQa.liveCapture = set;
      document.querySelector('#wzPlayCanvas').focus();
    }, { spell, stages, acceptedSizes: smoke });
    // 等到真实规则允许施法。按网页原生数字键，未直接向渲染器下达咒语。
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press(key);
      await page.waitForTimeout(160);
      if (await page.evaluate(() => !!window.__threeSpellQa.liveCapture.frame)) break;
    }
    const point = await page.evaluate(() => window.__threeSpellQa.liveCapture);
    const drawn = point.frame ? await page.evaluate(capture =>
      window.__threeSpellDrawn(capture.frame, capture.spell, capture.acceptedSizes), point) : [];
    record.checkpoints.push({ ...point, drawn });
    check('真实键盘试玩 ' + spell + ' 规则已释放，主画布已绘制对应姿态',
      point.release?.actorSeat === 'a' && drawn.some(row => stages.includes(row.stage)), drawn.map(row => row.motion.id));
    if (point.frame && !smoke) await still(page, '#wzPlayCanvas', 'live-' + spell + '.png');
    if (point.frame) {
      await page.locator('#wzPlayResume').click();
      await page.waitForFunction(() => window.__threeSpellQa.player.playing());
    }
  }
  record.events = await page.evaluate(() => Object.values(window.__threeSpellQa.events));
  record.diagnostics = await page.evaluate(() => {
    const q = window.__threeSpellQa;
    return { faults: q.selection?.faults, errors: q.errors, resources: q.resources };
  });
  check('试玩播放器无资源加载错误', !record.diagnostics.errors.length && !record.diagnostics.faults?.length);
  await page.locator('[data-navkey="wzleaderboard"]').click();
  check('试玩离场回收画布', await page.locator('#wzPlayCanvas').evaluate(canvas => canvas.width === 0 && canvas.height === 0));
}

async function run() {
  browser = await chromium.launch({
    executablePath: process.env.WIZARD_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  report.chrome = browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => report.errors.push({ type: 'page', message: error.message }));
  page.on('console', message => {
    if (message.type() === 'error') report.errors.push({ type: 'console', message: message.text(), url: message.location().url });
  });
  const files = ['render', 'presentation', 'streamed-assets', 'resource-index', 'stage-index'];
  if (!smoke) files.push('handpainted-samples-index');
  report.servedSourceDigests = Object.fromEntries(await Promise.all(files.map(async name => {
    const response = await fetch(base + '/games/wizard/' + name + '.js');
    assert.equal(response.status, 200);
    return [name, createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')];
  })));
  await page.goto(base + '/qa/wizard-samples?scene=reflectleft');
  const stage = page.frameLocator('#game');
  await stage.locator('#wztab-wzreplay.active canvas').waitFor();
  check('用户预览链接进入真实回放并选中手绘', await stage.locator('#wzRpArtStyle').inputValue() === 'handpainted');
  for (const scene of makeScenes()) {
    console.log('回放', scene.name);
    await replay(page, scene);
  }
  console.log('试玩三咒');
  await live(page);
  if (!smoke) await verifyImageDigests();
  check('页面、控制台无错误', report.errors.length === 0);
}

async function verifyImageDigests() {
  const root = path.join(__dirname, '../../games/wizard/public/resources', sampleVersion);
  const whitelist = JSON.parse(fs.readFileSync(path.join(root, 'http-whitelist.json'), 'utf8'));
  const captured = [...report.replays.flatMap(row => row.points.flatMap(point => point.drawn)),
    ...report.live.checkpoints.flatMap(point => point.drawn)];
  const rendered = unique(captured.map(effect => effect.motion.url));
  report.frameDigests = {};
  for (const location of rendered) {
    const response = await fetch(base + location);
    assert.equal(response.status, 200);
    const key = location.split(sampleVersion + '/')[1];
    report.frameDigests[key] = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
    check(key + ' 实际绘制资源与构建白名单摘要一致', report.frameDigests[key] === whitelist.files[key]?.sha256);
  }
}

run().catch(error => {
  report.errors.push({ type: 'script', message: error.message, stack: error.stack });
  console.error(error);
}).finally(async () => {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  const failed = report.tests.filter(row => !row.passed).map(row => row.label);
  fs.writeFileSync(path.join(output, 'browser.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, passed: report.tests.length - failed.length, failed,
    errors: report.errors.length, screenshots: report.screenshots.length }));
  if (report.errors.length || failed.length) process.exitCode = 1;
});
