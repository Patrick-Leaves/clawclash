'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { makeScenes } = require('./scenes.cjs');

const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) || 'http://127.0.0.1:3004';
assert.match(base, /^http:\/\/127\.0\.0\.1:\d{4,5}$/);
const smoke = process.argv.includes('--smoke');
const sampleVersion = smoke ? null : require('../../games/wizard/public/handpainted-expansion-index').resources.version;
const reportDir = smoke ? os.tmpdir() : path.join(__dirname, 'raw');
fs.mkdirSync(reportDir, { recursive: true });
const output = fs.mkdtempSync(path.join(reportDir, 'chrome-'));
const report = { startedAt: new Date().toISOString(), base, smoke, tests: [], replays: [], live: null,
  errors: [], screenshots: [], sampleVersion, noTimingBenchmark: true };
const check = (label, ok, details) => {
  report.tests.push({ label, passed: !!ok, ...(details === undefined ? {} : { details }) });
};
const unique = values => [...new Set(values)];
let browser;

// 此探针只记录已提交帧和主画布 drawImage。资源、布局、规则、时间由普通页面自己处理。
async function monitor(page) {
  await page.evaluate(expectedVersion => {
    const q = window.__expansionQa = { sequence: 0, playersCreated: 0, drawQueue: [], errors: [], events: {},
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
        from: fx.from, to: fx.to, targetSeat: fx.targetSeat, actorSeat: fx.actorSeat, contactKind: fx.contactKind,
        polygon: fx.polygon, originScreen: fx.originScreen, stateKey: fx.stateKey, eventId: fx.eventId };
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
      const matched = capture.checkEventsOnly ? q.frame.fx.filter(fx => fx.spell === capture.spell) :
        window.__expansionDrawn(q.frame, capture.spell);
      if (matched.some(row => capture.stages.includes(row.stage))) {
        capture.frame = q.frame;
        capture.release = release;
        q.player.pause();
      }
    }
    window.__expansionDrawn = (frame, spell) => {
      const candidates = [
        ...frame.fx,
        ...frame.projectiles.map(p => ({ ...p, stage: 'flight', type: 'projectile' })),
        ...frame.zones.map(z => ({ ...z, stage: 'zone', type: 'zone' })),
      ];
      return candidates.filter(row => row.spell === spell && row.motion &&
        row.motion.artStyle === 'handpainted' && Math.min(...row.motion.sourceSize) >= 192 &&
        row.motion.url.startsWith('/games/wizard/resources/' + expectedVersion + '/') &&
        frame.draws.some(draw => draw.url === row.motion.url && (draw.args.length !== 8 ||
          draw.args.slice(0, 4).every((value, index) => value === row.motion.rect[index]))));
    };
    const render = window.WizardRender;
    function wrap(method, live, canvas, input, hooks) {
      q.playersCreated++;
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
    const q = window.__expansionQa;
    return q.frame?.sequence > seq && !q.pending;
  }, after);
}

async function move(page, method, value) {
  const before = await page.evaluate(({ method, value }) => {
    const q = window.__expansionQa;
    const sequence = q.sequence;
    q.player[method](value);
    return sequence;
  }, { method, value });
  await committed(page, before);
  return page.evaluate(() => window.__expansionQa.frame);
}

async function still(page, selector, file) {
  await page.locator(selector).screenshot({ path: path.join(output, file) });
  report.screenshots.push(file);
}

async function checkControls(page, id) {
  const playback = async speed => {
    await move(page, 'seekTime', 1000);
    await page.locator('[data-wz-speed="' + speed + '"]').click();
    const before = await page.evaluate(() => window.__expansionQa.frame.position.mediaMs);
    await page.locator('#wzRpPlay').click();
    await page.waitForFunction(ms => window.__expansionQa.frame.position.mediaMs > ms + 35, before);
    await page.locator('#wzRpPlay').click();
    await page.waitForFunction(() => window.__expansionQa.player.playing() === false);
    return page.evaluate(() => ({ frame: window.__expansionQa.frame.position,
      speed: window.__expansionQa.player.speed(), playing: window.__expansionQa.player.playing() }));
  };
  const normal = await playback(1);
  const slow = await playback(0.25);
  const paused = await page.evaluate(() => window.__expansionQa.player.mediaTime());
  await page.waitForTimeout(125);
  const stable = await page.evaluate(() => window.__expansionQa.player.mediaTime());
  await page.locator('#wzRpStep').click();
  await page.waitForFunction(previous => window.__expansionQa.player.mediaTime() > previous, stable);
  const step = await page.evaluate(() => ({ mediaMs: window.__expansionQa.player.mediaTime(),
    playing: window.__expansionQa.player.playing() }));
  check(id + ' 常速、四分之一慢放、暂停、逐帧', normal.speed === 1 && slow.speed === 0.25 &&
    !normal.playing && !slow.playing && paused === stable && step.mediaMs > stable && step.mediaMs - stable <= 100.001 && !step.playing);
  return { normal, slow, paused, stable, step };
}

