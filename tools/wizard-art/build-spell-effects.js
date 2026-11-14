'use strict';
// Editable, deterministic pixel sources for all eighteen spell lifecycles.
// Every spell owns its silhouette. World geometry and timing remain in presentation.js.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encodePng } = require('../../games/wizard/pixel_validate');
const Book = require('../../games/wizard/engine/spellbook').book(2);

const SIZE = 64;
const WIDTH = 512;
const HEIGHT = 384;
const STAGES = ['cast', 'flight', 'impact', 'blocked', 'end', 'status', 'expire'];
const COLORS = {
  stun: ['#69cfff', '#d9f7ff', '#2859a3'], disarm: ['#ff8957', '#fff1b0', '#a9313b'],
  tickle: ['#f8a9df', '#fff1ff', '#ab4b9c'], fireball: ['#ff972a', '#fff2a0', '#b72e28'],
  frost: ['#9fe9ff', '#f0ffff', '#467fbc'], cleave: ['#d9ffeb', '#ffffff', '#5f9a98'],
  shield: ['#78c8ff', '#e1fcff', '#3868b3'], petrify: ['#adb9c9', '#f2eee1', '#58617e'],
  impede: ['#ad8dff', '#e8dcff', '#63448f'], silence: ['#6c85e7', '#c3d5ff', '#35345e'],
  dispel: ['#ffd275', '#fff7d0', '#b27933'], dance: ['#ff8ece', '#ffe4fa', '#984596'],
  shatter: ['#9dbbff', '#ffffff', '#4c63ae'], blast: ['#ff7841', '#fff2a3', '#8d333c'],
  shadowblade: ['#e5ecff', '#ffffff', '#9e3154'], guardian: ['#c8e9ed', '#ffffff', '#719baa'],
  hang: ['#ffe28a', '#fffbd3', '#ae7b4a'], hellfire: ['#c53d38', '#ee7951', '#622b42'],
};

function canvas() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const rgb = hex => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
  function dot(x, y, color, alpha = 255) {
    x = Math.round(x); y = Math.round(y);
    if (x < 1 || y < 1 || x >= SIZE - 1 || y >= SIZE - 1) throw new Error(`技能像素超出透明隔离边 ${x},${y}`);
    const offset = (y * SIZE + x) * 4;
    const value = rgb(color);
    rgba[offset] = value[0]; rgba[offset + 1] = value[1]; rgba[offset + 2] = value[2]; rgba[offset + 3] = alpha;
  }
  function box(x, y, width, height, color, alpha) {
    for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) dot(x + dx, y + dy, color, alpha);
  }
  function line(x0, y0, x1, y1, color, thickness = 1, alpha) {
    const length = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= length; i++) box(x0 + (x1 - x0) * i / length, y0 + (y1 - y0) * i / length, thickness, thickness, color, alpha);
  }
  function ring(x, y, rx, ry, color, alpha = 255, begin = 0, end = Math.PI * 2) {
    const count = Math.max(24, Math.ceil((rx + ry) * 4));
    for (let i = 0; i <= count; i++) {
      const angle = begin + (end - begin) * i / count;
      dot(x + Math.cos(angle) * rx, y + Math.sin(angle) * ry, color, alpha);
    }
  }
  function polygon(points, color, alpha = 255) {
    const minY = Math.floor(Math.min(...points.map(point => point[1])));
    const maxY = Math.ceil(Math.max(...points.map(point => point[1])));
    for (let y = minY; y <= maxY; y++) {
      const cuts = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) cuts.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
      cuts.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i += 2) for (let x = Math.ceil(cuts[i]); x <= cuts[i + 1]; x++) dot(x, y, color, alpha);
    }
  }
  return { rgba, dot, box, line, ring, polygon };
}

