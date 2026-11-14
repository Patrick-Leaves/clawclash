'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Engine = require('../games/wizard/engine/engine');
const Spellbook = require('../games/wizard/engine/spellbook');
const Presentation = require('../games/wizard/public/presentation');
const Visual = require('../games/wizard/public/visual');
const { parsePng } = require('../games/wizard/pixel_validate');
const { makeSpellScenario, makeInteractionScenarios, makeVisualReplay, captureReplay } = require('./helpers/wizard-full-scenarios');
const { playerHarness } = require('./helpers/wizard-animation-player');

function scenarioTrack(scenario, appearances) {
  const records = captureReplay(scenario.replay);
  const track = Presentation.createTrack(records.initial, { spellbook: Engine.publicBook(Spellbook.book(scenario.replay.version)), appearances });
  records.steps.forEach(record => track.append(record));
  return track;
}
const atEvent = event => ({ sceneMs: (event.stepTick + 1) * 100, mediaMs: (event.stepTick + 1) * 100 });

function loadout(id, version = 2) {
  const book = Spellbook.book(version);
  return [1, 2, 3].flatMap(level => {
    const ids = Object.keys(book).filter(key => book[key].level === level);
    return ids.includes(id) ? [id, ids.find(key => key !== id)] : ids.slice(0, 2);
  });
}

function battle(id, options = {}) {
  const version = options.version || 2;
  const st = Engine.initMatchState({ seed: 5, leftSeat: 'a', version, maxTicks: 100,
    spells: { a: loadout(id, version), b: loadout('shield', version) },
    pos: { a: [8000, 3000], b: [10500, 3000] }, capturePresentation: true, ...options });
  const track = Presentation.createTrack(Engine.takePresentationStep(st), { spellbook: Engine.publicBook(st.book),
    appearances: { a: { guardian: 'wolf' }, b: { guardian: 'owl' } } });
  const frames = [];
  while (!st.over && st.tick < 75) {
    Engine.step(st, (seat, view) => seat === 'a' && st.tick === 0
      ? { cast: { spell: id, aim: options.aim || view.opponent.pos } }
      : options.decide ? options.decide(seat, view, st.tick) : {});
    track.append(Engine.takePresentationStep(st));
    frames.push(track.sample({ sceneMs: st.tick * 100, mediaMs: st.tick * 100 }));
  }
  return { st, track, frames, events: track.events() };
}

test('十八咒实际释放与接触均采样独立技能阶段，状态和实体结束可定位', () => {
  for (const id of Object.keys(Spellbook.book(2))) {
    const { frames, events } = battle(id);
    const release = events.find(event => event.type === 'release' && event.spell === id);
    assert.ok(release, id + '实际释放');
    assert.ok(frames.some(frame => frame.fx.some(effect => effect.type === 'spell-phase' && effect.spell === id && effect.stage === 'cast')), id + '出手片段');
    const contacts = events.filter(event => ['hit', 'burn', 'bleed'].includes(event.type) && event.spell === id);
    for (const contact of contacts) {
      assert.ok(frames[contact.stepTick].fx.some(effect => effect.eventId === contact.eventId && effect.stage === 'impact'), id + '独立接触');
    }
    for (const end of events.filter(event => event.type === 'entityEnd' && event.endReason !== 'hit' && event.endReason !== 'blocked')) {
      assert.ok(frames[end.stepTick].fx.some(effect => effect.eventId === end.eventId && ['end', 'impact', 'expire'].includes(effect.stage)), id + '实体结束');
    }
  }
});

test('无影刃流血快照及每跳伤害完整，普通计时不重复触发状态生效', () => {
  const { frames, events } = battle('shadowblade');
  assert.ok(frames.some(frame => frame.actors.b.status.bleed > 0));
  const ticks = events.filter(event => event.type === 'bleed');
  assert.equal(ticks.length, 4);
  for (const event of ticks) assert.equal(frames[event.stepTick].fx.filter(effect => effect.stage === 'impact' && effect.eventId === event.eventId).length, 1);
  const starts = events.filter(event => event.type === 'statusChanged' && event.statusDelta?.bleed?.after && !event.statusDelta.bleed.before);
  assert.equal(starts.length, 1);
  assert.ok(frames.some(frame => frame.fx.some(effect => effect.spell === 'shadowblade' && effect.stage === 'expire')));
});

