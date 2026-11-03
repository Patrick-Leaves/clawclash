'use strict';
// 巫师对决阶段 4 占位素材：原创轮廓、固定尺寸、零第三方依赖。
// 运行 node tools/wizard-art/gen.js；正式美术以后可按同名/同尺寸替换 PNG。
const fs = require('fs');
const path = require('path');
const { encodePng } = require('../../games/wizard/pixel_validate');

const OUT = path.join(__dirname, '../../games/wizard/public/sprites');
const OUTLINE = '#0b0e1a';
const SKIN = '#f0c9a1';
const EYE = '#0b0e1a';
const WHITE = '#ffffff';
const WIZARDS = [
  { name: '星辉学徒', body: '#29488f', shade: '#192d61', light: '#5374b8', trim: '#e9ba52', hair: '#675247', hat: 'point' },
  { name: '赤焰术士', body: '#b63c3b', shade: '#6d242d', light: '#e66a40', trim: '#ffb02e', hair: '#ff7a1a', hat: 'flame' },
  { name: '林语德鲁伊', body: '#4c8552', shade: '#28523c', light: '#8ab267', trim: '#bca16b', hair: '#705744', hat: 'leaf' },
  { name: '霜原先知', body: '#d8e2f0', shade: '#7fa5bc', light: '#ffffff', trim: '#5cc8ff', hair: '#a8ecff', hat: 'ice' },
  { name: '夜影游侠', body: '#312e4c', shade: '#171b2e', light: '#655084', trim: '#b47bd5', hair: '#222334', hat: 'hood' },
  { name: '晨曦修士', body: '#e9d9b4', shade: '#ad976c', light: '#fff1ce', trim: '#e6b83d', hair: '#7b513d', hat: 'round' },
  { name: '雷鸣老者', body: '#747c94', shade: '#41485d', light: '#a9b0c1', trim: '#ffe066', hair: '#d8e2f0', hat: 'elder' },
  { name: '沙海旅人', body: '#bf7c49', shade: '#794f3b', light: '#e2ab65', trim: '#e9d29b', hair: '#705744', hat: 'wrap' },
  { name: '潮汐巫女', body: '#319897', shade: '#205863', light: '#77c5bd', trim: '#ffffff', hair: '#283d62', hat: 'shell' },
  { name: '齿轮发明家', body: '#375f50', shade: '#233e3c', light: '#658b66', trim: '#c28a4b', hair: '#725546', hat: 'goggle' },
  { name: '月下猫巫', body: '#2e3862', shade: '#1c2344', light: '#565b89', trim: '#d8e2f0', hair: '#8991ae', hat: 'cat' },
  { name: '南瓜灯小鬼', body: '#363047', shade: '#1d1c30', light: '#5b4b66', trim: '#ffb02e', hair: '#ff7a1a', hat: 'pumpkin' },
];

function color(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255]; }
function canvas(w, h) {
  const rgba = Buffer.alloc(w * h * 4);
  function dot(x, y, c) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const v = Array.isArray(c) ? c : color(c), i = (y * w + x) * 4;
    for (let k = 0; k < 4; k++) rgba[i + k] = v[k];
  }
  function rect(x, y, width, height, c) { for (let yy = y; yy < y + height; yy++) for (let xx = x; xx < x + width; xx++) dot(xx, yy, c); }
  function line(x1, y1, x2, y2, c) {
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1);
    for (let i = 0; i <= steps; i++) dot(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps, c);
  }
  function ellipse(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) dot(x, y, c);
    }
  }
  function poly(points, c) {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++) for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i], b = points[j];
        if (((a[1] > y) !== (b[1] > y)) && (x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0])) inside = !inside;
      }
      if (inside) dot(x, y, c);
    }
  }
  function outline(c = OUTLINE) {
    const mask = Buffer.from(rgba);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (mask[i + 3]) continue;
      if ([[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([xx, yy]) => xx >= 0 && xx < w && yy >= 0 && yy < h && mask[(yy * w + xx) * 4 + 3])) dot(x, y, c);
    }
  }
  return { rgba, w, h, dot, rect, line, ellipse, poly, outline };
}

