'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { chromium } = require(process.env.WIZARD_PLAYWRIGHT ||
  'C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { makeScenes, liveProfiles, spells: completionSpells } = require('./scenes.cjs');

const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) || 'http://127.0.0.1:3005';
assert.match(base, /^http:\/\/127\.0\.0\.1:\d{4,5}$/);
const preview = base + '/qa/wizard-full';
const smoke = process.argv.includes('--smoke');
const liveOnly = process.argv.includes('--live-only');
const ids = process.argv.find(arg => arg.startsWith('--scenes='))?.slice(9).split(',');
const group = process.argv.find(arg => arg.startsWith('--group='))?.slice(8);
if (group) assert.ok(['spell', 'actor', 'guardian', 'accepted'].includes(group), '未知场景分类');
const all = makeScenes();
const scenes = ids ? all.filter(scene => ids.includes(scene.id))
  : all.filter(scene => group ? scene.group === group : scene.group !== 'accepted');
if (ids) assert.equal(scenes.length, ids.length, '场景筛选须匹配已登记名称');
const outputRoot = smoke ? os.tmpdir() : path.join(__dirname, 'raw');
fs.mkdirSync(outputRoot, { recursive: true });
const output = fs.mkdtempSync(path.join(outputRoot, 'chrome-'));
const report = { started: new Date().toISOString(), base, smoke, shortCasesOnly: true, checks: [], replays: [],
  live: [], errors: [], screenshots: [], images: {}, chrome: null, caseSelection: { group, ids, liveOnly } };
let browser;

function check(name, ok, details) {
  report.checks.push({ name, passed: Boolean(ok), ...(details === undefined ? {} : { details }) });
}