test('爆燃落空仍在真实落点爆炸，魔焰按真实半径和中心采样并熄灭', () => {
  const blast = battle('blast', { aim: [15, 1] });
  const end = blast.events.find(event => event.type === 'entityEnd' && event.spell === 'blast');
  const effect = blast.frames[end.stepTick].fx.find(item => item.eventId === end.eventId && item.stage === 'impact');
  assert.deepEqual(effect.at, [15, 1]);
  assert.equal(effect.radius, 1.5);
  const fire = battle('hellfire');
  assert.ok(fire.frames.some(frame => frame.view.game.zones.some(zone => zone.radius === 1.5 && zone.screen && zone.ageMs >= 0)));
  assert.ok(fire.frames.some(frame => frame.fx.some(effect => effect.spell === 'hellfire' && effect.stage === 'expire')));
});

test('飞弹清除消散、控制解除与守护兽五阶段来自实际事件', () => {
  const frost = battle('frost');
  assert.ok(frost.frames.some(frame => frame.fx.some(effect => effect.spell === 'frost' && effect.stage === 'expire')));
  const summon = battle('guardian');
  assert.ok(summon.frames.some(frame => frame.view.game.guardians.some(guardian => guardian.guardianId === 'wolf' && guardian.state === 'form')));
  assert.ok(summon.frames.some(frame => frame.view.game.guardians.some(guardian => guardian.state === 'guard')));
  assert.ok(summon.frames.some(frame => frame.view.game.guardians.some(guardian => guardian.state === 'charge')));
  assert.ok(summon.frames.some(frame => frame.view.game.guardians.some(guardian => guardian.state === 'end')));
});

test('真实止咒清除保留飞弹消散位置，解除状态取原技能且计时不重复播入场', () => {
  for (const version of [1, 2]) {
    const scenarios = makeInteractionScenarios({ version });
    const scenario = scenarios.dispelProjectile;
    const track = scenarioTrack(scenario);
    const end = scenario.events.find(event => event.type === 'entityEnd' && event.endReason === 'cleared');
    const frame = track.sample(atEvent(end));
    const effect = frame.fx.find(item => item.eventId === end.eventId && item.stage === 'end');
    assert.equal(effect.spell, 'fireball');
    assert.deepEqual(effect.at, end.contact.map(value => value / 1000));
    assert.ok(!frame.view.game.projectiles.some(item => item.id === end.entityId));
    assert.deepEqual(frame, track.sample(atEvent(end)), '暂停重建不改变清除画面');
    const statusTrack = scenarioTrack(scenarios.dispelStatus);
    const removed = scenarios.dispelStatus.events.find(event => event.type === 'statusChanged' && event.spell === 'dispel' && event.statusDelta.silence?.after === 0);
    const cleared = statusTrack.sample(atEvent(removed));
    assert.equal(cleared.actors.a.status.silence, 0);
    assert.ok(cleared.fx.some(item => item.stage === 'expire' && item.spell === 'silence'));
    assert.ok(!cleared.fx.some(item => item.stage === 'status' && item.spell === 'silence'));
  }
});

test('守护兽最后一次拦截仍播放拦截，然后耗尽消散，六兽双方身份保持', () => {
  const names = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
  for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) {
    const scenario = makeInteractionScenarios({ version, leftSeat }).guardianExhaustion;
    const blocks = scenario.events.filter(event => event.type === 'blocked' && event.reason === 'guardian');
    for (const guardianId of names) {
      const track = scenarioTrack(scenario, { a: { guardian: guardianId } });
      for (const block of blocks) {
        const guardians = track.sample(atEvent(block)).view.game.guardians;
        assert.ok(guardians.some(item => item.state === 'intercept' && item.guardianId === guardianId && item.ownerSeat === 'a'), guardianId + '每次挡下');
      }
      const position = atEvent(blocks.at(-1));
      position.sceneMs += 200; position.mediaMs += 200;
      const ended = track.sample(position).view.game.guardians;
      assert.ok(ended.some(item => item.state === 'end' && item.guardianId === guardianId));
      assert.equal(scenario.replay.stats.invalidCasts, 0);
    }
  }
});