function paint(id, stage, frame) {
  const c = canvas();
  const [color, light, dark] = COLORS[id];
  const progress = frame / 5;
  const dissipating = stage === 'end' || stage === 'expire';
  const impact = stage === 'impact' || stage === 'blocked';
  const radius = stage === 'cast' ? 5 + progress * 7 : impact ? 7 + progress * 13 : 13;
  const alpha = dissipating ? Math.round(255 * (1 - progress * 0.88)) : 255;
  const centerX = 32, centerY = 32;
  const phase = frame * Math.PI / 3;
  const spark = (x, y, size = 2) => c.box(x, y, size, size, frame % 2 ? color : light, alpha);
  const diamond = (x, y, size, fill = color) => c.polygon([[x, y - size], [x + size / 2, y], [x, y + size], [x - size / 2, y]], fill, alpha);
  const shards = (count, size) => {
    for (let i = 0; i < count; i++) {
      const angle = i * Math.PI * 2 / count + phase * 0.12;
      const r = dissipating ? 8 + progress * 18 : radius;
      diamond(centerX + Math.cos(angle) * r, centerY + Math.sin(angle) * r * .7, size, i % 2 ? color : light);
    }
  };
  switch (id) {
    case 'stun': {
      const branches = impact || dissipating ? 5 : 3;
      for (let branch = 0; branch < branches; branch++) {
        let x = impact ? centerX : 10, y = centerY;
        for (let i = 0; i < 6; i++) {
          const nx = impact ? centerX + Math.cos(branch * 1.26) * (i + 1) * 4 : 10 + (i + 1) * 7;
          const ny = impact ? centerY + Math.sin(branch * 1.26) * (i + 1) * 4 : centerY + Math.sin(i * 3 + phase + branch) * (3 + branch * 2);
          c.line(x, y + 1, nx, ny + 1, dark, 2, alpha);
          c.line(x, y, nx, ny, branch === 0 ? light : color, 1, alpha);
          x = nx; y = ny;
        }
      }
      if (stage === 'status') shards(3, 4);
      break;
    }
    case 'disarm': {
      const coreY = 31 + Math.round(Math.sin(phase));
      c.line(9, 32, 54, 32, dark, 5, alpha); c.line(9, coreY, 54, coreY, color, 3, alpha); c.line(12 + frame, coreY, 53 - frame, coreY, light, 1, alpha);
      if (stage === 'status' || impact || dissipating) {
        const tilt = (progress - .5) * 16;
        c.line(25 - tilt, 45, 39 + tilt, 18, '#a97b57', 2, alpha);
        c.line(26 - tilt, 44, 39 + tilt, 19, light, 1, alpha);
        c.ring(32, 31, 17 + progress * 5, 12, color, alpha, .2, 5.7);
      }
      break;
    }
    case 'tickle': {
      // Soft curved quills and paired barbs stay readable without electrical branches.
      for (let i = 0; i < 3; i++) {
        const offset = (i - 1) * 11;
        const sway = Math.sin(phase + i) * 2;
        const x = 31 + offset + sway, y = 33 + (i - 1) * 5;
        const spread = dissipating ? progress * (i - 1) * 4 : 0;
        const shaft = [];
        for (let step = 0; step < 12; step++) {
          const q = step / 11;
          shaft.push([x - 7 + q * 13 + Math.sin(q * Math.PI) * 3 + spread, y + 14 - q * 28]);
        }
        for (let step = 1; step < shaft.length; step++) {
          const [px, py] = shaft[step];
          c.line(...shaft[step - 1], px, py, color, 2, alpha);
          if (step > 1 && step < 10) {
            const barb = Math.sin(step / 11 * Math.PI) * 6;
            c.line(px, py, px - barb, py - 3, i === 1 ? color : dark, 1, alpha);
            c.line(px, py, px + barb, py + 2, color, 1, alpha);
          }
        }
        c.line(...shaft[3], ...shaft[8], light, 1, alpha);
        if (impact || stage === 'status') {
          c.ring(x + 8, y + 8, 3, 2, light, alpha, .2, 2.8);
          c.line(x + 8, y + 2, x + 10, y, color, 1, alpha);
        }
      }
      break;
    }
    case 'fireball': {
      for (let i = 0; i < 8; i++) {
        const x = impact ? 32 + Math.cos(i * .79) * radius : 35 - i * 3;
        const y = impact ? 32 + Math.sin(i * .79) * radius : 31 + Math.sin(phase + i) * (2 + i * .7);
        diamond(x, y, Math.max(2, 9 - i * .8), i % 2 ? color : dark);
      }
      diamond(37, 31, impact ? 8 * (1 - progress) : 7, light);
      break;
    }
    case 'frost': {
      if (impact || dissipating || stage === 'status') {
        for (let i = 0; i < 6; i++) {
          const angle = i * Math.PI / 3 + Math.sin(phase) * .05;
          const endX = 32 + Math.cos(angle) * radius, endY = 32 + Math.sin(angle) * radius;
          c.line(32, 32, endX, endY, color, 2, alpha);
          c.line(endX, endY, endX - Math.cos(angle - .5) * 6, endY - Math.sin(angle - .5) * 6, light, 1, alpha);
        }
      } else {
        c.polygon([[12, 24], [53, 31], [12, 40], [23, 31]], color, alpha);
        c.line(17, 26, 52, 31, light, 2, alpha); c.line(16, 39, 47, 32, dark, 1, alpha);
        spark(9, 18 + frame * 3); spark(20, 45 - frame);
      }
      break;
    }
    case 'cleave': {
      if (impact || dissipating) {
        // Contact leaves two narrow cuts and short debris strokes.
        const drift = dissipating ? progress * 7 : progress * 3;
        c.polygon([[13 + drift, 47], [46 + drift, 15], [41 + drift, 24], [18 + drift, 44]], light, alpha);
        c.polygon([[20, 43], [48, 28], [43, 34], [24, 42]], color, Math.round(alpha * .7));
        for (let i = 0; i < 4; i++) c.line(18 + i * 8, 17 + i * 8, 13 + i * 8, 16 + i * 8, dark, 1, alpha);
      } else {
        // One tapered crescent, with no concentric wavefronts.
        const outer = [], inner = [];
        for (let i = 0; i <= 24; i++) {
          const q = i / 24;
          const y = 8 + q * 48;
          const x = 23 + Math.sin(q * Math.PI) * (22 + Math.sin(phase) * .8);
          outer.push([x, y]);
          inner.unshift([x - Math.sin(q * Math.PI) * 3.6, y]);
        }
        c.polygon([...outer, ...inner], color, alpha);
        for (let i = 1; i < outer.length; i++) c.line(...outer[i - 1], ...outer[i], light, 1, alpha);
      }
      break;
    }
    case 'shield': {
      const shell = [[32, 5], [45, 10], [53, 23], [54, 42], [45, 54], [32, 59], [19, 54], [10, 42], [11, 23], [19, 10]];
      c.polygon(shell, color, Math.round(alpha * .16));
      for (let i = 0; i < shell.length; i++) c.line(...shell[i], ...shell[(i + 1) % shell.length], i < 4 ? light : color, 1, Math.round(alpha * .72));
      // Fine front hexagonal lattice, distinct from the lightning spell.
      for (let row = 0; row < 5; row++) for (let col = 0; col < 4; col++) {
        const x = 18 + col * 9 + (row % 2 ? 4 : 0), y = 16 + row * 8;
        if (Math.pow((x - 32) / 18, 2) + Math.pow((y - 32) / 25, 2) > .9) continue;
        const hex = [[x - 4, y - 2], [x, y - 4], [x + 4, y - 2], [x + 4, y + 2], [x, y + 4], [x - 4, y + 2]];
        for (let edge = 0; edge < hex.length; edge++) c.line(...hex[edge], ...hex[(edge + 1) % hex.length], edge < 3 ? light : color, 1, Math.round(alpha * (.26 + (row === frame % 5 ? .16 : 0))));
      }
      c.line(21, 13, 15, 27, light, 1, Math.round(alpha * .8));
      if (impact) {
        const x = 43 + Math.sin(phase) * 2;
        c.line(x - 6, 24, x + 6, 31, light, 2, alpha);
        c.line(x + 6, 24, x - 6, 31, light, 1, alpha);
      }
      break;
    }
    case 'petrify': {
      for (let i = 0; i < 8; i++) {
        const angle = i * .79 + phase * .12;
        const r = impact || dissipating ? radius : 10;
        const x = 32 + Math.cos(angle) * r, y = 32 + Math.sin(angle) * r;
        c.polygon([[x - 4, y - 3], [x + 2, y - 5], [x + 5, y + 2], [x - 2, y + 4]], i % 2 ? color : dark, alpha);
        c.line(x - 3, y - 2, x + 2, y - 4, light, 1, alpha);
      }
      if (stage === 'status') c.line(27, 19, 32, 28, dark, 2, alpha);
      break;
    }
    case 'impede': {
      for (let i = 0; i < 4; i++) {
        const x = impact ? 32 : 16 + i * 9;
        c.ring(x, 32, 4 + i + (impact ? progress * 14 : Math.sin(phase + i) * .8), 8 + i * 3, i % 2 ? color : light, alpha);
      }
      c.line(14, 32, 48, 32, dark, 1, alpha);
      break;
    }
    case 'silence': {
      c.line(8, 32, 55, 32, dark, 3, alpha); c.line(9, 31, 54, 31, color, 1, alpha);
      c.ring(34, 31, 11 + (impact ? progress * 9 : Math.sin(phase)), 12, color, alpha);
      c.line(25, 23 + Math.sin(phase), 43, 40 - Math.sin(phase), light, 2, alpha);
      if (stage === 'status') for (let i = 0; i < 3; i++) spark(27 + i * 6, 34, 2);
      break;
    }
    case 'dispel': {
      // Vertical cleansing curtain with one descending golden sweep.
      for (let i = 0; i < 7; i++) {
        const x = 14 + i * 6;
        c.box(x - 1, 7, 3, 50, color, Math.round(alpha * .14));
        c.line(x, 8, x, 56, i % 2 ? color : light, 1, Math.round(alpha * (.2 + (i === frame % 7 ? .22 : 0))));
      }
      const y = 9 + progress * 44;
      c.polygon([[11, y], [32, y - 3], [53, y], [32, y + 3]], color, Math.round(alpha * .8));
      c.line(13, y, 51, y, light, 2, alpha);
      for (let i = 0; i < 6; i++) {
        const x = 16 + i * 6, sy = 9 + (frame * 8 + i * 13) % 44;
        c.line(x, sy - 2, x, sy + 2, light, 1, alpha);
        c.line(x - 1, sy, x + 1, sy, color, 1, alpha);
      }
      break;
    }
    case 'dance': {
      for (let i = 0; i < 3; i++) {
        const x = 18 + i * 13 + Math.sin(phase + i) * 3, y = 33 + Math.cos(phase + i) * 7;
        c.ring(x, y, 4, 3, color, alpha); c.box(x - 2, y - 1, 4, 3, color, alpha);
        c.line(x + 4, y, x + 4, y - 14, light, 2, alpha); c.line(x + 4, y - 14, x + 9, y - 11, color, 2, alpha);
      }
      break;
    }
    case 'shatter': {
      diamond(32, 32, impact ? Math.max(1, 13 - progress * 12) : 8, light);
      shards(7, 5 - progress * (dissipating ? 3 : 1));
      if (!impact) c.ring(32, 32, 15, 15, dark, alpha, phase, phase + 4.8);
      break;
    }
    case 'blast': {
      if (impact || dissipating) {
        const smoke = frame >= 3 || dissipating;
        if (smoke) {
          for (let i = 0; i < 7; i++) {
            const a = i * .9;
            const x = 32 + Math.cos(a) * (10 + progress * 7), y = 27 + Math.sin(a) * 13 - progress * 4;
            c.polygon([[x - 7, y - 4], [x - 3, y - 9], [x + 5, y - 8], [x + 9, y - 1], [x + 6, y + 6], [x - 4, y + 7]],
              i % 2 ? '#70676a' : '#958a86', Math.round(alpha * .45));
          }
        }
        if (frame < 4 && !dissipating) {
          const spread = [.8, 1, 1.02, .9][frame];
          const rise = [.78, 1, 1.03, .92][frame];
          const expand = ([x, y]) => [32 + (x - 32) * spread, 56 + (y - 56) * rise];
          const lobe = (x, y, rx, ry, fill) => {
            const points = Array.from({ length: 24 }, (_, i) => {
              const a = i * Math.PI / 12;
              return expand([x + Math.cos(a) * rx, y + Math.sin(a) * ry]);
            });
            c.polygon(points, fill, alpha);
          };
          // Overlapping rounded fire clouds form one upward billowing explosion.
          // Long curled tongues break the top edge, leaving a broad pressure base.
          for (const [x, y, rx, ry] of [[16, 39, 11, 14], [29, 29, 13, 18], [44, 35, 12, 16], [32, 46, 24, 12]]) {
            lobe(x, y, rx, ry, '#e65a24');
          }
          c.polygon([[9, 39], [13, 24], [10, 17], [20, 22], [25, 30], [26, 17], [32, 6], [31, 18], [35, 22], [40, 10], [40, 5], [48, 16], [47, 29], [54, 23], [53, 16], [58, 29], [54, 46]].map(expand), '#e65a24', alpha);
          for (const [x, y, rx, ry] of [[18, 38, 8, 11], [29, 30, 9, 14], [42, 36, 9, 11], [32, 46, 20, 10]]) {
            lobe(x, y, rx, ry, '#ffae37');
          }
          c.polygon([[14, 42], [17, 31], [16, 25], [23, 32], [27, 38], [28, 22], [32, 15], [31, 27], [36, 31], [40, 23], [43, 16], [43, 30], [48, 36], [50, 29], [51, 42]].map(expand), '#ffae37', alpha);
          const core = [10, 13, 9, 4][frame];
          lobe(32, 42, core + 2, core, '#fff2a3');
          lobe(31, 43, core * .55, core * .62, '#ffffff');
          // Interior curls make the cloud read as rolling fire instead of a radial star.
          for (const [x, y] of [[21, 28], [40, 31]]) {
            const [cx, cy] = expand([x, y]);
            c.ring(cx, cy, 4 * spread, 5 * rise, '#e65a24', alpha, -.5, Math.PI * 1.15);
          }
        }
        for (let i = 0; i < 10; i++) {
          const a = i * Math.PI / 5 + .2, r = Math.min(28, 17 + progress * 12);
          c.line(32 + Math.cos(a) * (r - 3), 32 + Math.sin(a) * (r - 3), 32 + Math.cos(a) * r, 32 + Math.sin(a) * r,
            i % 2 ? color : light, 1, Math.round(alpha * (1 - progress * .65)));
        }
      } else {
        diamond(32, 32, 9, '#e65a24'); diamond(33, 31, 6, '#ffae37'); diamond(34, 30, 3, light);
        for (let i = 0; i < 4; i++) spark(19 + i * 7, 42 + Math.sin(phase + i) * 3, 2);
      }
      break;
    }
    case 'shadowblade': {
      if (stage === 'status' || impact || dissipating) {
        for (let i = 0; i < 3; i++) {
          const x = 18 + i * 10;
          c.polygon([[x, 48], [x + 13, 16], [x + 10, 33], [x + 2, 45]], i === 1 ? light : color, alpha);
        }
      } else for (let i = 0; i < 3; i++) {
        const x = 14 + (i % 2) * 7 + Math.round(Math.sin(phase + i)), y = 20 + i * 12;
        c.box(x, y - 1, 9, 3, '#9c6b48', alpha);
        c.box(x, y - 2, 2, 5, '#654253', alpha);
        c.line(x + 9, y - 5, x + 9, y + 5, '#a0a9bc', 2, alpha);
        c.polygon([[x + 11, y - 3], [x + 28, y - 2], [x + 36, y], [x + 28, y + 3], [x + 11, y + 3]], color, alpha);
        c.line(x + 12, y - 2, x + 34, y, light, 1, alpha);
        c.line(x + 11, y + 3, x + 29, y + 2, '#8b99b7', 1, alpha);
      }
      if (stage === 'status' || impact || dissipating) for (let i = 0; i < 4; i++) {
        const x = 20 + i * 8, y = 35 + (frame * 3 + i * 5) % 19;
        c.polygon([[x, y - 5], [x + 3, y], [x, y + 3], [x - 2, y]], dark, alpha);
      }
      break;
    }
    case 'guardian': {
      c.ring(32, 37, 18 + Math.sin(phase) * 2, 9, color, alpha);
      for (const [x, y] of [[22, 22], [30, 18], [39, 20], [45, 26]]) diamond(x, y, 4, light);
      c.polygon([[23, 35], [27, 27], [36, 27], [42, 36], [34, 41]], color, alpha);
      if (impact || dissipating) shards(8, 2);
      break;
    }
    case 'hang': {
      const sway = Math.sin(phase) * 2;
      c.line(14, 18, 44 + sway, 18, color, 2, alpha); c.line(44 + sway, 18, 44 + sway, 36, light, 2, alpha);
      c.ring(36 + sway, 36, 8 + progress * 2, 8, color, alpha, 0, Math.PI);
      if (stage === 'status') {
        c.line(32, 12, 32, 46, dark, 1, alpha);
        c.ring(32, 46, 12, 4, color, alpha);
      }
      if (dissipating) shards(5, 2);
      break;
    }
    case 'hellfire': {
      // Angular beast heads within a continuously changing flame silhouette.
      for (let i = 0; i < 4; i++) {
        const x = 15 + i * 11, top = 12 + (i * 7 + frame * 3) % 14;
        c.polygon([[x - 7, 49], [x - 8, 31], [x - 2, top + 5], [x + 1, top], [x + 4, top + 11], [x + 9, 32], [x + 7, 49]], i % 2 ? dark : color, alpha);
        c.polygon([[x - 3, 47], [x - 2, top + 15], [x + 3, top + 11], [x + 4, 47]], light, Math.round(alpha * .8));
        if (i === 2) { c.box(x - 4, top + 11, 2, 2, dark, alpha); c.box(x + 2, top + 11, 2, 2, dark, alpha); }
      }
      break;
    }
  }
  const customStages = ['tickle', 'cleave', 'shield', 'dispel', 'blast', 'shadowblade', 'hellfire'].includes(id);
  if (stage === 'cast' && !customStages) {
    c.ring(32, 32, radius + 6, (radius + 6) * .65, dark, 160);
    for (let i = 0; i < 5; i++) { const angle = i * 1.257 + phase * .3; spark(32 + Math.cos(angle) * (radius + 7), 32 + Math.sin(angle) * (radius + 7) * .65); }
  }
  if (stage === 'blocked' && !customStages) c.ring(32, 32, 10 + progress * 16, 10 + progress * 16, '#d5efff', alpha, -1.4, 1.4);
  // A travelling highlight makes the beam and state loops visibly animate too.
  spark(22 + frame * 4, 30 + Math.sin(phase) * 3, 1);
  return c.rgba;
}

