'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const {
  PNG_SIG,
  encodePng,
  parsePng,
  validateWizardSpriteBuffer,
  validateWizardSpriteDataUrl,
  makeSquareAvatarBuffer,
} = require('../games/wizard/pixel_validate');

function rgba(width, height, fn) {
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const c = fn(x, y) || [0, 0, 0, 0];
    out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
  }
  return out;
}

function png(width, height, fn) {
  return encodePng(width, height, rgba(width, height, fn));
}

function dataUrl(buf) { return `data:image/png;base64,${buf.toString('base64')}`; }

// 独立的测试夹具编码器，避免生产编码器与解析器共享同一处错误时互相掩盖。
function fixtureChunk(tag, data) {
  const bytes = Buffer.concat([Buffer.from(tag), data]);
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([head, bytes, tail]);
}
function fixturePng(depth, type, rows, extra = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(32, 0); ihdr.writeUInt32BE(48, 4); ihdr[8] = depth; ihdr[9] = type;
  return Buffer.concat([PNG_SIG, fixtureChunk('IHDR', ihdr), ...extra, fixtureChunk('IDAT', zlib.deflateSync(rows)), fixtureChunk('IEND', Buffer.alloc(0))]);
}

test('阶段4生成的12张巫师精灵图和6张守护兽图尺寸正确且可解析', () => {
  const dir = path.join(__dirname, '..', 'games', 'wizard', 'public', 'sprites');
  for (let i = 1; i <= 12; i++) {
    const file = path.join(dir, `wizard-${String(i).padStart(2, '0')}.png`);
    assert.equal(fs.existsSync(file), true, file);
    const info = parsePng(fs.readFileSync(file));
    assert.deepEqual([info.width, info.height], [128, 48]);
    assert.ok(info.colors <= 12, `${file}: ${info.colors} colors`);
  }
  for (const id of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
    const file = path.join(dir, `guardian-${id}.png`);
    assert.equal(fs.existsSync(file), true, file);
    const info = parsePng(fs.readFileSync(file));
    assert.deepEqual([info.width, info.height], [144, 32]);
    assert.ok(info.colors <= 12, `${file}: ${info.colors} colors`);
  }
});

test('32×48、16色以内的 PNG 立绘通过，data URL 也通过', () => {
  const buf = png(32, 48, (x, y) => (x < 16 ? [10, 20, 30, 255] : [40, 50, 60, 255]));
  const r = validateWizardSpriteBuffer(buf);
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual([r.width, r.height], [32, 48]);
  assert.equal(r.colors, 2);
  const d = validateWizardSpriteDataUrl(dataUrl(buf));
  assert.equal(d.error, undefined, d.error);
});

test('非 PNG 签名被拒绝', () => {
  const fake = Buffer.alloc(32 * 48 * 4, 0);
  const r = validateWizardSpriteBuffer(fake);
  assert.match(r.error || '', /PNG|签名|解析/);
});

test('1:1 方图被拒绝', () => {
  const r = validateWizardSpriteBuffer(png(32, 32, () => [1, 2, 3, 255]));
  assert.match(r.error || '', /32×48|尺寸/);
});

test('31×48 图片被拒绝', () => {
  const r = validateWizardSpriteBuffer(png(31, 48, () => [1, 2, 3, 255]));
  assert.match(r.error || '', /32×48|尺寸/);
});

test('17 色图片被拒绝', () => {
  const r = validateWizardSpriteBuffer(png(32, 48, (x, y) => {
    const n = (x + y) % 17;
    return [n, n * 3, n * 7, 255];
  }));
  assert.match(r.error || '', /16|颜色/);
});

test('超过100KB图片被拒绝', () => {
  const tooBig = Buffer.concat([png(32, 48, () => [1, 2, 3, 255]), Buffer.alloc(100 * 1024)]);
  const r = validateWizardSpriteBuffer(tooBig);
  assert.match(r.error || '', /100KB/);
});

test('像素立绘能生成48×48方形头像，仍是合法PNG', () => {
  const sprite = png(32, 48, (x, y) => (x < 16 ? [1, 2, 3, 255] : [5, 6, 7, 255]));
  const avatar = makeSquareAvatarBuffer(sprite);
  assert.ok(Buffer.isBuffer(avatar));
  assert.equal(avatar.subarray(0, 8).equals(PNG_SIG), true);
  const info = parsePng(avatar);
  assert.deepEqual([info.width, info.height], [48, 48]);
  assert.ok(info.colors <= 16);
});

test('16个不透明色的立绘生成方图时不会增加第17色', () => {
  const sprite = png(32, 48, (x) => [x % 16, (x % 16) * 5, (x % 16) * 9, 255]);
  const info = parsePng(makeSquareAvatarBuffer(sprite));
  assert.equal(info.colors, 16);
});

test('浏览器使用的RGBA过滤行可被真实还原，透明隐藏RGB不增加颜色数', () => {
  const rows = Buffer.alloc(48 * 129);
  for (let y = 0; y < 48; y++) {
    rows[y * 129] = 1; // PNG Sub filter: each channel stores difference from left pixel.
    rows[y * 129 + 1] = 11; rows[y * 129 + 2] = 22; rows[y * 129 + 3] = 33; rows[y * 129 + 4] = 255;
  }
  const info = parsePng(fixturePng(8, 6, rows));
  assert.equal(info.colors, 1);
  assert.deepEqual(Array.from(info.rgba.subarray(-4)), [11, 22, 33, 255]);
});

test('1-bit索引PNG和透明调色板会实际展开像素再计色', () => {
  const rows = Buffer.alloc(48 * 5);
  for (let y = 0; y < 48; y++) rows[y * 5 + 1] = 0x80;
  const buf = fixturePng(1, 3, rows, [
    fixtureChunk('PLTE', Buffer.from([0, 0, 0, 9, 19, 29])),
    fixtureChunk('tRNS', Buffer.from([0, 255])),
  ]);
  const r = validateWizardSpriteBuffer(buf);
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.colors, 2);
  assert.deepEqual(Array.from(r.rgba.subarray(0, 8)), [9, 19, 29, 255, 0, 0, 0, 0]);
});

test('损坏CRC与缺少结尾的图片被拒绝', () => {
  const valid = png(32, 48, () => [1, 2, 3, 255]);
  const broken = Buffer.from(valid); broken[29] ^= 1;
  assert.match(validateWizardSpriteBuffer(broken).error || '', /校验|PNG/);
  assert.match(validateWizardSpriteBuffer(valid.subarray(0, -12)).error || '', /完整|PNG/);
});

test('解压后像素长度不匹配的PNG被拒绝，不能以小尺寸头包裹巨大像素流', () => {
  const huge = fixturePng(8, 6, Buffer.alloc(200000));
  assert.match(validateWizardSpriteBuffer(huge).error || '', /解析|长度|PNG/);
});

test('data URL拒绝伪造MIME和破损base64', () => {
  const valid = dataUrl(png(32, 48, () => [1, 2, 3, 255]));
  assert.match(validateWizardSpriteDataUrl(valid.replace('image/png', 'image/jpeg')).error || '', /PNG/);
  assert.match(validateWizardSpriteDataUrl(valid + '!').error || '', /PNG|解析/);
});
