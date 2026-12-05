'use strict';
// 巫师对决 · 45 度等距画布渲染器 + 回放/试玩驱动器。
// 用原生 canvas 绘制服务器生成的对局表现数据，不在浏览器推演规则。
// 逻辑分辨率 640×360；世界坐标单位：格（0–18 × 0–6），绘制时投影到 32×16 的菱形地砖上；
// 整帧唯一的整体变换是 ctx.setTransform(k,0,0,k,0,0)（k 为整数像素倍数）。
(function (root) {
  const LAYOUT = { RAW_W: 640, RAW_H: 360, TILE_W: 32, TILE_H: 16, ORIGIN_X: 224, ORIGIN_Y: 100 };
  const { RAW_W, RAW_H, TILE_W, TILE_H, ORIGIN_X, ORIGIN_Y } = LAYOUT;
  // 与 tools/wizard-art/hall.js 的 ANCHORS 保持逐值一致：旗面挂在旗杆顶端，火苗坐在火盆盆口。
  // render.js 在浏览器里运行、不能 require 生成器，所以数值在这里复制一份；测试断言两边相等。
  const ANCHORS = {
    poles: [{ x: 56, yTop: 54 }, { x: 584, yTop: 54 }],
    braziers: [{ cx: 216, bowlTop: 324 }, { cx: 424, bowlTop: 324 }],
  };
  const PARTICLE_LIMIT = 96;
  const LOW_PARTICLE_LIMIT = 48;   // 低画质档：关浮尘、特效上限减半
  const PALETTE = {
    left: { robe: '#2e7dff', robeDark: '#1e4fa8', hat: '#5cc8ff', trim: '#e6fbff' },
    right: { robe: '#ff3b3b', robeDark: '#a82020', hat: '#ffb02e', trim: '#ffe066' },
  };
  const SPELL_COLOR = {
    stun: '#69cfff', disarm: '#ff7a1a', tickle: '#f8a9df', fireball: '#ff7a1a', frost: '#5cc8ff',
    cleave: '#ffffff', shield: '#2e7dff', petrify: '#9a9fb5', impede: '#7b3fe4', silence: '#2a2f7a',
    dispel: '#ffd84a', dance: '#ff6fc8', shatter: '#a8ecff', blast: '#ffb02e', shadowblade: '#ffffff',
    guardian: '#d8e2f0', hang: '#ffe066', hellfire: '#c53d38',
  };
  const SPELL_NAME = {
    stun: '昏雷咒', disarm: '缴杖咒', tickle: '痒笑咒', fireball: '炎弹咒', frost: '霜冻咒', cleave: '裂风咒',
    shield: '护壁咒', petrify: '石缚咒', impede: '阻滞咒', silence: '噤声咒', dispel: '止咒令', dance: '乱舞咒',
    shatter: '碎裂咒', blast: '爆燃咒', shadowblade: '无影刃', guardian: '守护兽召唤', hang: '倒悬咒', hellfire: '魔焰',
  };
  // 任务 4：18 咒按形状区分（美术规格 v1.0 §5.2），不只靠颜色。值两两不同，每个键对应 SHAPE_PAINTERS 里的一个画笔。
  const SPELL_SHAPE = {
    stun: 'zigzag', disarm: 'pillar', tickle: 'bubbles', fireball: 'comet', frost: 'icicle', cleave: 'crescent',
    shield: 'dome', petrify: 'rubble', impede: 'rings', silence: 'thread', dispel: 'halo', dance: 'notes',
    shatter: 'shards', blast: 'mortar', shadowblade: 'slashes', guardian: 'beast', hang: 'hook', hellfire: 'flames',
  };
  const STATUS_TEXT = { stun: '昏迷', disarm: '缴械', silence: '封咒', petrify: '石化', dance: '乱舞', hang: '倒悬', slow: '减速' };
  const TEXT_LIFE = 1200;   // 伤害数字与状态名（真实毫秒）
  const EDGE_LIFE = 300;    // 画面边缘光
  const BEAM_LIFE = 450;    // 光束 / 锥形 / 自身光环
  const BURST_LIFE = 450;   // 命中爆发

  const proj = (x, y) => [ORIGIN_X + (x - y) * (TILE_W / 2), ORIGIN_Y + (x + y) * (TILE_H / 2)];
  const lerp = (a, b, t) => a + (b - a) * t;  // 横向战场的投影唯一来自 visual.js；缺少模块时保留旧投影用于离线/旧页面回退。
  const visual = root.WizardVisual;
  const projectPoint = (x, y) => visual && typeof visual.project === 'function' ? visual.project([x, y]) : proj(x, y);
  let activeProject = projectPoint;
  let activeSelection = null;
  const scenePoint = (x, y) => activeProject(x, y);

  // ------------------------------------------------------------
  // 18 咒形状画笔（任务 4）
  // 每个画笔只画「形状本身」，坐标以 (x,y) 为中心、按 o.size 缩放；全部由方块 / 折线 / 像素圈组成，
  // 不使用渐变、模糊或柔边圆。18 个画笔各自使用不同的 canvas 方法序列，测试据此断言「形状不只靠颜色」。
  // o = { size, time, dir, ang, color }
  // ------------------------------------------------------------
  function box(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  }
  const SHAPE_PAINTERS = {
    // 昏雷咒：蓝色锯齿闪电线，折点随时间抖动。
    zigzag(ctx, x, y, o) {
      const s = o.size || 1, dir = o.dir || 1, t = o.time || 0;
      const flick = Math.sin(t / 40);
      ctx.strokeStyle = o.color;
      ctx.lineWidth = Math.max(1, Math.round(2 * s));
      ctx.beginPath();
      ctx.moveTo(Math.round(x - 10 * s * dir), Math.round(y));
      for (let i = 1; i <= 6; i++) {
        const px = x + (-10 + i * 3.4) * s * dir;
        const py = y + (i % 2 ? -1 : 1) * (3 + flick) * s;
        ctx.lineTo(Math.round(px), Math.round(py));
      }
      ctx.stroke();
    },
    // 缴杖咒：笔直的橙红光柱（3 像素芯）。
    pillar(ctx, x, y, o) {
      const s = o.size || 1;
      box(ctx, x - 2 * s, y - 15 * s, 4 * s, 30 * s, o.color);
      box(ctx, x - 1, y - 15 * s, 1, 30 * s, '#ffe066');
      ctx.strokeStyle = o.color;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(x - 3 * s), Math.round(y - 16 * s), Math.max(1, Math.round(6 * s)), Math.max(1, Math.round(32 * s)));
    },
    // 痒笑咒：粉色弯羽轴和两侧羽丝。
    bubbles(ctx, x, y, o) {
      const s = o.size || 1, dir = o.dir || 1, t = o.time || 0;
      ctx.strokeStyle = '#f8a9df';
      ctx.lineWidth = Math.max(1, Math.round(s));
      for (let i = 0; i < 3; i++) {
        const bx = x + dir * (i - 1) * 8 * s, by = y + Math.sin(t / 180 + i) * 3 * s;
        ctx.beginPath();
        ctx.moveTo(bx - 5 * s, by + 11 * s);
        ctx.quadraticCurveTo(bx + 5 * s, by, bx + 4 * s, by - 12 * s);
        for (let j = 0; j < 6; j++) {
          const sy = by + (7 - j * 3) * s, sx = bx + (j - 2) * s;
          ctx.moveTo(sx - 5 * s, sy - 3 * s); ctx.lineTo(sx, sy); ctx.lineTo(sx + 5 * s, sy - s);
        }
        ctx.stroke();
      }
    },
    // 炎弹咒：6×6 火球 + 身后 4 颗渐暗火星拖尾。
    comet(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.rotate(o.ang || 0);
      box(ctx, -4 * s, -3 * s, 6 * s, 6 * s, o.color);
      box(ctx, -2 * s, -2 * s, 2 * s, 2 * s, '#ffe066');
      for (let i = 0; i < 4; i++) {
        const q = (i + 1) * 1.6 * s;
        box(ctx, -4 * s - q, -1.5 * s + Math.sin(t / 90 + i) * s, (2.4 - i * 0.4) * s, (2.4 - i * 0.4) * s, i % 2 ? '#ff3b3b' : '#ffb02e');
      }
      ctx.restore();
    },
    // 霜冻咒：细长冰锥，带白色高光边。
    icicle(ctx, x, y, o) {
      const s = o.size || 1, dir = o.dir || 1;
      ctx.fillStyle = o.color;
      ctx.beginPath();
      ctx.moveTo(Math.round(x + 11 * s * dir), Math.round(y));
      ctx.lineTo(Math.round(x - 6 * s * dir), Math.round(y - 4 * s));
      ctx.lineTo(Math.round(x - 6 * s * dir), Math.round(y + 4 * s));
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#e6fbff';
      ctx.lineWidth = 1;
      ctx.stroke();
    },
    // 裂风咒：白色月牙风刃。
    crescent(ctx, x, y, o) {
      const s = o.size || 1;
      if (['impact', 'blocked', 'end', 'expire'].includes(o.stage)) {
        ctx.strokeStyle = o.color; ctx.lineWidth = Math.max(1, 2 * s);
        ctx.beginPath(); ctx.moveTo(x - 13 * s, y + 12 * s); ctx.lineTo(x + 14 * s, y - 13 * s); ctx.stroke();
        ctx.lineWidth = Math.max(1, s);
        ctx.beginPath(); ctx.moveTo(x - 8 * s, y + 9 * s); ctx.lineTo(x + 15 * s, y - 2 * s); ctx.stroke();
        return;
      }
      ctx.save(); ctx.translate(x, y); ctx.rotate(o.ang || 0);
      ctx.fillStyle = o.color;
      ctx.beginPath();
      ctx.moveTo(-8 * s, -15 * s);
      ctx.quadraticCurveTo(15 * s, 0, -8 * s, 15 * s);
      ctx.quadraticCurveTo(8 * s, 0, -8 * s, -15 * s);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    },
    // 护壁咒：完整蓝晶壳与前侧细晶格。
    dome(ctx, x, y, o) {
      const s = o.size || 1;
      ctx.fillStyle = 'rgba(120,200,255,.12)';
      ctx.beginPath();
      ctx.ellipse(x, y, 22 * s, 27 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(168,236,255,.8)'; ctx.lineWidth = Math.max(1, s);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(120,200,255,.32)';
      for (let row = 0; row < 5; row++) for (let col = 0; col < 4; col++) {
        const hx = x + (col * 9 - 14 + (row % 2 ? 4 : 0)) * s, hy = y + (row * 8 - 16) * s;
        if (((hx - x) / (18 * s)) ** 2 + ((hy - y) / (25 * s)) ** 2 > .9) continue;
        ctx.beginPath();
        for (let edge = 0; edge < 6; edge++) {
          const a = edge * Math.PI / 3 + Math.PI / 6, px = hx + Math.cos(a) * 4 * s, py = hy + Math.sin(a) * 4 * s;
          if (edge) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        }
        ctx.closePath(); ctx.stroke();
      }
    },
    // 石缚咒：灰白石块 + 石屑颗粒。
    rubble(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      const blocks = [[-7, -3, 5, 4], [-1, -6, 4, 4], [4, -2, 5, 5], [-5, 2, 4, 3], [1, 2, 6, 4], [-1, 4, 3, 2]];
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        box(ctx, (b[0] + Math.sin(t / 400 + i) * 1) * s, b[1] * s, b[2] * s, b[3] * s, i % 2 ? o.color : '#9a9fb5');
      }
      ctx.restore();
    },
    // 阻滞咒：向前推进的紫色同心波纹环。
    rings(ctx, x, y, o) {
      const s = o.size || 1, dir = o.dir || 1, t = o.time || 0;
      ctx.strokeStyle = o.color;
      ctx.lineWidth = Math.max(1, Math.round(1.5 * s));
      for (let i = 0; i < 3; i++) {
        const rx = (8 + i * 4) * s;
        const ry = (4 + i * 2) * s;
        const cx = x + dir * ((t / 60 + i * 6) % 14) * s - 5 * s;
        ctx.beginPath();
        ctx.ellipse(Math.round(cx), Math.round(y), Math.max(1, Math.round(rx)), Math.max(1, Math.round(ry)), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    },
    // 噤声咒：墨蓝细线。
    thread(ctx, x, y, o) {
      const s = o.size || 1;
      box(ctx, x - 9 * s, y - 1, 18 * s, 1, o.color);
      box(ctx, x - 6 * s, y + 1, 9 * s, 1, '#a8ecff');
      box(ctx, x - 11 * s, y, 4 * s, 1, '#a8ecff');
    },
    // 止咒令：全身金色光幕向下清除。
    halo(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      ctx.strokeStyle = 'rgba(255,210,117,.4)'; ctx.lineWidth = Math.max(1, s);
      for (let i = 0; i < 7; i++) {
        const px = x + (i * 6 - 18) * s;
        ctx.fillStyle = 'rgba(255,210,117,.14)'; ctx.fillRect(px - s, y - 25 * s, 3 * s, 50 * s);
        ctx.beginPath(); ctx.moveTo(px, y - 25 * s); ctx.lineTo(px, y + 25 * s); ctx.stroke();
      }
      const sy = y + ((t % 360) / 360 * 48 - 24) * s;
      ctx.strokeStyle = '#fff7d0'; ctx.lineWidth = Math.max(1, 2 * s);
      ctx.beginPath(); ctx.moveTo(x - 21 * s, sy); ctx.lineTo(x + 21 * s, sy); ctx.stroke();
    },
    // 乱舞咒：粉色音符波浪形飘过。
    notes(ctx, x, y, o) {
      const s = o.size || 1, dir = o.dir || 1, t = o.time || 0;
      ctx.font = Math.max(6, Math.round(9 * s)) + 'px monospace';
      ctx.textAlign = 'center';
      for (let i = 0; i < 2; i++) {
        const bx = x + (i * 5 - 2) * s + dir * Math.sin(t / 220 + i) * 2 * s;
        const by = y + (i ? 2 * s : -2 * s);
        box(ctx, bx - 2 * s, by, 4 * s, 3 * s, o.color);
        box(ctx, bx + 1 * s, by - 8 * s, 1, 8 * s, o.color);
        ctx.fillStyle = '#ff6fc8';
        ctx.fillText('♪', Math.round(bx + 3 * s), Math.round(by - 6 * s));
      }
    },
    // 碎裂咒：蓝白光球外圈旋转碎片。
    shards(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.rotate(t / 260);
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        const px = Math.cos(a) * 7 * s, py = Math.sin(a) * 7 * s;
        ctx.fillStyle = i === 0 ? '#ffffff' : o.color;
        ctx.beginPath();
        ctx.moveTo(Math.round(px), Math.round(py - 3 * s));
        ctx.lineTo(Math.round(px + 3 * s), Math.round(py));
        ctx.lineTo(Math.round(px - 3 * s), Math.round(py));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    },
    // 爆燃咒：橙红光点沿抛物线飞向落点（方块火星）。
    mortar(ctx, x, y, o) {
      const s = o.size || 1;
      if (['impact', 'blocked', 'end', 'expire'].includes(o.stage)) {
        const progress = o.progress || 0;
        if (progress > .5) {
          ctx.fillStyle = 'rgba(135,123,120,.5)';
          for (let i = 0; i < 6; i++) {
            const a = i * Math.PI / 3;
            ctx.beginPath(); ctx.arc(x + Math.cos(a) * 14 * s, y + Math.sin(a) * 12 * s - progress * 9 * s, 8 * s, 0, Math.PI * 2); ctx.fill();
          }
        }
        if (progress < .75) {
          ctx.fillStyle = '#e65a24';
          for (const [dx, dy, rx, ry] of [[-15, 7, 11, 14], [-3, -3, 13, 18], [12, 3, 12, 16], [0, 14, 24, 12]]) {
            ctx.beginPath(); ctx.ellipse(x + dx * s, y + dy * s, rx * s, ry * s, 0, 0, Math.PI * 2); ctx.fill();
          }
          ctx.beginPath(); ctx.moveTo(x - 22 * s, y + 12 * s);
          ctx.quadraticCurveTo(x - 25 * s, y - 2 * s, x - 19 * s, y - 14 * s);
          ctx.quadraticCurveTo(x - 20 * s, y - 2 * s, x - 8 * s, y + 2 * s);
          ctx.quadraticCurveTo(x - 14 * s, y - 13 * s, x, y - 26 * s);
          ctx.quadraticCurveTo(x - 4 * s, y - 9 * s, x + 4 * s, y - 8 * s);
          ctx.quadraticCurveTo(x + 16 * s, y - 14 * s, x + 10 * s, y - 27 * s);
          ctx.quadraticCurveTo(x + 24 * s, y - 11 * s, x + 17 * s, y + 5 * s);
          ctx.lineTo(x + 26 * s, y + 16 * s);
          ctx.closePath(); ctx.fill();
          ctx.fillStyle = '#ffae37';
          for (const [dx, dy, rx, ry] of [[-12, 8, 8, 11], [-3, -2, 9, 14], [10, 5, 9, 11], [0, 14, 20, 10]]) {
            ctx.beginPath(); ctx.ellipse(x + dx * s, y + dy * s, rx * s, ry * s, 0, 0, Math.PI * 2); ctx.fill();
          }
          ctx.fillStyle = '#fff2a3'; ctx.beginPath(); ctx.ellipse(x, y + 10 * s, 15 * s, 13 * s, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.ellipse(x - s, y + 11 * s, 7 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill();
        }
        return;
      }
      box(ctx, x - 4 * s, y + 2, 8 * s, 2, '#0b0e1a');
      box(ctx, x - 2 * s, y - 2 * s, 4 * s, 4 * s, '#ffe066');
      for (let i = 0; i < 6; i++) {
        const q = i / 5;
        const px = x - 10 * s + q * 20 * s;
        const py = y - 18 * s * Math.sin(q * Math.PI) - 2;
        box(ctx, px, py, (i === 5 ? 3 : 2) * s, (i === 5 ? 3 : 2) * s, i % 2 ? '#ffb02e' : '#ff3b3b');
      }
    },
    // 无影刃：三把具有刀尖、护手与柄的实体飞刀。
    slashes(ctx, x, y, o) {
      const s = o.size || 1;
      ctx.save(); ctx.translate(x, y); ctx.rotate(o.ang || 0);
      for (let i = 0; i < 3; i++) {
        const px = i % 2 ? -8 * s : -14 * s, py = (i - 1) * 10 * s;
        box(ctx, px - 7 * s, py - s, 8 * s, 3 * s, '#9c6b48');
        box(ctx, px, py - 5 * s, 2 * s, 10 * s, '#a0a9bc');
        ctx.fillStyle = '#e5ecff'; ctx.beginPath();
        ctx.moveTo(px + 3 * s, py - 3 * s); ctx.lineTo(px + 23 * s, py); ctx.lineTo(px + 3 * s, py + 3 * s); ctx.closePath(); ctx.fill();
        box(ctx, px + 4 * s, py - s, 12 * s, s, '#ffffff');
      }
      ctx.restore();
    },
    // 守护兽召唤：兽爪印（银白方块）。
    beast(ctx, x, y, o) {
      const s = o.size || 1;
      box(ctx, x - 3 * s, y, 6 * s, 5 * s, o.color);
      box(ctx, x - 7 * s, y - 5 * s, 3 * s, 3 * s, o.color);
      box(ctx, x - 3 * s, y - 8 * s, 3 * s, 3 * s, '#ffffff');
      box(ctx, x + 1 * s, y - 7 * s, 3 * s, 3 * s, o.color);
      box(ctx, x + 5 * s, y - 4 * s, 2 * s, 2 * s, o.color);
    },
    // 倒悬咒：淡黄色钩状光线。
    hook(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      ctx.strokeStyle = o.color;
      ctx.lineWidth = Math.max(1, Math.round(2 * s));
      ctx.beginPath();
      ctx.moveTo(Math.round(x - 9 * s), Math.round(y - 8 * s));
      ctx.lineTo(Math.round(x + 4 * s), Math.round(y - 8 * s));
      ctx.lineTo(Math.round(x + 4 * s), Math.round(y + 3 * s + Math.sin(t / 160) * s));
      ctx.lineTo(Math.round(x - 2 * s), Math.round(y + 3 * s));
      ctx.stroke();
    },
    // 魔焰：持久地表的暗红兽形火舌。
    flames(ctx, x, y, o) {
      const s = o.size || 1, t = o.time || 0;
      for (let i = 0; i < 3; i++) {
        const sway = Math.sin(t / 140 + i * 1.7) * 1.5 * s;
        const px = x + (i - 1) * 9 * s + sway;
        const top = y - (13 + Math.sin(t / 170 + i) * 3) * s;
        ctx.fillStyle = i % 2 ? '#622b42' : '#c53d38';
        ctx.beginPath();
        ctx.moveTo(px - 6 * s, y + 6 * s);
        ctx.lineTo(px - 6 * s, top + 9 * s); ctx.lineTo(px - 2 * s, top + 3 * s); ctx.lineTo(px - 3 * s, top - 3 * s);
        ctx.lineTo(px + 2 * s, top); ctx.lineTo(px + 6 * s, top + 9 * s); ctx.lineTo(px + 5 * s, y + 6 * s);
        ctx.closePath();
        ctx.fill();
        box(ctx, px - 3 * s, top + 6 * s, 2 * s, s, '#ee7951');
        box(ctx, px + s, top + 6 * s, 2 * s, s, '#ee7951');
      }
    },
  };
  function paintSpellShape(ctx, spell, x, y, o) {
    const shape = SPELL_SHAPE[spell];
    const paint = shape && SHAPE_PAINTERS[shape];
    if (!paint) return;
    const opt = o || {};
    paint(ctx, x, y, {
      size: opt.size || 1,
      time: opt.time || 0,
      dir: opt.dir === -1 ? -1 : 1,
      ang: opt.ang || 0,
      color: opt.color || SPELL_COLOR[spell] || '#ffffff',
      stage: opt.stage,
      progress: opt.progress,
    });
  }
  const images = new Map();
  const assetModes = new WeakMap();
  let lastPreloadMode = null;
  const DEFAULT_ASSET_MODE = Object.freeze({
    scene: 'horizontal',
    wizard: Object.freeze({ left: 'hd', right: 'hd' }),
    fireball: 'hd',
  });
  const WIZARD_ASSET_CHANNELS = new Set(['formal', 'hd', 'legacy']);
  const FIREBALL_ASSET_CHANNELS = new Set(['formal', 'hd', 'legacy']);
  let sharedPreloadPromise = null;

  // 预加载结果的唯一归一化入口。试玩、回放、drawScene 和纯视觉签名都只消费这个
  // 形状，避免某一路把缺省值或未知值解释成另一种资源模式。
  function resolveAssetMode(preloadResult) {
    const raw = preloadResult && typeof preloadResult === 'object' ? preloadResult : {};
    const rawWizard = raw.wizard && typeof raw.wizard === 'object' ? raw.wizard : {};
    const wizardChannel = (value) => WIZARD_ASSET_CHANNELS.has(value) ? value : 'hd';
    const fireballChannel = (value) => FIREBALL_ASSET_CHANNELS.has(value) ? value : 'hd';
    return Object.freeze({
      scene: ['formal', 'handpainted'].includes(raw.scene) ? raw.scene : 'horizontal',
      wizard: Object.freeze({
        left: wizardChannel(rawWizard.left),
        right: wizardChannel(rawWizard.right),
      }),
      fireball: fireballChannel(raw.fireball),
    });
  }

  function logicalPoint(value) {
    if (!Array.isArray(value) || value.length < 2) return null;
    const x = Number(value[0]), y = Number(value[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  }
  function projectedPoint(value) {
    const point = logicalPoint(value);
    return point ? projectPoint(point[0], point[1]).slice() : null;
  }
  function clampUnit(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  }

  // 纯视觉旁路：只把事件中的逻辑点映射到画面，并选择对应资源帧。
  // 不读取引擎状态、不写入事件，也不参与结算或回放完整性校验。
  function visualEventSignature(event, timeMs, assetMode) {
    const ev = event && typeof event === 'object' ? event : {};
    const mode = resolveAssetMode(assetMode);
    const side = ev.side === 'right' ? 'right' : 'left';
    const defaultCaster = side === 'right' ? [15, 3] : [3, 3];
    const defaultImpact = side === 'right' ? [3, 3] : [15, 3];
    const caster = logicalPoint(ev.caster || ev.actor || ev.foot || ev.from) || defaultCaster;
    const fireballStart = logicalPoint(ev.fireballStart || ev.from || ev.caster || ev.actor) || caster;
    const impact = logicalPoint(ev.impact || ev.at || ev.target || ev.to) || defaultImpact;
    const spell = ev.spell === 'fireball' ? 'fireball' : null;
    const duration = Number(ev.durationMs) > 0 ? Number(ev.durationMs) : 360;
    const progress = clampUnit(ev.progress == null ? Number(timeMs) / duration : ev.progress);
    const isFlight = ev.type === 'fireball-flight' || ev.stage === 'flight';
    const isImpact = ev.type === 'fireball-impact' || ev.stage === 'impact';
    let fireballFrame = null;
    if (spell && (isFlight || isImpact) && mode.fireball !== 'legacy') {
      const stage = isImpact ? 'impact' : 'flight';
      fireballFrame = mode.fireball === 'formal' && visual && typeof visual.formalFireballFrame === 'function'
        ? visual.formalFireballFrame(stage, progress)
        : visual && typeof visual.fireballFrame === 'function'
          ? visual.fireballFrame(stage, progress)
          : null;
    }
    let wizardFrame = null, wizardAtlas = null;
    const wizardState = ev.wizardState || ev.state || (ev.type === 'hit' ? 'hit' : ev.type === 'release' ? 'casting' : 'idle');
    const wizardMode = mode.wizard[side];
    if (wizardMode !== 'legacy' && visual) {
      const preset = Number.isInteger(ev.preset) && ev.preset >= 1 && ev.preset <= 12
        ? ev.preset : side === 'right' ? 2 : 1;
      const id = String(preset).padStart(2, '0');
      const manifest = typeof visual.formalManifest === 'function' ? visual.formalManifest() : null;
      const formalPreset = preset === 1 || preset === 2;
      wizardAtlas = wizardMode === 'formal' && formalPreset && manifest
        ? manifest.wizard[preset - 1].url
        : wizardMode === 'legacy'
          ? `/games/wizard/sprites/wizard-${id}.png`
          : `/games/wizard/sprites/wizard-hd-${id}.png`;
      wizardFrame = wizardMode === 'formal' && formalPreset && typeof visual.formalWizardFrame === 'function'
        ? visual.formalWizardFrame(wizardState, timeMs, 'formal')
        : typeof visual.frame === 'function'
          ? visual.frame('wizard', wizardState, timeMs, wizardMode === 'legacy' ? 'legacy' : 'hd')
          : null;
    }
    return {
      foot: projectedPoint(caster),
      fireballStart: projectedPoint(fireballStart),
      impactPoint: projectedPoint(impact),
      atlas: fireballFrame ? fireballFrame.atlas : null,
      frame: fireballFrame ? fireballFrame.index : null,
      pivot: fireballFrame && Array.isArray(fireballFrame.pivot) ? fireballFrame.pivot.slice() : null,
      wizardAtlas,
      wizardFrame,
      assetMode: mode,
    };
  }

  const deaths = new WeakMap();
  // limit 缺省用全局上限 96；低画质档由播放器传 48。
  function pruneEffects(list, limit) {
    if (!Array.isArray(list)) return [];
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : PARTICLE_LIMIT;
    const live = list.filter((e) => !e || !Number.isFinite(e.time) || !Number.isFinite(e.life) || e.time < e.life);
    return live.length > max ? live.slice(live.length - max) : live;
  }

  // ------------------------------------------------------------
  // 事件 → 特效（任务 4，供任务 5 两个播放器共用；纯函数，不改动入参）
  // 事件为导播层规范化后的形态 { tick, type, side:'left'|'right', spell, damage?, reason? }：
  //   hit 的 side 是攻击者（受击者是另一侧）；burn / bleed / blocked / interrupt 的 side 是受击者本人。
  // ------------------------------------------------------------
  function victimSideOf(ev) {
    if (!ev) return 'left';
    const side = ev.side === 'right' ? 'right' : 'left';
    // hit 的 side 是攻击者，受击者是另一侧；burn / bleed（以及将来会闪白的 blocked）side 是受击者本人。
    return ev.type === 'hit' ? (side === 'left' ? 'right' : 'left') : side;
  }
  function victimPosOf(ev, view) {
    const wizard = victimSideOf(ev) === 'left' ? view.me : view.opponent;
    return wizard.pos.slice();
  }
  function statusTagsOf(sp) {
    const out = [];
    if (!sp) return out;
    if (sp.status) {
      for (const key of Object.keys(sp.status)) {
        const text = STATUS_TEXT[key];
        if (text && out.indexOf(text) < 0) out.push(text);
      }
    }
    if (sp.slow && out.indexOf(STATUS_TEXT.slow) < 0) out.push(STATUS_TEXT.slow);
    return out;
  }
  function makeHitEffects(ev, view, spellbook) {
    if (!ev || !view || !ev.spell) return [];
    const pos = victimPosOf(ev, view);
    const color = SPELL_COLOR[ev.spell] || '#ffffff';
    const out = [];
    if (Number.isFinite(ev.damage) && ev.damage > 0) {
      out.push({ type: 'text', at: pos.slice(), text: '-' + ev.damage, color: '#ff7a1a', life: TEXT_LIFE, time: 0 });
    }
    const tags = statusTagsOf(spellbook && spellbook[ev.spell]);
    for (let i = 0; i < tags.length; i++) {
      out.push({ type: 'text', at: pos.slice(), text: tags[i], color, life: TEXT_LIFE, time: 0, dy: 10 + i * 10 });
    }
    // 命中爆发：方块粒子由 drawEffects 按 k 算出 10 颗。
    out.push({ type: 'burst', at: pos.slice(), spell: ev.spell, color, life: BURST_LIFE, time: 0 });
    if (ev.spell === 'fireball') out.push({ type: 'fireball-impact', at: pos.slice(), color, life: 360, time: 0 });
    return out;
  }
  function makeReleaseEffects(ev, view, spellbook) {
    if (!ev || !view || !ev.spell) return [];
    const sp = spellbook && spellbook[ev.spell];
    if (!sp) return [];
    const side = ev.side === 'right' ? 'right' : 'left';
    const caster = (side === 'left' ? view.me.pos : view.opponent.pos).slice();
    const target = (side === 'left' ? view.opponent.pos : view.me.pos).slice();
    const color = SPELL_COLOR[ev.spell] || '#ffffff';
    const aim = Array.isArray(ev.aim) && ev.aim.length === 2 ? [ev.aim[0], ev.aim[1]] : target;
    const out = [];
    if (ev.spell === 'fireball') {
      // 飞行中的可见火球由 engine view.game.projectiles 唯一负责；事件层只画杖尖施法闪光。
      out.push({ type: 'fireball-cast', at: caster, side, color, life: 180, time: 0 });
    } else if (sp.type === 'beam') {
      out.push({ type: 'beam', from: caster, to: aim, spell: ev.spell, color, life: BEAM_LIFE, time: 0 });
    } else if (sp.type === 'cone') {
      // 锥形也按真实瞄准点定向：落空的一束不能看起来正对着对手。
      const to = aim && (aim[0] !== caster[0] || aim[1] !== caster[1]) ? aim : target;
      out.push({
        type: 'cone', from: caster, spell: ev.spell, color, life: BEAM_LIFE, time: 0,
        ang: Math.atan2(to[1] - caster[1], to[0] - caster[0]),
      });
    } else if (sp.type === 'self' || sp.type === 'summon') {
      out.push({ type: 'self', at: caster, spell: ev.spell, color, life: BEAM_LIFE, time: 0 });
    }
    return out;
  }
  function imageFor(url) {
    if (activeSelection) return motionImageRecord(activeSelection.images.get(url));
    if (!url || typeof root.Image !== 'function') return null;
    if (!images.has(url)) {
      const item = { image: new root.Image(), ready: false, failed: false };
      images.set(url, item);
      item.image.onload = () => { item.ready = true; };
      item.image.onerror = () => { item.failed = true; };
      item.image.src = url;
    }
    const item = images.get(url);
    return item.ready && !item.failed ? item : null;
  }
  function imageRecord(url, ImageCtor) {
    if (!url || typeof ImageCtor !== 'function') return null;
    if (!images.has(url)) {
      const Ctor = ImageCtor || root.Image;
      const item = { image: new Ctor(), ready: false, failed: false };
      images.set(url, item);
      item.image.onload = () => { item.ready = true; item.failed = false; };
      item.image.onerror = () => { item.failed = true; item.ready = false; };
      item.image.src = url;
    }
    return images.get(url);
  }
  const motionImageRecords = new WeakMap();
  function motionImageRecord(image) {
    if (!image) return null;
    if (image.image) return image;
    let item = motionImageRecords.get(image);
    if (!item) {
      item = { image, ready: true, failed: false };
      motionImageRecords.set(image, item);
    }
    return item;
  }
  function loadAsset(url, ImageCtor, timeoutMs) {
    const item = imageRecord(url, ImageCtor || root.Image);
    if (!item) return Promise.resolve(false);
    if (item.ready && !item.failed) return Promise.resolve(true);
    if (item.failed) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (!ok) { item.failed = true; item.ready = false; item.image.onload = null; item.image.onerror = null; }
        resolve(!!ok);
      };
      const setTimer = typeof root.setTimeout === 'function' ? root.setTimeout.bind(root) : (typeof setTimeout === 'function' ? setTimeout : null);
      const timer = setTimer ? setTimer(() => finish(false), Math.max(0, timeoutMs)) : null;
      const oldLoad = item.image.onload, oldError = item.image.onerror;
      item.image.onload = () => { if (done) return; if (oldLoad) oldLoad(); if (timer != null) clearTimeout(timer); finish(true); };
      item.image.onerror = () => { if (done) return; if (oldError) oldError(); if (timer != null) clearTimeout(timer); finish(false); };
    });
  }
  function formalManifest() {
    return visual && typeof visual.formalManifest === 'function' ? visual.formalManifest() : null;
  }
  async function preloadVisualAssetsOnce({ ImageCtor, timeoutMs = 2500 } = {}) {
    const manifest = formalManifest();
    if (!manifest) {
      const fallback = resolveAssetMode(DEFAULT_ASSET_MODE);
      lastPreloadMode = fallback; return fallback;
    }
    const sceneItems = Object.values(manifest.scene);
    const scenePromise = Promise.all(sceneItems.map((item) => loadAsset(item.url, ImageCtor || root.Image, timeoutMs)));
    // 首批正式角色只承诺左右默认的 01/02；其它 preset 在 drawSprite 中按自身资源独立回退。
    const wizardPromise = Promise.all([
      loadAsset(manifest.wizard[0].url, ImageCtor || root.Image, timeoutMs),
      loadAsset(manifest.wizard[1].url, ImageCtor || root.Image, timeoutMs),
    ]);
    const fireballPromise = Promise.all([
      loadAsset(manifest.fireball.flight.url, ImageCtor || root.Image, timeoutMs),
      loadAsset(manifest.fireball.impact.url, ImageCtor || root.Image, timeoutMs),
    ]);
    const [sceneOk, wizardOk, fireballOk] = await Promise.all([scenePromise, wizardPromise, fireballPromise]);
    const scene = sceneOk.every(Boolean) ? 'formal' : 'horizontal';
    const wizardModes = [];
    for (let i = 0; i < wizardOk.length; i++) {
      if (wizardOk[i]) wizardModes.push('formal');
      else wizardModes.push(await loadAsset(manifest.wizard[i].fallback, ImageCtor || root.Image, timeoutMs) ? 'hd' : 'legacy');
    }
    let fireball = 'formal';
    if (!fireballOk.every(Boolean)) {
      const hdOk = await Promise.all([
        loadAsset(manifest.fireball.flight.fallback, ImageCtor || root.Image, timeoutMs),
        loadAsset(manifest.fireball.impact.fallback, ImageCtor || root.Image, timeoutMs),
      ]);
      fireball = hdOk.every(Boolean) ? 'hd' : 'legacy';
    }
    const result = resolveAssetMode({ scene, wizard: { left: wizardModes[0], right: wizardModes[1] }, fireball });
    lastPreloadMode = result;
    return result;
  }
  function preloadVisualAssets(options = {}) {
    if (!sharedPreloadPromise) {
      sharedPreloadPromise = preloadVisualAssetsOnce(options).catch((error) => {
        sharedPreloadPromise = null;
        throw error;
      });
    }
    return sharedPreloadPromise;
  }
  function modeFor(opts) {
    const supplied = opts && opts.assetMode;
    if (supplied && typeof supplied === 'object') return resolveAssetMode(supplied);
    if (lastPreloadMode) return resolveAssetMode(lastPreloadMode);
    return resolveAssetMode(DEFAULT_ASSET_MODE);
  }
  function lockMode(ctx, opts) {
    let mode = assetModes.get(ctx);
    if (!mode) { mode = modeFor(opts); assetModes.set(ctx, mode); }
    return mode;
  }
  function optsAssetMode(ctx) {
    if (activeSelection) return activeSelection.assetMode.fireball;
    const mode = assetModes.get(ctx) || {};
    return mode.fireball === 'formal' ? 'formal' : mode.fireball;
  }
  function spriteUrl(look) {
    if (look && look.kind === 'upload') return look.spriteUrl;
    const n = look && Number.isInteger(look.preset) && look.preset >= 1 && look.preset <= 12 ? look.preset : 1;
    return `/games/wizard/sprites/wizard-${String(n).padStart(2, '0')}.png`;
  }
  function presetSpriteUrls(look) {
    const n = look && Number.isInteger(look.preset) && look.preset >= 1 && look.preset <= 12 ? look.preset : 1;
    const id = String(n).padStart(2, '0');
    if (visual && typeof visual.asset === 'function') return visual.asset('wizard', n);
    return { hd: `/games/wizard/sprites/wizard-hd-${id}.png`, legacy: spriteUrl(look) };
  }
  function renderStatus(w) {
    const status = { ...(w.visualStatus || w.status || {}) };
    // Keep the public status object editable for callers/tests while still
    // honoring a delayed visual overlay when the logical value is unchanged.
    if (w.logicalStatus && w.status) {
      for (const key of Object.keys(w.status)) {
        if (w.status[key] !== w.logicalStatus[key]) status[key] = w.status[key];
      }
    }
    return status;
  }

  function roleState(w, opts) {
    if ((w.visualHp ?? w.hp) <= 0) return 'defeated';
    if (opts.flash && opts.flash[opts.side] > 0) return 'hit';
    if (w.casting) return 'casting';
    return 'idle';
  }
  function whiteImage(item) {
    if (item.white) return item.white;
    if (!root.document) return null;
    const c = root.document.createElement('canvas');
    c.width = item.image.width; c.height = item.image.height;
    const p = c.getContext('2d'); p.drawImage(item.image, 0, 0);
    p.globalCompositeOperation = 'source-in'; p.fillStyle = '#ffffff'; p.fillRect(0, 0, c.width, c.height);
    item.white = c; return c;
  }
  function grayscaleImage(item) {
    if (item.gray) return item.gray;
    if (!root.document) return null;
    try {
      const c = root.document.createElement('canvas');
      c.width = item.image.width; c.height = item.image.height;
      const p = c.getContext('2d');
      p.drawImage(item.image, 0, 0);
      const pixels = p.getImageData(0, 0, c.width, c.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        const gray = Math.round((pixels.data[i] * .299 + pixels.data[i + 1] * .587 + pixels.data[i + 2] * .114) * .85);
        pixels.data[i] = gray;
        pixels.data[i + 1] = gray;
        pixels.data[i + 2] = gray;
      }
      p.putImageData(pixels, 0, 0);
      item.gray = c;
      return c;
    } catch {
      return null;
    }
  }
  function motionFrameVariant(selection, image, motion, kind) {
    if (!root.document || !selection.frameVariants) return null;
    const cache = selection.frameVariants;
    const key = `${motion.url}/${motion.rect.join(',')}/${kind}`;
    if (cache.has(key)) {
      const cached = cache.get(key);
      cache.delete(key); cache.set(key, cached);
      return cached;
    }
    const [x, y, width, height] = motion.rect;
    const bytes = width * height * 4;
    if (bytes > selection.variantBudgetBytes) return null;
    while (selection.variantMemoryBytes + bytes > selection.variantBudgetBytes && cache.size) {
      const oldest = cache.keys().next().value;
      const canvas = cache.get(oldest);
      selection.variantMemoryBytes -= canvas.width * canvas.height * 4;
      cache.delete(oldest);
      releaseCanvas(canvas);
    }
    let canvas;
    try {
      canvas = root.document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      context.drawImage(image, x, y, width, height, 0, 0, width, height);
      if (kind === 'white') {
        context.globalCompositeOperation = 'source-in';
        context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
      } else {
        selection.variantAuxPeakBytes = Math.max(selection.variantAuxPeakBytes || 0, bytes);
        const pixels = context.getImageData(0, 0, width, height);
        for (let index = 0; index < pixels.data.length; index += 4) {
          const value = Math.round((pixels.data[index] * .299 + pixels.data[index + 1] * .587 + pixels.data[index + 2] * .114) * .85);
          pixels.data[index] = value; pixels.data[index + 1] = value; pixels.data[index + 2] = value;
        }
        context.putImageData(pixels, 0, 0);
      }
      cache.set(key, canvas);
      selection.variantMemoryBytes += bytes;
      return canvas;
    } catch {
      if (canvas) releaseCanvas(canvas);
      return null;
    }
  }
  function releaseFrameVariants(selection) {
    if (!selection?.frameVariants) return;
    for (const canvas of selection.frameVariants.values()) releaseCanvas(canvas);
    selection.frameVariants.clear();
    selection.variantMemoryBytes = 0;
  }
  function applyActorTransform(ctx, w) {
    if (w.visualTransform) {
      const transform = w.visualTransform;
      ctx.translate(transform.offset[0], transform.offset[1]);
      ctx.rotate(transform.rotation);
      ctx.scale(transform.scale[0], transform.scale[1]);
    } else if (w.status && w.status.hang > 0) { ctx.translate(0, -48); ctx.scale(1, -1); }
  }
  function drawMotionSprite(ctx, w, side, opts) {
    const motion = w.motion;
    const selection = opts.assetSelection;
    const item = motion && selection && selection.images && motionImageRecord(selection.images.get(motion.url));
    if (!item) return false;
    const [x, y] = w.screen || scenePoint(w.pos[0], w.pos[1]);
    const hurt = opts.flash && opts.flash[side] > 0;
    ctx.save();
    const smooth = motion.sampling === 'smooth';
    ctx.imageSmoothingEnabled = smooth;
    ctx.translate(smooth ? x : Math.round(x), smooth ? y : Math.round(y));
    applyActorTransform(ctx, w);
    if (motion.mirror) ctx.scale(-1, 1);
    const status = renderStatus(w);
    const gray = status.petrify > 0 ? motionFrameVariant(selection, item.image, motion, 'gray') : null;
    if (gray) ctx.drawImage(gray, 0, 0, gray.width, gray.height, ...motion.draw);
    else ctx.drawImage(item.image, ...motion.rect, ...motion.draw);
    if (hurt) {
      const white = motionFrameVariant(selection, item.image, motion, 'white');
      if (white) {
        ctx.globalAlpha = 0.85;
        ctx.drawImage(white, 0, 0, white.width, white.height, ...motion.draw);
      }
    }
    if (w.casting && (w.visualHp ?? w.hp) > 0) {
      ctx.fillStyle = SPELL_COLOR[w.casting.spell] || '#fff';
      ctx.fillRect(9, -34, 2, 2);
    }
    ctx.restore();
    return true;
  }
  function drawSprite(ctx, w, side, opts) {
    if (drawMotionSprite(ctx, w, side, opts)) return true;
    const actor = opts.assetActor;
    if (actor && actor.kind === 'procedural') return false;
    const look = actor && (actor.appearance || { kind: 'preset', preset: actor.preset }) || opts.appearance || { kind: 'preset', preset: side === 'left' ? 1 : 2 };
    const upload = look.kind === 'upload';
    const urls = upload ? { legacy: spriteUrl(look) } : presetSpriteUrls(look);
    const preset = look && Number.isInteger(look.preset) ? look.preset : 1;
    const formal = !upload && (preset === 1 || preset === 2) && opts.assetMode === 'formal' && visual && typeof visual.formalManifest === 'function'
      ? visual.formalManifest().wizard[preset - 1] : null;
    const prepared = actor && imageFor(actor.url);
    const formalItem = actor ? actor.mode === 'formal' && prepared : formal && imageFor(formal.url);
    const hd = actor ? actor.mode === 'hd' && prepared : !upload && imageFor(urls.hd);
    const legacy = actor ? actor.mode === 'legacy' && prepared : imageFor(urls.legacy);
    const item = formalItem || hd || legacy;
    if (!item) return false;
    const [x, y] = w.screen || scenePoint(w.pos[0], w.pos[1]);
    const hurt = opts.flash && opts.flash[side] > 0, dead = (w.visualHp ?? w.hp) <= 0;
    const channel = formalItem ? 'formal' : (hd ? 'hd' : 'legacy');
    const spec = visual && typeof visual.frame === 'function'
      ? (upload ? { index: 0, width: actor?.frameWidth || 32, height: actor?.frameHeight || 48, anchor: actor?.rootAnchor || [16, 46] }
        : channel === 'formal' && typeof visual.formalWizardFrame === 'function'
          ? visual.formalWizardFrame(roleState(w, { ...opts, side }), opts.time, 'formal')
          : visual.frame('wizard', roleState(w, { ...opts, side }), opts.time, channel))
      : { index: upload ? 0 : dead ? 3 : hurt ? 2 : w.casting ? 1 : 0, width: hd ? 64 : 32, height: hd ? 96 : 48, anchor: hd ? [32, 92] : [16, 46] };
    ctx.save(); ctx.translate(Math.round(x), Math.round(y + (dead ? 0 : Math.sin(opts.time / 300) >= 0 ? 1 : 0)));
    applyActorTransform(ctx, w);
    if (side === 'right') ctx.scale(-1, 1);
    if (dead) {
      const p = opts.defeatProgress || 0;
      ctx.globalAlpha = 1 - 0.6 * p;
      ctx.rotate(look.kind === 'upload' ? Math.PI / 2 * p : -Math.PI / 2 * (1 - p));
    }
    const status = renderStatus(w);
    const rect = [spec.index * spec.width, 0, spec.width, spec.height];
    const dest = [-spec.anchor[0], -spec.anchor[1], spec.width, spec.height];
    const selection = opts.assetSelection;
    const variant = kind => selection
      ? motionFrameVariant(selection, item.image, { url: actor?.url || item.image.src, rect }, kind)
      : (kind === 'gray' ? grayscaleImage(item) : whiteImage(item));
    const variantRect = selection ? [0, 0, spec.width, spec.height] : rect;
    const gray = status.petrify > 0 ? variant('gray') : null;
    if (gray) ctx.drawImage(gray, ...variantRect, ...dest);
    else ctx.drawImage(item.image, ...rect, ...dest);
    if (hurt) {
      const white = variant('white');
      if (white) { ctx.globalAlpha = .85; ctx.drawImage(white, ...variantRect, ...dest); }
    }
    if (w.casting && !dead) { ctx.fillStyle = SPELL_COLOR[w.casting.spell] || '#fff'; ctx.fillRect(9, -34, 2, 2); }
    ctx.restore(); return true;
  }

  // 背景优先使用横向战场；旧 hall-back.png 与程序大厅只作为明确回退。
  // 加载失败：用 32 色 fillRect 画一份简化大厅——夜空色带、铺到画面四边的地面、
  // 舞台台面与两条前缘 8px 石台侧面，保证「地板不悬在黑里」。
  function drawHallBackdrop(ctx, assetMode) {
    if (assetMode === 'handpainted') {
      const tiles = visual.HANDPAINTED_HALL.map(imageFor);
      if (!tiles.every(Boolean)) throw Error('Hand-painted battlefield is unavailable');
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      const width = RAW_W / 2, height = RAW_H / 2;
      for (const [i, tile] of tiles.entries()) {
        ctx.drawImage(tile.image, (i % 2) * width, Math.floor(i / 2) * height, width, height);
      }
      ctx.restore();
      return assetMode;
    }
    if (assetMode === 'formal' && visual && typeof visual.formalManifest === 'function') {
      const scene = visual.formalManifest().scene;
      const layers = Object.values(scene).map((item) => imageFor(item.url));
      if (layers.every(Boolean)) { ctx.drawImage(layers[0].image, 0, 0); return 'formal'; }
    }
    const horizontal = visual && typeof visual.project === 'function'
      ? imageFor('/games/wizard/sprites/hall-horizontal-back.png')
      : null;
    if (horizontal) { ctx.drawImage(horizontal.image, 0, 0); return 'horizontal'; }
    const legacy = imageFor('/games/wizard/sprites/hall-back.png');
    if (legacy) { ctx.drawImage(legacy.image, 0, 0); return 'legacy-image'; }
    const sky = ['#0b0e1a', '#151a2e', '#232a45'];
    for (let i = 0; i < sky.length; i++) { ctx.fillStyle = sky[i]; ctx.fillRect(0, i * 32, RAW_W, 32); }
    // 远景高窗（调色板内的暗蓝石窗）
    for (const wx of [56, 584]) {
      ctx.fillStyle = '#151a2e'; ctx.fillRect(wx - 22, 14, 44, 44);
      ctx.fillStyle = '#232a45'; ctx.fillRect(wx - 18, 18, 36, 36);
      ctx.fillStyle = '#343e63';
      ctx.fillRect(wx - 1, 18, 2, 36); ctx.fillRect(wx - 18, 34, 36, 2);
    }
    // 墙基 + 地面：紧贴舞台最亮，向外逐级压暗并铺满四边
    ctx.fillStyle = '#232a45'; ctx.fillRect(0, 92, RAW_W, 8);
    ctx.fillStyle = '#343e63'; ctx.fillRect(0, 100, RAW_W, 68);
    ctx.fillStyle = '#232a45'; ctx.fillRect(0, 168, RAW_W, 72);
    ctx.fillStyle = '#151a2e'; ctx.fillRect(0, 240, RAW_W, 60);
    ctx.fillStyle = '#0b0e1a'; ctx.fillRect(0, 300, RAW_W, 60);
    // 旗杆（旗面在 drawFlags 里挂到杆顶）
    for (const p of ANCHORS.poles) {
      ctx.fillStyle = '#8a5a36'; ctx.fillRect(p.x - 2, p.yTop + 4, 4, 108);
      ctx.fillStyle = '#b88555'; ctx.fillRect(p.x - 2, p.yTop + 4, 1, 108);
      ctx.fillStyle = '#c99a2e'; ctx.fillRect(p.x - 2, p.yTop, 5, 4);
      ctx.fillStyle = '#0b0e1a'; ctx.fillRect(p.x - 3, p.yTop + 3, 7, 1);
      ctx.fillStyle = '#4a4f63'; ctx.fillRect(p.x - 9, 160, 18, 6);
    }
    // 舞台台面（地砖会盖在上面，先铺底色避免格子接缝漏黑）
    ctx.fillStyle = '#4a4f63';
    for (let y = 100; y <= 292; y++) {
      const dy = y - 100;
      const left = dy <= 48 ? 224 - dy * 2 : 128 + (dy - 48) * 2;
      const right = dy <= 144 ? 224 + dy * 2 : 512 - (dy - 144) * 2;
      ctx.fillRect(left, y, right - left + 1, 1);
    }
    // 两条前缘的 8px 石台侧面：左受光（#62677d）、右背光（#343e63），各带 1px 描边
    for (let x = 128; x <= 512; x += 2) {
      const edge = x <= 416 ? 84 + x / 2 : 500 - x / 2;
      const y0 = Math.floor(edge);
      ctx.fillStyle = x <= 416 ? '#62677d' : '#343e63';
      ctx.fillRect(x, y0 + 1, 2, 8);
      ctx.fillStyle = '#0b0e1a';
      ctx.fillRect(x, y0, 2, 1); ctx.fillRect(x, y0 + 9, 2, 1);
    }
    return 'programmatic';
  }

  // 环境动效：左蓝右红两面旗（逐列按 time 像素位移）、火盆火苗（4 帧方块）、浮尘。
  // 全部由 time 确定，同一回放同一帧画面稳定；不使用 Date.now / Math.random。
  const FLAG = {
    left: { cloth: '#2e7dff', trim: '#5cc8ff' },
    right: { cloth: '#ff3b3b', trim: '#ffb02e' },
  };
  function drawFlags(ctx, time) {
    const flags = [['left', ANCHORS.poles[0], 1], ['right', ANCHORS.poles[1], -1]];
    for (const [side, pole, dir] of flags) {
      const c = FLAG[side];
      for (let i = 0; i < 20; i++) {
        const sway = Math.round(Math.sin(time / 170 + i * 0.55) * 2);
        const tail = i >= 14 ? i - 13 : 0;            // 尾端收窄成燕尾
        const h = 14 - tail;
        if (h <= 0) continue;
        ctx.fillStyle = i % 5 === 0 ? c.trim : c.cloth;
        ctx.fillRect(dir > 0 ? pole.x + 3 + i : pole.x - 3 - i, pole.yTop + 4 + sway, 1, h);
      }
    }
  }
  const FLAME_HEIGHTS = [[5, 8, 6, 4], [4, 9, 7, 5], [6, 7, 9, 4], [5, 6, 8, 6]];
  function drawBraziers(ctx, time) {
    const frame = Math.floor(time / 120) % 4;
    const heights = FLAME_HEIGHTS[frame];
    for (const b of ANCHORS.braziers) {
      for (let i = 0; i < 4; i++) {
        const h = heights[i];
        const wobble = Math.round(Math.sin(time / 140 + i * 1.3 + frame) * 1);
        ctx.fillStyle = i === 1 ? '#ffe066' : i === 2 ? '#ffb02e' : '#ff7a1a';
        ctx.fillRect(b.cx - 5 + i * 3 + wobble, b.bowlTop - h, 2, h);
      }
      ctx.fillStyle = '#ff3b3b';
      ctx.fillRect(b.cx - 3, b.bowlTop - 2, 6, 2);
    }
  }
  function drawDust(ctx, time, quality) {
    if (quality === 'low') return;
    for (let i = 0; i < 12; i++) {
      const x = Math.round(32 + ((i * 97 + time / 130) % (RAW_W - 64)));
      const y = Math.round(96 + ((i * 61 + time / 210) % (RAW_H - 120)));
      ctx.fillStyle = i % 3 ? 'rgba(168,236,255,.25)' : 'rgba(255,224,102,.22)';
      ctx.fillRect(x, y, 1, 1);
    }
  }
  function drawHall(ctx, time, quality, assetMode) {
    const mode = drawHallBackdrop(ctx, assetMode);
    if (mode === 'formal' || mode === 'handpainted') return mode;
    drawFlags(ctx, time);
    drawBraziers(ctx, time);
    drawDust(ctx, time, quality);
    return mode;
  }
  // 前景图叠在角色与特效之后；横向资源成功时不再画旧前景。
  function drawHallFront(ctx, mode) {
    if (mode === 'handpainted') return;
    if (mode === 'formal' && visual && typeof visual.formalManifest === 'function') {
      const front = imageFor(visual.formalManifest().scene.front.url);
      if (front) ctx.drawImage(front.image, 0, 0);
      return;
    }
    let front = mode === 'horizontal' ? imageFor('/games/wizard/sprites/hall-horizontal-front.png') : null;
    if (!front) front = imageFor('/games/wizard/sprites/hall-front.png');
    if (front) ctx.drawImage(front.image, 0, 0);
  }

  // 横向战台的轻量地面层：不再覆盖新背景，也不绘制旧菱形砖。
  function drawArena(ctx, time, mode) {
    if (mode === 'formal' && visual && typeof visual.formalManifest === 'function') {
      const scene = visual.formalManifest().scene;
      const arena = imageFor(scene.arena.url);
      const environment = imageFor(scene.environment.url);
      if (arena) ctx.drawImage(arena.image, 0, 0);
      if (environment) ctx.drawImage(environment.image, 0, 0);
      return;
    }
    ctx.strokeStyle = 'rgba(168,236,255,.22)';
    ctx.lineWidth = 1;
    for (let y = 136; y < 276; y += 32) { ctx.beginPath(); ctx.moveTo(48, y); ctx.lineTo(592, y); ctx.stroke(); }
    ctx.fillStyle = 'rgba(255,224,102,.65)';
    const pulse = Math.floor((time || 0) / 400) % 2;
    ctx.fillRect(318 + pulse, 192, 4, 2);
  }

  // 18×6 菱形地砖 + 中线符文：程序绘制在背景图之上，与引擎坐标精确对齐。
  function drawTiles(ctx, time, project = proj) {
    for (let x = 0; x < 18; x++) {
      for (let y = 0; y < 6; y++) {
        const [sx, sy] = project(x + 0.5, y + 0.5);
        ctx.beginPath();
        ctx.moveTo(sx, sy - TILE_H / 2);
        ctx.lineTo(sx + TILE_W / 2, sy);
        ctx.lineTo(sx, sy + TILE_H / 2);
        ctx.lineTo(sx - TILE_W / 2, sy);
        ctx.closePath();
        if (x === 9) {
          const pulse = 0.45 + 0.15 * Math.sin(time / 400);
          ctx.fillStyle = `rgba(92,200,255,${pulse})`;
        } else {
          ctx.fillStyle = (x + y) % 2 ? '#343e63' : '#3e486f';
        }
        ctx.fill();
        ctx.strokeStyle = 'rgba(11,14,26,.55)';
        ctx.stroke();
        if ((x + y) % 4 === 0) {
          ctx.fillStyle = 'rgba(168,236,255,.18)';
          ctx.fillRect(sx - 4, sy - 1, 8, 1);
        }
      }
    }
    // 中线符文
    const [mx0, my0] = project(9, 0), [mx1, my1] = project(9, 6);
    ctx.strokeStyle = 'rgba(168,236,255,.5)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(mx0, my0); ctx.lineTo(mx1, my1); ctx.stroke();
    for (const [rx, ry] of [[2, 1], [16, 1], [2, 5], [16, 5]]) {
      const [sx, sy] = project(rx, ry);
      ctx.strokeStyle = 'rgba(255,224,102,.55)';
      ctx.beginPath(); ctx.moveTo(sx, sy - 4); ctx.lineTo(sx + 4, sy); ctx.lineTo(sx, sy + 4); ctx.lineTo(sx - 4, sy); ctx.closePath(); ctx.stroke();
    }
  }

  function drawShadow(ctx, x, y) {
    const [sx, sy] = scenePoint(x, y);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.ellipse(sx, sy + 2, 9, 4, 0, 0, Math.PI * 2); ctx.fill();
  }

  // 程序化纸片人（阶段 4 换成精灵图）：长袍 + 尖帽 + 魔杖；面向对手，右方镜像
  function drawWizard(ctx, w, side, opts) {
    const [sx, sy] = scenePoint(w.pos[0], w.pos[1]);
    const flip = side === 'right';
    const pal = PALETTE[side];
    const bob = Math.sin((opts.time + (side === 'left' ? 0 : 300)) / 300) * 1.2;
    const st = renderStatus(w);
    const hasSprite = drawSprite(ctx, w, side, opts);
    if (!hasSprite) {
    ctx.save();
    ctx.translate(sx, sy + bob);
    applyActorTransform(ctx, w);
    if (flip) ctx.scale(-1, 1);
    if (st.petrify > 0) ctx.globalAlpha = 0.85;
    // 影子已画；长袍
    ctx.fillStyle = st.petrify > 0 ? '#9a9fb5' : pal.robe;
    ctx.fillRect(-6, -18, 12, 16);
    ctx.fillStyle = st.petrify > 0 ? '#7d8299' : pal.robeDark;
    ctx.fillRect(-6, -8, 12, 6);
    // 头与帽
    ctx.fillStyle = '#f2c9a0';
    ctx.fillRect(-3, -23, 6, 6);
    ctx.fillStyle = st.petrify > 0 ? '#9a9fb5' : pal.hat;
    ctx.beginPath();
    ctx.moveTo(-8, -24); ctx.lineTo(8, -24); ctx.lineTo(0, -33); ctx.closePath(); ctx.fill();
    // 魔杖
    ctx.strokeStyle = '#b88555'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(6, -14); ctx.lineTo(12, -18); ctx.stroke();
    // 受击闪白
    if (opts.flash && opts.flash[side] > 0) {
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.fillRect(-8, -33, 16, 26);
    }
    ctx.restore();
    }
    // 状态图标（不镜像）
    const top = scenePoint(w.pos[0], w.pos[1]);
    if (st.stun > 0 && w.statusSpells?.stun !== 'tickle') star(ctx, top[0], top[1] - 40, '#ffe066', opts.time || 0);
    if (st.silence > 0) bubble(ctx, top[0] + 10, top[1] - 38, '…', '#2a2f7a');
    if (st.dance > 0) bubble(ctx, top[0] - 10, top[1] - 38, '♪', '#ff6fc8');
    if (w.shield > 0 && !w.visualTransform) shieldBubble(ctx, top[0], top[1] - 16);
    if (w.guardian && !opts.independentGuardians) guardianBlob(ctx, top[0] + (flip ? -18 : 18), top[1] - 8, side, opts.appearance && opts.appearance.guardian, opts.time);
    if (w.casting) {
      // 吟唱魔法阵 + 读条 + 咒语名
      const c = SPELL_COLOR[w.casting.spell] || '#fff';
      ctx.strokeStyle = c; ctx.globalAlpha = 0.8; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(top[0], top[1] + 2, 12, 5, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
      const name = SPELL_NAME[w.casting.spell] || w.casting.spell;
      ctx.font = '7px monospace'; ctx.textAlign = 'center';
      const tw = ctx.measureText(name).width;
      ctx.fillStyle = 'rgba(11,14,26,.8)';
      ctx.fillRect(top[0] - tw / 2 - 3, top[1] - 52, tw + 6, 9);
      ctx.fillStyle = c;
      ctx.fillText(name, top[0], top[1] - 45);
      const full = w.casting.chantMs > 0 ? w.casting.chantMs / 1000 : (opts.chantFull || 12);
      const done = w.casting.progress != null
        ? Math.max(0, Math.min(1, w.casting.progress))
        : 1 - Math.min(1, w.casting.releaseIn / (full / 10));
      ctx.fillStyle = c;
      ctx.fillRect(top[0] - 10, top[1] - 40, 20 * done, 1.5);
    }
  }

  function star(ctx, x, y, color, time) {
    ctx.fillStyle = color;
    for (let i = 0; i < 3; i++) {
      const a = ((time || 0) / 200 + i * 2.1) % (Math.PI * 2);
      ctx.fillRect(x + Math.cos(a) * 9 - 1, y + Math.sin(a) * 3 - 1, 2, 2);
    }
  }
  function bubble(ctx, x, y, text, color) {
    ctx.fillStyle = 'rgba(11,14,26,.85)';
    ctx.fillRect(x - 5, y - 5, 10, 8);
    ctx.fillStyle = color; ctx.font = '6px monospace'; ctx.textAlign = 'center';
    ctx.fillText(text, x, y + 1);
  }
  function shieldBubble(ctx, x, y) {
    ctx.strokeStyle = 'rgba(168,236,255,.9)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, 17, Math.PI, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(46,125,255,.18)';
    ctx.beginPath(); ctx.arc(x, y, 17, Math.PI, Math.PI * 2); ctx.fill();
  }
  function guardianBlob(ctx, x, y, side, guardian, time, charging = false) {
    const id = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'].includes(guardian) ? guardian : 'deer';
    const item = imageFor(`/games/wizard/sprites/guardian-${id}.png`);
    if (item) {
      ctx.save(); ctx.translate(Math.round(x), Math.round(y));
      if (side === 'right') ctx.scale(-1, 1);
      const frame = charging ? 2 : Math.floor((time || 0) / 400) % 2;
      ctx.drawImage(item.image, frame * 48, 0, 48, 32, -24, -20, 48, 32);
      ctx.restore(); return;
    }
    // 图片未就绪时用像素兽爪印临时顶替（不再用柔边椭圆）。
    paintSpellShape(ctx, 'guardian', x, y, { size: 1.1, time, dir: side === 'right' ? -1 : 1, color: '#d8e2f0' });
  }

  function drawSample(ctx, motion, x, y, angle = 0, scale = 1, socket, flip = false) {
    const item = motion && imageFor(motion.url);
    if (!item) return false;
    const smooth = motion.sampling === 'smooth';
    ctx.save(); ctx.translate(smooth ? x : Math.round(x), smooth ? y : Math.round(y)); ctx.rotate(angle);
    ctx.imageSmoothingEnabled = smooth;
    if (flip) ctx.scale(-1, 1);
    if (motion.mirror) ctx.scale(-1, 1);
    ctx.scale(scale, scale);
    if (socket) ctx.translate(motion.mirror ? socket[0] : -socket[0], -socket[1]);
    ctx.drawImage(item.image, ...motion.rect, ...motion.draw);
    ctx.restore();
    return true;
  }
  function drawHandpaintedLights(ctx, projectiles, effects) {
    const sources = projectiles.filter(item => item.spell === 'fireball').map(item =>
      ({ motion: item.motion, screen: item.screen, radius: 42, energy: .8 + Math.sin(item.ageMs / 80) * .1 }));
    for (const effect of effects) {
      if (effect.suppressMainEffect || effect.replacedBySpell
        || !['fireball', 'blast'].includes(effect.spell) || !['cast', 'impact', 'blocked'].includes(effect.stage)) continue;
      sources.push({ motion: effect.motion, screen: effect.contactScreen || effect.fromScreen,
        radius: effect.spell === 'blast' ? 100 : 66,
        energy: Math.max(0, 1 - effect.time / Math.max(1, effect.life)) });
    }
    for (const source of sources) {
      if (source.motion?.artStyle !== 'handpainted' || !source.screen) continue;
      const [x, y] = source.screen;
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, source.radius);
      if (!gradient?.addColorStop) continue;
      gradient.addColorStop(0, `rgba(255,214,116,${source.energy * .18})`);
      gradient.addColorStop(.4, `rgba(255,139,40,${source.energy * .08})`);
      gradient.addColorStop(1, 'rgba(255,115,24,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = gradient;
      ctx.fillRect(x - source.radius, y - source.radius, source.radius * 2, source.radius * 2);
      ctx.restore();
    }
  }
  function fittedSource(motion) {
    const { fitOrigin, fitCorner } = motion.sockets || {};
    if (fitOrigin && fitCorner && fitCorner[0] > fitOrigin[0] && fitCorner[1] > fitOrigin[1]) {
      const [rootX, rootY] = motion.rootAnchor;
      const density = motion.pixelsPerUnit;
      return [rootX + fitOrigin[0] * density, rootY + fitOrigin[1] * density,
        (fitCorner[0] - fitOrigin[0]) * density, (fitCorner[1] - fitOrigin[1]) * density];
    }
    return motion.fitRect || [0, 0, ...motion.sourceSize];
  }
  function drawFittedSample(ctx, motion, bounds, fit = motion && fittedSource(motion)) {
    const item = motion && imageFor(motion.url);
    if (!item) return false;
    const [fitX, fitY, fitWidth, fitHeight] = fit;
    const [trimX, trimY, trimWidth, trimHeight] = motion.trim;
    const scaleX = bounds.width / fitWidth, scaleY = bounds.height / fitHeight;
    const left = bounds.left + (trimX - fitX) * scaleX;
    const top = bounds.top + (trimY - fitY) * scaleY;
    const width = trimWidth * scaleX, height = trimHeight * scaleY;
    ctx.save();
    ctx.imageSmoothingEnabled = motion.sampling === 'smooth';
    ctx.translate(left + (motion.mirror ? width : 0), top);
    if (motion.mirror) ctx.scale(-1, 1);
    ctx.drawImage(item.image, ...motion.rect, 0, 0, width, height);
    ctx.restore();
    return true;
  }
  function drawAnchoredFit(ctx, motion, socket, x, y, width, height, fit = fittedSource(motion)) {
    const [fitX, fitY, fitWidth, fitHeight] = fit;
    const [rootX, rootY] = motion.rootAnchor;
    const density = motion.pixelsPerUnit;
    return drawFittedSample(ctx, motion, {
      left: x - (rootX + socket[0] * density - fitX) * width / fitWidth,
      top: y - (rootY + socket[1] * density - fitY) * height / fitHeight,
      width, height,
    }, fit);
  }
  function drawFireZone(ctx, motion, x, y, radiusX) {
    const center = motion?.sockets?.groundCenter;
    if (!center) return false;
    const fit = fittedSource(motion);
    const width = 2 * radiusX;
    return drawAnchoredFit(ctx, motion, center, x, y, width, width * fit[3] / fit[2], fit);
  }
  function drawPaintedCone(ctx, motion, origin, center, rim) {
    if (motion?.artStyle !== 'handpainted' || motion.mirror) return false;
    const { fanOrigin, fanTip } = motion.sockets || {};
    if (!fanOrigin || !fanTip || fanTip[0] <= fanOrigin[0]) return false;
    const item = imageFor(motion.url);
    if (!item) return false;
    const span = fanTip[0] - fanOrigin[0];
    const [x, y] = origin;
    const [first, last] = [rim[0], rim.at(-1)];
    const [left, top, width, height] = motion.draw;
    ctx.save();
    ctx.beginPath(); ctx.moveTo(x, y);
    for (const point of rim) ctx.lineTo(...point);
    ctx.closePath(); ctx.clip();
    // The rim endpoints are sixty degrees apart, so their chord is as
    // long as the radius before the arena projection skews the fan.
    ctx.transform((center[0] - x) / span, (center[1] - y) / span,
      (first[0] - last[0]) / span, (first[1] - last[1]) / span, x, y);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(item.image, ...motion.rect, left - fanOrigin[0], top - fanOrigin[1], width, height);
    ctx.restore();
    return true;
  }
  function drawBodySpell(ctx, e, time) {
    const bounds = e.bodyBounds;
    const width = bounds.right - bounds.left + 14, height = bounds.bottom - bounds.top + 12;
    const left = bounds.left - 7, top = bounds.top - 6;
    if (e.motion?.artStyle === 'handpainted') {
      const center = (['frost', 'petrify'].includes(e.spell) || e.spell === 'dispel' && e.stage === 'impact')
        && e.motion.sockets?.bodyCenter;
      const painted = center
        ? drawAnchoredFit(ctx, e.motion, center, left + width / 2, top + height / 2, width, height)
        : drawFittedSample(ctx, e.motion, { left, top, width, height });
      if (painted) return;
    }
    const item = e.motion && imageFor(e.motion.url);
    if (item) {
      // The 48×56 inner art contains the complete shell/curtain, including its margins.
      // Independent axes fit the actual visible body envelope for every appearance.
      ctx.drawImage(item.image, e.motion.rect[0] + 8, e.motion.rect[1] + 4, 48, 56, left, top, width, height);
      return;
    }
    ctx.save(); ctx.translate(left + width / 2, top + height / 2); ctx.scale(width / 44, height / 54);
    paintSpellShape(ctx, e.spell, 0, 0, { size: 1, time: e.time || time, stage: e.stage });
    ctx.restore();
  }
  function drawSpellPhase(ctx, e, time) {
    const [x, y] = e.attach === 'wand' ? e.fromScreen || e.contactScreen : e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
    const progress = Number.isFinite(e.life) ? Math.min(1, e.time / Math.max(1, e.life)) : 0;
    const phaseScale = e.stage === 'cast' ? .45 + (e.intensity == null ? .35 : e.intensity * .35)
      : e.stage === 'status' ? ['slowT', 'bleed'].includes(e.stateKey) ? .65 : .8 : 1;
    const size = e.ground && e.radius > 0 ? Math.min(2, e.radius * .8) : phaseScale;
    if (e.suppressMainEffect) {
      box(ctx, x - 2, y - 2, 4, 4, '#fff2a3');
      box(ctx, x - 1, y - 1, 2, 2, '#ffffff');
      return;
    }
    if (e.spell === 'hellfire') {
      if (e.ground && e.radius > 0) {
        const radiusX = Math.abs(scenePoint(e.radius, 0)[0] - scenePoint(0, 0)[0]);
        if (drawFireZone(ctx, e.motion, x, y, radiusX)) return;
      }
      const burnContact = e.motion?.sockets?.burnContact;
      if (e.contactKind === 'burn' && burnContact) {
        const feet = scenePoint(e.at[0], e.at[1]);
        if (drawSample(ctx, e.motion, feet[0], feet[1], 0, size, burnContact)) return;
      }
    }
    if (e.spell === 'blast' && e.ground && ['impact', 'end', 'expire'].includes(e.stage)) {
      const bounds = e.blastBodyBounds || e.bodyBounds;
      const bodyWidth = bounds ? bounds.right - bounds.left : 48;
      const bodyHeight = bounds ? bounds.bottom - bounds.top : 96;
      const origin = scenePoint(0, 0), rim = scenePoint(e.radius || 1.5, 0);
      const width = Math.max(bodyWidth * 1.85, Math.abs(rim[0] - origin[0]) * 2.4);
      const height = Math.max(bodyHeight * .95, width * .82);
      const left = x - width / 2, top = y - height + 4;
      if (e.motion?.artStyle === 'handpainted' && drawFittedSample(ctx, e.motion, { left, top, width, height })) return;
      const item = e.motion && imageFor(e.motion.url);
      if (item) {
        ctx.drawImage(item.image, e.motion.rect[0] + 2, e.motion.rect[1] + 2, 60, 60, left, top, width, height);
      } else {
        ctx.save(); ctx.translate(x, y + 4); ctx.scale(width / 60, height / 60);
        paintSpellShape(ctx, 'blast', 0, -30, { size: 1, time: e.time || time, stage: e.stage, progress });
        ctx.restore();
      }
      return;
    }
    const frostCoat = e.spell === 'frost' && e.stateKey === 'slowT' && e.motion?.sockets?.bodyCenter;
    const stoneCoat = e.spell === 'petrify' && e.stateKey === 'petrify' && e.motion?.sockets?.bodyCenter;
    if (e.bodyBounds && (frostCoat || stoneCoat || ['shield', 'dispel'].includes(e.spell)) && e.attach !== 'wand') {
      drawBodySpell(ctx, e, time);
      return;
    }
    if (e.spell === 'fireball' && e.stage === 'impact' && e.motion?.artStyle === 'handpainted'
      && drawSample(ctx, e.motion, x, y, e.angle || 0, size)) return;
    if (e.spell === 'fireball' && e.stage === 'impact' && visual) {
      const frame = optsAssetMode(ctx) === 'formal' ? visual.formalFireballFrame('impact', progress) : visual.fireballFrame('impact', progress);
      const item = imageFor(frame.atlas);
      if (item) {
        ctx.drawImage(item.image, frame.index * 96, 0, 96, 96, Math.round(x - frame.pivot[0]), Math.round(y - frame.pivot[1]), 96, 96);
        return;
      }
    }
    let socket;
    if (e.attach === 'wand') socket = e.motion?.sockets?.castContact;
    if (e.contactKind && e.motion?.sockets?.fitOrigin) socket = e.motion.sockets.contact;
    if (drawSample(ctx, e.motion, x, y, e.angle || 0, size, socket, e.flipContact)) return;
    // The same spell silhouette remains identifiable when an atlas group fails.
    const scale = e.stage === 'impact' ? .8 + progress * .8 : e.stage === 'end' || e.stage === 'expire' ? 1.1 + progress * .5 : phaseScale;
    paintSpellShape(ctx, e.spell, x, y, { size: scale, time: e.time || time, color: e.color, dir: e.side === 'right' ? -1 : 1, ang: e.angle || 0, stage: e.stage, progress });
    if (e.stage === 'blocked') {
      ctx.strokeStyle = '#cdeaff'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, y, 6 + progress * 14, -.9, .9); ctx.stroke();
    }
  }
  function drawEffects(ctx, fx, time) {
    for (const e of fx) {
      if (e.replacedBySpell) continue;
      const life = e.life > 0 ? e.life : 1;
      const k = Math.max(0, Math.min(1, (e.time || 0) / life));
      if (k >= 1) continue;
      const fade = Math.max(0, 1 - k);
      ctx.globalAlpha = fade;
      const color = e.color || '#ffffff';
      if (e.type === 'spell-phase') {
        drawSpellPhase(ctx, e, time);
      } else if (e.type === 'clash-end') {
        drawSpellPhase(ctx, e, time);
        if (e.geometry) for (const beam of Object.values(e.geometry.beams)) {
          const [x, y] = beam.fromScreen, [mx, my] = e.geometry.meetingScreen;
          ctx.strokeStyle = SPELL_COLOR[beam.spell]; ctx.lineWidth = 2 * fade;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(lerp(mx, x, k), lerp(my, y, k)); ctx.stroke();
        }
      } else if (e.type === 'fireball-cast') {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        paintSpellShape(ctx, 'fireball', x + (e.contactScreen ? 0 : e.side === 'right' ? -14 : 14), y - (e.contactScreen ? 0 : 26), { size: 0.7, time, dir: e.side === 'right' ? -1 : 1, color });
      } else if (e.type === 'fireball-flight') {
        const from = Array.isArray(e.from) ? e.from : [0, 0];
        const to = Array.isArray(e.to) ? e.to : from;
        const p = Math.max(0, Math.min(1, (e.time || 0) / life));
        const logical = [lerp(from[0], to[0], p), lerp(from[1], to[1], p)];
        let [x, y] = scenePoint(logical[0], logical[1]);
        // 炎弹从施法者杖尖离手：逻辑起点仍保留在事件里，像素偏移只属于绘制层。
        if (p < 0.999) { const dir = to[0] >= from[0] ? 1 : -1; x += dir * 14; y -= 26; }
        const frame = visual && typeof visual.fireballFrame === 'function'
          ? (optsAssetMode(ctx) === 'formal' ? visual.formalFireballFrame('flight', p) : visual.fireballFrame('flight', p)) : { atlas: '/games/wizard/sprites/spell-fireball-hd.png', index: Math.min(7, Math.floor(p * 8)), pivot: [32, 32] };
        const item = imageFor(frame.atlas);
        if (item) {
          ctx.drawImage(item.image, frame.index * 64, 0, 64, 64, Math.round(x - frame.pivot[0]), Math.round(y - frame.pivot[1]), 64, 64);
        } else {
          paintSpellShape(ctx, 'fireball', x, y, { size: 1.4, time, dir: to[0] >= from[0] ? 1 : -1, color });
        }
      } else if (e.type === 'fireball-impact') {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        if (e.motion?.artStyle === 'handpainted' && drawSample(ctx, e.motion, x, y)) continue;
        const frame = visual && typeof visual.fireballFrame === 'function'
          ? (optsAssetMode(ctx) === 'formal' ? visual.formalFireballFrame('impact', k) : visual.fireballFrame('impact', k)) : { atlas: '/games/wizard/sprites/impact-fireball-hd.png', index: Math.min(5, Math.floor(k * 6)), pivot: [48, 64] };
        const item = imageFor(frame.atlas);
        if (item) {
          ctx.drawImage(item.image, frame.index * 96, 0, 96, 96, Math.round(x - frame.pivot[0]), Math.round(y - frame.pivot[1]), 96, 96);
        } else {
          paintSpellShape(ctx, 'fireball', x, y, { size: 2.2, time, dir: 1, color });
        }
      } else if (e.type === 'beam') {
        const from = Array.isArray(e.from) ? e.from : (Array.isArray(e.at) ? e.at : [0, 0]);
        const to = Array.isArray(e.to) ? e.to : from;
        const [x0, y0] = e.fromScreen || scenePoint(from[0], from[1]);
        const [x1, y1] = e.toScreen || e.contactScreen || scenePoint(to[0], to[1]);
        if (e.spell === 'shadowblade' && !e.motion?.sockets?.beamStart) {
          // Beam hit timing stays at the engine release boundary. Only the knife group
          // travels cosmetically along that already-resolved segment.
          const travel = Math.min(1, .12 + k * 2.8);
          const angle = Math.atan2(y1 - y0, x1 - x0);
          const x = lerp(x0, x1, travel), y = lerp(y0, y1, travel);
          if (!drawSample(ctx, e.motion, x, y, angle, .8)) {
            paintSpellShape(ctx, e.spell, x, y, { size: .8, time, ang: angle, stage: 'flight' });
          }
          continue;
        }
        const texture = e.motion && imageFor(e.motion.url);
        if (texture) {
          ctx.save(); ctx.translate(x0, y0); ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
          if (e.motion.artStyle === 'handpainted') {
            // Map the calibrated source span onto the existing flight endpoints.
            // Tight atlas packing must never be sampled like a legacy 64px cell.
            const motion = e.motion;
            const { beamStart, beamEnd } = motion.sockets || {};
            const calibrated = beamStart && beamEnd && beamEnd[0] > beamStart[0];
            const density = motion.pixelsPerUnit;
            const [rootX, rootY] = motion.rootAnchor;
            const [fitX, , fitWidth] = calibrated
              ? [rootX + beamStart[0] * density, 0, (beamEnd[0] - beamStart[0]) * density]
              : fittedSource(motion);
            const [trimX, trimY, trimWidth, trimHeight] = motion.trim;
            const along = Math.hypot(x1 - x0, y1 - y0) / fitWidth;
            const across = 1 / density;
            const left = (trimX - fitX) * along;
            const width = trimWidth * along;
            ctx.imageSmoothingEnabled = motion.sampling === 'smooth';
            if (motion.mirror) { ctx.translate(left + width, 0); ctx.scale(-1, 1); }
            ctx.drawImage(texture.image, ...motion.rect, motion.mirror ? 0 : left,
              (trimY - rootY) * across - (calibrated ? beamStart[1] : 0), width, trimHeight * across);
          } else {
            // Keep the pixel beam's central strip and original endpoint mapping.
            ctx.drawImage(texture.image, e.motion.rect[0] + 8, e.motion.rect[1] + 20, 48, 24,
              0, -9, Math.max(1, Math.hypot(x1 - x0, y1 - y0)), 18);
          }
          ctx.restore();
          continue;
        }
        ctx.strokeStyle = 'rgba(255,255,255,.7)';
        ctx.lineWidth = Math.max(2, 4 - k * 2);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, 2.4 - k * 1.2);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        if (e.spell) paintSpellShape(ctx, e.spell, x1, y1, { size: 1.2, time, dir: x1 >= x0 ? 1 : -1, color });
        ctx.globalAlpha = fade;
      } else if (e.type === 'cone') {
        if (e.polygon) {
          const ground = e.rangeGroundPolygon || e.polygon;
          ctx.fillStyle = color; ctx.globalAlpha = fade * .045;
          ctx.beginPath(); ctx.moveTo(...ground[0]);
          for (const point of ground.slice(1)) ctx.lineTo(...point);
          ctx.closePath(); ctx.fill();
          ctx.globalAlpha = fade;
          const origin = e.originScreen || e.fromScreen || e.polygon[0];
          const rim = e.polygon.slice(1);
          const center = e.centerScreen || rim[Math.floor(rim.length / 2)];
          if (drawPaintedCone(ctx, e.motion, origin, center, rim)) continue;
          const travel = .18 + Math.min(1, k * 1.5) * .82;
          const x = lerp(origin[0], center[0], travel), y = lerp(origin[1], center[1], travel);
          const angle = Math.atan2(center[1] - origin[1], center[0] - origin[0]);
          if (!drawSample(ctx, e.motion, x, y, angle, .9)) paintSpellShape(ctx, e.spell, x, y, { size: 1.5, time, ang: angle, color });
          continue;
        }
        const from = Array.isArray(e.from) ? e.from : [0, 0];
        const [x, y] = e.fromScreen || scenePoint(from[0], from[1]);
        const ang = e.toScreen && e.fromScreen ? Math.atan2(e.toScreen[1] - y, e.toScreen[0] - x) : e.ang || 0;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 26, ang - 0.5, ang + 0.5); ctx.stroke();
        ctx.globalAlpha = fade * 0.35;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang - 0.5) * 26, y + Math.sin(ang - 0.5) * 14);
        ctx.lineTo(x + Math.cos(ang + 0.5) * 26, y + Math.sin(ang + 0.5) * 14);
        ctx.closePath(); ctx.fill();
        ctx.globalAlpha = fade;
        if (e.spell) paintSpellShape(ctx, e.spell, x + Math.cos(ang) * 20, y + Math.sin(ang) * 10, { size: 1.2, time, dir: 1, color });
      } else if (e.type === 'self') {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        if (e.motion || e.bodyBounds) { drawSpellPhase(ctx, e, time); continue; }
        ctx.fillStyle = color;
        for (let i = 0; i < 12; i++) {
          const a = i * 0.5236;
          const rr = 6 + k * 16;
          ctx.fillRect(Math.round(x + Math.cos(a) * rr) - 1, Math.round(y + 3 + Math.sin(a) * rr * 0.5) - 1, 2, 2);
        }
        if (e.spell) paintSpellShape(ctx, e.spell, x, y - 6, { size: 1.3, time, dir: 1, color });
      } else if (e.type === 'burst') {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        const rr = 5 + k * 14;
        for (let i = 0; i < 10; i++) {
          const a = i * 0.6283 + k * 1.4;
          const d = rr * (0.45 + (i % 3) * 0.3);
          ctx.fillStyle = i % 3 === 0 ? '#ffffff' : color;
          ctx.fillRect(Math.round(x + Math.cos(a) * d) - 1, Math.round(y + Math.sin(a) * d * 0.7) - 1, 2, 2);
        }
        if (e.spell) paintSpellShape(ctx, e.spell, x, y - 2, { size: 0.8, time, dir: 1, color });
      } else if (e.type === 'text') {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        ctx.fillStyle = color;
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(e.text, Math.round(x), Math.round(y - 30 - k * 14 + (e.dy || 0)));
      } else if (e.type === 'shape' && e.spell) {
        const [x, y] = e.contactScreen || e.fromScreen || scenePoint(e.at[0], e.at[1]);
        paintSpellShape(ctx, e.spell, x, y, { size: e.size || 1, time, dir: 1, color });
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawProjectiles(ctx, list, appearances, time, guardians = []) {
    const fireballProgress = (p) => {
      if (Number.isFinite(p.progress)) return Math.max(0, Math.min(1, p.progress));
      // engine view 已提供 rangeLeft；炎弹的配置射程是 12 格，按剩余寿命得到方向无关的 0→1 进度。
      if (Number.isFinite(p.rangeLeft)) return Math.max(0, Math.min(1, 1 - p.rangeLeft / 12));
      const ownerStart = p.owner === 'opponent' ? [15, 3] : [3, 3];
      const target = p.owner === 'opponent' ? [3, 3] : [15, 3];
      const dx = target[0] - ownerStart[0], dy = target[1] - ownerStart[1];
      const len2 = dx * dx + dy * dy || 1;
      const t = ((p.pos[0] - ownerStart[0]) * dx + (p.pos[1] - ownerStart[1]) * dy) / len2;
      return Math.max(0, Math.min(1, t));
    };
    for (const p of list) {
      const [x, y] = p.screen || scenePoint(p.pos[0], p.pos[1]);
      if (p.spell === 'guardian') {
        if (p.id != null && guardians.some(item => item.state === 'charge' && item.entityId === p.id)) continue;
        const seat = p.ownerSeat || (p.owner === 'me' ? 'a' : 'b');
        const a = appearances && appearances[seat];
        guardianBlob(ctx, x, y, p.owner === 'me' ? 'left' : 'right', a && a.guardian, time, true);
        continue;
      }
      const size = Math.max(0.7, Math.min(1.8, (p.radius * 26) / 7));
      const vx = p.vel[0] || 0, vy = p.vel[1] || 0;
      const origin = scenePoint(0, 0);
      const next = scenePoint(vx, vy);
      const velocity = p.screenVelocity || (activeProject === projectPoint && visual?.projectVector
        ? visual.projectVector([vx, vy]) : [next[0] - origin[0], next[1] - origin[1]]);
      const angle = Number.isFinite(p.flightAngle) ? p.flightAngle : Math.atan2(velocity[1], velocity[0]);
      if (p.motion?.artStyle === 'handpainted' && drawSample(ctx, p.motion, x, y, angle, 1, p.motion.sockets?.flightTip)) continue;
      if (p.spell !== 'fireball' && p.motion && drawSample(ctx, p.motion, x, y, angle, Math.max(.55, Math.min(1.3, size)))) continue;
      if (p.spell === 'fireball') {
        const progress = Number.isFinite(p.ageMs) ? (p.ageMs % 480) / 480 : fireballProgress(p);
        const frame = visual && typeof visual.fireballFrame === 'function'
          ? (optsAssetMode(ctx) === 'formal' ? visual.formalFireballFrame('flight', progress) : visual.fireballFrame('flight', progress)) : { atlas: '/games/wizard/sprites/spell-fireball-hd.png', index: Math.min(7, Math.floor(progress * 8)), pivot: [32, 32] };
        const item = imageFor(frame.atlas);
        if (item) {
          ctx.save();
          ctx.translate(Math.round(x), Math.round(y));
          ctx.rotate(angle);
          ctx.drawImage(item.image, frame.index * 64, 0, 64, 64,
            -frame.pivot[0], -frame.pivot[1], 64, 64);
          ctx.restore();
        }
        else paintSpellShape(ctx, p.spell, x, y, { size, time, dir: vx >= 0 ? 1 : -1, ang: angle });
        continue;
      }
      // 拖尾：3 个渐暗方块（像素风，不再用柔边圆）。
      for (let i = 1; i <= 3; i++) {
        const origin = scenePoint(p.pos[0], p.pos[1]);
        const tail = scenePoint(p.pos[0] - vx * 0.02 * i, p.pos[1] - vy * 0.02 * i);
        const tx = x + tail[0] - origin[0], ty = y + tail[1] - origin[1];
        ctx.fillStyle = i === 1 ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.28)';
        ctx.fillRect(Math.round(tx) - 1, Math.round(ty) - 1, 2, 2);
      }
      ctx.save(); ctx.translate(x, y); ctx.rotate(angle);
      paintSpellShape(ctx, p.spell, 0, 0, { size, time: p.ageMs == null ? time : p.ageMs, dir: 1, ang: 0 });
      ctx.restore();
    }
  }

  function drawZones(ctx, list, time) {
    for (const z of list) {
      const [x, y] = z.screen || scenePoint(z.center[0], z.center[1]);
      const origin = scenePoint(0, 0), rim = scenePoint(z.radius, 0), depth = scenePoint(0, z.radius);
      const r = Math.max(1, Math.abs(rim[0] - origin[0])), ry = Math.max(1, Math.abs(depth[1] - origin[1]));
      if (z.spell === 'hellfire' && drawFireZone(ctx, z.motion, x, y, r)) continue;
      ctx.strokeStyle = z.spell === 'hellfire' ? 'rgba(255,143,53,.65)' : 'rgba(255,106,65,.65)';
      ctx.fillStyle = z.spell === 'hellfire' ? 'rgba(159,50,45,.15)' : 'rgba(155,51,41,.1)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(x, y, r, ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (z.spell === 'hellfire') {
        const stagedPaint = activeSelection?.artStyle === 'handpainted' && activeSelection.spells?.hellfire?.stages;
        if (stagedPaint && drawSample(ctx, z.motion, x, y - 10, 0, 1.1)) continue;
        if (z.motion && !stagedPaint) {
          let painted = false;
          for (let i = 0; i < 5; i++) {
            const angle = i * Math.PI * 2 / 5;
            painted = drawSample(ctx, z.motion, x + Math.cos(angle) * r * .48, y + Math.sin(angle) * ry * .48 - 10,
              0, .65 + .1 * Math.sin(z.ageMs / 170 + i)) || painted;
          }
          if (painted) continue;
        }
        // 火海边缘的火星（方块）+ 三簇火舌（形状画笔）。
        for (let i = 0; i < 10; i++) {
          const a = i * 0.6283 + time / 500;
          const rr = r * (0.35 + 0.5 * ((i % 3) / 2));
          ctx.fillStyle = i % 2 ? 'rgba(255,122,26,.55)' : 'rgba(255,224,102,.45)';
          ctx.fillRect(Math.round(x + Math.cos(a) * rr) - 2, Math.round(y + Math.sin(a) * rr * 0.55 - 3 + Math.sin(time / 120 + i) * 2), 4, 5);
        }
        for (let i = 0; i < 3; i++) {
          const a = i * 2.09 + time / 900;
          paintSpellShape(ctx, 'hellfire', x + Math.cos(a) * r * 0.45, y + Math.sin(a) * r * 0.25 - 2, { size: 1.1, time, dir: 1 });
        }
      } else {
        // 爆燃咒：地面像素影子 + 抛物线上的落点火星。
        for (let i = -2; i <= 2; i++) {
          const w = r * (0.9 - Math.abs(i) * 0.18);
          ctx.fillStyle = i === 0 ? 'rgba(255,59,59,.35)' : 'rgba(11,14,26,.35)';
          ctx.fillRect(Math.round(x - w), Math.round(y + i * 3), Math.max(2, Math.round(w * 2)), 2);
        }
        const ground = z.flightGroundScreen || [x, y];
        ctx.fillStyle = 'rgba(11,14,26,.45)'; ctx.beginPath(); ctx.ellipse(ground[0], ground[1], 5, 2, 0, 0, Math.PI * 2); ctx.fill();
        const screen = z.flightScreen || [x, y - Math.max(0, Math.min(60, (z.landsIn || 0) * 60)) - 4];
        if (!drawSample(ctx, z.motion, screen[0], screen[1], 0, .75)) paintSpellShape(ctx, z.spell, screen[0], screen[1], { size: 1.4, time: z.ageMs || time, dir: 1 });
      }
    }
  }

  function drawClash(ctx, clash, time) {
    if (!clash) return;
    const [x0, y0] = clash.geometry?.meetingScreen || scenePoint(9, 3);
    if (clash.geometry?.beams) {
      for (const [seat, beam] of Object.entries(clash.geometry.beams)) {
        const strength = Math.max(0, clash.total?.[seat] || 0);
        ctx.strokeStyle = SPELL_COLOR[beam.spell] || '#d9eeff'; ctx.lineWidth = 2 + Math.min(3, strength / 3);
        ctx.beginPath(); ctx.moveTo(...beam.fromScreen); ctx.lineTo(x0, y0); ctx.stroke();
        const flow = (time / 320 + strength * .07) % 1;
        ctx.fillStyle = SPELL_COLOR[beam.spell] || '#d9eeff';
        ctx.fillRect(lerp(beam.fromScreen[0], x0, flow) - 1, lerp(beam.fromScreen[1], y0, flow) - 1, 2 + Math.min(2, strength / 4), 2);
        ctx.strokeStyle = '#f4fcff'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(...beam.fromScreen); ctx.lineTo(x0, y0); ctx.stroke();
      }
    } else {
      ctx.strokeStyle = 'rgba(92,200,255,.85)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(x0 - 60, y0); ctx.lineTo(x0 + 60, y0); ctx.stroke();
    }
    const pulse = 1 + Math.sin(time / 65) * .2;
    // 交点光球用方块叠出，避免柔边圆。
    ctx.fillStyle = '#ffd84a';
    ctx.fillRect(Math.round(x0) - 3 * pulse, Math.round(y0) - 3 * pulse, 6 * pulse, 6 * pulse);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(Math.round(x0) - 1, Math.round(y0) - 1, 2, 2);
    // 角力条（顶部中间，替代倒计时）
    const total = Math.max(1, clash.myTotal + clash.oppTotal);
    const w = 120, left = (RAW_W - w) / 2;
    ctx.fillStyle = 'rgba(11,14,26,.8)'; ctx.fillRect(left, 10, w, 8);
    ctx.fillStyle = '#5cc8ff'; ctx.fillRect(left, 10, (w * clash.myTotal) / total, 8);
    ctx.fillStyle = '#ff3b3b'; ctx.fillRect(left + (w * clash.myTotal) / total, 10, w - (w * clash.myTotal) / total, 8);
    ctx.strokeStyle = '#ffe066'; ctx.strokeRect(left, 10, w, 8);
    ctx.fillStyle = '#e6fbff'; ctx.font = '7px monospace'; ctx.textAlign = 'center';
    ctx.fillText(`角力 第 ${clash.round} / 5 回合`, RAW_W / 2, 27);
  }

  function drawGuardians(ctx, guardians, time, display) {
    for (const guardian of guardians || []) {
      const [x, y] = guardian.screen;
      const side = guardian.ownerSeat === (display?.left || 'a') ? 'left' : 'right';
      const alpha = guardian.state === 'form' ? Math.min(1, .15 + guardian.ageMs / 300)
        : guardian.state === 'end' ? Math.max(0, 1 - guardian.ageMs / 360) : 1;
      ctx.save(); ctx.globalAlpha = alpha;
      const facingLeft = guardian.state === 'charge' ? Math.cos(guardian.angle) < 0 : side === 'right';
      ctx.translate(x, y);
      if (facingLeft) ctx.scale(-1, 1);
      const angle = guardian.state === 'charge' ? Math.atan2(Math.sin(guardian.angle), Math.abs(Math.cos(guardian.angle))) : 0;
      if (!drawSample(ctx, guardian.motion, 0, 0, angle)) guardianBlob(ctx, 0, 0, 'left', guardian.guardianId, guardian.ageMs || time, guardian.state === 'charge');
      if (guardian.state === 'intercept') {
        ctx.strokeStyle = '#ebfcff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, -8, 9 + guardian.ageMs / 25, -.9, .9); ctx.stroke();
      }
      ctx.restore();
      if (guardian.charges > 0 && ['form', 'guard', 'intercept'].includes(guardian.state)) {
        ctx.fillStyle = '#deffff';
        for (let i = 0; i < guardian.charges; i++) ctx.fillRect(Math.round(x - 3 + i * 5), Math.round(y + 8), 3, 2);
      }
    }
  }

  // ------------------------------------------------------------
  // 画内 HUD 与命中边缘光
  // 咒语图标始终在画内，窄屏用画外 DOM 显示双方状态和字幕。
  // ------------------------------------------------------------
  const HUD_SPELL_SIZE = 24;
  const HUD_SPELL_INSET = 2;

  // 战场手绘特效的辨识轮廓，按 24×24 图标独立构图。每层依次给出颜色、线宽、轮廓。
  // 轮廓首项是起点，随后用 2、4 或 6 个数字表示直线、二次曲线或三次曲线。
  const HUD_SPELL_ART = {
    // 昏雷：紫红色岔电，中间保留一根亮芯。
    stun: [
      ['#78298e', 0, [[12, 3], [18, 3], [14, 9], [20, 8], [11, 21], [12, 14], [4, 17], [9, 11], [6, 10]]],
      ['#fc78e7', 2, [[8, 16], [11, 12], [8, 11], [13, 5]], [[13, 12], [19, 11], [17, 15]]],
      ['#fff0fc', 0, [[14, 3], [17, 3], [13, 10], [18, 9], [10, 21], [12, 13], [8, 14]]],
    ],
    // 缴杖：横斜的法杖被橙红束线卷走。
    disarm: [
      ['#8e341c', 2, [[4, 7], [5, 3, 10, 4], [18, 7, 21, 12], [21, 16, 18, 18]]],
      ['#8c593b', 0, [[4, 17], [15, 7], [18, 7], [17, 10], [6, 20]]],
      ['#ffe3ae', 1.25, [[5, 18], [16, 8]]],
      ['#f39b47', 0, [[16, 3], [20, 4], [21, 7], [17, 10], [14, 8], [14, 6]]],
      ['#fff4bb', 0, [[17, 4], [19, 5], [17, 8], [15, 7]]],
      ['#ff8341', 1.6, [[3, 12], [3, 7, 11, 9], [21, 12, 19, 16], [17, 19, 12, 16]]],
    ],
    // 痒笑：翘起的粉色羽毛。
    tickle: [
      ['#922856', 0, [[4, 20], [5, 16, 8, 13], [6, 13], [9, 5, 20, 3], [21, 10, 16, 16], [16, 13], [13, 18, 7, 19]]],
      ['#ef6baf', 0, [[7, 17], [10, 14], [8, 14], [10, 6, 20, 3], [19, 11, 15, 14], [15, 11], [12, 17, 7, 17]]],
      ['#ffddf2', 1.4, [[4, 21], [9, 14, 16, 7]], [[10, 14], [10, 11]], [[12, 12], [16, 12]]],
      ['#ffe6f5', 0, [[5, 4], [6, 6], [8, 7], [6, 8], [5, 10], [4, 8], [2.6, 7], [4, 6]]],
    ],
    // 炎弹：热白火球与斜向拖尾。
    fireball: [
      ['#ad391b', 0, [[3, 21], [6, 16, 10, 13], [5, 14], [9, 10, 13, 8], [14, 3, 18, 3], [22, 4, 21, 10], [19, 17, 12, 17]]],
      ['#fb7130', 0, [[4, 19], [13, 11], [14, 6, 18, 5], [21, 6, 18, 12], [16, 15, 11, 15]]],
      ['#ffc657', 0, [[8, 16], [14, 10], [15, 4, 19, 5], [23, 7, 18, 12], [16, 14, 12, 13]]],
      ['#fff5c2', 0, [[14, 10], [15, 7, 18, 6], [20, 7, 18, 10], [16, 12, 14, 10]], [[4, 13], [8, 11], [6, 14]]],
    ],
    // 霜冻：一枚带灰紫切面的狭长冰锥。
    frost: [
      ['#5165a7', 0, [[4, 16], [7, 11], [20, 4], [17, 14], [10, 20], [4, 21]]],
      ['#88cced', 0, [[4, 16], [9, 11], [21, 3], [14, 15], [8, 19]]],
      ['#eaffff', 0, [[8, 14], [21, 3], [15, 12], [9, 17]], [[7, 5], [9, 8], [6, 11], [5, 8]], [[19, 15], [21, 17], [18, 19]]],
      ['#727bd1', 0, [[4, 16], [9, 17], [12, 16], [9, 20], [4, 21]]],
    ],
    // 裂风：单片象牙白风刃，两条玉绿色风纹。
    cleave: [
      ['#438e84', 1.2, [[3, 16], [7, 16, 11, 12]], [[4, 20], [9, 20, 13, 16]]],
      ['#70c7ad', 0, [[5, 21], [13, 17, 17, 11], [20, 7, 19, 3], [23, 7, 20, 14], [17, 19, 5, 21]]],
      ['#efffe5', 0, [[7, 20], [16, 14, 19, 7], [19, 5, 19, 3], [22, 7, 19, 13], [14, 19, 7, 20]]],
    ],
    // 护壁：蓝晶盾面、切面与挡击高光，在同一安全边距内绘制。
    shield: [
      ['#3785df', 0, [[12, 3], [20, 6], [20, 12], [19, 17, 12, 21], [5, 17, 4, 12], [4, 6]]],
      ['#183f87', 0, [[12, 5], [18, 7.5], [18, 12], [17, 16, 12, 19], [7, 16, 6, 12], [6, 7.5]]],
      ['#54b8ed', 0, [[12, 6], [16, 9], [16, 13], [12, 17], [8, 13], [8, 9]]],
      ['#a5eeff', 0, [[12, 6], [12, 11], [8, 13], [8, 9]], [[12, 11], [16, 9], [16, 13], [12, 17]]],
      ['#e7ffff', 1.2, [[5, 12], [5, 6.6], [12, 4], [18, 6.5]], [[7, 15], [12, 19.5], [16, 17]]],
    ],
    // 石缚：从脚下升起并彼此卡合的石柱。
    petrify: [
      ['#5e586a', 0, [[3, 19], [4, 12], [8, 10], [11, 12], [12, 6], [16, 4], [20, 7], [19, 14], [21, 16], [21, 20], [15, 21], [10, 19], [7, 21]]],
      ['#b4afa8', 0, [[4, 12], [8, 10], [11, 12], [9, 15], [4, 15]], [[12, 6], [16, 4], [20, 7], [16, 9], [12, 8]], [[12, 15], [16, 12], [21, 16], [16, 18]]],
      ['#817886', 0, [[16, 9], [20, 7], [19, 14], [16, 12]], [[9, 15], [11, 12], [12, 15], [10, 19], [7, 21], [7, 16]]],
      ['#ebe0cb', 1.15, [[5, 12], [8, 11], [10, 12]], [[13, 6], [16, 5], [18, 6]], [[13, 16], [16, 15], [17, 16]]],
    ],
    // 阻滞：由小到大、沿斜轴推进的紫色压力环。
    impede: [
      ['#6836a3', 2.5, [[5, 15], [2.5, 12, 4, 10], [7, 8, 9, 12]], [[9, 19], [4, 15, 8, 10], [12, 5, 15, 8]]],
      ['#ac5dec', 2.1, [[14, 20], [8, 18, 12, 10], [16, 3, 19, 5], [22.5, 7, 19, 15], [17, 20, 14, 20]]],
      ['#f5caff', 1.2, [[11, 15], [12, 9, 17, 6], [20, 4, 20, 9]], [[6, 16], [5, 13, 9, 10]], [[14, 18], [17, 16, 18, 13]]],
    ],
    // 噤声：靛蓝绳索束住嘴形，中央打结。
    silence: [
      ['#344a96', 0, [[3, 12], [7, 6, 12, 9], [16, 6, 21, 12], [17, 17, 12, 17], [7, 17, 3, 12]]],
      ['#8faff3', 1.45, [[4, 12], [9, 10, 12, 11], [17, 10, 20, 12]], [[5, 13], [12, 16, 19, 13]]],
      ['#121e50', 3, [[8, 7], [15, 17]], [[16, 7], [9, 17]]],
      ['#b7d6ff', 1.5, [[7, 7], [11, 10, 15, 17]], [[16, 7], [13, 12, 9, 17]]],
      ['#e1ecff', 0, [[12, 10], [14, 12], [12, 14], [10, 12]]],
    ],
    // 止咒令：通透的香槟金净化幕，边缘散为光点。
    dispel: [
      ['#956339', 0, [[4, 14], [6, 16, 9, 16], [12, 18, 17, 15], [20, 14, 20, 11], [20, 17, 17, 19], [9, 22, 4, 18]]],
      ['#eab665', 0, [[6, 17], [7, 8], [9, 5], [9, 18]], [[15, 18], [15, 6], [17, 8], [18, 16]]],
      ['#fff0ae', 1.6, [[4, 14], [4, 18, 10, 18], [18, 19, 20, 14]], [[7, 11], [10, 8, 16, 10]]],
      ['#fff7dd', 0, [[12, 3], [13, 5.5], [16, 6], [13, 7], [12, 9], [11, 7], [8, 6], [11, 5.5]], [[4, 8], [5, 10], [3, 11]], [[19, 5], [21, 7], [19, 8]]],
    ],
    // 乱舞：桃粉色双音符与节拍弧。
    dance: [
      ['#9b477d', 1.2, [[3, 11], [6, 7, 11, 7]], [[15, 20], [19, 19, 21, 16]]],
      ['#b3458e', 0, [[8, 7], [19, 4], [19, 14], [19, 18, 15, 18], [12, 18, 13, 15], [14, 13, 17, 14], [17, 8], [10, 10], [10, 17], [10, 20, 6, 21], [3, 21, 4, 18], [4, 16, 8, 16]]],
      ['#ff8bc6', 0, [[8, 6], [19, 3], [19, 13], [18, 16, 15, 16], [12, 16, 14, 14], [15, 13, 17, 13], [17, 7], [10, 9], [10, 16], [9, 19, 6, 19], [3, 19, 5, 17], [5, 16, 8, 16]]],
      ['#ffdbf4', 1.2, [[8.5, 7], [18, 4.5]]],
    ],
    // 碎裂：破开的冷白核心，四周有大小不同的飞片。
    shatter: [
      ['#699cda', 0, [[5, 9], [10, 6], [14, 7], [18, 11], [16, 16], [12, 18], [7, 16], [5, 13]], [[3, 16], [5, 17], [4, 21]], [[18, 16], [21, 19], [17, 20]]],
      ['#b5e6ff', 0, [[5, 10], [10, 7], [13, 9], [11, 12], [15, 14], [13, 17], [8, 16], [6, 13]], [[15, 9], [19, 9], [21, 12], [16, 13]], [[5, 3], [9, 5], [6, 7]], [[19, 3], [18, 7], [15, 6]]],
      ['#f6ffff', 0, [[7, 10], [11, 8], [10, 12], [13, 14], [10, 15], [7, 13]], [[18, 10], [21, 12], [17, 12]]],
    ],
    // 爆燃：白热爆心往上形成卷云，底部是横向冲击波。
    blast: [
      ['#aa3824', 0, [[3, 17], [7, 15], [4, 13, 7, 10], [8, 8, 10, 9], [9, 5, 12, 4], [17, 4, 16, 9], [20, 8, 21, 13], [19, 16], [21, 17], [20, 20, 12, 21], [4, 20, 3, 17]]],
      ['#f87f30', 0, [[4, 17], [8, 15], [6, 12, 9, 11], [10, 10, 11, 12], [10, 7, 13, 6], [16, 6, 15, 11], [19, 9, 19, 13], [17, 16], [20, 17], [15, 20, 6, 19]]],
      ['#ffd066', 0, [[7, 17], [10, 14], [9, 12], [12, 14], [13, 9], [15, 14], [17, 12], [16, 16], [18, 17], [14, 19, 7, 17]]],
      ['#fff6b5', 1.35, [[10, 17], [14, 16]], [[4, 20], [12, 22, 20, 20]]],
    ],
    // 无影刃：短、长两枚交错的银灰刀光。
    shadowblade: [
      ['#535885', 0, [[4, 6], [9, 8], [19, 17], [20, 20], [16, 19], [7, 12]], [[3, 20], [6, 14], [16, 5], [21, 3], [19, 9], [9, 19]]],
      ['#a3aad2', 0, [[4, 6], [9, 9], [19, 19], [16, 18], [8, 12]], [[4, 20], [7, 15], [17, 6], [21, 3], [17, 9], [8, 19]]],
      ['#f7f5ff', 0, [[4, 19], [11, 12], [21, 3], [17, 8], [8, 18]], [[5, 7], [10, 10], [17, 17], [15, 16]]],
      ['#e78191', 0, [[5, 4], [8, 4], [8, 6]], [[18, 12], [20, 11], [19, 14]]],
    ],
    // 守护兽召唤：由光凝成的灵兽头像，毛边带召唤微光。
    guardian: [
      ['#476f99', 0, [[4, 4], [10, 8], [14, 8], [20, 4], [19, 12], [21, 17], [16, 17], [12, 21], [8, 17], [3, 17], [5, 12]]],
      ['#a9dfef', 0, [[5, 5], [10, 9], [14, 9], [19, 5], [17, 12], [19, 16], [15, 16], [12, 20], [9, 16], [5, 16], [7, 12]]],
      ['#efffff', 0, [[7, 10], [12, 11], [17, 10], [15, 15], [12, 19], [9, 15]], [[11, 3], [13, 2.5], [14, 4], [12, 6]]],
      ['#31507e', 0, [[7, 12], [10, 13], [10, 15], [8, 14]], [[14, 13], [17, 12], [16, 14], [14, 15]], [[10, 16], [14, 16], [12, 18]]],
    ],
    // 倒悬：从上牵住一双倒挂靴的金钩。
    hang: [
      ['#94603c', 0, [[8, 8], [14, 8], [14, 12], [19, 12], [20, 16], [16, 19], [13, 19], [12, 16], [10, 21], [6, 21], [4, 19], [7, 16]]],
      ['#efb971', 0, [[8, 9], [11, 9], [11, 15], [9, 19], [6, 20], [5, 18], [8, 15]], [[12, 10], [14, 10], [14, 14], [18, 13], [19, 15], [16, 17], [13, 17]]],
      ['#ffeb9c', 1.6, [[12, 3], [12, 7, 10, 9], [7, 11, 6, 8]], [[6, 18], [8, 18]], [[15, 15], [17, 14]]],
      ['#fff4ce', 0, [[17, 5], [18, 7], [20, 7.5], [18, 8], [17, 10], [16, 8], [14, 7.5], [16, 7]]],
    ],
    // 魔焰：沿地面盘曲的暗红火蛇，卷起珊瑚色火沿。
    hellfire: [
      ['#8d2848', 0, [[3, 17], [6, 15], [4, 13, 6, 10], [7, 14, 11, 13], [12, 12, 10, 9], [9, 6, 14, 3], [13, 7, 17, 9], [21, 11, 18, 15], [21, 14], [21, 18, 17, 20], [7, 22, 3, 17]]],
      ['#c63b4d', 0, [[4, 17], [6, 16, 10, 16], [15, 15, 14, 12], [11, 10, 12, 7], [12, 10, 17, 11], [19, 13, 16, 16], [20, 15], [19, 19, 12, 20]]],
      ['#ff786b', 1.65, [[4, 17], [9, 19, 15, 17], [20, 15, 17, 12], [15, 10, 13, 9], [11, 7, 14, 4]]],
      ['#ffc7a8', 0, [[6, 16], [9, 17], [7, 18]], [[16, 7], [18, 6], [18, 8]]],
    ],
  };

  function paintHudSpell(ctx, spellId) {
    const layers = HUD_SPELL_ART[spellId];
    if (!Object.hasOwn(HUD_SPELL_ART, spellId)) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const layer of layers) {
      const [color, width] = layer;
      ctx.beginPath();
      for (let contourIndex = 2; contourIndex < layer.length; contourIndex++) {
        const contour = layer[contourIndex];
        ctx.moveTo(...contour[0]);
        for (let segmentIndex = 1; segmentIndex < contour.length; segmentIndex++) {
          const points = contour[segmentIndex];
          if (points.length === 2) ctx.lineTo(...points);
          else if (points.length === 4) ctx.quadraticCurveTo(...points);
          else ctx.bezierCurveTo(...points);
        }
        if (!width) ctx.closePath();
      }
      if (width) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
  }

  function focusDiamond(ctx, x, y, filled, color) {
    ctx.beginPath();
    ctx.moveTo(x, y - 2); ctx.lineTo(x + 2, y); ctx.lineTo(x, y + 2); ctx.lineTo(x - 2, y);
    ctx.closePath();
    if (filled) { ctx.fillStyle = color; ctx.fill(); } else { ctx.strokeStyle = '#697797'; ctx.lineWidth = 1; ctx.stroke(); }
  }
  function hudBar(ctx, x, y, w, h, ratio, color) {
    ctx.fillStyle = '#0b0e1a';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, y + 1, Math.max(0, Math.round((w - 2) * Math.max(0, Math.min(1, ratio)))), h - 2);
    ctx.fillStyle = '#343e63';
    ctx.fillRect(x, y, w, 1); ctx.fillRect(x, y + h - 1, w, 1);
    ctx.fillRect(x, y, 1, h); ctx.fillRect(x + w - 1, y, 1, h);
  }
  function drawFighterHud(ctx, fighter, name, x, right) {
    const hp = Math.max(0, Math.min(100, fighter.visualHp ?? fighter.hp));
    const focus = fighter.focus ?? 0;
    const width = 180;
    ctx.fillStyle = 'rgba(11,14,26,.85)';
    ctx.fillRect(x - 4, 3, width + 8, 32);
    ctx.font = 'bold 9px monospace';
    ctx.fillStyle = right ? '#ffe066' : '#e6fbff';
    ctx.textAlign = right ? 'right' : 'left';
    ctx.fillText(name || '', right ? x + width : x, 11);

    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = '#e6fbff';
    ctx.textAlign = 'left';
    ctx.fillText('生命值', x, 22);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(hp)}/100`, x + width, 22);
    hudBar(ctx, x + 38, 15, 95, 7, hp / 100, right ? '#ff3b3b' : '#2e7dff');

    ctx.fillStyle = '#e6fbff';
    ctx.textAlign = 'left';
    ctx.fillText('专注值', x, 33);
    ctx.textAlign = 'right';
    ctx.fillText(`${focus}/10`, x + width, 33);
    for (let i = 0; i < 10; i++) {
      focusDiamond(ctx, x + 40 + i * 10, 29, i < focus, right ? '#ff3b3b' : '#5cc8ff');
    }
  }
  function hudIcon(ctx, x, y, spell, time, casting) {
    const size = HUD_SPELL_SIZE;
    const inset = HUD_SPELL_INSET;
    const centerX = x + size / 2;
    ctx.fillStyle = 'rgba(11,14,26,.78)';
    ctx.fillRect(x, y, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + inset, y + inset, size - 2 * inset, size - 2 * inset);
    ctx.clip();
    ctx.translate(x, y);
    paintHudSpell(ctx, spell.id);
    ctx.restore();
    // 1px 像素边框（不用 strokeRect，保证边缘锐利）。
    ctx.fillStyle = '#343e63';
    ctx.fillRect(x, y, size, 1); ctx.fillRect(x, y + size - 1, size, 1);
    ctx.fillRect(x, y, 1, size); ctx.fillRect(x + size - 1, y, 1, size);
    if (spell.cooldown > 0) {
      ctx.fillStyle = 'rgba(11,14,26,.54)';
      ctx.fillRect(x + 1, y + 1, size - 2, size - 2);
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      const seconds = String(Math.ceil(spell.cooldown));
      ctx.save();
      ctx.strokeStyle = '#0b0e1a';
      ctx.lineWidth = 2;
      ctx.strokeText(seconds, centerX, y + size - 4);
      ctx.restore();
      ctx.fillStyle = '#e6fbff';
      ctx.fillText(seconds, centerX, y + size - 4);
    }
    if (casting && casting.spell === spell.id) {
      ctx.globalAlpha = 0.35 + 0.45 * (Math.sin(time / 100) * 0.5 + 0.5);
      ctx.fillStyle = SPELL_COLOR[spell.id] || '#ffe066';
      ctx.fillRect(x, y, size, 2); ctx.fillRect(x, y + size - 2, size, 2);
      ctx.fillRect(x, y, 2, size); ctx.fillRect(x + size - 2, y, 2, size);
      ctx.globalAlpha = 1;
    }
  }
  function drawSpellColumn(ctx, fighter, x, time) {
    const spells = fighter.spells;
    if (!spells?.length) return;
    const gap = 3;
    const levelGap = 4;
    // 对局记录按咒语顺序显示：本命三咒每级一个，旧回放每级两个。
    const perLevel = Math.ceil(spells.length / 3);
    const gaps = spells.length - 1;
    const height = spells.length * HUD_SPELL_SIZE + gaps * gap + Math.floor(gaps / perLevel) * levelGap;
    const top = Math.round((RAW_H - height) / 2);
    for (let i = 0; i < spells.length; i++) {
      const y = top + i * (HUD_SPELL_SIZE + gap) + Math.floor(i / perLevel) * levelGap;
      hudIcon(ctx, x, y, spells[i], time, fighter.casting);
    }
  }
  function drawHud(ctx, hud, view, time) {
    const edgeInset = 8;
    drawSpellColumn(ctx, view.me, edgeInset, time);
    drawSpellColumn(ctx, view.opponent, RAW_W - edgeInset - HUD_SPELL_SIZE, time);
    if (hud.spellsOnly) return;
    const game = view.game || {};
    const names = hud.names || {};
    drawFighterHud(ctx, view.me, names.left, 10, false);
    drawFighterHud(ctx, view.opponent, names.right, 450, true);
    // 顶部中：倒计时（角力时画布上已有角力条，不再叠倒计时）。
    if (!game.clash) {
      const left = Math.max(0, Math.ceil((game.timeLimit || 90) - (game.time || 0)));
      ctx.fillStyle = 'rgba(11,14,26,.78)';
      ctx.fillRect(RAW_W / 2 - 16, 4, 32, 15);
      ctx.fillStyle = '#ffe066';
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(left), RAW_W / 2, 16);
    }
    // 字幕：left/right 在各自血条下方，center 在画面上方 1/3 处；time < until 时显示。
    for (const c of hud.captions || []) {
      if (!c || !(time < c.until)) continue;
      const slot = c.slot === 'center' ? 'center' : c.slot === 'right' ? 'right' : 'left';
      let x = 10, y = 44, align = 'left', color = '#5cc8ff';
      if (slot === 'right') { x = 630; align = 'right'; color = '#ffb02e'; }
      else if (slot === 'center') { x = RAW_W / 2; y = Math.round(RAW_H / 3); align = 'center'; color = '#ffe066'; }
      ctx.font = '8px monospace'; ctx.textAlign = align;
      const w = ctx.measureText(c.text).width + 8;
      const bx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
      ctx.fillStyle = 'rgba(11,14,26,.78)';
      ctx.fillRect(Math.round(bx), y - 9, Math.round(w), 12);
      ctx.fillStyle = color;
      ctx.fillText(c.text, Math.round(x), y);
    }
  }
  function drawEdge(ctx, edge) {
    const life = edge.life > 0 ? edge.life : EDGE_LIFE;
    const a = Math.max(0, Math.min(1, 1 - (edge.time || 0) / life));
    if (a <= 0) return;
    ctx.globalAlpha = a;
    ctx.fillStyle = edge.color || '#ff3b3b';
    ctx.fillRect(0, 0, RAW_W, 2);
    ctx.fillRect(0, RAW_H - 2, RAW_W, 2);
    ctx.fillRect(0, 0, 2, RAW_H);
    ctx.fillRect(RAW_W - 2, 0, 2, RAW_H);
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------
  // 场景绘制：view 来自 WizardEngine.buildView(st, 'a')
  // 首行设一次整数倍变换，之后不得再有整体变换（固定镜头）。
  // ------------------------------------------------------------
  function drawScene(ctx, opts) {
    const { view, fx, time, flash } = opts;
    activeSelection = opts.assetSelection || null;
    try {
      paintScene(ctx, opts, view, fx, time, flash);
    } finally {
      activeSelection = null;
    }
  }
  function paintScene(ctx, opts, view, fx, time, flash) {
    const assetMode = opts.assetSelection ? modeFor(opts) : lockMode(ctx, opts);
    const k = opts.k || 1;
    const quality = opts.quality === 'low' ? 'low' : 'high';
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, RAW_W, RAW_H);
    const hallMode = drawHall(ctx, time, quality, assetMode.scene);
    // 旧背景和程序大厅的几何都以旧菱形原点绘制；只有横向资源成功时才切换到 WizardVisual.project。
    activeProject = opts.assetSelection || hallMode === 'horizontal' || hallMode === 'formal' ? projectPoint : proj;
    // 新横向资源成功时只画横向战台层；旧菱形地砖仅作为 legacy fallback。
    if (hallMode === 'formal') drawArena(ctx, time, hallMode);
    else if (hallMode === 'horizontal') drawArena(ctx, time, hallMode);
    else if (hallMode !== 'handpainted') drawTiles(ctx, time, proj);
    drawZones(ctx, view.game.zones, time);
    // 深度排序：远的先画（x+y 小）
    const actors = [
      { kind: 'w', data: view.me, side: 'left', key: view.me.pos[0] + view.me.pos[1] },
      { kind: 'w', data: view.opponent, side: 'right', key: view.opponent.pos[0] + view.opponent.pos[1] },
    ].sort((a, b) => a.key - b.key);
    const fallen = deaths.get(ctx) || {};
    deaths.set(ctx, fallen);
    // 八层顺序中的 shadows 与 actors 分离，避免角色覆盖远近阴影。
    for (const a of actors) drawShadow(ctx, a.data.pos[0], a.data.pos[1]);
    for (const a of actors) {
      if ((a.data.visualHp ?? a.data.hp) <= 0) { if (fallen[a.side] == null) fallen[a.side] = time; } else delete fallen[a.side];
      const sideMode = assetMode.wizard && assetMode.wizard[a.side] === 'formal' ? 'formal' : assetMode.wizard && assetMode.wizard[a.side];
      const appearanceSeat = view.display ? view.display[a.side] : (a.side === 'left' ? 'a' : 'b');
      drawWizard(ctx, a.data, a.side, { time, flash, chantFull: 12, assetMode: sideMode,
        appearance: opts.appearances && opts.appearances[appearanceSeat],
        assetSelection: opts.assetSelection,
        independentGuardians: Array.isArray(view.game.guardians),
        assetActor: opts.assetSelection && opts.assetSelection.actors[appearanceSeat],
        defeatProgress: Math.min(1, (a.data.action ? a.data.action.ageMs : time - fallen[a.side]) / 500) });
    }
    drawProjectiles(ctx, view.game.projectiles, opts.appearances, time, view.game.guardians);
    drawGuardians(ctx, view.game.guardians, time, view.display);
    drawEffects(ctx, pruneEffects(fx), time);
    drawHandpaintedLights(ctx, view.game.projectiles, fx);
    drawClash(ctx, view.game.clash, time);
    drawHallFront(ctx, hallMode);
    // 画内 HUD 与命中边缘光永远最后画：叠加在一切之上，且不改变固定镜头。
    if (opts.hud) drawHud(ctx, opts.hud, view, time);
    if (opts.edge) drawEdge(ctx, opts.edge);
  }

  // ------------------------------------------------------------
  // 画布尺寸：按显示宽度与设备像素比取 640×360 的整数倍，保持像素锐利。
  // cssWidth 取实际显示宽度；k = clamp(round(cssWidth*dpr/RAW_W), 1, 4)。
  // 宽屏（>=720 CSS px）把双方状态和字幕叠进画面，窄屏在画外显示。
  // ------------------------------------------------------------
  function measureCanvas(canvas, opts) {
    const dpr = opts.dpr != null ? opts.dpr : (root.devicePixelRatio || 1);
    const cssWidth = canvas.clientWidth || RAW_W;
    const handpainted = opts.artStyle === 'handpainted';
    const cap = opts.budgetTier === 'compact' ? 2560 : 3840;
    // At least one physical pixel, while keeping the 640×360 scene scale uniform.
    const k = handpainted ? Math.max(1, Math.min(cap, Math.round(cssWidth * dpr))) / RAW_W
      : Math.max(1, Math.min(4, Math.round((cssWidth * dpr) / RAW_W)));
    // k 不变时不重设画布尺寸：重设 width/height 会清空画布，每次尺寸观察都做会闪一帧黑。
    return { k, cssWidth, hudInCanvas: cssWidth >= 720, width: Math.round(RAW_W * k), height: Math.round(RAW_H * k),
      budgetTier: opts.budgetTier === 'compact' ? 'compact' : 'standard' };
  }
  function commitCanvas(canvas, fit) {
    if (canvas.width !== fit.width) canvas.width = fit.width;
    if (canvas.height !== fit.height) canvas.height = fit.height;
    const parent = canvas.parentElement;
    if (parent && parent.classList && typeof parent.classList.toggle === 'function') {
      parent.classList.toggle('wz-hud-in-canvas', fit.hudInCanvas);
    }
  }
  function releaseCanvas(canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
  function fitCanvas(canvas, opts = {}) {
    const { k, cssWidth, hudInCanvas, width, height } = measureCanvas(canvas, opts);
    commitCanvas(canvas, { width, height, hudInCanvas });
    return { k, cssWidth, hudInCanvas };
  }
  // 观察画布尺寸变化重算 k：优先 ResizeObserver，否则退回窗口 resize；destroy 时解除。
  function watchCanvas(canvas, opts = {}) {
    const state = { k: 1, hudInCanvas: false, stop: null, budgetTier: null, commit: null };
    const apply = () => {
      if (opts.defer) return;
      commit();
    };
    const commit = () => {
      // DPR can change without a ResizeObserver notification (e.g. a new monitor).
      const f = measureCanvas(canvas, opts);
      commitCanvas(canvas, f);
      state.k = f.k;
      state.hudInCanvas = f.hudInCanvas;
      state.budgetTier = f.budgetTier;
      return f;
    };
    state.commit = commit;
    apply();
    const refit = () => { apply(); opts.onResize?.(); };
    if (typeof root.ResizeObserver === 'function') {
      const ro = new root.ResizeObserver(refit);
      ro.observe(canvas);
      state.stop = () => ro.disconnect();
    } else if (typeof root.addEventListener === 'function') {
      root.addEventListener('resize', refit);
      state.stop = () => root.removeEventListener('resize', refit);
    }
    return state;
  }

  // ------------------------------------------------------------
  // 播放器共用：事件 → 特效 / 字幕 / 边缘光 / 受击闪白
  // 两个播放器都把「本 tick 的新鲜事件」交给这里，避免同一套逻辑抄两遍。
  // ------------------------------------------------------------
  const DEFAULT_NAMES = { left: '左方', right: '右方' };
  const LIVE_NAMES = { left: '我', right: '对手' };
  function spellNameOf(id) { return SPELL_NAME[id]; }
  // 画质初值：窄屏默认低画质；Node/老浏览器没有 matchMedia 时用高画质。
  function defaultQuality() {
    try {
      if (root.matchMedia && root.matchMedia('(max-width: 620px)').matches) return 'low';
    } catch { /* 忽略环境差异 */ }
    return 'high';
  }
  // 引擎视图事件不带 aim：放出光束/锥形必须在 step 前抓双方吟唱瞄准点。
  function capturedAims(view) {
    const aimOf = (w) => (w && w.casting && Array.isArray(w.casting.aim) ? [w.casting.aim[0], w.casting.aim[1]] : null);
    return { left: aimOf(view.me), right: aimOf(view.opponent) };
  }
  // 事件时间轴（真实毫秒）→ 特效列表；字幕 until 用真实时间，跳转/暂停都不影响判定。
  function createEffectFeed(getNames, D) {
    const state = { fx: [], captions: [], flash: { left: 0, right: 0 }, edge: null, damageTexts: 0 };
    function add(list) {
      if (!Array.isArray(list)) return;
      for (const e of list) {
        if (e && e.type === 'text' && typeof e.text === 'string' && e.text.charAt(0) === '-') state.damageTexts++;
        state.fx.push(e);
      }
    }
    // events：本 tick 的新鲜规范化事件；aims：step 前抓到的 left/right 瞄准点
    function consume(events, view, spellbook, now, aims) {
      if (!Array.isArray(events)) return;
      for (const ev of events) {
        if (!ev || typeof ev.type !== 'string') continue;
        if (ev.type === 'release') {
          const aim = aims && Array.isArray(aims[ev.side]) ? aims[ev.side] : null;
          add(makeReleaseEffects(aim ? { ...ev, aim } : ev, view, spellbook));
        } else if (ev.type === 'hit' || ev.type === 'burn' || ev.type === 'bleed') {
          state.flash[victimSideOf(ev)] = 120;
          add(makeHitEffects(ev, view, spellbook));
          if (ev.type === 'hit') state.edge = { color: '#ff3b3b', time: 0, life: EDGE_LIFE };
        } else if (ev.type === 'clashEnd') {
          add([{ type: 'burst', at: [9, 3], color: '#ffd84a', life: 600, time: 0 }]);
        }
        const cap = D.captionFor(ev, getNames(), spellNameOf);
        if (cap) state.captions.push({ slot: cap.slot, text: cap.text, until: now + TEXT_LIFE });
      }
    }
    function prune(limit) { state.fx = pruneEffects(state.fx, limit); }
    function age(dt, now, limit) {
      for (const e of state.fx) e.time += dt;
      state.flash.left = Math.max(0, state.flash.left - dt);
      state.flash.right = Math.max(0, state.flash.right - dt);
      if (state.edge) {
        state.edge.time += dt;
        if (state.edge.time >= state.edge.life) state.edge = null;
      }
      state.captions = state.captions.filter((c) => c && now < c.until);
      prune(limit);
    }
    function clear() {
      state.fx = [];
      state.captions = [];
      state.edge = null;
      state.flash.left = 0;
      state.flash.right = 0;
    }
    return { state, consume, age, prune, clear };
  }

  function hasPresentationPlayers() {
    return !!(root.WizardAssets && root.WizardPresentation && root.WizardDirector &&
      typeof root.WizardAssets.prepare === 'function' &&
      typeof root.WizardPresentation.createTrack === 'function' &&
      typeof root.WizardDirector.createPlayback === 'function');
  }
  function playerAssetMode(selection, display = { left: 'a', right: 'b' }) {
    const wizard = selection && selection.assetMode && selection.assetMode.wizard || [];
    const channel = value => value === 'motion' ? 'formal' : value;
    return resolveAssetMode({
      scene: selection && selection.assetMode && selection.assetMode.scene,
      wizard: { left: channel(wizard[display.left === 'a' ? 0 : 1]), right: channel(wizard[display.right === 'a' ? 0 : 1]) },
      fireball: selection && selection.assetMode && selection.assetMode.fireball,
    });
  }
  function nextPaintBatch() {
    if (typeof root.setTimeout !== 'function') return Promise.resolve();
    return new Promise(resolve => root.setTimeout(resolve, 0));
  }

  function createFrameCommitter(canvas, hooks, player) {
    const now = () => root.performance?.now?.() ?? Date.now();
    let raf = null;
    let selection = null;
    let waiting = null;
    let generation = 0;
    let requested = null;
    let committed = null;
    let error = null;
    let destroyed = false;
    let pendingResize = false;
    let cpuMs = 0;
    let waitMs = 0;
    const canvasOptions = { defer: true, artStyle: player.artStyle,
      budgetTier: player.budgetTier, onResize() { pendingResize = true; wake(); } };
    const size = watchCanvas(canvas, canvasOptions);
    const streamed = () => typeof selection?.prepareFrame === 'function';
    const continuing = target => target.advancing && !target.seeking && player.playing();
    const monitorRefresh = target => hooks.battlePreparation === true && continuing(target);
    const status = () => ({ pending: !destroyed && !error && (!committed || !!waiting),
      ready: !!committed, generation, requested, committed, error });
    function notify() { hooks.onResourceState?.({ ...status(), selection }); }
    function failed(reason) {
      if (destroyed || error) return;
      error = reason;
      if (waiting) selection.cancel(waiting.generation);
      waiting = null;
      releaseFrameVariants(selection);
      selection?.release();
      player.resetClock();
      notify();
      player.failed(reason);
    }
    function wake() {
      if (raf !== null || destroyed || error || !requested
        || (waiting && !waiting.prepared && !monitorRefresh(waiting))) return;
      raf = root.requestAnimationFrame(frame);
    }
    function frame(timestamp) {
      raf = null;
      if (destroyed || error) return;
      try {
        if (waiting?.prepared) submit(waiting, waiting.prepared);
        else if (waiting && monitorRefresh(waiting)) waiting.missedRefreshes++;
        else if (!waiting) player.frame(timestamp, pendingResize);
      } catch (reason) { failed(reason); }
      if (player.playing() || !streamed()) wake();
    }
    function submit(target, prepared) {
      if (destroyed || error || target.generation !== generation) return;
      const start = now();
      if (prepared && !selection.commitFrame(prepared)) throw new Error('Frame ownership changed before commit');
      const cold = waiting === target || target.replacedWaiting;
      let clockWaitMs = 0;
      if (cold) {
        waitMs = start - (target.waitStart ?? start);
        waiting = null;
        // An asynchronous local decode can still be painted before the next
        // refresh. Keep that interval on the clock if no refresh was missed.
        if (!monitorRefresh(target) || target.replacedWaiting || target.missedRefreshes) {
          clockWaitMs = waitMs;
          player.resetClock(continuing(target) && root.performance?.now ? start : null);
        }
      } else waitMs = 0;
      pendingResize = false;
      const first = !committed;
      const notifyFrame = player.paint(target.frame, target.position, size.commit(), target);
      committed = { ...target.frame.position };
      if (cold || first) notify();
      if (destroyed) return;
      notifyFrame();
      cpuMs = target.cpuMs + (now() - start);
      hooks.onFrameMetrics?.({ cpuMs, waitMs, clockWaitMs, cold, missedRefreshes: target.missedRefreshes,
        mediaMs: committed.mediaMs, advancing: target.advancing, seeking: target.seeking });
      if (destroyed) return;
      if (first) player.ready();
      if (player.playing() || !streamed()) wake();
    }
    function acceptPrepared(target, prepared) {
      target.prepared = prepared;
      // Playback time still advances only in animation callbacks. Completing
      // an already sampled frame never steps the rule or media clock itself.
      if (waiting === target && continuing(target) && (raf === null || monitorRefresh(target))) submit(target, prepared);
      else wake();
    }
    function attempt(target) {
      const start = now();
      target.frame = player.sample(target.position);
      if (!streamed()) {
        target.cpuMs += now() - start;
        submit(target);
        return;
      }
      const options = { generation: target.generation };
      const hit = selection.acquireReady(target.frame, options);
      if (hit) {
        target.cpuMs += now() - start;
        if (waiting === target) acceptPrepared(target, hit);
        else submit(target, hit);
        return;
      }
      const alreadyWaiting = waiting === target;
      waiting = target;
      target.waitStart ??= now();
      const preparation = selection.prepareFrame(target.frame, options);
      target.cpuMs += now() - start;
      if (!alreadyWaiting) notify();
      preparation.then(prepared => {
        if (destroyed || error || target.generation !== generation) return;
        if (prepared.status === 'resample') attempt(target);
        else acceptPrepared(target, prepared);
      }).catch(reason => {
        if (target.generation === generation) failed(reason);
      });
    }
    function request(position, { seeking = false, advancing = false, cpuStart = now() } = {}) {
      if (!selection || destroyed || error) return;
      if (waiting) selection.cancel(waiting.generation);
      requested = position;
      const target = { generation: ++generation, position, seeking, advancing,
        replacedWaiting: !!waiting, missedRefreshes: 0, cpuMs: now() - cpuStart };
      waiting = null;
      try { attempt(target); } catch (reason) { failed(reason); }
    }
    function debug() {
      return { resource: status(), residency: selection?.snapshot?.() || null,
        canvas: { width: canvas.width, height: canvas.height, bytes: canvas.width * canvas.height * 4,
          budgetTier: size.budgetTier || canvasOptions.budgetTier, requestedBudgetTier: canvasOptions.budgetTier },
        variants: { bytes: selection?.variantMemoryBytes || 0, auxPeakBytes: selection?.variantAuxPeakBytes || 0 },
        cpuMs, waitMs };
    }
    return { now, wake, failed, request, debug, streamed, status,
      waiting: () => !!waiting,
      budgetTier: () => canvasOptions.budgetTier,
      loaded(assets) { selection = assets; },
      cancelPending() {
        if (!waiting) return;
        const target = waiting;
        waiting = null;
        generation++;
        selection.cancel(target.generation);
        notify();
      },
      setQuality(quality) { canvasOptions.budgetTier = quality === 'low' ? 'compact' : player.budgetTier; },
      destroy({ preserveCanvas = false } = {}) {
        if (destroyed) return;
        destroyed = true;
        generation++;
        if (raf !== null) root.cancelAnimationFrame(raf);
        raf = null;
        waiting = null;
        size.stop?.();
        releaseFrameVariants(selection);
        selection?.release();
        if (!preserveCanvas) releaseCanvas(canvas);
      },
    };
  }

  function eventsForFrame(track, playback, position, cursor, emitted, skippedThrough) {
    // Reflection events can share a rule boundary and still have distinct media anchors.
    return track.eventsBetween(Math.max(-1, cursor - 0.001), position.sceneMs).filter(event => {
      if (emitted.has(event.eventId) || event.sceneMs > position.sceneMs) return false;
      const anchor = playback.eventMediaMs(event.eventId) ?? playback.sceneToMedia(event.sceneMs);
      return anchor > skippedThrough + 1e-6 && anchor <= position.mediaMs + 1e-6;
    });
  }

  function assetOptions(hooks, controller) {
    return { ...hooks.assetOptions, signal: controller?.signal, battleReady: hooks.battlePreparation === true };
  }

  function replayWindowSamples(track, selection, playback, speed) {
    const position = playback.position();
    const pace = speed === 'smart' ? 1 : speed;
    return [0, 32, 80, 144, 224, 320].map(offset => () =>
      track.sample(offset ? playback.peekMedia(position.mediaMs + offset * pace) : position, selection, playback));
  }

  async function prepareBattleOpening(hooks, controller, selection, mode, track, playback, speed = 1) {
    await selection.prepareBattle({
      mode, track,
      signal: controller?.signal,
      onProgress: hooks.onPrepareProgress,
    });
    if (controller?.signal.aborted) return;
    hooks.onPrepareProgress?.({ phase: 'prime' });
    await selection.primeBattle(track.sample(playback.position(), selection, playback), { mode, track, playback });
    if (mode === 'replay' && !controller?.signal.aborted && selection.primeWindow) {
      await selection.primeWindow(replayWindowSamples(track, selection, playback, speed), { signal: controller?.signal });
    }
  }

  // The presentation players are used by the real page when all four browser modules
  // are present. The older players below remain the deterministic fallback used by
  // lightweight harnesses and old cached HTML.
  function createPresentationReplay(canvas, payload, hooks = {}) {
    const E = root.WizardEngine;
    const D = root.WizardDirector;
    const P = root.WizardPresentation;
    const ctx = canvas.getContext('2d');
    const initial = hooks.initialPlayback || {};
    const battlePreparation = hooks.battlePreparation === true;
    let openingPrepared = !battlePreparation;
    let battleReady = !battlePreparation;
    const names = { left: DEFAULT_NAMES.left, right: DEFAULT_NAMES.right, ...hooks.seatNames };
    let selection = null;
    let track = null;
    let playback = null;
    let quality = initial.quality || hooks.initialQuality || defaultQuality();
    let speed = initial.speed ?? D.DEFAULT_SPEED;
    let appliedSpeed = speed;
    let playingIntent = battleReady && !!initial.playing;
    let last = null;
    let destroyed = false;
    let ended = false;
    let outcomeSent = false;
    let outcomeEventId = null;
    let latest = null;
    let closedState = null, closedDuration = 0;
    let ready;
    let eventCursor = -1;
    let skippedThrough = -Infinity;
    let prefetchBucket = -1;
    let nextLookahead = 0;
    let windowWork = null;
    let preparedIntegrity;
    const emitted = new Set();
    const readyPromise = new Promise(resolve => { ready = resolve; });
    const controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    const frames = createFrameCommitter(canvas, hooks, {
      artStyle: hooks.artStyle, budgetTier: initial.budgetTier || hooks.budgetTier || 'standard',
      sample: position => track.sample(position, selection, playback), paint, frame,
      playing: () => playingIntent && !windowWork,
      resetClock(commitTime = null) { last = commitTime; },
      ready() { battleReady = true; hooks.onReady?.(api); ready(api); },
      failed(error) {
        playingIntent = false;
        hooks.onPlaybackStop?.();
        controller?.abort();
        ready(api);
        hooks.onError?.(error);
      },
    });

    function displayNames(frame = latest) {
      if (!frame) return names;
      return {
        left: names[frame.display.left] || names.left,
        right: names[frame.display.right] || names.right,
      };
    }
    function tickInfo(frame, events, seeking) {
      return {
        tick: frame?.tick || 0, maxTicks: track?.endTick() || payload.maxTicks || 900,
        endTick: track?.endTick() || 0, over: frame?.over || null,
        display: frame?.display, names: displayNames(),
        hp: frame ? { left: frame.view.me.hp, right: frame.view.opponent.hp } : null,
        focus: frame ? { left: frame.view.me.focus, right: frame.view.opponent.focus } : null,
        clash: frame?.view?.game?.clash || null,
        spells: frame ? { left: frame.view.me.spells, right: frame.view.opponent.spells } : null,
        events, seeking,
        status: frame?.status || 'loading', playing: frame?.playing || false,
        pauseReason: frame?.pauseReason || null, captions: frame?.captions || [],
      };
    }
    async function buildTrack() {
      if (battlePreparation) hooks.onPrepareProgress?.({ phase: 'plan' });
      const trackOptions = {
        createSnapshotHistory: root.WizardSnapshotHistory?.create,
        names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances: payload.appearances,
      };
      if (payload.presentation) {
        const { initial: opening, records, spellbook, integrityOk } = payload.presentation;
        if (!integrityOk || !Array.isArray(records) || records.length < 1 || records.length > 900) {
          throw new Error('回放缺少经过校验的画面数据');
        }
        const built = P.createTrack(opening, { ...trackOptions, spellbook });
        for (let index = 0; index < records.length; index++) {
          if (destroyed) return null;
          built.append(records[index]);
          if ((index + 1) % 30 === 0 && typeof root.setTimeout === 'function') await nextPaintBatch();
        }
        preparedIntegrity = true;
        return built;
      }
      // 供载入了私有引擎的离线测试夹具使用。
      const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
      const st = E.initMatchState({
        version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
        rngLog: rng, replay: D.mapDecisions(payload.decisionLog),
        maxTicks: payload.maxTicks || 900, capturePresentation: true,
      });
      const built = P.createTrack(E.takePresentationStep(st), {
        ...trackOptions, spellbook: E.publicBook(st.book),
      });
      let batch = 0;
      while (!st.over) {
        if (destroyed) return null;
        E.step(st, null);
        built.append(E.takePresentationStep(st));
        if (++batch >= 30) {
          batch = 0;
          if (typeof root.setTimeout === 'function') await nextPaintBatch();
        }
      }
      if (destroyed) return null;
      if (battlePreparation) preparedIntegrity = replayIntegrity();
      return built;
    }
    function warmNextFrame(position) {
      if (!selection?.prefetch || !playingIntent || (!battlePreparation && speed !== 1)) return;
      const handpainted = selection.artStyle === 'handpainted';
      const offsets = [80, 160, 240];
      const pace = speed === 'smart' ? 1 : speed;
      const lead = battlePreparation ? offsets[nextLookahead] * pace : handpainted ? 72 : 300;
      const futureMs = position.mediaMs + lead;
      const bucket = Math.floor(position.mediaMs / (battlePreparation ? 20 * pace : handpainted ? 40 : 100));
      if (bucket === prefetchBucket || futureMs >= playback.endMediaMs() || selection.canPrefetch?.() === false) return;
      prefetchBucket = bucket;
      if (battlePreparation) nextLookahead = (nextLookahead + 1) % offsets.length;
      void selection.prefetch(() => track.sample(playback.peekMedia(futureMs), selection, playback),
        battlePreparation ? { adjacentPoses: true, chantStages: true } : undefined);
    }
    function paint(sample, position, fit, { seeking, advancing }) {
      const current = playback.position();
      const advancesMedia = advancing && latest?.position.mediaMs < position.mediaMs;
      const events = seeking && frames.streamed() ? [] : eventsForFrame(track, playback, position,
        seeking ? position.sceneMs : eventCursor, seeking ? new Set() : emitted, seeking ? -Infinity : skippedThrough);
      sample.position = current;
      sample.view.game.events = events;
      sample.status = current.phase;
      sample.playing = playback.playing();
      sample.pauseReason = current.pauseReason;
      sample.names = displayNames(sample);
      drawScene(ctx, {
        view: sample.view, fx: sample.fx, time: position.mediaMs, flash: sample.flash,
        appearances: payload.appearances, k: fit.k, quality,
        assetMode: playerAssetMode(selection, sample.display), assetSelection: selection,
        hud: { names: sample.names, captions: sample.captions, spellsOnly: !fit.hudInCanvas },
        edge: sample.edge,
      });
      latest = sample;
      if (seeking) {
        ended = false;
        outcomeSent = false;
        emitted.clear();
        skippedThrough = frames.streamed() ? position.mediaMs : -Infinity;
      }
      for (const event of events) emitted.add(event.eventId);
      eventCursor = position.sceneMs;
      if (!battlePreparation || !selection.primeWindow || current.phase === 'ended') applySpeed();
      return () => {
        hooks.onFrame?.(sample);
        if (destroyed) return;
        hooks.onTick?.(tickInfo(sample, events, seeking));
        if (destroyed) return;
        if (advancing) {
          if (!seeking && advancesMedia && events.length && (playback.playing() || current.phase === 'ended')) {
            hooks.onPlaybackEvents?.(events);
          }
          if (advancesMedia && speed === appliedSpeed) warmNextFrame(position);
          const outcomeMediaMs = outcomeEventId == null ? null : playback.eventMediaMs(outcomeEventId);
          const outcomeReady = outcomeMediaMs == null ? position.sceneMs >= track.endTick() * 100 : position.mediaMs >= outcomeMediaMs;
          if (!outcomeSent && track.outcome() && outcomeReady) {
            outcomeSent = true;
            hooks.onOutcome?.({ over: track.outcome(), view: sample.view, display: sample.display, names: sample.names });
          }
          if (current.phase === 'ended' && !ended && !destroyed) {
            ended = true;
            hooks.onEnd?.({ over: track.outcome(), integrityOk: preparedIntegrity ?? replayIntegrity(), display: sample.display, names: sample.names });
          }
        }
        if (!destroyed && battlePreparation && selection?.primeWindow && speed !== appliedSpeed && !windowWork) {
          prepareReplayWindow(false);
        }
      };
    }
    function redraw(seeking = false, replace = false) {
      if (openingPrepared && playback && !windowWork && (replace || !frames.waiting())) {
        frames.request(playback.position(), { seeking });
      }
    }
    function applySpeed() {
      if (playback && speed !== appliedSpeed) {
        playback.setSpeed(speed);
        appliedSpeed = speed;
      }
    }
    function frame(timestamp, resized) {
      if (windowWork) return;
      if (!playingIntent && !resized && frames.streamed()) return;
      const cpuStart = frames.now();
      const advancing = playingIntent;
      const dt = last === null ? 0 : Math.max(0, timestamp - last);
      last = Math.max(last ?? timestamp, timestamp);
      const position = advancing ? playback.advance(dt) : playback.position();
      playingIntent = playback.playing();
      if (advancing && position.pauseReason === 'stall') hooks.onPlaybackStop?.();
      if (advancing && !playingIntent) selection?.cancelPrefetch?.();
      frames.request(position, { advancing, cpuStart });
    }
    function prepareReplayWindow(seeking) {
      const previous = windowWork;
      const work = new AbortController();
      const request = { work, seeking: seeking || previous?.seeking === true };
      windowWork = request;
      previous?.work.abort();
      selection.cancelPrefetch?.({ force: true });
      frames.cancelPending();
      playback.pause();
      last = null;
      applySpeed();
      const samples = replayWindowSamples(track, selection, playback, speed);
      Promise.resolve().then(() => {
        if (!work.signal.aborted) return selection.primeWindow(samples, { signal: work.signal });
      }).then(() => {
        if (destroyed || windowWork !== request) return;
        windowWork = null;
        if (playingIntent && !root.document?.hidden) playback.play();
        playingIntent = playback.playing();
        redraw(request.seeking, true);
      }).catch(error => {
        if (destroyed || windowWork !== request) return;
        windowWork = null;
        frames.failed(error);
      });
    }
    function replayIntegrity() {
      if (payload.presentation) return payload.presentation.integrityOk === true;
      try { return E.replayFrom(payload).endHash === payload.endHash; } catch { return false; }
    }
    function visibilityChanged() {
      if (!root.document.hidden || destroyed) return;
      hooks.onPlaybackStop?.();
      selection?.cancelPrefetch?.();
      playingIntent = false;
      if (playback) playback.pause('hidden');
      last = null;
      redraw();
    }
    if (root.document?.addEventListener) root.document.addEventListener('visibilitychange', visibilityChanged);
    const prepareAssets = async built => {
      const needed = battlePreparation && preparedIntegrity ? built?.artworkSpells?.() : null;
      const spells = needed ? Object.fromEntries(Object.entries(payload.spells).map(([seat, equipped]) =>
        [seat, equipped.filter(id => needed.has(id))])) : payload.spells;
      const assets = await root.WizardAssets.prepare({
        appearances: payload.appearances, spells, quality, artStyle: hooks.artStyle,
        budgetTier: initial.budgetTier || hooks.budgetTier,
        motionManifest: root.WizardMotion,
      }, { ...assetOptions(hooks, controller), reusePaintedPng: battlePreparation });
      if (destroyed) assets.release();
      else { selection = assets; frames.loaded(assets); }
    };
    // Do not overlap prescan allocations with streamed metadata decoding.
    const prescan = root.WizardResourceIndex && !root.WizardMotion
      ? buildTrack().then(async built => {
        if (!destroyed) await prepareAssets(built);
        return built;
      })
      : Promise.all([prepareAssets(), buildTrack()]).then(([, built]) => built);
    prescan.then(async built => {
      if (destroyed) return;
      track = built;
      const events = track.events();
      playback = D.createPlayback({ events, endTick: track.endTick(), speed });
      appliedSpeed = speed;
      const snapshot = initial.snapshot || hooks.initialPlaybackSnapshot;
      if (snapshot) {
        playback.restore(snapshot);
        appliedSpeed = snapshot.speed;
        speed = initial.speed ?? appliedSpeed;
        applySpeed();
        playingIntent = battleReady && playback.playing();
        if (!battleReady) playback.pause();
      } else if (Number.isFinite(initial.time)) playback.seekMedia(playback.sceneToMedia(initial.time));
      outcomeEventId = events.findLast(event => event.type === 'outcome')?.eventId ?? null;
      if (battlePreparation) {
        await prepareBattleOpening(hooks, controller, selection, 'replay', track, playback, speed);
        if (destroyed) return;
        openingPrepared = true;
      }
      if (playingIntent) playback.play();
      hooks.onAssets?.(selection);
      redraw(!!snapshot || Number.isFinite(initial.time));
    }).catch(error => {
      if (!destroyed) frames.failed(error);
    });
    const api = {
      ready: readyPromise,
      play() {
        if (destroyed || !battleReady || frames.status().error) return;
        playingIntent = true;
        last = null;
        if (windowWork) return;
        if (playback) { playback.play(); playingIntent = playback.playing(); frames.wake(); }
      },
      pause() {
        hooks.onPlaybackStop?.();
        selection?.cancelPrefetch?.();
        playingIntent = false;
        last = null;
        if (playback) playback.pause();
        redraw();
      },
      toggle() { this.playing() ? this.pause() : this.play(); },
      playing: () => playingIntent,
      status: () => destroyed ? 'destroyed' : frames.status().error ? 'error' : latest ? latest.status : 'loading',
      setSpeed(value) {
        const next = value === 'smart' ? 'smart' : Number(value);
        if (next === speed) return;
        if (!D.SPEEDS.includes(next)) throw new Error('不支持的播放速度');
        if (battlePreparation && !battleReady) return;
        selection?.cancelPrefetch?.();
        prefetchBucket = -1;
        nextLookahead = 0;
        speed = next;
        if (battlePreparation && selection?.primeWindow && playback.status() !== 'ended') {
          if (!frames.waiting() || windowWork) prepareReplayWindow(false);
          return;
        }
        // Keep the pending target's timeline intact through its commit, including end callbacks.
        if (frames.waiting()) return;
        applySpeed();
        if (playback && frames.streamed()) redraw();
      },
      stepFrame() {
        if (!playback || !battleReady) return;
        playback.stepFrame();
        afterSeek();
      },
      seek(tick) {
        if (!playback || !battleReady) return;
        playback.seekState(Math.max(0, Math.min(track.endTick(), Math.floor(Number(tick) || 0))));
        afterSeek();
      },
      seekEvent(id) { if (!playback || !battleReady) return; playback.seekEvent(id); afterSeek(); },
      seekMedia(ms) { if (!playback || !battleReady) return; playback.seekMedia(ms); afterSeek(); },
      seekTime(sceneMs) {
        if (!playback || !battleReady) return;
        playback.seekMedia(playback.sceneToMedia(sceneMs));
        afterSeek();
      },
      time: () => frames.status().committed?.sceneMs || 0,
      mediaTime: () => frames.status().committed?.mediaMs || 0,
      speed: () => speed,
      playbackSnapshot() {
        if (destroyed || !playback) return null;
        const snapshot = playback.snapshot();
        const committed = frames.status().committed;
        if (frames.waiting() && committed) {
          snapshot.mediaMs = committed.mediaMs;
          snapshot.state = playingIntent ? 'playing' : committed.phase === 'ended' ? 'ended' : 'paused';
          if (committed.eventOrder === undefined) delete snapshot.eventOrder;
          else snapshot.eventOrder = committed.eventOrder;
        }
        return snapshot;
      },
      restorePlaybackSnapshot(snapshot) {
        if (destroyed || !battleReady || !playback || !snapshot) return;
        playback.restore(snapshot);
        speed = appliedSpeed = snapshot.speed;
        afterSeek();
      },
      marks: () => playback ? playback.marks().filter(event => ['chant', 'hit', 'interrupt', 'clash', 'clashEnd'].includes(event.type)
        || event.type === 'outcome' && event.over?.reason === 'ko').map(event => ({ ...event, tick: event.stepTick + 1,
        kind: { interrupt: 'hit', clashEnd: 'clash', outcome: 'ko' }[event.type] || event.type, side: event.side })) : [],
      endTick: () => track ? track.endTick() : closedState?.maxTicks || 0,
      endMediaMs: () => playback ? playback.endMediaMs() : closedDuration,
      setQuality(value) {
        quality = value === 'low' ? 'low' : 'high';
        if (frames.streamed()) { frames.setQuality(quality); redraw(); }
      },
      quality: () => quality,
      budgetTier: frames.budgetTier,
      setNames(next) {
        if (!next) return;
        for (const key of ['left', 'right', 'a', 'b']) if (typeof next[key] === 'string' && next[key]) names[key] = next[key];
        // Compatibility contract: the previous renderer treated left/right as seat a/b.
        if (next.left) names.a = next.left;
        if (next.right) names.b = next.right;
      },
      setSeatNames(next) {
        if (!next) return;
        for (const key of ['a', 'b']) if (typeof next[key] === 'string' && next[key]) names[key] = next[key];
      },
      destroy(options) {
        if (destroyed) return;
        closedState = api.state();
        closedDuration = api.endMediaMs();
        destroyed = true;
        playingIntent = false;
        windowWork?.work.abort();
        windowWork = null;
        hooks.onPlaybackStop?.();
        if (playback) playback.destroy();
        frames.destroy(options);
        if (controller) controller.abort();
        // A close observer may still hold the old API during a style change.
        // Only its small final readings need to survive that transition.
        track = playback = latest = selection = payload = null;
        emitted.clear();
        if (root.document?.removeEventListener) root.document.removeEventListener('visibilitychange', visibilityChanged);
        ready(api);
      },
      state: () => closedState ? { ...closedState } : { tick: latest?.tick || 0, over: latest?.over || null, maxTicks: track?.endTick() || 0 },
      _debug: () => ({ fx: latest?.fx?.length || 0, captions: latest?.captions?.length || 0,
        damageTexts: latest?.fx?.filter(item => item.type === 'text').length || 0,
        quality, speed, visualTimeMs: frames.status().committed?.mediaMs || 0,
        holding: !playingIntent, snapshotStorage: track?.snapshotStorage?.() ?? null, ...frames.debug() }),
    };
    function afterSeek() {
      hooks.onPlaybackStop?.();
      prefetchBucket = -1;
      nextLookahead = 0;
      playingIntent = playback.playing();
      last = null;
      if (battlePreparation && selection?.primeWindow) {
        prepareReplayWindow(true);
        return;
      }
      redraw(true, true);
      selection?.cancelPrefetch?.();
    }
    return api;
  }

  function createPresentationLive(canvas, opts, hooks = {}) {
    const E = root.WizardEngine;
    const D = root.WizardDirector;
    const P = root.WizardPresentation;
    const ctx = canvas.getContext('2d');
    const artStyle = opts?.artStyle || hooks.artStyle;
    const battlePreparation = hooks.battlePreparation === true;
    let openingPrepared = !battlePreparation;
    let battleReady = !battlePreparation;
    const { bot, mySpells, myName, botName, appearances, version, remote, seed = (Math.random() * 1e9) | 0 } = opts || {};
    const input = { dir: null, cast: null };
    const st = remote ? { tick: 0, maxTicks: remote.maxTicks, over: null } : E.initMatchState({ version, seed, leftSeat: 'a',
      spells: { a: mySpells, b: bot.spells }, log: false, capturePresentation: true });
    const botBot = remote ? null : bot.make();
    const names = { a: myName || LIVE_NAMES.left, b: botName || LIVE_NAMES.right, left: LIVE_NAMES.left, right: LIVE_NAMES.right };
    const track = remote ? P.createTrack(remote.initial, {
      spellbook: remote.spellbook, names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances,
      createSnapshotHistory: root.WizardSnapshotHistory?.create,
    }) : P.createTrack(E.takePresentationStep(st), {
      spellbook: E.publicBook(st.book), names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances,
    });
    const playback = D.createPlayback({ events: [], endTick: 0, live: true, speed: 1 });
    let selection = null;
    let quality = hooks.initialQuality || defaultQuality();
    let ready;
    let destroyed = false;
    let pendingPlay = false;
    let last = null;
    let elapsedMs = 0;
    let prefetchBucket = -1;
    let committedElapsedMs = 0;
    let committedRuleTick = 0;
    let eventCursor = -1;
    let latest = null;
    let outcomeSent = false;
    let outcomeMediaMs = null;
    let ended = false;
    let remoteRequest = null;
    let pendingInput = null;
    let retryAt = 0;
    let retries = 0;
    const emitted = new Set();
    const readyPromise = new Promise(resolve => { ready = resolve; });
    const controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    const frames = createFrameCommitter(canvas, hooks, {
      artStyle, budgetTier: opts?.budgetTier || hooks.budgetTier || 'standard',
      sample: position => track.sample(position, selection, playback), paint, frame,
      playing: () => pendingPlay,
      resetClock(commitTime = null) { last = commitTime; },
      ready() { battleReady = true; hooks.onReady?.(api); ready(api); },
      failed(error) { pendingPlay = false; hooks.onPlaybackStop?.(); controller?.abort(); ready(api); hooks.onError?.(error); },
    });
    const decide = (seat, view) => {
      if (seat === 'b') return botBot.onTurn(view.me, view.opponent, view.game);
      const out = { move: input.dir ? input.dir.slice() : null };
      if (input.cast) { out.cast = { spell: input.cast, aim: view.opponent.pos.slice() }; input.cast = null; }
      return out;
    };
    function appendStep(record) {
      if (remote) {
        st.tick = record.completedSteps;
        st.over = record.finalSnapshot.over;
      } else {
        if (st.over) return [];
        E.step(st, decide);
        record = E.takePresentationStep(st);
      }
      track.append(record);
      playback.extend({ events: record.events, endTick: track.endTick(), over: st.over });
      const outcomeEvent = record.events.findLast(event => event.type === 'outcome');
      if (outcomeEvent) outcomeMediaMs = playback.eventMediaMs(outcomeEvent.eventId);
      return record.events;
    }
    function requestPracticeSteps(count, now) {
      if (remoteRequest || now < retryAt || count < 1) return;
      if (!pendingInput) {
        pendingInput = { count: Math.min(3, count), dir: input.dir?.slice() || null, cast: input.cast };
        input.cast = null;
      }
      remoteRequest = remote.step(pendingInput).then(result => {
        if (destroyed) return;
        if (!result) { retryAt = frames.now() + 100; return; }
        pendingInput = null;
        retries = 0;
        for (const record of result.records) appendStep(record);
      }).catch(error => {
        if (destroyed) return;
        if (error.fatal) { frames.failed(error); return; }
        retryAt = frames.now() + 150;
        if (++retries >= 3) { pauseFor('network'); redraw(); }
      }).finally(() => {
        remoteRequest = null;
        if (!destroyed && pendingPlay) frames.wake();
      });
    }
    function displayNames() { return { left: names.a, right: names.b }; }
    function tickInfo(frame, events) {
      return { tick: frame?.tick || 0, maxTicks: st.maxTicks, over: frame?.over || null,
        display: { left: 'a', right: 'b' }, names: displayNames(),
        hp: frame ? { left: frame.view.me.hp, right: frame.view.opponent.hp } : null,
        focus: frame ? { left: frame.view.me.focus, right: frame.view.opponent.focus } : null,
        spells: frame ? { left: frame.view.me.spells, right: frame.view.opponent.spells } : null,
        view: frame?.view, events, status: frame?.status || 'loading',
        playing: frame?.playing || false, pauseReason: frame?.pauseReason || null,
        captions: frame?.captions || [] };
    }
    function paint(sample, position, fit, { advancing }) {
      const current = playback.position();
      const advancesMedia = advancing && latest?.position.mediaMs < position.mediaMs;
      const events = eventsForFrame(track, playback, position, eventCursor, emitted, -Infinity);
      sample.position = current;
      sample.view.game.events = events;
      sample.status = current.phase;
      sample.playing = playback.playing();
      sample.pauseReason = current.pauseReason;
      sample.names = displayNames();
      drawScene(ctx, { view: sample.view, fx: sample.fx, time: position.mediaMs, flash: sample.flash,
        appearances, k: fit.k, quality, assetMode: playerAssetMode(selection, sample.display), assetSelection: selection,
        hud: { names: sample.names, captions: sample.captions, spellsOnly: !fit.hudInCanvas }, edge: sample.edge });
      latest = sample;
      committedElapsedMs = elapsedMs;
      committedRuleTick = st.tick;
      for (const event of events) emitted.add(event.eventId);
      eventCursor = position.sceneMs;
      return () => {
        hooks.onFrame?.(sample);
        if (destroyed) return;
        hooks.onTick?.(tickInfo(sample, events));
        if (!advancing || destroyed) return;
        if (advancesMedia && events.length && (playback.playing() || current.phase === 'ended')) {
          hooks.onPlaybackEvents?.(events);
        }
        // Reuse the committed animation clips to predict resource demand only.
        // Do not run the next rule step or guess the next input.
        const bucket = Math.floor(position.mediaMs / 40);
        if (pendingPlay && selection?.artStyle === 'handpainted' && bucket !== prefetchBucket && selection.canPrefetch?.()) {
          prefetchBucket = bucket;
          void selection.prefetch(() => sample, { adjacentPoses: true, chantStages: quality === 'high' });
        }
        const outcomeReady = outcomeMediaMs == null ? position.sceneMs >= st.tick * 100 : position.mediaMs >= outcomeMediaMs;
        if (st.over && !outcomeSent && outcomeReady) {
          outcomeSent = true;
          hooks.onOutcome?.({ over: st.over, view: sample.view, display: sample.display, names: sample.names });
        }
        if (st.over && current.phase === 'ended' && !ended && !destroyed) {
          ended = true;
          hooks.onEnd?.({ over: st.over, view: sample.view, display: sample.display, names: sample.names });
        }
      };
    }
    function redraw() {
      if (openingPrepared && selection && !frames.waiting()) frames.request(playback.position());
    }
    function frame(timestamp, resized) {
      if (!pendingPlay && !resized && frames.streamed()) return;
      const cpuStart = frames.now();
      const dt = last === null ? 0 : Math.max(0, timestamp - last);
      last = Math.max(last ?? timestamp, timestamp);
      const advancing = pendingPlay && dt <= 250;
      if (pendingPlay && !advancing) pauseFor('stall');
      if (advancing) {
        elapsedMs += dt;
        // Schedule only complete rule ticks and animate with real frame time,
        // leaving reflection and impact holds to the media clock.
        if (remote) {
          if (!st.over) requestPracticeSteps(Math.floor((elapsedMs + 1e-6) / 100) - st.tick, timestamp);
        } else {
          while (!st.over && (st.tick + 1) * 100 <= elapsedMs + 1e-6) appendStep();
        }
        playback.advance(dt);
        pendingPlay = playback.playing();
      }
      frames.request(playback.position(), { advancing, cpuStart });
    }
    function pauseFor(reason = null) {
      hooks.onPlaybackStop?.();
      selection?.cancelPrefetch?.();
      prefetchBucket = -1;
      pendingPlay = false;
      playback.pause(reason);
      input.dir = null; input.cast = null;
      last = null;
      if (remote) elapsedMs = st.tick * 100;
    }
    function visibilityChanged() {
      if (!root.document.hidden || destroyed) return;
      pauseFor('hidden');
      redraw();
    }
    if (root.document?.addEventListener) root.document.addEventListener('visibilitychange', visibilityChanged);
    if (battlePreparation) hooks.onPrepareProgress?.({ phase: 'plan' });
    root.WizardAssets.prepare({ appearances, spells: { a: mySpells, b: bot.spells }, quality, artStyle,
      budgetTier: opts?.budgetTier || hooks.budgetTier, motionManifest: root.WizardMotion }, {
      ...assetOptions(hooks, controller), reusePaintedPng: true,
    }).then(async assets => {
      if (destroyed) { assets.release(); return; }
      selection = assets;
      frames.loaded(assets);
      if (battlePreparation) {
        await prepareBattleOpening(hooks, controller, selection, 'live', track, playback);
        if (destroyed) return;
        openingPrepared = true;
      }
      hooks.onAssets?.(selection);
      if (pendingPlay) playback.play();
      redraw();
    }).catch(error => {
      if (!destroyed) frames.failed(error);
    });
    const api = {
      ready: readyPromise,
      play() {
        if (destroyed || !battleReady || frames.status().error) return;
        pendingPlay = true;
        last = null;
        retries = 0;
        if (selection) { playback.play(); pendingPlay = playback.playing(); frames.wake(); }
      },
      pause() { pauseFor(); redraw(); },
      toggle() { this.playing() ? this.pause() : this.play(); },
      playing: () => pendingPlay,
      status: () => destroyed ? 'destroyed' : frames.status().error ? 'error' : latest ? latest.status : 'loading',
      setDir(dir) { if (battleReady) input.dir = dir; },
      cast(id) { if (battleReady) input.cast = id; },
      setQuality(value) {
        quality = value === 'low' ? 'low' : 'high';
        if (frames.streamed()) { frames.setQuality(quality); redraw(); }
      },
      quality: () => quality,
      setSeatNames(next) { if (next) for (const key of ['a', 'b']) if (next[key]) names[key] = next[key]; },
      destroy(options) {
        if (destroyed) return;
        destroyed = true; pendingPlay = false;
        remote?.close();
        hooks.onPlaybackStop?.();
        playback.destroy(); frames.destroy(options); if (controller) controller.abort();
        if (root.document?.removeEventListener) root.document.removeEventListener('visibilitychange', visibilityChanged);
        ready(api);
      },
      state: () => ({ tick: latest?.tick || 0, simulationTick: committedRuleTick, over: latest?.over || null }),
      info: () => ({ myName, botName }),
      _debug: () => ({ elapsedMs: committedElapsedMs, simulationTick: committedRuleTick,
        visualTimeMs: frames.status().committed?.mediaMs || 0, quality, ...frames.debug() }),
    };
    return api;
  }

  // ------------------------------------------------------------
  // 回放驱动：预扫描（导播层）→ 智能变速时钟 → 每 tick 只消费新鲜事件
  // ------------------------------------------------------------
  function createReplay(canvas, payload, hooks = {}) {
    if (hasPresentationPlayers()) return createPresentationReplay(canvas, payload, hooks);
    const E = root.WizardEngine;
    const D = root.WizardDirector;
    if (!D || typeof D.createClock !== 'function') throw new Error('回放需要先载入导播层 director.js');
    const ctx = canvas.getContext('2d');
    const fit = watchCanvas(canvas);
    const names = { left: DEFAULT_NAMES.left, right: DEFAULT_NAMES.right };
    const feed = createEffectFeed(() => names, D);
    let st, playing = false, speed = D.DEFAULT_SPEED, quality = defaultQuality();
    let assetMode = null, assetsReady = false;
    let last = 0, visualTimeMs = 0, nowMs = 0, alpha = 0, prevPos = null, raf = 0, ended = false;

    // 畸形/旧回放预扫描失败时仍然能播放：scan=null 时无标记、智能档等同 1×。
    let scan = null;
    try { scan = D.scanReplay(payload, E); } catch { scan = null; }
    const schedule = scan ? D.buildSchedule(scan.events, scan.endTick, scan.level) : null;
    const clock = D.createClock(schedule);
    const markList = scan ? D.marks(scan.events, scan.endTick) : [];
    const totalTicks = scan ? scan.endTick : (payload.maxTicks || 900);

    const particles = () => (quality === 'low' ? LOW_PARTICLE_LIMIT : PARTICLE_LIMIT);

    function build() {
      const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
      st = E.initMatchState({
        version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
        rngLog: rng, replay: D.mapDecisions(payload.decisionLog), maxTicks: payload.maxTicks || 900,
      });
      feed.clear();
      prevPos = null;
      alpha = 0;
      last = 0;
      visualTimeMs = 0;
      nowMs = 0;
      ended = false;
    }
    function view() { return E.buildView(st, 'a'); }
    function tickInfo(v, events) {
      return {
        tick: st.tick, maxTicks: st.maxTicks, endTick: totalTicks, over: st.over,
        hp: { left: v.me.hp, right: v.opponent.hp },
        focus: { left: v.me.focus, right: v.opponent.focus }, clash: v.game.clash,
        spells: { left: v.me.spells, right: v.opponent.spells }, events,
      };
    }
    function stepOnce() {
      // 瞄准点必须在 step 前抓：引擎视图事件被 buildView 剥掉了 aim，只有 casting 里还留着。
      const before = view();
      const aims = capturedAims(before);
      prevPos = { a: before.me.pos.slice(), b: before.opponent.pos.slice() };
      E.step(st, null);
      const v = view();
      const fresh = D.freshEvents(v, st.tick - 1);
      feed.consume(fresh, v, v.game.spellbook, nowMs, aims);
      if (hooks.onTick) hooks.onTick(tickInfo(v, fresh));
    }
    function draw(now) {
      if (!assetsReady) return;
      const v = view();
      if (prevPos && alpha < 1) {
        v.me.pos = [lerp(prevPos.a[0], v.me.pos[0], alpha), lerp(prevPos.a[1], v.me.pos[1], alpha)];
        v.opponent.pos = [lerp(prevPos.b[0], v.opponent.pos[0], alpha), lerp(prevPos.b[1], v.opponent.pos[1], alpha)];
      }
      drawScene(ctx, {
        view: v, fx: feed.state.fx, time: now, flash: feed.state.flash,
        appearances: payload.appearances, k: fit.k, quality,
        assetMode,
        hud: { names, captions: feed.state.captions, spellsOnly: !fit.hudInCanvas },
        edge: feed.state.edge,
      });
    }
    function frame(now) {
      if (!last) last = now;
      const dt = Math.max(0, Math.min(120, now - last));
      last = now;
      visualTimeMs += dt;
      nowMs = visualTimeMs;
      if (playing && !st.over) {
        const step = clock.advance(dt, speed);
        for (let i = 0; i < step.steps && !st.over; i++) stepOnce();
        alpha = step.alpha;
        // 顿帧期间画面停在 pos(T)；清掉半截插值，否则停顿结束后会从 pos(T-1) 重新插值（倒退一格）。
        if (clock.holding()) prevPos = null;
        if (st.over) {
          // 停顿/插值只影响演出，不改判定：终局后停表并做一次完整性校验。
          playing = false;
          fireEnd();
        }
      }
      feed.age(dt, visualTimeMs, particles());
      draw(visualTimeMs);
      raf = root.requestAnimationFrame(frame);
    }
    function finish() {
      let ok = null;
      try { ok = E.replayFrom(payload).endHash === payload.endHash; } catch { ok = false; }
      return { over: st.over, integrityOk: ok };
    }
    // 终局回调只发一次：正常播放与逐帧到最后一帧共用同一个守卫，跳转后会重新武装。
    function fireEnd() {
      if (ended) return;
      ended = true;
      if (hooks.onEnd) hooks.onEnd(finish());
    }
    function summary(v, events) {
      return tickInfo(v || view(), events || []);
    }

    build();
    const requestedMode = hooks.assetMode || payload.assetMode;
    const assetPromise = requestedMode ? Promise.resolve(requestedMode) : preloadVisualAssets();
    assetPromise.then((mode) => { assetMode = resolveAssetMode(mode); assetsReady = true; }).catch(() => {
      assetMode = resolveAssetMode(DEFAULT_ASSET_MODE);
      assetsReady = true;
    });
    // 离线/单元测试上下文没有浏览器定时器，保持原有同步播放器行为；真实浏览器会等待预加载完成。
    if (!requestedMode && typeof root.setTimeout !== 'function') {
      assetMode = resolveAssetMode(DEFAULT_ASSET_MODE);
      assetsReady = true;
    }
    clock.reset(0);
    if (hooks.onTick) hooks.onTick(summary(view(), []));
    raf = root.requestAnimationFrame(frame);
    return {
      play() { playing = true; last = 0; },
      pause() { playing = false; },
      toggle() { playing ? this.pause() : this.play(); },
      playing: () => playing,
      setSpeed(s) {
        // 切档必须清掉旧时钟的顿帧与累计时间，否则智能档的停顿会拖住数字档。
        speed = s === 'smart' ? 'smart' : (typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : D.DEFAULT_SPEED);
        clock.reset(st.tick);
        // 不保留半截插值：直接显示当前 tick 的位置，下一次 step 再重新开始过渡。
        prevPos = null;
        alpha = 1;
      },
      stepFrame() {
        if (st.over) return;
        playing = false;
        stepOnce();
        clock.reset(st.tick);
        prevPos = null;
        alpha = 1;
        // 逐帧按到最后一帧时同样要出终局结果，否则完整性校验永远不显示。
        if (st.over) fireEnd();
      },
      seek(tick) {
        const target = Math.max(0, Math.min(totalTicks - 1, Math.floor(Number(tick) || 0)));
        build();
        playing = false;
        for (let i = 0; i < target && !st.over; i++) stepOnce();
        alpha = 1;
        prevPos = null;
        clock.reset(st.tick);
        feed.clear();
        if (hooks.onTick) hooks.onTick(summary(view(), []));
      },
      marks: () => markList.map((m) => ({ tick: m.tick, kind: m.kind, side: m.side })),
      endTick: () => totalTicks,
      setQuality(q) {
        quality = q === 'low' ? 'low' : 'high';
        feed.prune(particles());
      },
      quality: () => quality,
      setNames(next) {
        if (!next) return;
        for (const k of ['left', 'right']) if (typeof next[k] === 'string' && next[k]) names[k] = next[k];
      },
      destroy() { root.cancelAnimationFrame(raf); raf = 0; if (fit.stop) fit.stop(); },
      state: () => ({ tick: st.tick, over: st.over, maxTicks: st.maxTicks }),
      _finish: finish,
      _debug: () => ({
        fx: feed.state.fx.length, captions: feed.state.captions.length,
        damageTexts: feed.state.damageTexts, holding: clock.holding(), quality, speed, visualTimeMs,
      }),
    };
  }

  // ------------------------------------------------------------
  // 键盘试玩（浏览器本地；人类固定左半场）
  // 不预扫描、不变速：事件同样按 freshEvents 去重，只加字幕、伤害数字与边缘光。
  // ------------------------------------------------------------
  function createLive(canvas, opts, hooks = {}) {
    if (hasPresentationPlayers()) return createPresentationLive(canvas, opts, hooks);
    const E = root.WizardEngine;
    const D = root.WizardDirector;
    if (!D || typeof D.freshEvents !== 'function') throw new Error('试玩需要先载入导播层 director.js');
    const { bot, mySpells, myName, botName, appearances, version, seed = (Math.random() * 1e9) | 0 } = opts || {};
    const ctx = canvas.getContext('2d');
    const fit = watchCanvas(canvas);
    const input = { dir: null, cast: null };
    const st = E.initMatchState({ version, seed, leftSeat: 'a', spells: { a: mySpells, b: bot.spells }, log: false });
    const botBot = bot.make();
    const clock = D.createClock(null);
    const names = { left: LIVE_NAMES.left, right: LIVE_NAMES.right };
    if (opts && opts.names) {
      for (const k of ['left', 'right']) if (typeof opts.names[k] === 'string' && opts.names[k]) names[k] = opts.names[k];
    }
    const feed = createEffectFeed(() => names, D);
    let playing = false, quality = defaultQuality();
    let assetMode = null, assetsReady = false;
    let last = 0, raf = 0, alpha = 0, prevPos = null;
    let nowMs = root.performance && typeof root.performance.now === 'function' ? root.performance.now() : 0;
    const particles = () => (quality === 'low' ? LOW_PARTICLE_LIMIT : PARTICLE_LIMIT);
    const decide = (seat, view) => {
      if (seat === 'b') return botBot.onTurn(view.me, view.opponent, view.game);
      // 人类：方向键 + 数字键；每个决策帧把当前按键状态变成一个决定
      const out = { move: input.dir ? input.dir.slice() : null };
      if (input.cast) { out.cast = { spell: input.cast, aim: view.opponent.pos.slice() }; input.cast = null; }
      return out;
    };
    function stepOnce() {
      const before = E.buildView(st, 'a');
      const aims = capturedAims(before);
      prevPos = { a: before.me.pos.slice(), b: before.opponent.pos.slice() };
      E.step(st, decide);
      const v = E.buildView(st, 'a');
      const fresh = D.freshEvents(v, st.tick - 1);
      feed.consume(fresh, v, v.game.spellbook, nowMs, aims);
      if (hooks.onTick) {
        hooks.onTick({
          tick: st.tick, maxTicks: st.maxTicks, over: st.over,
          hp: { left: v.me.hp, right: v.opponent.hp },
          focus: { left: v.me.focus, right: v.opponent.focus },
          spells: { left: v.me.spells, right: v.opponent.spells }, view: v, events: fresh,
        });
      }
    }
    function draw(now, v) {
      if (!assetsReady) return;
      drawScene(ctx, {
        view: v, fx: feed.state.fx, time: now, flash: feed.state.flash,
        appearances, k: fit.k, quality,
        assetMode,
        hud: { names, captions: feed.state.captions, spellsOnly: !fit.hudInCanvas },
        edge: feed.state.edge,
      });
    }
    function frame(now) {
      if (!last) last = now;
      const dt = Math.max(0, Math.min(120, now - last));
      last = now;
      nowMs = now;
      if (playing && !st.over) {
        const step = clock.advance(dt, 1);
        for (let i = 0; i < step.steps && !st.over; i++) stepOnce();
        alpha = step.alpha;
        if (st.over) {
          playing = false;
          if (hooks.onEnd) hooks.onEnd({ over: st.over, view: E.buildView(st, 'a') });
        }
      }
      feed.age(dt, nowMs, particles());
      const v = E.buildView(st, 'a');
      if (prevPos && alpha < 1) {
        v.me.pos = [lerp(prevPos.a[0], v.me.pos[0], alpha), lerp(prevPos.a[1], v.me.pos[1], alpha)];
        v.opponent.pos = [lerp(prevPos.b[0], v.opponent.pos[0], alpha), lerp(prevPos.b[1], v.opponent.pos[1], alpha)];
      }
      draw(now, v);
      raf = root.requestAnimationFrame(frame);
    }
    const requestedMode = (hooks && hooks.assetMode) || (opts && opts.assetMode);
    const assetPromise = requestedMode ? Promise.resolve(requestedMode) : preloadVisualAssets();
    assetPromise.then((mode) => { assetMode = resolveAssetMode(mode); assetsReady = true; }).catch(() => {
      assetMode = resolveAssetMode(DEFAULT_ASSET_MODE);
      assetsReady = true;
    });
    if (!requestedMode && typeof root.setTimeout !== 'function') {
      assetMode = resolveAssetMode(DEFAULT_ASSET_MODE);
      assetsReady = true;
    }
    stepOnce(); // 先出一帧初始画面（tick 0 决策）
    clock.reset(st.tick);
    raf = root.requestAnimationFrame(frame);
    return {
      play() { playing = true; last = 0; },
      pause() { playing = false; },
      setDir(d) { input.dir = d; },
      cast(id) { input.cast = id; },
      setQuality(q) {
        quality = q === 'low' ? 'low' : 'high';
        feed.prune(particles());
      },
      quality: () => quality,
      destroy() { root.cancelAnimationFrame(raf); raf = 0; if (fit.stop) fit.stop(); },
      state: () => ({ tick: st.tick, over: st.over }),
      info: () => ({ myName, botName }),
    };
  }

  root.WizardRender = {
    RAW_W, RAW_H, LAYOUT, ANCHORS, proj, project: projectPoint, fitCanvas,
    PARTICLE_LIMIT, pruneEffects, drawScene, createReplay, createLive, SPELL_NAME, SPELL_COLOR,
    SPELL_SHAPE, STATUS_TEXT, TEXT_LIFE, EDGE_LIFE, BEAM_LIFE, makeHitEffects, makeReleaseEffects,
    preloadVisualAssets, resolveAssetMode, visualEventSignature,
    createPresentationReplay, createPresentationLive,
  };
})(typeof self !== 'undefined' ? self : this);