test('实际扇区半径、爆燃离手抛物线和魔焰中心由真实几何产生', () => {
  const cone = battle('cleave');
  const release = cone.events.find(event => event.type === 'release');
  const effect = cone.track.sample(atEvent(release)).fx.find(item => item.type === 'cone');
  const start = Visual.projectWorld(release.from.map(value => value / 1000));
  const far = Visual.projectWorld([release.from[0] / 1000 + 5, release.from[1] / 1000]);
  assert.deepEqual(effect.rangeGroundPolygon[0], start);
  assert.ok(Math.abs(effect.rangeGroundPolygon[9][0] - far[0]) < .001);
  assert.ok(Math.abs(effect.rangeGroundPolygon[9][1] - far[1]) < .001);
  assert.deepEqual(effect.polygon[0], effect.originScreen);
  assert.deepEqual(effect.fromScreen, effect.originScreen);
  assert.ok(effect.originScreen[1] < start[1], '风刃从杖尖平面释放');
  for (let index = 0; index < effect.polygon.length; index++) {
    assert.ok(Math.abs(effect.polygon[index][0] - effect.originScreen[0] - effect.rangeGroundPolygon[index][0] + start[0]) < .001);
    assert.ok(Math.abs(effect.polygon[index][1] - effect.originScreen[1] - effect.rangeGroundPolygon[index][1] + start[1]) < .001);
  }
  const blast = battle('blast');
  const spawn = blast.events.find(event => event.type === 'entitySpawn' && event.entityKind === 'zone');
  const begin = blast.track.sample(atEvent(spawn)).view.game.zones[0];
  assert.deepEqual(begin.flightGroundScreen, Visual.projectWorld(spawn.from.map(value => value / 1000)));
  const middle = blast.track.sample({ sceneMs: (spawn.stepTick + 5) * 100, mediaMs: (spawn.stepTick + 5) * 100 }).view.game.zones[0];
  assert.ok(middle.flightScreen[1] < middle.flightGroundScreen[1] - 40);
  const fire = battle('hellfire');
  const move = fire.events.find(event => event.type === 'entityMove');
  const after = fire.track.sample(atEvent(move)).view.game.zones[0];
  assert.deepEqual(after.center, move.afterPos.map(value => value / 1000));
});

test('裂风斜向瞄准擦边命中保留释放方向，接触点单独跟随目标', () => {
  const result = battle('cleave', { aim: [10.5, 4.3] });
  const release = result.events.find(event => event.type === 'release');
  const hit = result.events.find(event => event.type === 'hit');
  assert.ok(hit);
  assert.deepEqual(release.aim, [10500, 4300]);
  const frame = result.track.sample(atEvent(release));
  const cone = frame.fx.find(item => item.type === 'cone');
  const direction = release.aim.map((value, i) => value - release.from[i]);
  const length = Math.hypot(...direction);
  const center = Visual.projectWorld(release.from.map((value, i) => value / 1000 + direction[i] / length * 5));
  assert.deepEqual(cone.to, [10.5, 4.3]);
  assert.ok(Math.hypot(cone.rangeGroundPolygon[9][0] - center[0], cone.rangeGroundPolygon[9][1] - center[1]) < .001);
  assert.deepEqual(cone.centerScreen, cone.polygon[9]);
  const ground = cone.rangeGroundPolygon[0];
  assert.ok(Math.abs(cone.centerScreen[0] - cone.originScreen[0] - center[0] + ground[0]) < .001);
  assert.ok(Math.abs(cone.centerScreen[1] - cone.originScreen[1] - center[1] + ground[1]) < .001);
  const impact = frame.fx.find(item => item.eventId === hit.eventId && item.stage === 'impact');
  assert.deepEqual(impact.at, [10.5, 3]);
});

test('角力交点及双方束体保留真实离轴几何并重建结束', () => {
  const result = battle('stun', { pos: { a: [7000, 1000], b: [11000, 5000] },
    decide: (seat, view, tick) => seat === 'b' && tick === 0 ? { cast: { spell: 'stun', aim: view.opponent.pos } } : { bid: seat === 'a' ? 1 : 0 } });
  const frame = result.frames.find(item => item.view.game.clash);
  assert.ok(frame?.view.game.clash.geometry?.meetingScreen);
  assert.ok(frame.view.game.clash.geometry.beams.a.fromScreen);
  assert.notDeepEqual(frame.view.game.clash.geometry.beams.a.fromScreen, frame.view.game.clash.geometry.beams.b.fromScreen);
  assert.ok(result.frames.some(item => item.fx.some(effect => effect.type === 'clash-end')));
});

test('角力核心按公开投入在双方共享束线内移动，结束与重复定位使用同一交汇点', () => {
  const scenario = makeInteractionScenarios().clashWin;
  const records = captureReplay(scenario.replay);
  const track = scenarioTrack(scenario);
  const begin = scenario.events.find(event => event.type === 'clash');
  const first = track.sample(atEvent(begin)).view.game.clash.geometry;
  const invested = records.steps.find(record => record.finalSnapshot.clash?.total.a > 0);
  const position = { sceneMs: invested.completedSteps * 100, mediaMs: invested.completedSteps * 100 };
  const moved = track.sample(position).view.game.clash.geometry;
  assert.ok(moved.meeting[0] > first.meeting[0], '甲投入更多时核心朝乙方向推进');
  for (const geometry of [first, moved]) for (const beam of Object.values(geometry.beams)) {
    const [start, end] = beam.segment;
    assert.ok(geometry.meeting[0] >= Math.min(start[0], end[0]) && geometry.meeting[0] <= Math.max(start[0], end[0]));
  }
  assert.deepEqual(track.sample(position).view.game.clash.geometry, moved);
  const end = scenario.events.find(event => event.type === 'clashEnd');
  const explosion = track.sample(atEvent(end)).fx.find(effect => effect.type === 'clash-end');
  assert.ok(explosion.geometry.meeting[0] > first.meeting[0]);
});

