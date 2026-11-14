'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { paint } = require('../tools/wizard-art/build-spell-effects');
const { parsePng } = require('../games/wizard/pixel_validate');
const Visual = require('../games/wizard/public/visual');
const Effects = require('../games/wizard/public/effects');
const { playerHarness } = require('./helpers/wizard-animation-player');
const { makeSpellScenario, makeVisualReplay } = require('./helpers/wizard-full-scenarios');
const Spellbook = require('../games/wizard/engine/spellbook');

function pixelsMatching(rgba, predicate) {
  let count = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const offset = (y * 64 + x) * 4;
    if (predicate(...rgba.subarray(offset, offset + 4), x, y)) count++;
  }
  return count;
}

test('痒笑羽丝具有连续粉色羽轴和成对羽枝，裂风飞行只有一条薄刃', () => {
  const feather = paint('tickle', 'impact', 1);
  assert.ok(pixelsMatching(feather, (r, g, b, a, x, y) => a > 0 && r > b && b > g && x >= 20 && x <= 43 && y >= 18 && y <= 47) > 100,
    '粉色羽轴与羽枝形成可见实体轮廓');
  const blade = paint('cleave', 'flight', 0);
  let runs = 0, previous = false;
  for (let x = 27; x < 59; x++) {
    const active = blade[(32 * 64 + x) * 4 + 3] > 0;
    if (active && !previous) runs++;
    previous = active;
  }
  assert.equal(runs, 1, '刃中央只有一个连续薄截面');
});

test('蓝晶护壁覆盖上下完整壳体，金色止咒为纵向全身光幕', () => {
  const shield = paint('shield', 'status', 2);
  assert.ok(pixelsMatching(shield, (r, g, b, a) => a > 0 && a < 115 && b > r) > 650, '身体内侧透明晶壳有足够覆盖');
  assert.ok(pixelsMatching(shield, (r, g, b, a, x, y) => a > 0 && (y < 10 || y > 54)) > 20, '晶壳顶部和底部同时可见');
  const dispel = paint('dispel', 'status', 2);
  assert.ok(pixelsMatching(dispel, (r, g, b, a, x, y) => a > 0 && r > b && y < 15) > 100, '金色光幕延伸至头顶');
  assert.ok(pixelsMatching(dispel, (r, g, b, a, x, y) => a > 0 && r > b && y > 49) > 100, '金色光幕延伸至脚底');
});

test('爆燃命中有白黄爆心和放射火浪，收尾可见灰烟，无影刃具有刀柄护手', () => {
  const blast = paint('blast', 'impact', 1);
  assert.ok(pixelsMatching(blast, (r, g, b, a, x, y) => a > 0 && r > 240 && g > 220 && x > 20 && x < 44 && y > 20 && y < 44) > 130,
    '爆心在命中初期形成明亮面积');
  assert.ok(pixelsMatching(blast, (r, g, b, a) => a > 0 && r > 210 && g > 65 && g < 220 && b < 100) > 500, '放射火浪具有明显面积');
  assert.ok(pixelsMatching(paint('blast', 'impact', 5), (r, g, b, a) => a > 0 && Math.abs(r - g) < 24 && Math.abs(g - b) < 24) > 90,
    '爆心散去后留下烟团');
  const knives = paint('shadowblade', 'flight', 1);
  assert.ok(pixelsMatching(knives, (r, g, b, a) => a > 0 && r === 156 && g === 107 && b === 72) >= 24, '三把飞刀均有棕色实体刀柄');
  assert.ok(pixelsMatching(knives, (r, g, b, a) => a > 0 && r > 200 && g > 210 && b > 220) > 120, '刀身宽度能够辨认');
});

test('生成PNG逐帧等于可编辑源，缓存版本随像素更新', () => {
  for (const id of ['tickle', 'cleave', 'shield', 'dispel', 'blast', 'shadowblade', 'hellfire']) {
    const manifest = Effects.spells[id];
    assert.match(manifest.pages[0].url, id === 'blast' ? /[?&]v=spell-lifecycle-3\b/ : /[?&]v=spell-lifecycle-2\b/, id + '刷新取得修订资源');
    const file = path.join(__dirname, '../games/wizard/public/sprites', manifest.pages[0].url.split('/').at(-1).split('?')[0]);
    const decoded = parsePng(fs.readFileSync(file));
    const [left, top] = manifest.frames['impact-1'].rect;
    const actual = Buffer.alloc(64 * 64 * 4);
    for (let y = 0; y < 64; y++) decoded.rgba.copy(actual, y * 64 * 4, ((top + y) * decoded.width + left) * 4, ((top + y) * decoded.width + left + 64) * 4);
    assert.deepEqual(actual, paint(id, 'impact', 1), id + '真实PNG与源像素一致');
  }
});