function build() {
  const root = path.join(__dirname, '..', '..');
  const spells = {};
  const ids = Object.keys(Book);
  const contactWidth = ids.length * SIZE;
  const contact = Buffer.alloc(contactWidth * STAGES.length * SIZE * 4);
  for (const id of Object.keys(Book)) {
    const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
    const frames = {}, clips = {};
    let count = 0;
    for (const stage of STAGES) {
      const refs = [];
      for (let index = 0; index < 6; index++) {
        const pixels = paint(id, stage, index);
        if (index === 3) {
          const left = ids.indexOf(id) * SIZE, top = STAGES.indexOf(stage) * SIZE;
          for (let row = 0; row < SIZE; row++) pixels.copy(contact, ((top + row) * contactWidth + left) * 4, row * SIZE * 4, (row + 1) * SIZE * 4);
        }
        const x = count % 8 * SIZE, y = Math.floor(count / 8) * SIZE;
        for (let row = 0; row < SIZE; row++) pixels.copy(rgba, ((y + row) * WIDTH + x) * 4, row * SIZE * 4, (row + 1) * SIZE * 4);
        const frameId = `${stage}-${index}`;
        frames[frameId] = { page: 'p0', rect: [x, y, SIZE, SIZE], trim: [0, 0, SIZE, SIZE], sockets: {} };
        refs.push({ id: frameId, durationMs: 60 });
        count++;
      }
      clips[stage] = { loop: stage === 'flight' || stage === 'status', frames: refs };
    }
    const filename = `spell-${id}-lifecycle-v1.png`;
    const encoded = encodePng(WIDTH, HEIGHT, rgba);
    fs.writeFileSync(path.join(root, 'games/wizard/public/sprites', filename), encoded);
    const revision = id === 'blast' ? 3 : 2;
    spells[id] = { schemaVersion: 1, assetRevision: `spell-lifecycle-2026-11-14-v${revision}`, spell: id,
      sourceSize: [SIZE, SIZE], rootAnchor: [32, 32],
      pages: [{ id: 'p0', url: `/games/wizard/sprites/${filename}?v=spell-lifecycle-${revision}`, size: [WIDTH, HEIGHT], sha256: crypto.createHash('sha256').update(encoded).digest('hex') }], frames, clips };
  }
  const source = `'use strict';\n// Generated by tools/wizard-art/build-spell-effects.js. Edit that pixel source.\n(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.WizardSpellEffects = factory();\n}(typeof globalThis !== 'undefined' ? globalThis : this, function () {\n  return ${JSON.stringify({ spells })};\n}));\n`;
  fs.writeFileSync(path.join(root, 'games/wizard/public/effects.js'), source);
  const qa = path.join(root, 'QA', '巫师对决动画全量扩展_2026-11-13');
  fs.mkdirSync(qa, { recursive: true });
  fs.writeFileSync(path.join(qa, 'spell-contact.png'), encodePng(contactWidth, STAGES.length * SIZE, contact));
  console.log(`技能图集已生成 ${Object.keys(spells).length} 套，每套 ${WIDTH}×${HEIGHT}，十二技能解码 ${(WIDTH * HEIGHT * 4 * 12 / 1024 / 1024).toFixed(1)} MiB`);
  return spells;
}
if (require.main === module) build();
module.exports = { build, paint, COLORS, STAGES };