test('十八咒序列图集有逐咒像素、阶段变化与合法裁切，每局十二咒≤12MiB', () => {
  const effects = require('../games/wizard/public/effects');
  const hashes = new Set();
  for (const id of Object.keys(Spellbook.book(2))) {
    const manifest = effects.spells[id];
    Visual.validateMotionManifest(manifest);
    for (const name of ['cast', 'impact', 'blocked', 'end', 'status', 'expire']) assert.ok(manifest.clips[name], id + '/' + name);
    const page = manifest.pages[0];
    assert.ok(page.size[0] <= 512 && page.size[1] <= 512);
    const file = path.join(__dirname, '..', 'games/wizard/public', page.url.split('/games/wizard/')[1].split('?')[0]);
    const bytes = fs.readFileSync(file);
    const decoded = parsePng(bytes);
    hashes.add(crypto.createHash('sha256').update(bytes).digest('hex'));
    const cast = manifest.clips.cast.frames;
    assert.ok(cast.length >= 4 && new Set(cast.map(ref => ref.id)).size >= 4);
    for (const [stage, clip] of Object.entries(manifest.clips)) {
      const actualPixels = clip.frames.map(ref => {
        const frame = manifest.frames[ref.id], pixels = Buffer.alloc(64 * 64 * 4);
        const [left, top] = frame.rect;
        for (let row = 0; row < 64; row++) decoded.rgba.copy(pixels, row * 64 * 4, ((top + row) * decoded.width + left) * 4, ((top + row) * decoded.width + left + 64) * 4);
        for (let edge = 0; edge < 64; edge++) {
          for (const index of [edge, edge * 64, edge * 64 + 63, 63 * 64 + edge]) assert.equal(pixels[index * 4 + 3], 0, id + '/' + stage + '透明外缘');
        }
        return crypto.createHash('sha256').update(pixels).digest('hex');
      });
      assert.ok(new Set(actualPixels).size >= 4, id + '/' + stage + '至少四幅真实变化像素');
    }
  }
  assert.equal(hashes.size, 18);
  const sizes = Object.values(effects.spells).map(manifest => manifest.pages.reduce((sum, page) => sum + page.size[0] * page.size[1] * 4, 0)).sort((a, b) => b - a);
  assert.ok(sizes.slice(0, 12).reduce((a, b) => a + b, 0) <= 12 * 1024 * 1024);
});

test('真实公开播放器逐咒加载并实际绘制独立图集，暂停定位重建同一裁切帧', async () => {
  const h = playerHarness();
  for (const id of Object.keys(Spellbook.book(2))) {
    const scenario = makeSpellScenario(id);
    const replay = makeVisualReplay(scenario.replay);
    let latest;
    const player = h.sandbox.WizardRender.createReplay(h.canvas, replay, { onFrame: frame => { latest = frame; } });
    await player.ready;
    h.draws.length = 0;
    player.seek(scenario.releaseTick + 1);
    const url = `spell-${id}-lifecycle-v1.png`;
    const paints = h.draws.filter(draw => draw[0]?.url?.includes(url));
    assert.ok(paints.length > 0, id + '实际绘制图集');
    if (id === 'cleave') {
      assert.equal(latest.fx.filter(item => item.spell === id && item.type === 'cone' && item.motion).length, 1);
      assert.equal(latest.fx.filter(item => item.spell === id && item.stage === 'cast').length, 0);
    } else {
      assert.ok(latest.fx.some(item => item.spell === id && item.stage === 'cast' && item.motion));
    }
    const signature = paints.map(draw => [draw[0].url, ...draw.slice(1)]);
    h.draws.length = 0;
    player.seek(scenario.releaseTick + 1);
    assert.deepEqual(h.draws.filter(draw => draw[0]?.url?.includes(url)).map(draw => [draw[0].url, ...draw.slice(1)]), signature, id + '定位重复绘制');
    assert.equal(h.errors.length, 0);
    player.destroy();
  }
});