function wizardFrame(p, index, frame) {
  const c = canvas(32, 48), { rect, line, ellipse, poly, dot } = c;
  if (frame === 3) {
    // 倒地：保留帽饰与主色的横躺轮廓，脚底锚点仍在画布下沿。
    poly([[4, 36], [17, 33], [20, 36], [19, 43], [4, 43]], p.body);
    rect(6, 39, 13, 3, p.shade); rect(3, 36, 4, 3, p.trim);
    ellipse(23, 38, 4, 4, p.hat === 'pumpkin' ? p.hair : SKIN);
    rect(21, 34, 6, 2, p.hair); dot(25, 38, EYE);
    if (['point', 'cat', 'ice'].includes(p.hat)) poly([[19, 34], [26, 29], [28, 35]], p.body);
    line(10, 44, 28, 44, p.trim); c.outline();
    return c;
  }
  const tilt = frame === 2 ? -2 : 0;
  // 短斗篷和贴身袍改变轮廓，长袍则有两片分开的脚。
  const short = p.hat === 'flame' || p.hat === 'goggle' || p.hat === 'hood';
  rect(10 + tilt, 42, 5, 3, p.shade); rect(18 + tilt, 42, 5, 3, p.shade);
  poly([[11 + tilt, 24], [21 + tilt, 24], [25, short ? 36 : 42], [7, short ? 36 : 42]], p.body);
  poly([[18 + tilt, 25], [22 + tilt, 26], [25, short ? 36 : 42], [17, short ? 36 : 42]], p.shade);
  line(11 + tilt, 28, 9, short ? 35 : 40, p.light);
  if (short) { rect(11, 35, 4, 8, p.body); rect(18, 35, 4, 8, p.shade); }
  rect(10, 33, 13, 2, p.trim);
  if (frame === 1) {
    poly([[18, 25], [24, 24], [27, 18], [24, 17], [21, 22]], p.light);
    rect(25, 17, 3, 3, SKIN); line(27, 18, 30, 10, p.trim); dot(30, 9, WHITE);
    poly([[8, 32], [3, 38], [9, 37]], p.light);
  } else {
    poly([[20 + tilt, 26], [25 + tilt, 28], [26 + tilt, 34], [22 + tilt, 34]], p.light);
    rect(23 + tilt, 33, 3, 3, SKIN); line(25 + tilt, 35, 28 + tilt, 41, p.trim);
  }
  ellipse(16 + tilt, 20, 5, 6, SKIN);
  rect(12 + tilt, 15, 8, 3, p.hair); dot(19 + tilt, 20, EYE); dot(20 + tilt, 23, p.hair);
  // 每个头饰/脸部轮廓都不同，避免仅换色。
  switch (p.hat) {
    case 'point':
      poly([[7 + tilt, 16], [14 + tilt, 3], [19 + tilt, 11], [25 + tilt, 16]], p.body);
      rect(7 + tilt, 15, 19, 3, p.shade); line(12 + tilt, 12, 20 + tilt, 12, p.trim);
      dot(15 + tilt, 8, p.trim); dot(11, 29, p.trim); dot(17, 37, p.trim); break;
    case 'flame':
      poly([[10 + tilt, 16], [10 + tilt, 10], [14 + tilt, 12], [16 + tilt, 4], [20 + tilt, 10], [22 + tilt, 8], [23 + tilt, 17]], p.hair);
      poly([[14 + tilt, 15], [17 + tilt, 8], [19 + tilt, 16]], p.trim);
      poly([[9, 26], [6, 34], [13, 32]], p.light); break;
    case 'leaf':
      poly([[9 + tilt, 21], [10 + tilt, 12], [16 + tilt, 7], [23 + tilt, 13], [23 + tilt, 24], [20 + tilt, 18], [13 + tilt, 16]], p.body);
      line(11 + tilt, 13, 17 + tilt, 10, p.light); poly([[15 + tilt, 12], [14 + tilt, 6], [19 + tilt, 9]], p.trim);
      line(27, 21, 26, 42, p.hair); line(27, 24, 30, 20, p.hair); break;
    case 'ice':
      rect(10, 25, 13, 4, p.light); poly([[10 + tilt, 16], [10 + tilt, 10], [14 + tilt, 12], [16 + tilt, 5], [19 + tilt, 12], [22 + tilt, 9], [23 + tilt, 16]], p.trim);
      dot(16 + tilt, 9, WHITE); line(12, 29, 12, 39, p.trim); break;
    case 'hood':
      poly([[9 + tilt, 25], [9 + tilt, 14], [15 + tilt, 9], [22 + tilt, 13], [24 + tilt, 26], [20 + tilt, 20], [13 + tilt, 18]], p.shade);
      rect(13 + tilt, 22, 10, 4, p.light); dot(19 + tilt, 20, p.trim); line(11, 29, 19, 31, p.trim); break;
    case 'round':
      ellipse(16 + tilt, 14, 7, 5, p.body); rect(10 + tilt, 16, 13, 2, p.trim);
      ellipse(16, 29, 3, 3, p.trim); dot(16, 29, p.light); break;
    case 'elder':
      ellipse(15 + tilt, 13, 6, 4, p.hair); poly([[11 + tilt, 24], [13 + tilt, 30], [17 + tilt, 34], [22 + tilt, 23]], p.hair);
      dot(12 + tilt, 12, p.light); line(14, 33, 18, 34, p.trim); line(18, 34, 16, 36, p.trim); line(16, 36, 20, 35, p.trim); break;
    case 'wrap':
      ellipse(16 + tilt, 13, 7, 6, p.trim); line(10 + tilt, 12, 21 + tilt, 12, p.light); line(10 + tilt, 15, 21 + tilt, 15, p.body);
      poly([[9, 24], [23, 26], [24, 31], [10, 28]], p.trim); rect(5, 23, 3, 13, p.trim); rect(4, 23, 5, 2, p.hair); break;
    case 'shell':
      ellipse(14 + tilt, 17, 6, 8, p.hair); ellipse(17 + tilt, 20, 4, 5, SKIN); dot(20 + tilt, 20, EYE);
      poly([[10 + tilt, 14], [9 + tilt, 10], [12 + tilt, 8], [15 + tilt, 11], [15 + tilt, 15]], p.trim);
      line(9, 38, 13, 40, p.trim); line(13, 40, 17, 38, p.trim); line(17, 38, 22, 40, p.trim); break;
    case 'goggle':
      rect(10 + tilt, 13, 13, 4, p.trim); rect(11 + tilt, 13, 4, 3, p.light); rect(18 + tilt, 13, 4, 3, p.light);
      rect(20, 31, 5, 5, p.trim); dot(21, 32, p.shade); line(7, 27, 6, 34, p.trim); break;
    case 'cat':
      poly([[9 + tilt, 17], [9 + tilt, 6], [15 + tilt, 10], [20 + tilt, 8], [24 + tilt, 5], [24 + tilt, 18]], p.body);
      poly([[11 + tilt, 14], [11 + tilt, 9], [15 + tilt, 13]], p.trim); poly([[20 + tilt, 13], [22 + tilt, 9], [22 + tilt, 15]], p.trim);
      line(9, 33, 5, 36, p.trim); line(5, 36, 5, 40, p.trim); line(5, 40, 8, 40, p.trim); break;
    case 'pumpkin':
      ellipse(16 + tilt, 18, 8, 8, p.hair); line(13 + tilt, 12, 12 + tilt, 23, p.trim); line(20 + tilt, 12, 21 + tilt, 23, p.trim);
      rect(15 + tilt, 8, 3, 3, p.body); poly([[11 + tilt, 17], [14 + tilt, 14], [15 + tilt, 18]], EYE); poly([[18 + tilt, 18], [20 + tilt, 14], [22 + tilt, 17]], EYE);
      line(12 + tilt, 21, 20 + tilt, 23, EYE); poly([[8, 37], [6, 42], [12, 40], [15, 43], [20, 40], [24, 42], [23, 37]], p.shade); break;
  }
  if (frame === 2) { line(26, 22, 29, 20, p.trim); line(26, 25, 30, 25, p.trim); }
  c.outline();
  return c;
}
function joinFrames(frames) {
  const width = frames.reduce((sum, f) => sum + f.w, 0), height = frames[0].h;
  const rgba = Buffer.alloc(width * height * 4);
  let x = 0;
  for (const f of frames) {
    for (let y = 0; y < height; y++) f.rgba.copy(rgba, (y * width + x) * 4, y * f.w * 4, (y + 1) * f.w * 4);
    x += f.w;
  }
  return encodePng(width, height, rgba);
}
function guardianFrame(id, frame) {
  const c = canvas(48, 32), { rect, line, ellipse, poly, dot } = c;
  const body = '#d8e2f0', high = '#ffffff', glow = [168, 236, 255, 160];
  const y = frame === 1 ? -1 : 0, rush = frame === 2;
  if (id === 'owl') {
    ellipse(25, 18 + y, 8, 9, body); ellipse(24, 12 + y, 8, 6, body);
    poly([[18, 16 + y], [rush ? 4 : 10, 8 + y], [12, 23 + y], [20, 24 + y]], body);
    poly([[30, 16 + y], [rush ? 44 : 38, 8 + y], [38, 23 + y], [30, 24 + y]], body);
    ellipse(21, 12 + y, 3, 3, high); ellipse(28, 12 + y, 3, 3, high); dot(22, 12 + y, '#a8ecff'); dot(29, 12 + y, '#a8ecff');
    poly([[24, 15 + y], [27, 15 + y], [25, 18 + y]], high);
  } else {
    ellipse(22, 20 + y, id === 'otter' ? 12 : 10, 5, body);
    ellipse(33, 14 + y, id === 'hare' ? 5 : 6, 5, body); rect(33, 16 + y, 8, 3, body);
    const legs = rush ? [[16, 23, 10, 27], [27, 23, 33, 27]] : [[16, 23, 15, 28], [27, 23, 28, 28]];
    for (const [x1, y1, x2, y2] of legs) { line(x1, y1 + y, x2, y2 + y, body); line(x1 + 1, y1 + y, x2 + 1, y2 + y, body); }
    dot(36, 13 + y, '#a8ecff'); line(17, 17 + y, 27, 17 + y, high);
    if (id === 'deer') {
      line(31, 10 + y, 28, 3 + y, body); line(28, 6 + y, 24, 4 + y, body); line(29, 7 + y, 32, 4 + y, body);
      line(35, 10 + y, 37, 3 + y, body); line(36, 6 + y, 40, 4 + y, body); line(35, 7 + y, 33, 4 + y, body);
    } else if (id === 'wolf' || id === 'fox') {
      poly([[28, 11 + y], [29, 4 + y], [34, 10 + y]], body); poly([[34, 10 + y], [38, 5 + y], [39, 13 + y]], body);
      poly(id === 'fox' ? [[13, 19 + y], [5, 11 + y], [3, 18 + y], [11, 24 + y]] : [[13, 19 + y], [4, 16 + y], [8, 23 + y]], body);
      if (id === 'fox') poly([[5, 11 + y], [3, 18 + y], [7, 17 + y]], high);
    } else if (id === 'hare') {
      ellipse(30, 7 + y, 2, 6, body); ellipse(36, 7 + y, 2, 6, body); ellipse(12, 19 + y, 3, 3, high);
      ellipse(19, 24 + y, 6, 3, body);
    } else if (id === 'otter') {
      ellipse(32, 11 + y, 2, 2, body); line(12, 20 + y, 4, 24 + y, body); line(12, 21 + y, 4, 25 + y, body);
      line(37, 18 + y, 42, 17 + y, high); line(37, 19 + y, 42, 20 + y, high);
    }
  }
  c.outline(glow);
  return c;
}
function generate(outDir = OUT) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  WIZARDS.forEach((p, index) => {
    const name = `wizard-${String(index + 1).padStart(2, '0')}.png`;
    fs.writeFileSync(path.join(outDir, name), joinFrames([0, 1, 2, 3].map((frame) => wizardFrame(p, index, frame))));
    files.push(name);
  });
  for (const id of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
    const name = `guardian-${id}.png`;
    fs.writeFileSync(path.join(outDir, name), joinFrames([0, 1, 2].map((frame) => guardianFrame(id, frame))));
    files.push(name);
  }
  return files;
}
if (require.main === module) console.log(`已生成 ${generate().length} 张巫师/守护兽占位 PNG：${OUT}`);
module.exports = { generate, WIZARDS };