test('公开播放器蓝晶壳和金色光幕实际绘制覆盖完整人物包络', async () => {
  for (const id of ['shield', 'dispel']) {
    const h = playerHarness();
    const scenario = makeSpellScenario(id);
    let latest;
    const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
    await player.ready;
    player.seek(scenario.releaseTick + 1);
    h.draws.length = 0;
    const bounds = { left: 178, top: 62, right: 248, bottom: 216 };
    h.sandbox.WizardRender.drawScene(h.ctx, {
      view: latest.view, time: 0, fx: [{ type: 'spell-phase', spell: id, stage: id === 'shield' ? 'status' : 'cast',
        at: [3, 3], contactScreen: [213, 216], bodyBounds: bounds, time: 120, life: Infinity,
        motion: Visual.sampleMotionFrame(Effects.spells[id], id === 'shield' ? 'status' : 'cast', 120) }],
      assetSelection: h.selections[0],
    });
    const draw = h.draws.find(args => args[0]?.url?.includes(`spell-${id}-lifecycle-v1.png`));
    assert.ok(draw, id + '真实绘制生命周期图集');
    assert.ok(draw[5] <= bounds.left - 4 && draw[6] <= bounds.top - 4, id + '覆盖头顶和身体左侧');
    assert.ok(draw[5] + draw[7] >= bounds.right + 4 && draw[6] + draw[8] >= bounds.bottom + 4, id + '覆盖脚底和身体右侧');
    assert.ok(draw[8] > draw[7] * 1.4, id + '按实际高个体型独立缩放纵向');
    player.destroy();
  }
});

test('公开播放器无影刃保留成组飞刀的整帧，沿真实束线移动', async () => {
  const h = playerHarness();
  const scenario = makeSpellScenario('shadowblade');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  player.seek(scenario.releaseTick + 1);
  const frame = latest;
  const beam = { type: 'beam', spell: 'shadowblade', stage: 'flight', from: [3, 3], to: [12, 3], fromScreen: [100, 100], toScreen: [400, 160], time: 100, life: 450,
    motion: Visual.sampleMotionFrame(Effects.spells.shadowblade, 'flight', 100) };
  h.draws.length = 0;
  h.transforms.length = 0;
  h.sandbox.WizardRender.drawScene(h.ctx, { view: frame.view, time: 100, fx: [beam], assetSelection: h.selections[0] });
  const draw = h.draws.find(args => args[0]?.url?.includes('spell-shadowblade-lifecycle-v1.png'));
  assert.ok(draw);
  assert.equal(draw[3], 64, '整帧包含刀尖、护手和刀柄');
  assert.equal(draw[4], 64, '保留三把飞刀纵向排布');
  assert.ok(draw[7] < 80, '飞刀实体保留自身长度');
  const travel = h.transforms.find(item => item[0] === 'translate' && item[1] > 100 && item[1] < 400 && item[2] >= 100 && item[2] <= 160);
  assert.ok(travel, '飞刀组沿束线从释放点推进');
  player.destroy();
});

test('十八咒去除颜色后，飞行与命中连续轮廓均保留独立形状', () => {
  const masks = Object.keys(Spellbook.book(2)).map(id => ({ id,
    stages: ['flight', 'impact'].flatMap(stage => Array.from({ length: 6 }, (_, frame) => paint(id, stage, frame))),
  }));
  for (let a = 0; a < masks.length; a++) for (let b = a + 1; b < masks.length; b++) {
    let intersection = 0, union = 0;
    for (let frame = 0; frame < masks[a].stages.length; frame++) {
      const left = masks[a].stages[frame], right = masks[b].stages[frame];
      for (let pixel = 3; pixel < left.length; pixel += 4) {
        const inLeft = left[pixel] > 0, inRight = right[pixel] > 0;
        if (inLeft && inRight) intersection++;
        if (inLeft || inRight) union++;
      }
    }
    assert.ok(intersection / union < .62, `${masks[a].id}/${masks[b].id}不能仅更换颜色或名称`);
  }
});