async function installMonitor(page) {
  // 只记录真实画布提交。灰化、受击闪白等临时画布保留原图来源。
  await page.evaluate(() => {
    const qa = window.__fullArtQA = { sequence: 0, players: 0, queue: [], pending: true, faults: [], events: {} };
    const sources = new WeakMap();
    const transport = window.WizardBoundedTransport;
    window.WizardBoundedTransport = { ...transport, createTransport(...args) {
      const actual = transport.createTransport(...args);
      return { ...actual, async loadImage(spec, options) {
        const image = await actual.loadImage(spec, options);
        sources.set(image, { url: spec.url, sha256: spec.sha256 });
        return image;
      } };
    } };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      const info = sources.get(image);
      if (info) {
        const sourceRect = info.sourceRect || (args.length === 8 ? args.slice(0, 4) : null);
        if (['wzReplayCanvas', 'wzPlayCanvas'].includes(this.canvas.id)) {
          const matrix = this.getTransform();
          qa.queue.push({ ...info, sourceRect, destRect: args.slice(-4), smoothing: this.imageSmoothingEnabled,
            opacity: this.globalAlpha,
            matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f] });
        } else {
          sources.set(this.canvas, { ...info, sourceRect, derived: true });
        }
      }
      return draw.call(this, image, ...args);
    };
    const motion = item => item ? { id: item.id, artStyle: item.artStyle, sourceSize: item.sourceSize,
      rect: item.rect, draw: item.draw, url: item.url, sockets: item.sockets, mirror: item.mirror } : null;
    const actors = (frame, selection) => Object.entries(frame.actors).map(([seat, row]) => ({
      type: 'actor', material: selection?.actors?.[seat]?.preset, stage: row.action.state, clip: row.action.clip,
      direction: row.action.clip.split('.')[1], aimBand: row.action.aimBand, facing: row.action.facing,
      castStage: row.action.castStage, seat, motion: motion(row.motion), screen: row.screen,
      status: row.visualStatus, hp: row.visualHp ?? row.hp, transform: row.visualTransform,
    }));
    const spells = frame => [
      ...frame.fx.filter(row => row.spell).map(row => ({ ...row, type: 'spell', paintType: row.type })),
      ...frame.view.game.projectiles.map(row => ({ ...row, type: 'spell', stage: 'flight', paintType: 'projectile',
        seat: row.ownerSeat, entityId: row.id })),
      ...frame.view.game.zones.map(row => ({ ...row, type: 'spell', stage: row.motion?.stage || 'status', paintType: 'zone' })),
    ].map(row => ({ type: 'spell', material: row.spell, stage: row.stage, paintType: row.paintType,
      seat: row.seat || row.actorSeat, targetSeat: row.targetSeat, stateKey: row.stateKey,
      eventId: row.eventId, castId: row.castId, entityId: row.entityId, motion: motion(row.motion),
      fromScreen: row.fromScreen, toScreen: row.toScreen, contactScreen: row.contactScreen }));
    const guardians = frame => frame.view.game.guardians.map(row => ({ type: 'guardian',
      material: row.guardianId, stage: row.state, seat: row.ownerSeat, castId: row.castId, entityId: row.entityId,
      eventId: row.eventId,
      charges: row.charges, motion: motion(row.motion), screen: row.screen, bounds: row.bodyBounds }));
    function atBody(draw, row, canvas) {
      if (row.type === 'spell') return true;
      const k = canvas.width / 640;
      const [x, y] = row.screen;
      const [dx, dy] = row.transform?.offset || [0, 0];
      return Math.hypot(draw.matrix[4] / k - x - dx, draw.matrix[5] / k - y - dy) < 1.5;
    }
    function wrap(method, canvas, input, hooks) {
      qa.players++;
      Object.assign(qa, { input, frame: null, queue: [], faults: [], events: {}, pending: true,
        selection: null, firstPaint: null, started: performance.now(), liveRequest: null });
      const instance = render[method](canvas, input, {
        ...hooks,
        onAssets(selection) {
          qa.selection = selection;
          hooks.onAssets?.(selection);
        },
        onResourceState(state) {
          qa.pending = state.pending;
          if (state.selection) qa.selection = state.selection;
          if (state.committed) qa.committed = state.committed;
          hooks.onResourceState?.(state);
        },
        onError(error) {
          qa.faults.push(error.message);
          hooks.onError?.(error);
        },
        onFrame(frame) {
          const draws = qa.queue.splice(0);
          const samples = [...actors(frame, qa.selection), ...spells(frame), ...guardians(frame)]
            .filter(row => row.motion || row.type === 'guardian' || row.paintType === 'projectile');
          for (const row of samples) {
            const source = row.motion;
            row.draw = source && draws.find(draw => draw.url === source.url && draw.sourceRect &&
              draw.sourceRect.every((value, i) => value === source.rect[i]) && atBody(draw, row, canvas));
          }
          qa.firstPaint ??= performance.now() - qa.started;
          qa.frame = { sequence: ++qa.sequence, position: frame.position, tick: frame.tick, playing: frame.playing,
            samples, drawCount: draws.length };
          for (const event of frame.view.game.events) qa.events[event.eventId] = event;
          hooks.onFrame?.(frame);
          if (method === 'createLive' && qa.liveRequest && !qa.liveRequest.frame) {
            const request = qa.liveRequest;
            const release = Object.values(qa.events).find(event =>
              event.spell === request.spell && event.type === 'release' && event.actorSeat === 'a');
            const castingActor = samples.find(row => row.type === 'actor' && row.seat === 'a' &&
              row.material === request.preset && row.stage === 'cast.release' &&
              row.motion?.id.startsWith('release.') && row.motion.artStyle === 'handpainted' && row.draw);
            if (release && castingActor) request.castingActor ??= castingActor;
            const effect = samples.find(row => row.seat === 'a' && (request.spell === 'guardian'
              ? row.type === 'guardian' && row.material === request.guardian && row.stage === 'form'
              : row.type === 'spell' && row.material === request.spell && row.stage === 'flight'));
            const reached = request.actorCastOnly ? castingActor
              : request.smoke || effect?.motion?.artStyle === 'handpainted' && effect.draw;
            if (release && reached) {
              Object.assign(request, { release, effect, frame: qa.frame });
              instance.pause();
            }
          }
        },
      });
      qa.player = instance;
      return instance;
    }
    const render = window.WizardRender;
    window.WizardRender = { ...render,
      createReplay: (canvas, input, hooks) => wrap('createReplay', canvas, input, hooks),
      createLive: (canvas, input, hooks) => wrap('createLive', canvas, input, hooks) };
  });
}

