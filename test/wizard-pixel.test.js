'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const {
  PNG_SIG,
  encodePng,
  parsePng,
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

test('高清全色 PNG 的显色像素能逐值往返', () => {
  const pixels = rgba(128, 96, (x, y) => [x, y, (x + y) % 255, 32 + (x % 224)]);
  const decoded = parsePng(encodePng(128, 96, pixels));
  assert.deepEqual([decoded.width, decoded.height], [128, 96]);
  assert.deepEqual(decoded.rgba, pixels);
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
  const r = parsePng(buf);
  assert.equal(r.colors, 2);
  assert.deepEqual(Array.from(r.rgba.subarray(0, 8)), [9, 19, 29, 255, 0, 0, 0, 0]);
});

test('损坏CRC与缺少结尾的图片被拒绝', () => {
  const valid = png(32, 48, () => [1, 2, 3, 255]);
  const broken = Buffer.from(valid); broken[29] ^= 1;
  assert.throws(() => parsePng(broken), /校验|PNG/);
  assert.throws(() => parsePng(valid.subarray(0, -12)), /完整|PNG/);
});

test('解压后像素长度不匹配的PNG被拒绝，不能以小尺寸头包裹巨大像素流', () => {
  const huge = fixturePng(8, 6, Buffer.alloc(200000));
  assert.throws(() => parsePng(huge), /解析|长度|PNG/);
});