test('公开试玩先移动超过一步距再施法，准备释放收势仍从各自首帧开始', async () => {
  const h = playerHarness();
  const frames = [];
  const player = h.live({ onFrame: frame => frames.push(frame) });
  await player.ready;
  player.setDir([1, 0]); player.play();
  await h.run(600);
  player.cast('fireball');
  await h.run(1100);
  const manifest = h.selections[0].actors.a.manifest;
  for (const stage of ['prepare', 'release', 'recover']) {
    const first = frames.find(frame => frame.actors.a.action.clip.startsWith(`cast.move.${stage}.`) && frame.actors.a.action.ageMs < 50);
    assert.ok(first, stage + '有独立开始年龄');
    const actor = first.actors.a;
    assert.ok(actor.action.gaitPhase > 1, stage + '施法前已经走过一个步距');
    assert.equal(actor.motion.id, manifest.clips[actor.action.clip].frames[0].id, stage + '实际首帧');
  }
  player.destroy();
});

test('真实倒悬完整人物轮廓保持离地，受击挂点和像素使用相同变换', async () => {
  const h = playerHarness();
  const scenario = makeSpellScenario('hang');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  player.seek(scenario.contactTick + 4);
  const actor = latest.actors.b;
  assert.equal(actor.action.state, 'hang');
  const [x, y, width, height] = actor.motion.draw;
  const transform = actor.visualTransform;
  const bottom = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(point =>
    point[0] * transform.scale[0] * Math.sin(transform.rotation) + point[1] * transform.scale[1] * Math.cos(transform.rotation) + transform.offset[1]);
  assert.ok(Math.max(...bottom) <= -3, '倒悬的头和帽子均在地面阴影上方');
  player.destroy();
});

test('倒悬中真实击倒在终局尾段落回地面，公开回放跳转重建同一倒地姿态', async () => {
  const spells = ['cleave', 'fireball', 'shield', 'petrify', 'hang', 'shadowblade'];
  const replay = Engine.playMatch({ a: { onTurn(me, opponent) { return { cast: {
    spell: opponent.hp > 10 ? 'fireball' : opponent.status.hang > 0 ? 'fireball' : 'hang', aim: opponent.pos,
  } }; } }, b: { onTurn() { return {}; } } }, 5, { version: 2, leftSeat: 'a', spells: { a: spells, b: spells }, maxTicks: 400, timing: false, log: true });
  const captures = captureReplay(replay);
  const final = captures.steps.at(-1).finalSnapshot;
  assert.ok(final.actors.b.hp <= 0 && final.actors.b.status.hang > 0, '真实倒悬期间击倒');
  const h = playerHarness();
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  player.seek(replay.ticks);
  const start = latest.position.mediaMs;
  assert.equal(latest.actors.b.action.state, 'defeated');
  assert.ok(latest.actors.b.visualTransform.offset[1] < 0);
  player.seekMedia(start + 550);
  assert.ok(latest.position.tailMs >= 200, '已越过击倒顿帧进入落地尾段');
  const settled = structuredClone(latest.actors.b);
  assert.equal(settled.visualTransform.offset[1], 0);
  assert.equal(settled.visualTransform.scale[1], 1);
  player.seek(0); player.seekMedia(start + 550);
  assert.deepEqual(structuredClone(latest.actors.b), settled);
  player.destroy();
});

test('两版规则全部咒语和双方座位开启采集后逐步状态、决定日志与终局不变', () => {
  for (const version of [1, 2]) for (const leftSeat of ['a', 'b']) for (const id of Object.keys(Spellbook.book(version))) {
    const scenario = makeSpellScenario(id, { version, leftSeat });
    const record = scenario.replay;
    const decisions = new Map(record.decisionLog.map(([tick, seat, move, cast]) => [tick + ':' + seat, move === 'bid' ? { focus: cast } : { move, cast }]));
    const options = { version, seed: record.seed, spells: record.spells, leftSeat, maxTicks: record.maxTicks,
      rngLog: record.rngLog, replay: decisions, log: true };
    const plain = Engine.initMatchState(options);
    const captured = Engine.initMatchState({ ...options, capturePresentation: true });
    Engine.takePresentationStep(captured);
    while (!plain.over) {
      Engine.step(plain, null); Engine.step(captured, null);
      Engine.takePresentationStep(captured);
      assert.deepEqual(JSON.parse(JSON.stringify(captured)), JSON.parse(JSON.stringify(plain)), `${version}/${leftSeat}/${id}/${plain.tick}`);
    }
    assert.deepEqual(captured.log, plain.log);
    assert.deepEqual(captured.over, plain.over);
    assert.deepEqual(Engine.replayFrom(record).endHash, record.endHash);
  }
});