async function committed(page, after = -1) {
  await page.waitForFunction(sequence => {
    const qa = window.__fullArtQA;
    return qa.frame?.sequence > sequence && !qa.pending;
  }, after, { timeout: 10000 });
}

async function move(page, method, value) {
  const before = await page.evaluate(({ method, value }) => {
    const qa = window.__fullArtQA;
    const sequence = qa.sequence;
    qa.player[method](value);
    return sequence;
  }, { method, value });
  await committed(page, before);
  return page.evaluate(() => window.__fullArtQA.frame);
}

function matchPoint(row, point) {
  const expected = Array.isArray(point.stage) ? point.stage : [point.stage];
  const anchor = point.event;
  const unrelatedEvent = anchor && row.eventId != null && row.eventId !== anchor.eventId;
  const unrelatedSpellCast = anchor?.castId != null && row.type === 'spell' && row.castId != null && row.castId !== anchor.castId;
  const legMatches = !point.leg || row.motion?.id.split('/')[1] === point.leg &&
    ['footNear', 'footFar'].every(name => row.motion.sockets[name]?.every(Number.isFinite));
  return row.type === point.type && row.material === point.material && expected.includes(row.stage) &&
    !unrelatedEvent && !unrelatedSpellCast &&
    (!point.requiresEventId || row.eventId === anchor?.eventId) &&
    (!point.seat || point.seat === row.seat) && (!point.stateKey || point.stateKey === row.stateKey) &&
    (!point.aimBand || point.aimBand === row.aimBand) && (!point.facing || point.facing === row.facing) &&
    (!point.direction || point.direction === row.direction) &&
    (point.charges === undefined || row.charges === point.charges) &&
    (!point.pose || row.motion?.id.split('/')[0] === point.pose) && legMatches &&
    (row.type !== 'actor' || row.clip?.startsWith(row.stage + '.'));
}

function isPainted(row) {
  if (row.motion?.artStyle !== 'handpainted') return false;
  const [width, height] = row.motion.sourceSize;
  const approvedSource = row.type === 'guardian' && row.material === 'deer' ? width === 192 && height === 128
    : Math.min(width, height) >= 192;
  return approvedSource &&
    row.draw?.url?.startsWith('/games/wizard/resources/') && /^[0-9a-f]{64}$/.test(row.draw.sha256 || '') &&
    row.draw.smoothing && row.draw.opacity > 0 && (!row.draw.derived || row.type === 'actor');
}

async function screenshot(page, canvas, file) {
  await page.locator(canvas).screenshot({ path: path.join(output, file) });
  report.screenshots.push(file);
}

async function controls(page) {
  const on = page.locator('#wzRpPlay');
  for (const speed of [1, 0.25]) {
    await move(page, 'seekTime', 400);
    await page.locator('[data-wz-speed="' + speed + '"]').click();
    const position = await page.evaluate(() => window.__fullArtQA.frame.position.mediaMs);
    await on.click();
    await page.waitForFunction(at => window.__fullArtQA.frame.position.mediaMs > at + 35, position);
    check('播放倍速 ' + speed, await page.evaluate(() => window.__fullArtQA.player.speed()) === speed);
    await on.click();
    await page.waitForFunction(() => !window.__fullArtQA.player.playing());
  }
  const before = await page.evaluate(() => window.__fullArtQA.player.mediaTime());
  await page.waitForTimeout(150);
  const paused = await page.evaluate(() => window.__fullArtQA.player.mediaTime());
  check('暂停后媒体时间冻结', before === paused);
  await page.locator('#wzRpStep').click();
  await page.waitForFunction(at => window.__fullArtQA.player.mediaTime() > at, paused);
  const step = await page.evaluate(() => ({ at: window.__fullArtQA.player.mediaTime(),
    playing: window.__fullArtQA.player.playing() }));
  check('逐帧只向前一帧并保持暂停', !step.playing && step.at - paused <= 100.01, step);
}