function replayPoints(scene, marks) {
  if (scene.spell === 'cleave') return [
    ['charge', marks.chant + 105, 'cast'],
    ['fan', marks.release + 75, 'flight'],
    ['widen', marks.release + 215, 'flight'],
    ...(scene.kind === 'hit' ? [['contact', marks.hit + 105, 'impact']] : []),
  ];
  if (scene.kind === 'stone') return [
    ['charge', marks.chant + 145, 'cast'],
    ['ray', marks.release + 40, 'flight'],
    ['contact', marks.hit + 85, 'impact'],
    ['hold', marks.hit + 675, 'status'],
    ['crumble', marks.end + 68, 'expire'],
    ['released', marks.end + 440],
  ];
  return [
    ['before', marks.release - 140, 'cast'],
    ['curtain', marks.release + 95, 'impact'],
    ['fade', marks.release + 250, 'impact'],
    ['released', marks.release + 510],
  ];
}

async function diagnostics(page) {
  return page.evaluate(() => {
    const q = window.__expansionQa;
    return { faults: q.selection?.faults, resources: q.resources, errors: q.errors };
  });
}

function verifyEffects(scene, record) {
  const points = Object.fromEntries(record.points.map(point => [point.name, point]));
  check(scene.id + ' 该咒没有生成飞弹或区域',
    record.points.every(({ frame }) => ![...frame.projectiles, ...frame.zones].some(row => row.spell === scene.spell)));
  if (scene.spell === 'cleave') {
    const fan = points.fan.frame.fx.find(row => row.spell === 'cleave' && row.type === 'cone');
    const expectedSign = scene.id === 'cleaveright' ? 1 : -1;
    check(scene.id + ' 扇面从施法侧指向真实瞄准方向', fan?.polygon?.length >= 10 &&
      Math.sign(fan.toScreen[0] - fan.fromScreen[0]) === expectedSign, fan);
    const target = points.fan.frame.actors.b;
    const impact = points.fan.frame.fx.filter(row => row.spell === 'cleave' && row.stage === 'impact');
    check(scene.id + ' 只有真实命中才减血并显示接触',
      scene.kind === 'hit' ? target.visualHp < 100 && impact.some(row => row.targetSeat === 'b') :
        target.visualHp === 100 && impact.length === 0, { hp: target.visualHp, impacts: impact.length });
    if (!smoke) {
      const pose = point => point.drawn.find(row => row.stage === 'flight')?.motion.url;
      check(scene.id + ' 两次展开使用独立图片', !!pose(points.fan) && !!pose(points.widen) && pose(points.fan) !== pose(points.widen));
    }
  } else if (scene.kind === 'stone') {
    const petrified = point => point.frame.actors.b.visualStatus.petrify;
    check('石缚命中使对手真实石化，归零开始碎落并终止', petrified(points.charge) === 0 &&
      petrified(points.contact) > 0 && petrified(points.hold) > 0 &&
      petrified(points.crumble) === 0 && petrified(points.released) === 0 &&
      points.hold.frame.fx.some(row => row.spell === 'petrify' && row.stage === 'status' && row.targetSeat === 'b') &&
      !points.released.frame.fx.some(row => row.spell === 'petrify' && ['status', 'expire'].includes(row.stage)));
    check('石缚本身没有扣血',
      record.points.every(({ frame }) => frame.actors.b.visualHp === 100));
  } else {
    check(scene.id + ' 止咒令的表现没有自己的阻挡或飞行效果', record.points.every(({ frame }) =>
      !frame.fx.some(row => row.spell === 'dispel' && ['blocked', 'flight'].includes(row.stage))));
    check(scene.id + ' 光幕在释放前不出现，随后完整消退', [points.before, points.released].every(({ frame }) =>
      !frame.fx.some(row => row.spell === 'dispel' && row.stage === 'impact')));
    if (!smoke) {
      const curtain = points.curtain.drawn.filter(row => row.stage === 'impact');
      check(scene.id + ' 只有一道释咒光幕，中心是施法者',
        curtain.length === 1 && curtain[0].actorSeat === 'a' && curtain[0].targetSeat === 'a', curtain);
    }
    if (scene.kind === 'cleanse') {
      check('止咒令释放前仍处于噤声，释放后真实解除',
        points.before.frame.actors.a.visualStatus.silence > 0 && points.curtain.frame.actors.a.visualStatus.silence === 0);
    } else {
      const missile = point => point.frame.projectiles.some(row => row.id === scene.anchors.clear.entityId && row.spell === 'fireball');
      check('止咒令在真实清除点终止同一枚炎弹', missile(points.before) && !missile(points.curtain) &&
        points.curtain.frame.actors.a.visualHp === 100);
      if (!smoke) {
        const prior = points.before.frame;
        const fire = prior.projectiles.find(row => row.spell === 'fireball' && row.motion?.artStyle === 'handpainted');
        check('清除前真实绘制原炎弹手绘，清除时展示新止咒动作', !!fire &&
          prior.draws.some(draw => draw.url === fire.motion.url) && points.curtain.drawn.some(row => row.stage === 'impact'));
      }
    }
  }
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
  const record = { id: scene.id, endHash: scene.replay.endHash, leftSeat: scene.replay.leftSeat, ruleEvents: scene.events,
    firstPaintMs: await page.evaluate(() => window.__expansionQa.firstPaint), timeline: {}, points: [] };
  report.replays.push(record);
  const observed = await page.evaluate(() => ({
    path: location.pathname,
    endHash: window.__expansionQa.input.endHash,
    engine: new URL(document.querySelector('script[src*="wizard-engine.js"]').src).pathname,
    style: document.querySelector('#wzRpArtStyle').value,
  }));
  check(scene.id + ' 普通游戏读取真实公开回放', observed.path === '/g/wizard' && observed.endHash === scene.replay.endHash &&
    observed.engine === '/wizard-engine.js' && observed.style === 'handpainted', observed);
  check(scene.id + ' 首幅提交不超过三秒', record.firstPaintMs <= 3000, record.firstPaintMs);
  for (const [name, event] of Object.entries(scene.anchors)) {
    record.timeline[name] = (await move(page, 'seekEvent', event.eventId)).position.mediaMs;
  }
  for (const [name, time, stage] of replayPoints(scene, record.timeline)) {
    const frame = await move(page, 'seekMedia', time);
    const drawn = await page.evaluate(spell => window.__expansionDrawn(window.__expansionQa.frame, spell), scene.spell);
    record.points.push({ name, expectedStage: stage, time, frame, drawn });
    if (stage && !smoke) {
      check(scene.id + ' ' + name + ' 主画布绘制新手绘姿态', drawn.some(row => row.stage === stage),
        drawn.map(row => [row.stage, row.motion.id]));
      await still(page, '#wzReplayCanvas', scene.id + '-' + name + '.png');
    }
  }
  verifyEffects(scene, record);
  record.controls = await checkControls(page, scene.id);
  await move(page, 'seekTime', scene.replay.ticks * 100 - 50);
  await page.locator('[data-wz-speed="1"]').click();
  await page.locator('#wzRpPlay').click();
  await page.waitForFunction(() => document.querySelector('#wzRpResult').textContent.includes('回放校验'),
    undefined, { timeout: 7000 });
  record.final = await page.locator('#wzRpResult').textContent();
  check(scene.id + ' 浏览器播到结尾并通过终局校验', record.final.includes('与记录一致'), record.final);
  record.diagnostics = await diagnostics(page);
  check(scene.id + ' 播放器无资源错误', !record.diagnostics.errors.length && !record.diagnostics.faults?.length,
    record.diagnostics.faults);
}

