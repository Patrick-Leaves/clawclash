'use strict';
// 头像 dataURL 校验：真实 PNG/JPEG 通过；伪造扩展名/无签名的字节必须拒绝。
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAvatarDataUrl } = require('../platform/avatar_validate');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function dataUrl(type, buf) {
  return `data:image/${type};base64,` + buf.toString('base64');
}

function pngHeader(w, h) {
  const b = Buffer.alloc(24);
  PNG_SIG.copy(b, 0);
  b.writeUInt32BE(13, 8);            // IHDR length
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

// 极简 JPEG 标记序列：SOI + SOF0（高/宽 1×1）；只用于校验器解析，不是完整可解码图片。
const JPEG_1x1 = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03]);

test('真实 1×1 PNG 通过', () => {
  const r = validateAvatarDataUrl(dataUrl('png', PNG_1x1));
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.ext, 'png');
});

test('没有 PNG 签名的伪造字节被拒绝', () => {
  const fake = Buffer.alloc(24);
  fake.writeUInt32BE(10, 16); // 宽高字段看起来合法，但没有 PNG 签名/IHDR
  fake.writeUInt32BE(10, 20);
  const r = validateAvatarDataUrl(dataUrl('png', fake));
  assert.match(r.error || '', /无法识别|签名|PNG/);
});

test('带 SOI + SOF 的 JPEG 标记序列通过', () => {
  const r = validateAvatarDataUrl(dataUrl('jpeg', JPEG_1x1));
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.ext, 'jpg');
});

test('没有 JPEG SOI 的伪造字节被拒绝', () => {
  const fake = Buffer.from(JPEG_1x1);
  fake[0] = 0x00;
  fake[1] = 0x00;
  const r = validateAvatarDataUrl(dataUrl('jpeg', fake));
  assert.match(r.error || '', /无法识别|签名|JPEG/);
});

test('非正方形 PNG 被拒绝', () => {
  const r = validateAvatarDataUrl(dataUrl('png', pngHeader(2, 1)));
  assert.match(r.error || '', /正方形/);
});

test('超过 100KB 的图片被拒绝', () => {
  const big = Buffer.alloc(100 * 1024 + 1);
  const r = validateAvatarDataUrl(dataUrl('png', big));
  assert.match(r.error || '', /100KB/);
});

test('非 PNG/JPEG 的 data URL 被拒绝', () => {
  const r = validateAvatarDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
  assert.match(r.error || '', /仅支持/);
});
