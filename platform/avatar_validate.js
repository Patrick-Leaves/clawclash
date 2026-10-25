'use strict';
// 头像 dataURL 校验（纯函数，便于单测）：类型 PNG / JPEG、≤100KB、1:1 正方形。
// 注意：这里只做格式与尺寸解析；真正的字节签名校验见 pngSize/jpegSize 的实现。
const MAX_AVATAR_BYTES = 100 * 1024; // 100KB
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(buf) {
  // 签名 + IHDR：先校验 8 字节 PNG 签名与 IHDR，再读大端宽高（偏移 16/20）
  if (buf.length < 24) return null;
  if (!buf.subarray(0, 8).equals(PNG_SIG)) return null;
  if (buf.readUInt32BE(8) !== 13) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
function jpegSize(buf) {
  // 先校验 JPEG SOI（FF D8），再扫描 SOF 标记取宽高
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    i += 2 + len;
  }
  return null;
}
function validateAvatarDataUrl(dataUrl) {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) return { error: '仅支持 PNG / JPG 图片' };
  const type = m[1];
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return { error: '图片数据无法解析' }; }
  if (buf.length === 0) return { error: '图片为空' };
  if (buf.length > MAX_AVATAR_BYTES) return { error: `图片需 ≤ 100KB（当前 ${Math.round(buf.length / 1024)}KB）` };
  const size = type === 'png' ? pngSize(buf) : jpegSize(buf);
  if (!size || !size.w || !size.h) return { error: '无法识别图片尺寸' };
  if (size.w !== size.h) return { error: `图片必须为正方形 1:1（当前 ${size.w}×${size.h}）` };
  return { type, buf, ext: type === 'png' ? 'png' : 'jpg' };
}

module.exports = { validateAvatarDataUrl, MAX_AVATAR_BYTES };
