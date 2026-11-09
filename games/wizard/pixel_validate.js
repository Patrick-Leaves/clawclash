'use strict';
// 巫师立绘只做静态 PNG 解码；不调用外部程序，也不执行图片里的任何内容。
// Canvas 导出的非交错 PNG 和常见索引 PNG 都可解析。上传后重新编码，丢弃元数据。
const zlib = require('zlib');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PARSE_PIXELS = 1024 * 1024;
const MAX_SPRITE_BYTES = 100 * 1024;
const MAX_COLORS = 16;
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const tag = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0); tag.copy(out, 4); data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([tag, data])), data.length + 8);
  return out;
}
function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > 1024 * 1024
    || !rgba || rgba.length !== width * height * 4) throw new Error('PNG 像素尺寸不正确');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) Buffer.from(rgba).copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function countColors(rgba) {
  const colors = new Set();
  for (let i = 0; i < rgba.length; i += 4) {
    // 完全透明的像素只有一种视觉颜色，隐藏 RGB 不参与计数。
    colors.add(rgba[i + 3] === 0 ? '0' : `${rgba[i]},${rgba[i + 1]},${rgba[i + 2]},${rgba[i + 3]}`);
  }
  return colors.size;
}
function parsePng(buf, options = {}) {
  const maxPixels = options.maxPixels === undefined ? MAX_PARSE_PIXELS : options.maxPixels;
  if (!Number.isInteger(maxPixels) || maxPixels <= 0) throw new Error('PNG 像素上限不正确');
  if (!Buffer.isBuffer(buf) || buf.length < 45 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('PNG 签名不正确');
  let offset = 8, header = null, palette = null, transparency = null, ended = false, idatEnded = false;
  const idat = [];
  while (offset < buf.length) {
    if (offset + 12 > buf.length) throw new Error('PNG 数据不完整');
    const len = buf.readUInt32BE(offset);
    if (len > buf.length - offset - 12) throw new Error('PNG 数据不完整');
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (!/^[A-Za-z]{4}$/.test(type) || crc32(buf.subarray(offset + 4, offset + 8 + len)) !== buf.readUInt32BE(offset + 8 + len)) {
      throw new Error('PNG 数据校验失败');
    }
    if (!header && type !== 'IHDR') throw new Error('PNG 缺少 IHDR');
    if (type === 'IHDR') {
      if (header || offset !== 8 || len !== 13) throw new Error('PNG IHDR 不正确');
      header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], type: data[9] };
      if (!header.width || !header.height || header.width * header.height > maxPixels) throw new Error('PNG 图片尺寸过大');
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw new Error('暂不支持此 PNG 编码，请重新像素化');
      const supported = (header.type === 0 || header.type === 3) ? [1, 2, 4, 8].includes(header.depth) : [2, 4, 6].includes(header.type) && header.depth === 8;
      if (!supported) throw new Error('暂不支持此 PNG 颜色格式，请重新像素化');
    } else if (type === 'PLTE') {
      if (palette || idat.length || !len || len > 768 || len % 3) throw new Error('PNG 调色板不正确');
      palette = data;
    } else if (type === 'tRNS') {
      if (transparency || idat.length) throw new Error('PNG 透明色数据不正确');
      transparency = data;
    } else if (type === 'IDAT') {
      if (idatEnded) throw new Error('PNG 像素数据顺序不正确');
      idat.push(data);
    } else if (type === 'IEND') {
      if (len !== 0 || !idat.length || offset + 12 !== buf.length) throw new Error('PNG 结尾不正确');
      ended = true; break;
    } else {
      if (type[0] === type[0].toUpperCase() || ['acTL', 'fcTL', 'fdAT'].includes(type)) throw new Error('不支持此 PNG 图片格式');
    }
    if (idat.length && type !== 'IDAT') idatEnded = true;
    offset += len + 12;
  }
  if (!ended || !header || !idat.length) throw new Error('PNG 数据不完整');
  const { width, height, depth, type } = header;
  if (type === 3 && (!palette || palette.length / 3 > 1 << depth)) throw new Error('PNG 调色板不正确');
  if (transparency && ((type === 0 && transparency.length !== 2) || (type === 2 && transparency.length !== 6)
    || (type === 3 && (!palette || transparency.length > palette.length / 3)) || type === 4 || type === 6)) throw new Error('PNG 透明色数据不正确');
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[type];
  const rowBytes = Math.ceil(width * channels * depth / 8), bpp = Math.max(1, Math.ceil(channels * depth / 8));
  const expected = (rowBytes + 1) * height;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 }); }
  catch { throw new Error('PNG 像素数据无法解析'); }
  if (raw.length !== expected) throw new Error('PNG 像素数据长度不正确');
  const scan = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)], base = y * rowBytes;
    if (filter > 4) throw new Error('PNG 像素过滤方式不正确');
    for (let x = 0; x < rowBytes; x++) {
      const a = x >= bpp ? scan[base + x - bpp] : 0;
      const b = y ? scan[base + x - rowBytes] : 0;
      const c = y && x >= bpp ? scan[base + x - rowBytes - bpp] : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
      scan[base + x] = (raw[y * (rowBytes + 1) + x + 1] + predictor) & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4), mask = (1 << depth) - 1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4, row = y * rowBytes;
    let r, g, b, a = 255;
    if (type === 0 || type === 3) {
      const bit = x * depth, n = (scan[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask;
      if (type === 3) {
        if (n * 3 + 2 >= palette.length) throw new Error('PNG 调色板索引不正确');
        r = palette[n * 3]; g = palette[n * 3 + 1]; b = palette[n * 3 + 2];
        if (transparency && n < transparency.length) a = transparency[n];
      } else {
        r = g = b = Math.round(n * 255 / mask);
        if (transparency && n === transparency.readUInt16BE(0)) a = 0;
      }
    } else {
      const j = row + x * channels;
      r = scan[j]; g = type === 4 ? r : scan[j + 1]; b = type === 4 ? r : scan[j + 2];
      if (type === 4) a = scan[j + 1];
      if (type === 6) a = scan[j + 3];
      if (type === 2 && transparency && r === transparency.readUInt16BE(0) && g === transparency.readUInt16BE(2) && b === transparency.readUInt16BE(4)) a = 0;
    }
    rgba[o] = a ? r : 0; rgba[o + 1] = a ? g : 0; rgba[o + 2] = a ? b : 0; rgba[o + 3] = a;
  }
  return { width, height, colors: countColors(rgba), rgba };
}
function validateWizardSpriteBuffer(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { error: '立绘图片为空' };
  if (buf.length > MAX_SPRITE_BYTES) return { error: '立绘图片需 ≤100KB，请重新像素化' };
  try {
    // 先查固定尺寸，再进行解压；不能让任意大图消耗主进程内存。
    if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG) || buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') return { error: '仅支持完整的 PNG 立绘图片' };
    if (buf.readUInt32BE(16) !== 32 || buf.readUInt32BE(20) !== 48) return { error: `立绘尺寸必须为 32×48（当前 ${buf.readUInt32BE(16)}×${buf.readUInt32BE(20)}），请先像素化` };
    const info = parsePng(buf);
    if (info.colors > MAX_COLORS) return { error: `立绘最多使用 16 色（当前 ${info.colors} 色），请重新像素化` };
    return { ...info, ext: 'png', buf: encodePng(32, 48, info.rgba) };
  } catch (e) { return { error: e.message || 'PNG 立绘无法解析，请重新像素化' }; }
}
function validateWizardSpriteDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_SPRITE_BYTES / 3) * 4 + 32) return { error: '立绘图片需 ≤100KB，请重新像素化' };
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m || m[1].length % 4 !== 0) return { error: '仅支持 PNG 立绘图片' };
  const buf = Buffer.from(m[1], 'base64');
  if (buf.toString('base64') !== m[1]) return { error: 'PNG 立绘数据无法解析' };
  return validateWizardSpriteBuffer(buf);
}
function makeSquareAvatarBuffer(spriteBuffer) {
  const sprite = validateWizardSpriteBuffer(spriteBuffer);
  if (sprite.error) throw new Error(sprite.error);
  const rgba = Buffer.alloc(48 * 48 * 4);
  // 已有透明色就透明留边；不透明16色图用左上角原色留边，避免额外引入第17色。
  let hasTransparent = false;
  for (let i = 3; i < sprite.rgba.length; i += 4) if (sprite.rgba[i] === 0) { hasTransparent = true; break; }
  if (!hasTransparent) for (let i = 0; i < rgba.length; i += 4) sprite.rgba.copy(rgba, i, 0, 4);
  for (let y = 0; y < 48; y++) sprite.rgba.copy(rgba, (y * 48 + 8) * 4, y * 32 * 4, (y + 1) * 32 * 4);
  return encodePng(48, 48, rgba);
}

module.exports = { PNG_SIG, MAX_SPRITE_BYTES, MAX_COLORS, MAX_PARSE_PIXELS, crc32, encodePng, parsePng, validateWizardSpriteBuffer, validateWizardSpriteDataUrl, makeSquareAvatarBuffer };