async function live(page) {
  await page.goto('about:blank');
  await page.goto(base + '/g/wizard#play', { waitUntil: 'networkidle' });
  await monitor(page);
  const record = { checkpoints: [] };
  report.live = record;
  const keyPlan = [
    ['cleave', '1', ['flight'], 900],
    ['petrify', '3', ['flight'], 0], // 先手完成较长的吟唱，避免被莽撞对手先控制。
    ['dispel', '4', ['impact'], 0],
  ];
  for (const [spell, key, stages, approachMs] of keyPlan) {
    await page.locator('#wzOppSel').selectOption('reckless');
    await page.locator('#wzPlayArtStyle').selectOption('handpainted');
    const previousPlayer = await page.evaluate(() => window.__expansionQa.playersCreated);
    await page.locator('#wzStartBtn').click();
    // 牌组是异步读入的。先等新播放器实际建立，再等待它自己的首幅画面。
    await page.waitForFunction(previous => window.__expansionQa.playersCreated > previous, previousPlayer);
    await committed(page);
    assert.match(await page.locator('#wzSpellLegend').textContent(), /1 · 裂风咒.*3 · 石缚咒.*4 · 止咒令/);
    await page.evaluate(capture => {
      window.__expansionQa.liveCapture = capture;
      document.activeElement?.blur();
      document.querySelector('#wzPlayCanvas').focus();
    }, { spell, stages: smoke && spell === 'dispel' ? ['cast', 'impact'] : stages, checkEventsOnly: smoke });
    if (approachMs) {
      await page.keyboard.down('ArrowRight');
      await page.waitForTimeout(approachMs);
      await page.keyboard.up('ArrowRight');
    }
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press(key);
      await page.waitForTimeout(160);
      if (await page.evaluate(() => !!window.__expansionQa.liveCapture?.frame)) break;
    }
    const point = await page.evaluate(() => {
      const q = window.__expansionQa;
      return { ...q.liveCapture, events: Object.values(q.events) };
    });
    const drawn = point.frame ? await page.evaluate(capture =>
      window.__expansionDrawn(capture.frame, capture.spell), point) : [];
    record.checkpoints.push({ ...point, drawn, diagnostics: await diagnostics(page) });
    check('真实键盘试玩 ' + spell + (smoke ? ' 规则已释放并提交对应画面' : ' 规则已释放且主画布已绘制'),
      point.release?.actorSeat === 'a' && !!point.frame && (smoke || drawn.some(row => point.stages.includes(row.stage))),
      drawn.map(row => row.motion.id));
    if (point.frame && !smoke) await still(page, '#wzPlayCanvas', 'live-' + spell + '.png');
    await page.locator('[data-navkey="wzleaderboard"]').click();
    check(spell + ' 试玩离场回收画布', await page.locator('#wzPlayCanvas').evaluate(canvas => canvas.width === 0 && canvas.height === 0));
    await page.locator('[data-navkey="wzplay"]').click();
  }
  check('试玩播放器无资源错误', record.checkpoints.every(row => !row.diagnostics.errors.length && !row.diagnostics.faults?.length));
}

async function verifyImageDigests() {
  const root = path.join(__dirname, '../../games/wizard/public/resources', sampleVersion);
  const whitelist = JSON.parse(fs.readFileSync(path.join(root, 'http-whitelist.json'), 'utf8'));
  const captured = [...report.replays.flatMap(row => row.points.flatMap(point => point.drawn)),
    ...report.live.checkpoints.flatMap(point => point.drawn)];
  report.frameDigests = {};
  for (const location of unique(captured.map(effect => effect.motion.url))) {
    const response = await fetch(base + location);
    assert.equal(response.status, 200);
    const key = location.split(sampleVersion + '/')[1];
    report.frameDigests[key] = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
    check(key + ' 真实绘制图片与原图裁切索引一致', report.frameDigests[key] === whitelist.files[key]?.sha256);
  }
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
  if (!smoke) files.push('handpainted-expansion-index');
  report.servedSourceDigests = Object.fromEntries(await Promise.all(files.map(async name => {
    const response = await fetch(base + '/games/wizard/' + name + '.js');
    assert.equal(response.status, 200);
    return [name, createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')];
  })));
  await page.goto(base + '/qa/wizard-expansion?scene=cleaveright');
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
