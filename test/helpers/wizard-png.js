'use strict';
const zlib = require('node:zlib');
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function png(width = 32, height = 48, colors = 4) {
  const chunk = (name, data) => {
    const type = Buffer.from(name), out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length); type.copy(out, 4); data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([type, data])), data.length + 8); return out;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * (1 + width * 4) + 1 + x * 4, c = (y * width + x) % colors;
    raw[p] = c * 11 % 256; raw[p + 1] = c * 23 % 256; raw[p + 2] = c * 37 % 256; raw[p + 3] = 255;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const dataUrl = (...args) => 'data:image/png;base64,' + png(...args).toString('base64');
function bitmapSize(bytes) {
  if (bytes.toString('ascii', 8, 16) === 'WEBPVP8L') {
    const dimensions = bytes.readUInt32LE(21);
    return [(dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1];
  }
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}
module.exports = { png, dataUrl, bitmapSize };