test('图集失败时六项返修仍实际绘制各自轮廓，身体光效适配完整人物', async () => {
  const h = playerHarness({ fail: url => url.includes('-lifecycle-') });
  const scenario = makeSpellScenario('shield');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  const calls = [];
  for (const name of ['beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'arc', 'ellipse', 'rect', 'fillRect', 'fill', 'stroke']) {
    h.ctx[name] = (...args) => calls.push([name, h.ctx.fillStyle, h.ctx.strokeStyle, ...args]);
  }
  const signatures = new Set();
  for (const spell of ['tickle', 'cleave', 'shield', 'dispel', 'blast', 'shadowblade']) {
    calls.length = 0;
    h.sandbox.WizardRender.drawScene(h.ctx, { view: latest.view, assetSelection: h.selections[0], time: 120,
      fx: [{ type: 'spell-phase', spell, stage: spell === 'shield' ? 'status' : 'impact', at: [3, 3],
        contactScreen: [220, 170], time: 120, life: 450,
        ...(['shield', 'dispel'].includes(spell) ? { bodyBounds: { left: 190, top: 80, right: 250, bottom: 220 } } : {}),
        motion: Visual.sampleMotionFrame(Effects.spells[spell], 'impact', 120) }],
    });
    // Effects are drawn after the actors and before the front image. The scene's
    // fixed first operations are identical, so differing tails exercise the painter.
    const tail = calls.slice(-70);
    assert.ok(tail.some(call => ['fill', 'stroke'].includes(call[0])), spell + '回退仍绘制可见形状');
    signatures.add(JSON.stringify(tail.map(call => [call[0], ...call.slice(3)])));
  }
  assert.equal(signatures.size, 6, '六项返修回退绘制具有六种几何轨迹');
  assert.equal(h.draws.some(args => args[0]?.url?.includes('-lifecycle-')), false, '确实走了图集失败路径');
  player.destroy();
});

test('爆燃附属命中闪光实际绘制小接触点，主爆炸继续使用独立图集', async () => {
  const h = playerHarness();
  const scenario = makeSpellScenario('blast');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  const effect = { type: 'spell-phase', spell: 'blast', stage: 'impact', at: [10, 3], contactScreen: [350, 150],
    ground: false, time: 0, life: 450, motion: Visual.sampleMotionFrame(Effects.spells.blast, 'impact', 0) };
  h.draws.length = 0;
  h.sandbox.WizardRender.drawScene(h.ctx, { view: latest.view, assetSelection: h.selections[0], time: 0,
    fx: [{ ...effect, suppressMainEffect: true }, { ...effect, ground: true, contactScreen: [350, 210] }],
  });
  assert.equal(h.draws.filter(args => args[0]?.url?.includes('spell-blast-lifecycle-v1.png')).length, 1, '同落地只画一个主爆心');
  player.destroy();
});

test('爆燃峰值火团上半部具有连续翻卷火焰轮廓', () => {
  const fire = paint('blast', 'impact', 1);
  let run = 0, maximum = 0;
  for (let x = 4; x < 60; x++) {
    const offset = (22 * 64 + x) * 4;
    if (fire[offset + 3] > 0 && fire[offset] > 210 && fire[offset + 1] > 65 && fire[offset + 1] < 220) {
      maximum = Math.max(maximum, ++run);
    } else run = 0;
  }
  assert.ok(maximum >= 24, '上半部形成连续翻卷火团');
});

test('真实爆燃落地爆炸达到人物肩部高度并以落点为根部', async () => {
  const h = playerHarness();
  const scenario = makeSpellScenario('blast');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  player.seek(scenario.contactTick + 1);
  const base = latest.fx.find(effect => effect.spell === 'blast' && effect.stage === 'impact' && effect.ground);
  assert.ok(base, '使用真实落地区域事件');
  const bounds = { left: 315, top: 55, right: 385, bottom: 210 };
  h.draws.length = 0;
  h.sandbox.WizardRender.drawScene(h.ctx, { view: latest.view, assetSelection: h.selections[0], time: 80,
    fx: [{ ...base, time: 80, contactScreen: [350, 210], blastBodyBounds: bounds,
      bodyBounds: { left: 330, top: 150, right: 370, bottom: 210 },
      motion: Visual.sampleMotionFrame(Effects.spells.blast, 'impact', 80) }],
  });
  const draw = h.draws.find(args => args[0]?.url?.includes('spell-blast-lifecycle-v1.png'));
  assert.ok(draw);
  assert.ok(draw[6] <= bounds.top + (bounds.bottom - bounds.top) * .23, '火浪上缘达到肩部以上');
  assert.ok(draw[7] >= (bounds.right - bounds.left) * 1.6, '翻卷火团宽度明显超过躯干');
  assert.ok(draw[6] + draw[8] >= 210 && draw[6] + draw[8] <= 220, '爆炸根部固定真实地面落点');
  player.destroy();
});

test('爆燃图集失效后仍画翻卷火团与上喷火舌', async () => {
  const h = playerHarness({ fail: url => url.includes('-lifecycle-') });
  const scenario = makeSpellScenario('blast');
  let latest;
  const player = h.sandbox.WizardRender.createReplay(h.canvas, makeVisualReplay(scenario.replay), { onFrame: frame => { latest = frame; } });
  await player.ready;
  const curves = [];
  h.ctx.quadraticCurveTo = (...args) => curves.push(args);
  h.sandbox.WizardRender.drawScene(h.ctx, { view: latest.view, assetSelection: h.selections[0], time: 80,
    fx: [{ type: 'spell-phase', spell: 'blast', stage: 'impact', ground: true, at: [10, 3], contactScreen: [350, 210],
      bodyBounds: { left: 315, top: 55, right: 385, bottom: 210 }, time: 80, life: 450 }],
  });
  assert.ok(curves.length >= 6, '真实回退绘制包含多段翻卷火焰曲线');
  player.destroy();
});
