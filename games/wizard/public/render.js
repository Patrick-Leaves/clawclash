'use strict';
// 巫师对决 · 45 度等距画布渲染器 + 回放/试玩驱动器。
// 只依赖浏览器原生 canvas 与 /wizard-engine.js 暴露的 WizardEngine 全局，不引入第三方库。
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
  const PALETTE = {
    left: { robe: '#2e7dff', robeDark: '#1e4fa8', hat: '#5cc8ff', trim: '#e6fbff' },
    right: { robe: '#ff3b3b', robeDark: '#a82020', hat: '#ffb02e', trim: '#ffe066' },
  };
  const SPELL_COLOR = {
    stun: '#ff3b3b', disarm: '#ff7a1a', tickle: '#d8e2f0', fireball: '#ff7a1a', frost: '#5cc8ff',
    cleave: '#ffffff', shield: '#2e7dff', petrify: '#9a9fb5', impede: '#7b3fe4', silence: '#2a2f7a',
    dispel: '#ffd84a', dance: '#ff6fc8', shatter: '#a8ecff', blast: '#ffb02e', shadowblade: '#ffffff',
    guardian: '#d8e2f0', hang: '#ffe066', hellfire: '#ff7a1a',
  };
  const SPELL_NAME = {
    stun: '昏雷咒', disarm: '缴杖咒', tickle: '痒笑咒', fireball: '炎弹咒', frost: '霜冻咒', cleave: '裂风咒',
    shield: '护壁咒', petrify: '石缚咒', impede: '阻滞咒', silence: '噤声咒', dispel: '止咒令', dance: '乱舞咒',
    shatter: '碎裂咒', blast: '爆燃咒', shadowblade: '无影刃', guardian: '守护兽召唤', hang: '倒悬咒', hellfire: '魔焰',
  };

  const proj = (x, y) => [ORIGIN_X + (x - y) * (TILE_W / 2), ORIGIN_Y + (x + y) * (TILE_H / 2)];
  const lerp = (a, b, t) => a + (b - a) * t;
  const images = new Map();
  const deaths = new WeakMap();
  function pruneEffects(list) {
    if (!Array.isArray(list)) return [];
    const live = list.filter((e) => !e || !Number.isFinite(e.time) || !Number.isFinite(e.life) || e.time < e.life);
    return live.length > PARTICLE_LIMIT ? live.slice(live.length - PARTICLE_LIMIT) : live;
  }
  function imageFor(url) {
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
  function spriteUrl(look) {
    if (look && look.kind === 'upload') return look.spriteUrl;
    const n = look && Number.isInteger(look.preset) && look.preset >= 1 && look.preset <= 12 ? look.preset : 1;
    return `/games/wizard/sprites/wizard-${String(n).padStart(2, '0')}.png`;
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
  function drawSprite(ctx, w, side, opts) {
    const look = opts.appearance || { kind: 'preset', preset: side === 'left' ? 1 : 2 };
    const item = imageFor(spriteUrl(look));
    if (!item) return false;
    const [x, y] = proj(w.pos[0], w.pos[1]);
    const hurt = opts.flash && opts.flash[side] > 0, dead = w.hp <= 0;
    const frame = look.kind === 'upload' ? 0 : dead ? 3 : hurt ? 2 : w.casting ? 1 : 0;
    ctx.save(); ctx.translate(Math.round(x), Math.round(y + (dead ? 0 : Math.sin(opts.time / 300) >= 0 ? 1 : 0)));
    if (side === 'right') ctx.scale(-1, 1);
    if (w.status && w.status.hang > 0) { ctx.translate(0, -48); ctx.scale(1, -1); }
    if (dead) {
      const p = opts.defeatProgress || 0;
      ctx.globalAlpha = 1 - 0.6 * p;
      ctx.rotate(look.kind === 'upload' ? Math.PI / 2 * p : -Math.PI / 2 * (1 - p));
    }
    if (w.status && w.status.petrify > 0) ctx.filter = 'grayscale(1) brightness(0.85)';
    ctx.drawImage(item.image, frame * 32, 0, 32, 48, -16, -46, 32, 48);
    if (hurt) {
      const white = whiteImage(item);
      if (white) { ctx.globalAlpha = .85; ctx.drawImage(white, frame * 32, 0, 32, 48, -16, -46, 32, 48); }
    }
    if (w.casting && !dead) { ctx.fillStyle = SPELL_COLOR[w.casting.spell] || '#fff'; ctx.fillRect(9, -34, 2, 2); }
    ctx.restore(); return true;
  }

  // 背景图就绪：直接用 hall-back.png（夜空、高窗、看台、地面、台侧都已画好）。
  // 加载失败：用 32 色 fillRect 画一份简化大厅——夜空色带、铺到画面四边的地面、
  // 舞台台面与两条前缘 8px 石台侧面，保证「地板不悬在黑里」。
  function drawHallBackdrop(ctx) {
    const back = imageFor('/games/wizard/sprites/hall-back.png');
    if (back) { ctx.drawImage(back.image, 0, 0); return; }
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
  function drawHall(ctx, time, quality) {
    drawHallBackdrop(ctx);
    drawFlags(ctx, time);
    drawBraziers(ctx, time);
    drawDust(ctx, time, quality);
  }
  // 前景图（栏杆、火盆底座、下角半截柱）叠在角色与特效之后；加载失败就不画。
  function drawHallFront(ctx) {
    const front = imageFor('/games/wizard/sprites/hall-front.png');
    if (front) ctx.drawImage(front.image, 0, 0);
  }

  // 18×6 菱形地砖 + 中线符文：程序绘制在背景图之上，与引擎坐标精确对齐。
  function drawTiles(ctx, time) {
    for (let x = 0; x < 18; x++) {
      for (let y = 0; y < 6; y++) {
        const [sx, sy] = proj(x + 0.5, y + 0.5);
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
    const [mx0, my0] = proj(9, 0), [mx1, my1] = proj(9, 6);
    ctx.strokeStyle = 'rgba(168,236,255,.5)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(mx0, my0); ctx.lineTo(mx1, my1); ctx.stroke();
    for (const [rx, ry] of [[2, 1], [16, 1], [2, 5], [16, 5]]) {
      const [sx, sy] = proj(rx, ry);
      ctx.strokeStyle = 'rgba(255,224,102,.55)';
      ctx.beginPath(); ctx.moveTo(sx, sy - 4); ctx.lineTo(sx + 4, sy); ctx.lineTo(sx, sy + 4); ctx.lineTo(sx - 4, sy); ctx.closePath(); ctx.stroke();
    }
  }

  function drawShadow(ctx, x, y) {
    const [sx, sy] = proj(x, y);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.ellipse(sx, sy + 2, 9, 4, 0, 0, Math.PI * 2); ctx.fill();
  }

  // 程序化纸片人（阶段 4 换成精灵图）：长袍 + 尖帽 + 魔杖；面向对手，右方镜像
  function drawWizard(ctx, w, side, opts) {
    const [sx, sy] = proj(w.pos[0], w.pos[1]);
    const flip = side === 'right';
    const pal = PALETTE[side];
    const bob = Math.sin((opts.time + (side === 'left' ? 0 : 300)) / 300) * 1.2;
    const st = w.status || {};
    const hasSprite = drawSprite(ctx, w, side, opts);
    if (!hasSprite) {
    ctx.save();
    ctx.translate(sx, sy + bob);
    if (flip) ctx.scale(-1, 1);
    if (st.petrify > 0) ctx.globalAlpha = 0.85;
    if (st.hang > 0) ctx.scale(1, -1);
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
    const top = proj(w.pos[0], w.pos[1]);
    if (st.stun > 0) star(ctx, top[0], top[1] - 40, '#ffe066', opts.time || 0);
    if (st.silence > 0) bubble(ctx, top[0] + 10, top[1] - 38, '…', '#2a2f7a');
    if (st.dance > 0) bubble(ctx, top[0] - 10, top[1] - 38, '♪', '#ff6fc8');
    if (w.shield > 0) shieldBubble(ctx, top[0], top[1] - 16);
    if (w.guardian) guardianBlob(ctx, top[0] + (flip ? -18 : 18), top[1] - 8, side, opts.appearance && opts.appearance.guardian, opts.time);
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
      const full = opts.chantFull || 12;
      const done = 1 - Math.min(1, w.casting.releaseIn / (full / 10));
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
    ctx.fillStyle = 'rgba(216,226,240,.9)';
    ctx.beginPath(); ctx.ellipse(x, y, 7, 4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(168,236,255,.5)';
    ctx.beginPath(); ctx.ellipse(x, y, 10, 6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#d8e2f0';
    ctx.fillRect(x - 2 + (side === 'left' ? 5 : -5), y - 6, 3, 3);
  }

  function drawEffects(ctx, fx, time) {
    for (const e of fx) {
      const k = e.time / e.life;
      ctx.globalAlpha = Math.max(0, 1 - k);
      if (e.type === 'beam') {
        ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = e.jag ? 3.2 : 4;
        const [gx0, gy0] = proj(e.from[0], e.from[1]);
        const [gx1, gy1] = proj(e.to[0], e.to[1]);
        ctx.beginPath(); ctx.moveTo(gx0, gy0); ctx.lineTo(gx1, gy1); ctx.stroke();
        ctx.strokeStyle = e.color; ctx.lineWidth = e.jag ? 1.6 : 2.4;
        const [x0, y0] = proj(e.from[0], e.from[1]);
        const [x1, y1] = proj(e.to[0], e.to[1]);
        if (e.jag) {
          ctx.beginPath(); ctx.moveTo(x0, y0);
          const n = 7;
          for (let i = 1; i < n; i++) {
            const t = i / n;
            ctx.lineTo(lerp(x0, x1, t) + (i % 2 ? 3 : -3), lerp(y0, y1, t) + (i % 2 ? -2 : 2));
          }
          ctx.lineTo(x1, y1); ctx.stroke();
        } else {
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        }
      } else if (e.type === 'burst') {
        const [x, y] = proj(e.at[0], e.at[1]);
        const r = 6 + k * 18;
        ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, r * .65, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = e.color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = e.color;
        for (let i = 0; i < 6; i++) {
          const a = i * 1.05 + k;
          ctx.fillRect(x + Math.cos(a) * r - 1, y + Math.sin(a) * r - 1, 2, 2);
        }
      } else if (e.type === 'text') {
        const [x, y] = proj(e.at[0], e.at[1]);
        ctx.fillStyle = e.color || '#fff'; ctx.font = 'bold 9px monospace'; ctx.textAlign = 'center';
        ctx.fillText(e.text, x, y - 30 - k * 14);
      } else if (e.type === 'cone') {
        const [x, y] = proj(e.from[0], e.from[1]);
        ctx.strokeStyle = e.color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 26, e.ang - 0.5, e.ang + 0.5); ctx.stroke();
        ctx.globalAlpha *= .35;
        ctx.fillStyle = e.color;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(e.ang - .5) * 26, y + Math.sin(e.ang - .5) * 14); ctx.lineTo(x + Math.cos(e.ang + .5) * 26, y + Math.sin(e.ang + .5) * 14); ctx.closePath(); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawProjectiles(ctx, list, appearances, time) {
    for (const p of list) {
      const [x, y] = proj(p.pos[0], p.pos[1]);
      if (p.spell === 'guardian') {
        const a = appearances && appearances[p.owner === 'me' ? 'a' : 'b'];
        guardianBlob(ctx, x, y, p.owner === 'me' ? 'left' : 'right', a && a.guardian, time, true);
        continue;
      }
      const r = Math.max(2, p.radius * 26);
      const c = SPELL_COLOR[p.spell] || '#fff';
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.6)';
      ctx.fillRect(x - 1, y - 1, 2, 2);
      // 拖尾
      const [tx, ty] = proj(p.pos[0] - p.vel[0] * 0.08, p.pos[1] - p.vel[1] * 0.08);
      ctx.strokeStyle = c; ctx.globalAlpha = 0.35; ctx.lineWidth = r;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function drawZones(ctx, list, time) {
    for (const z of list) {
      const [x, y] = proj(z.center[0], z.center[1]);
      const r = z.radius * 30;
      if (z.spell === 'hellfire') {
        for (let i = 0; i < 9; i++) {
          const a = (i * 2.4 + time / 250) % (Math.PI * 2);
          const rr = r * (0.35 + 0.5 * ((i % 3) / 2));
          ctx.fillStyle = i % 2 ? 'rgba(255,122,26,.55)' : 'rgba(255,224,102,.45)';
          ctx.fillRect(x + Math.cos(a) * rr - 2, y + Math.sin(a) * rr * 0.55 - 3 + Math.sin(time / 120 + i) * 2, 4, 5);
        }
      } else {
        ctx.strokeStyle = 'rgba(255,59,59,.85)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.55, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,59,59,.15)';
        ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.55, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function drawClash(ctx, clash, time) {
    if (!clash) return;
    const [x0, y0] = proj(9, 3);
    ctx.strokeStyle = 'rgba(92,200,255,.85)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x0 - 60, y0); ctx.lineTo(x0 + 60, y0); ctx.stroke();
    const push = Math.max(-50, Math.min(50, (clash.myTotal - clash.oppTotal) * 12));
    ctx.fillStyle = '#ffd84a';
    ctx.beginPath(); ctx.arc(x0 + push, y0, 4 + Math.sin(time / 90) * 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,59,59,.85)';
    ctx.beginPath(); ctx.moveTo(x0 + push, y0); ctx.lineTo(x0 + 60, y0); ctx.stroke();
    // 角力条
    const total = Math.max(1, clash.myTotal + clash.oppTotal);
    const w = 120, left = (RAW_W - w) / 2;
    ctx.fillStyle = 'rgba(11,14,26,.8)'; ctx.fillRect(left, 10, w, 8);
    ctx.fillStyle = '#5cc8ff'; ctx.fillRect(left, 10, (w * clash.myTotal) / total, 8);
    ctx.fillStyle = '#ff3b3b'; ctx.fillRect(left + (w * clash.myTotal) / total, 10, w - (w * clash.myTotal) / total, 8);
    ctx.strokeStyle = '#ffe066'; ctx.strokeRect(left, 10, w, 8);
    ctx.fillStyle = '#e6fbff'; ctx.font = '7px monospace'; ctx.textAlign = 'center';
    ctx.fillText(`角力 第 ${clash.round} / 5 回合`, RAW_W / 2, 27);
  }

  // ------------------------------------------------------------
  // 场景绘制：view 来自 WizardEngine.buildView(st, 'a')
  // 首行设一次整数倍变换，之后不得再有整体变换（固定镜头）。
  // ------------------------------------------------------------
  function drawScene(ctx, opts) {
    const { view, fx, time, flash, alpha } = opts;
    const k = opts.k || 1;
    const quality = opts.quality === 'low' ? 'low' : 'high';
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, RAW_W, RAW_H);
    drawHall(ctx, time, quality);
    drawTiles(ctx, time);
    drawZones(ctx, view.game.zones, time);
    // 深度排序：远的先画（x+y 小）
    const actors = [
      { kind: 'w', data: view.me, side: 'left', key: view.me.pos[0] + view.me.pos[1] },
      { kind: 'w', data: view.opponent, side: 'right', key: view.opponent.pos[0] + view.opponent.pos[1] },
    ].sort((a, b) => a.key - b.key);
    const fallen = deaths.get(ctx) || {};
    deaths.set(ctx, fallen);
    for (const a of actors) {
      if (a.data.hp <= 0) { if (fallen[a.side] == null) fallen[a.side] = time; } else delete fallen[a.side];
      drawShadow(ctx, a.data.pos[0], a.data.pos[1]);
      drawWizard(ctx, a.data, a.side, { time, flash, chantFull: 12, appearance: opts.appearances && opts.appearances[a.side === 'left' ? 'a' : 'b'], defeatProgress: Math.min(1, (time - fallen[a.side]) / 500) });
    }
    drawProjectiles(ctx, view.game.projectiles, opts.appearances, time);
    drawEffects(ctx, pruneEffects(fx), time);
    drawHallFront(ctx);
    drawClash(ctx, view.game.clash, time);
    if (alpha !== 1) { /* 位置插值在调用方完成 */ }
  }

  // ------------------------------------------------------------
  // 画布尺寸：按显示宽度与设备像素比取 640×360 的整数倍，保持像素锐利。
  // cssWidth 取实际显示宽度；k = clamp(round(cssWidth*dpr/RAW_W), 1, 4)。
  // 宽屏（>=720 CSS px）把 HUD 叠进画面，窄屏用画外 DOM 信息。
  // ------------------------------------------------------------
  function fitCanvas(canvas, opts = {}) {
    const dpr = opts.dpr != null ? opts.dpr : (root.devicePixelRatio || 1);
    const cssWidth = canvas.clientWidth || RAW_W;
    const k = Math.max(1, Math.min(4, Math.round((cssWidth * dpr) / RAW_W)));
    canvas.width = RAW_W * k;
    canvas.height = RAW_H * k;
    const hudInCanvas = cssWidth >= 720;
    const parent = canvas.parentElement;
    if (parent && parent.classList && typeof parent.classList.toggle === 'function') {
      parent.classList.toggle('wz-hud-in-canvas', hudInCanvas);
    }
    return { k, cssWidth, hudInCanvas };
  }
  // 观察画布尺寸变化重算 k：优先 ResizeObserver，否则退回窗口 resize；destroy 时解除。
  function watchCanvas(canvas) {
    const state = { k: fitCanvas(canvas).k, stop: null };
    const refit = () => { state.k = fitCanvas(canvas).k; };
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
  // 回放驱动
  // ------------------------------------------------------------
  // 决定日志 → 回放表的实现已迁到导播层 director.js（页面按脚本顺序先载入它）；这里只在
  // createReplay 真正建状态时懒查一次，避免把同一份逻辑抄两遍。
  function decisionsOf(log) {
    const D = root.WizardDirector;
    if (!D || typeof D.mapDecisions !== 'function') throw new Error('回放需要先载入导播层 director.js');
    return D.mapDecisions(log);
  }

  function createReplay(canvas, payload, hooks = {}) {
    const E = root.WizardEngine;
    const ctx = canvas.getContext('2d');
    const fit = watchCanvas(canvas);
    let st, fx = [], flash = { left: 0, right: 0 }, lastSeq = 0;
    let playing = false, speed = 1, acc = 0, last = 0, raf = 0, prevPos = null, alpha = 0;
    const tickMs = 100;

    function build() {
      const rng = payload.seatDrawn === false ? payload.rngLog.slice() : payload.rngLog.slice(1);
      st = E.initMatchState({
        version: payload.version, spells: payload.spells, leftSeat: payload.leftSeat,
        rngLog: rng, replay: decisionsOf(payload.decisionLog), maxTicks: payload.maxTicks || 900,
      });
      fx = []; flash = { left: 0, right: 0 }; lastSeq = 0;
      prevPos = null; alpha = 0;
    }
    function view() { return E.buildView(st, 'a'); }
    function pushEffects(v) {
      const seatOf = (who) => (who === 'me' ? 'left' : 'right');
      for (const e of v.game.events) {
        if (e.type === 'release' && e.aim) {
          const caster = e.who === 'me' ? v.me.pos : v.opponent.pos;
          const target = e.who === 'me' ? v.opponent.pos : v.me.pos;
          const book = v.game.spellbook[e.spell] || {};
          if (book.type === 'beam') {
            fx.push({ type: 'beam', from: caster, to: [e.aim[0], e.aim[1]], color: SPELL_COLOR[e.spell], jag: e.spell === 'stun', life: 300, time: 0 });
          } else if (book.type === 'cone') {
            const dx = target[0] - caster[0], dy = target[1] - caster[1];
            fx.push({ type: 'cone', from: caster, ang: Math.atan2(dy, dx), color: SPELL_COLOR[e.spell], life: 260, time: 0 });
          }
        } else if (e.type === 'release' && !e.aim) {
          // 自身/召唤：施法者脚下一圈光
          const p = e.who === 'me' ? v.me.pos : v.opponent.pos;
          if (e.spell === 'shield' || e.spell === 'dispel' || e.spell === 'guardian') {
            fx.push({ type: 'burst', at: p, color: SPELL_COLOR[e.spell], life: 420, time: 0 });
          }
        } else if (e.type === 'hit' || e.type === 'burn' || e.type === 'bleed') {
          const p = e.who === 'me' ? v.me.pos : v.opponent.pos;
          flash[e.who === 'me' ? 'left' : 'right'] = 120;
          if (e.damage) fx.push({ type: 'text', at: p, text: '-' + e.damage, color: '#ff7a1a', life: 650, time: 0 });
          fx.push({ type: 'burst', at: p, color: SPELL_COLOR[e.spell] || '#fff', life: 300, time: 0 });
        } else if (e.type === 'clashEnd') {
          fx.push({ type: 'burst', at: [9, 3], color: '#ffd84a', life: 600, time: 0 });
        }
      }
    }
    function stepOnce() {
      prevPos = { a: st.w.a ? [st.w.a.x / 1000, st.w.a.y / 1000] : null, b: st.w.b ? [st.w.b.x / 1000, st.w.b.y / 1000] : null };
      E.step(st, null);
      const v = view();
      pushEffects(v);
      hooks.onTick && hooks.onTick({
        tick: st.tick, maxTicks: st.maxTicks, over: st.over, hp: { left: v.me.hp, right: v.opponent.hp },
        focus: { left: v.me.focus, right: v.opponent.focus }, clash: v.game.clash,
        spells: { left: v.me.spells, right: v.opponent.spells }, events: v.game.events,
      });
    }
    function draw(now) {
      const v = view();
      // 简单插值：用上一帧位置向当前位置过渡
      if (prevPos && alpha < 1) {
        const eps = 0.0001;
        if (prevPos.a) v.me.pos = [lerp(prevPos.a[0], v.me.pos[0], alpha) || v.me.pos[0], lerp(prevPos.a[1], v.me.pos[1], alpha) || v.me.pos[1]];
        if (prevPos.b) v.opponent.pos = [lerp(prevPos.b[0], v.opponent.pos[0], alpha) || v.opponent.pos[0], lerp(prevPos.b[1], v.opponent.pos[1], alpha) || v.opponent.pos[1]];
        void eps;
      }
      drawScene(ctx, { view: v, fx, time: now, flash, appearances: payload.appearances, k: fit.k });
    }
    function frame(now) {
      if (!last) last = now;
      const dt = Math.min(120, now - last); last = now;
      for (const e of fx) e.time += dt;
      flash.left = Math.max(0, flash.left - dt); flash.right = Math.max(0, flash.right - dt);
      fx = pruneEffects(fx);
      if (playing && !st.over) {
        acc += dt * speed;
        while (acc >= tickMs && !st.over) { acc -= tickMs; stepOnce(); }
        alpha = Math.min(1, acc / tickMs);
      }
      draw(now);
      if (st.over && playing) { playing = false; hooks.onEnd && hooks.onEnd(finish()); }
      raf = requestAnimationFrame(frame);
    }
    function finish() {
      let ok = null;
      try { ok = E.replayFrom(payload).endHash === payload.endHash; } catch { ok = false; }
      return { over: st.over, integrityOk: ok };
    }
    build();
    hooks.onTick && hooks.onTick({ tick: 0, maxTicks: st.maxTicks, over: null, hp: { left: 100, right: 100 }, focus: { left: 5, right: 5 } });
    raf = requestAnimationFrame(frame);
    return {
      play() { playing = true; acc = 0; last = 0; },
      pause() { playing = false; },
      toggle() { playing ? this.pause() : this.play(); },
      setSpeed(s) { speed = s; },
      seek(tick) {
        const target = Math.max(0, Math.min((payload.maxTicks || 900) - 1, tick | 0));
        build();
        playing = false;
        for (let i = 0; i < target && !st.over; i++) stepOnce();
        alpha = 1;
        hooks.onTick && hooks.onTick({ tick: st.tick, maxTicks: st.maxTicks, over: st.over });
      },
      destroy() { cancelAnimationFrame(raf); if (fit.stop) fit.stop(); },
      state: () => ({ tick: st.tick, over: st.over, maxTicks: st.maxTicks }),
      _finish: finish,
    };
  }

  // ------------------------------------------------------------
  // 键盘试玩（浏览器本地；人类固定左半场）
  // ------------------------------------------------------------
  function createLive(canvas, { bot, mySpells, myName, botName, appearances }, hooks = {}) {
    const E = root.WizardEngine;
    const ctx = canvas.getContext('2d');
    const fit = watchCanvas(canvas);
    const input = { dir: null, cast: null };
    const st = E.initMatchState({ seed: (Math.random() * 1e9) | 0, leftSeat: 'a', spells: { a: mySpells, b: bot.spells }, log: false });
    const botBot = bot.make();
    let fx = [], flash = { left: 0, right: 0 }, playing = false, acc = 0, last = 0, raf = 0, alpha = 0, prevPos = null;
    const tickMs = 100;
    const decide = (seat, view) => {
      if (seat === 'b') return botBot.onTurn(view.me, view.opponent, view.game);
      // 人类：方向键 + 数字键；每个决策帧把当前按键状态变成一个决定
      const out = { move: input.dir ? input.dir.slice() : null };
      if (input.cast) { out.cast = { spell: input.cast, aim: view.opponent.pos.slice() }; input.cast = null; }
      return out;
    };
    function pushEffects(v) {
      for (const e of v.game.events) {
        if (e.type === 'release' && e.aim) {
          const caster = e.who === 'me' ? v.me.pos : v.opponent.pos;
          const book = v.game.spellbook[e.spell] || {};
          if (book.type === 'beam') fx.push({ type: 'beam', from: caster, to: e.aim.slice(), color: SPELL_COLOR[e.spell], jag: e.spell === 'stun', life: 300, time: 0 });
          if (book.type === 'cone') fx.push({ type: 'cone', from: caster, ang: Math.atan2(v.opponent.pos[1] - caster[1], v.opponent.pos[0] - caster[0]), color: SPELL_COLOR[e.spell], life: 260, time: 0 });
        } else if (e.type === 'hit' || e.type === 'burn' || e.type === 'bleed') {
          const p = e.who === 'me' ? v.me.pos : v.opponent.pos;
          flash[e.who === 'me' ? 'left' : 'right'] = 120;
          if (e.damage) fx.push({ type: 'text', at: p, text: '-' + e.damage, color: '#ff7a1a', life: 650, time: 0 });
          fx.push({ type: 'burst', at: p, color: SPELL_COLOR[e.spell] || '#fff', life: 300, time: 0 });
        }
      }
    }
    function stepOnce() {
      prevPos = { a: [st.w.a.x / 1000, st.w.a.y / 1000], b: [st.w.b.x / 1000, st.w.b.y / 1000] };
      E.step(st, decide);
      const v = E.buildView(st, 'a');
      pushEffects(v);
      hooks.onTick && hooks.onTick({ tick: st.tick, maxTicks: st.maxTicks, over: st.over, hp: { left: v.me.hp, right: v.opponent.hp }, focus: { left: v.me.focus, right: v.opponent.focus }, spells: { left: v.me.spells, right: v.opponent.spells }, view: v });
    }
    function frame(now) {
      if (!last) last = now;
      const dt = Math.min(120, now - last); last = now;
      for (const e of fx) e.time += dt;
      flash.left = Math.max(0, flash.left - dt); flash.right = Math.max(0, flash.right - dt);
      fx = pruneEffects(fx);
      if (playing && !st.over) {
        acc += dt;
        while (acc >= tickMs && !st.over) { acc -= tickMs; stepOnce(); }
        alpha = Math.min(1, acc / tickMs);
        if (st.over) { playing = false; hooks.onEnd && hooks.onEnd({ over: st.over, view: E.buildView(st, 'a') }); }
      }
      const v = E.buildView(st, 'a');
      if (prevPos && alpha < 1) {
        v.me.pos = [lerp(prevPos.a[0], v.me.pos[0], alpha), lerp(prevPos.a[1], v.me.pos[1], alpha)];
        v.opponent.pos = [lerp(prevPos.b[0], v.opponent.pos[0], alpha), lerp(prevPos.b[1], v.opponent.pos[1], alpha)];
      }
      drawScene(ctx, { view: v, fx, time: now, flash, appearances, k: fit.k });
      raf = requestAnimationFrame(frame);
    }
    stepOnce(); // 先出一帧初始画面（tick 0 决策）
    raf = requestAnimationFrame(frame);
    return {
      play() { playing = true; last = 0; },
      pause() { playing = false; },
      setDir(d) { input.dir = d; },
      cast(id) { input.cast = id; },
      destroy() { cancelAnimationFrame(raf); if (fit.stop) fit.stop(); },
      state: () => ({ tick: st.tick, over: st.over }),
      info: () => ({ myName, botName }),
    };
  }

  root.WizardRender = {
    RAW_W, RAW_H, LAYOUT, ANCHORS, proj, fitCanvas,
    PARTICLE_LIMIT, pruneEffects, drawScene, createReplay, createLive, SPELL_NAME, SPELL_COLOR,
  };
})(typeof self !== 'undefined' ? self : this);