async function verifyLanding(page) {
  await page.goto(preview);
  const sources = ['render', 'presentation', 'streamed-assets', 'handpainted-completion-spells-index',
    'handpainted-completion-guardians-index', 'handpainted-completion-presets-index'];
  report.servedSourceDigests = Object.fromEntries(await Promise.all(sources.map(async name => {
    const response = await fetch(base + '/games/wizard/' + name + '.js');
    if (!response.ok) return [name, null];
    return [name, createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')];
  })));
  check('入口列出 ' + all.length + ' 段真实回放和 ' + liveProfiles.length + ' 个试玩入口',
    await page.locator('option[value]:not([value=""])').count() === all.length + liveProfiles.length);
  for (const [group, id] of [['spell', 'disarm-cleanse'], ['actor', 'preset-12'], ['guardian', 'otter-exhausted'],
    ['accepted', 'accepted-preset-01']]) {
    const select = page.locator('#filter-' + group);
    await select.selectOption(id);
    await select.locator('..').getByRole('button', { name: '打开' }).click();
    const inGame = page.frameLocator('#game');
    await inGame.locator('#wztab-wzreplay.active #wzRpMarks [data-wz-event]').first().waitFor({ timeout: 12000 });
    check(group + ' 从导览打开普通公开回放', new URL(page.url()).searchParams.get('scene') === id &&
      await inGame.locator('#wzRpArtStyle').inputValue() === 'handpainted' && await page.locator('#load-note').isHidden());
  }
  for (const profile of liveProfiles.slice(0, 2)) {
    await page.goto(preview + '?scene=' + profile.id);
    const inGame = page.frameLocator('#game');
    await inGame.locator('#wztab-wzplay.active #wzStartBtn').waitFor({ timeout: 10000 });
    const gameFrame = page.frames().find(frame => frame.url().includes('qaLive=' + profile.id));
    const identity = await gameFrame.evaluate(async () => {
      const response = await fetch('/api/me');
      const info = await response.json();
      const player = info.players?.wizard;
      if (!player) return null;
      const appearance = await fetch('/api/games/wizard/players/' + player.id + '/appearance');
      return { name: player.name, preset: (await appearance.json()).preset };
    });
    check(profile.id + ' 从导览进入手绘键盘试玩', await inGame.locator('#wzPlayArtStyle').inputValue() === 'handpainted' &&
      identity?.name === profile.wizard && identity?.preset === profile.preset,
    { identity, expected: { name: profile.wizard, preset: profile.preset } });
  }
}

async function verifyCompleteMount(page) {
  const found = await page.evaluate(() => {
    const frame = document.querySelector('#game');
    const game = frame?.contentWindow;
    return { groups: Object.keys(game?.WizardResourceIndex?.groups || {}),
      stageGroups: Object.keys(game?.WizardStageIndex?.groups || {}) };
  });
  const ids = Array.from({ length: 11 }, (_, index) => 'handpainted-wizard-' + (index + 2));
  for (const id of ids) check(id + ' 已在普通页面挂载手绘资源组',
    found.groups.includes(id), { id, stageIndex: found.stageGroups.includes(id) });
}

async function openReplay(page, scene) {
  // Re-enter through a fresh document. A hash-only hop leaves the old
  // replay, resource controller and observation wrapper attached.
  await page.goto('about:blank');
  await page.goto(base + '/g/wizard#leaderboard', { waitUntil: 'domcontentloaded' });
  await installMonitor(page);
  await page.locator('#wzLeaderboardBody tr').filter({ has: page.getByText(scene.qaPlayerName, { exact: true }) })
    .locator('[data-lb-detail]').click({ timeout: 10000 });
  await page.locator('#wzRpArtStyle').evaluate(select => { select.value = 'handpainted'; });
  await page.locator('[data-wz-public-replay="' + scene.matchId + '"]').click();
  await committed(page);
  await page.locator('[data-wz-speed="1"]').click();
  const header = await page.evaluate(() => ({ path: location.pathname, endHash: window.__fullArtQA.input.endHash,
    art: document.querySelector('#wzRpArtStyle').value, firstPaint: window.__fullArtQA.firstPaint,
    appearances: window.__fullArtQA.input.appearances }));
  const appearancesMatch = ['a', 'b'].every(seat => ['kind', 'preset', 'guardian'].every(key =>
    header.appearances?.[seat]?.[key] === scene.replay.appearances[seat][key]));
  check(scene.id + ' 普通页面的真实公开记录与首幅', header.path === '/g/wizard' &&
    header.endHash === scene.replay.endHash && header.art === 'handpainted' && header.firstPaint <= 3000 &&
    appearancesMatch, header);
  return header.appearances;
}

function offsets(point) {
  if (!point.event) return [point.at];
  return [...new Set([point.at, point.at + 25, point.at - 25, point.at + 65, point.at - 65, point.at + 110])]
    .filter(time => time >= 0);
}

async function replayCase(page, scene) {
  const record = { id: scene.id, material: scene.material, group: scene.group, endHash: scene.replay.endHash,
    ticks: scene.replay.ticks, ruleEvents: scene.events, points: [] };
  report.replays.push(record);
  record.appearances = await openReplay(page, scene);
  const times = new Map();
  for (const point of smoke ? [] : scene.points) {
    const raw = point.event;
    if (raw && !times.has(raw.eventId)) {
      times.set(raw.eventId, (await move(page, 'seekEvent', raw.eventId)).position.mediaMs);
    }
    const anchor = raw ? times.get(raw.eventId) : 0;
    const snapshots = [];
    let passed = false;
    for (const offset of offsets(point)) {
      const frame = await move(page, raw ? 'seekMedia' : 'seekTime', anchor + offset);
      const candidates = frame.samples.filter(row => row.type === point.type && row.material === point.material &&
        (!point.seat || row.seat === point.seat));
      const projectileRemains = point.absentProjectile !== undefined && frame.samples.some(row =>
        row.type === 'spell' && row.paintType === 'projectile' && row.entityId === point.absentProjectile);
      const exact = projectileRemains ? null : candidates.find(row => matchPoint(row, point) && isPainted(row));
      snapshots.push({ position: frame.position, candidates, projectileRemains, ...(exact ? { exact } : {}) });
      if (!exact) continue;
      passed = true;
      report.images[exact.draw.url] = exact.draw.sha256;
      break;
    }
    record.points.push({ expected: point, passed, snapshots });
    check(scene.id + '/' + point.name + ' 实际画布绘制高质量手绘姿态', passed);
    if (passed && (record.points.filter(row => row.passed).length === 1 ||
      point.name.startsWith('release-') ||
      ['release', 'hit', 'bleed', 'natural-end', 'dispel', 'cleanse', 'clear-end', 'blocked', 'reflection', 'reflected-hit',
        'wolf-intercept', 'wolf-hit', 'clash-win', 'fall',
        'down', 'charge', 'exhaust'].includes(point.name))) {
      await screenshot(page, '#wzReplayCanvas', scene.id + '-' + point.name + '.png');
    }
  }
  if (scene === scenes[0]) await controls(page);
  await move(page, 'seekTime', scene.replay.ticks * 100 - 50);
  await page.locator('[data-wz-speed="1"]').click();
  await page.locator('#wzRpPlay').click();
  await page.waitForFunction(() => document.querySelector('#wzRpResult').textContent.includes('回放校验'),
    undefined, { timeout: 7000 });
  record.final = await page.locator('#wzRpResult').textContent();
  record.resources = await page.evaluate(() => ({ faults: window.__fullArtQA.faults,
    selectionFaults: window.__fullArtQA.selection?.faults || [] }));
  check(scene.id + ' 浏览器终局重算一致', record.final.includes('与记录一致'), record.final);
  check(scene.id + ' 未出现资源失败', !record.resources.faults.length && !record.resources.selectionFaults.length, record.resources);
}

async function verifyImageDigests() {
  for (const [url, expected] of Object.entries(report.images)) {
    const response = await fetch(base + url);
    const actual = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
    check('实际绘制图片字节校验', response.ok && actual === expected, { url, actual, expected });
  }
}

async function liveCase(page, profile, spell, actorCastOnly = false) {
  await page.goto('about:blank');
  await page.goto(base + '/g/wizard?qaLive=' + profile.id + '#play', { waitUntil: 'domcontentloaded' });
  await installMonitor(page);
  // Use the regular training slot with a quiet legal opponent during coverage.
  // This isolates keyboard actions from an incidental interrupt or beam clash.
  const opponent = smoke ? 'reckless' : 'apprentice';
  if (!smoke) {
    await page.evaluate(profileId => {
      const training = window.WizardTrainingBots;
      window.WizardTrainingBots = { ...training,
        TRAINING: training.TRAINING.map(bot => bot.id === profileId ? {
          ...bot, make: () => ({ onTurn: () => ({}) }),
        } : bot) };
    }, opponent);
  }
  await page.locator('#wzOppSel').selectOption(opponent);
  await page.waitForFunction(name => document.querySelector('#authState')?.textContent.includes(name) ||
    globalThis.myPlayer?.('wizard')?.name === name, profile.wizard);
  await page.locator('#wzPlayArtStyle').selectOption('handpainted');
  await page.locator('#wzStartBtn').click();
  await committed(page);
  const actor = await page.evaluate(preset => window.__fullArtQA.frame.samples.find(row =>
    row.type === 'actor' && row.seat === 'a' && row.material === preset), profile.preset);
  if (!smoke && (!group || group === 'actor') && !report.live.some(row => row.profile === profile.id)) {
    const painted = actor && isPainted(actor);
    const appearance = await page.evaluate(() => window.__fullArtQA.input?.appearances?.a);
    check(profile.id + ' 试玩画布绘制所选手绘外观 ' + profile.preset, painted && appearance?.preset === profile.preset,
      { appearance, drawn: actor?.motion?.id, asset: actor?.draw?.url });
    if (painted) {
      report.images[actor.draw.url] = actor.draw.sha256;
      await screenshot(page, '#wzPlayCanvas', profile.id + '-appearance.png');
    }
  }
  let point = null;
  if (spell) {
    const key = String(profile.spells.indexOf(spell) + 1);
    assert.notEqual(key, '0', profile.id + '/' + spell);
    await page.evaluate(request => {
      window.__fullArtQA.liveRequest = request;
      document.querySelector('#wzPlayCanvas').focus();
    }, { spell, guardian: profile.guardian, preset: profile.preset, smoke, actorCastOnly });
    for (let tries = 0; tries < 24; tries++) {
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      if (await page.evaluate(() => Boolean(window.__fullArtQA.liveRequest.frame))) break;
    }
    point = await page.evaluate(() => {
      const qa = window.__fullArtQA;
      const request = qa.liveRequest;
      return { ...request, observedEvents: Object.values(qa.events).filter(event =>
        event.actorSeat === 'a' && event.spell === request.spell),
      observedTick: qa.frame?.tick, resourceFaults: qa.faults, fallback: qa.selection?.handpainted?.fallback };
    });
    const artwork = actorCastOnly ? point.castingActor : point.effect;
    const painted = artwork && isPainted(artwork);
    const label = spell === 'guardian' ? spell + '/' + profile.guardian : spell;
    check(profile.id + ' 真实键盘输入释放 ' + label + (actorCastOnly ? ' 并绘制所选人物施法原画'
      : smoke ? '' : ' 并绘制手绘'), point.release && (smoke || painted));
    if (painted && !smoke) {
      report.images[artwork.draw.url] = artwork.draw.sha256;
      await screenshot(page, '#wzPlayCanvas', actorCastOnly ? profile.id + '-casting.png' : profile.id + '-' + spell + '.png');
    }
  }
  await page.locator('[data-navkey="wzleaderboard"]').click();
  const cleared = await page.locator('#wzPlayCanvas').evaluate(canvas => canvas.width === 0 && canvas.height === 0);
  check(profile.id + ' 离开试玩释放画布', cleared);
  report.live.push({ profile: profile.id, spell, point, actor, cleared,
    opponent: smoke ? opponent : 'legal-quiet-training' });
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
  await verifyLanding(page);
  if (!smoke && !ids && (!group || group === 'actor')) {
    await verifyCompleteMount(page);
    if (report.checks.some(row => row.name.endsWith('已在普通页面挂载手绘资源组') && !row.passed)) {
      throw Error('本轮 11 套人物手绘尚未完整挂载，停止外观验收');
    }
  }
  for (const scene of liveOnly ? [] : smoke && !ids ? scenes.slice(0, 1) : scenes) {
    console.log('回放', scene.id);
    try { await replayCase(page, scene); } catch (error) {
      report.errors.push({ type: 'case', scene: scene.id, message: error.message });
      console.error(scene.id, error.message);
    }
  }
  if (smoke) {
    await liveCase(page, liveProfiles[0], 'disarm');
    await liveCase(page, liveProfiles[1], 'dance');
  } else if (!ids && (!group || group === 'spell')) {
    for (const spell of completionSpells) {
      const profile = liveProfiles.find(row => row.spells.includes(spell));
      await liveCase(page, profile, spell);
    }
  }
  if (!smoke && !ids && (!group || group === 'guardian')) {
    const seen = new Set();
    for (const profile of liveProfiles.filter(profile => profile.spells.includes('guardian'))) {
      const spell = seen.has(profile.guardian) ? null : 'guardian';
      if (spell || group !== 'guardian' && !report.live.some(row => row.profile === profile.id)) {
        await liveCase(page, profile, spell);
      }
      seen.add(profile.guardian);
    }
  }
  if (!smoke && !ids && (!group || group === 'actor')) {
    for (const profile of liveProfiles) {
      const spell = profile.spells.includes('fireball') ? 'fireball' : 'disarm';
      await liveCase(page, profile, spell, true);
    }
  }
  if (!smoke) await verifyImageDigests();
  check('页面与控制台无错误', report.errors.length === 0);
}

run().catch(error => {
  report.errors.push({ type: 'script', message: error.message, stack: error.stack });
  console.error(error.message);
}).finally(async () => {
  await browser?.close();
  report.finished = new Date().toISOString();
  const passed = report.checks.filter(row => row.passed).length;
  report.summary = { passed, failed: report.checks.length - passed, errors: report.errors.length };
  fs.writeFileSync(path.join(output, 'browser.json.gz'), gzipSync(JSON.stringify(report)));
  fs.writeFileSync(path.join(output, 'checks.json'), JSON.stringify({ ...report.summary, smoke, chrome: report.chrome,
    failures: report.checks.filter(row => !row.passed), errors: report.errors,
    replays: report.replays.length, screenshots: report.screenshots.length }, null, 2) + '\n');
  console.log(JSON.stringify({ ...report.summary, output }));
  if (report.summary.failed || report.errors.length) process.exitCode = 1;
});
