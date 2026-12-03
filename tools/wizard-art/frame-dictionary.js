'use strict';

// Offline schema1 -> schema2 compiler. No resampling, pose generation or browser code.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { PNG_SIG, crc32 } = require('../../games/wizard/pixel_validate');
const MIB = 1024 * 1024;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const positiveInteger = n => Number.isSafeInteger(n) && n > 0;
const pair = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const size = value => pair(value) && value.every(positiveInteger);
const rectangle = value => Array.isArray(value) && value.length === 4 && value.every(Number.isSafeInteger)
  && value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function pngChunk(type, data) {
  const tag = Buffer.from(type, 'ascii'), result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0); tag.copy(result, 4); data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, data.length + 8)), data.length + 8);
  return result;
}
function encodeScanlines(width, height, scan) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6;
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', header), pngChunk('IDAT', zlib.deflateSync(scan)), pngChunk('IEND', Buffer.alloc(0))]);
}
function encodeRgba(width, height, rgba) {
  const stride = width * 4, scan = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(scan, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return encodeScanlines(width, height, scan);
}

function paeth(left, above, diagonal) {
  const predictor = left + above - diagonal;
  const a = Math.abs(predictor - left), b = Math.abs(predictor - above), c = Math.abs(predictor - diagonal);
  return a <= b && a <= c ? left : b <= c ? above : diagonal;
}

function encodePublishedFrame(width, height, rgba) {
  const original = encodeRgba(width, height, rgba);
  const stride = width * 4, scan = Buffer.alloc((stride + 1) * height);
  const rows = Array.from({length: 5}, () => Buffer.alloc(stride));
  const scores = new Float64Array(5);
  for (let y = 0; y < height; y++) {
    scores.fill(0);
    for (let x = 0; x < stride; x++) {
      const position = y * stride + x, pixel = rgba[position];
      const left = x >= 4 ? rgba[position - 4] : 0;
      const above = y ? rgba[position - stride] : 0;
      const diagonal = y && x >= 4 ? rgba[position - stride - 4] : 0;
      rows[0][x] = pixel;
      rows[1][x] = pixel - left;
      rows[2][x] = pixel - above;
      rows[3][x] = pixel - ((left + above) >>> 1);
      rows[4][x] = pixel - paeth(left, above, diagonal);
      for (let filter = 0; filter < rows.length; filter++) {
        const value = rows[filter][x];
        scores[filter] += Math.min(value, 256 - value);
      }
    }
    let best = 0;
    for (let filter = 1; filter < rows.length; filter++) if (scores[filter] < scores[best]) best = filter;
    const offset = y * (stride + 1);
    scan[offset] = best;
    rows[best].copy(scan, offset + 1);
  }
  const optimized = encodeScanlines(width, height, scan);
  return optimized.length < original.length ? optimized : original;
}

// All current source atlases are non-interlaced RGBA8. Reject other encodings
// explicitly rather than normalize away hidden RGB or silently change pixels.
function decodeRgba(bytes) {
  requireValue(Buffer.isBuffer(bytes) && bytes.length >= 45 && bytes.length <= 64 * MIB
    && bytes.subarray(0, 8).equals(PNG_SIG), 'Source must be a bounded real RGBA PNG');
  let width, height, position = 8, ended = false, idatEnded = false;
  const data = [];
  while (position < bytes.length) {
    requireValue(position + 12 <= bytes.length, 'Incomplete PNG chunk');
    const length = bytes.readUInt32BE(position), type = bytes.toString('ascii', position + 4, position + 8);
    requireValue(length <= bytes.length - position - 12 && /^[A-Za-z]{4}$/.test(type), 'Invalid PNG chunk');
    const body = bytes.subarray(position + 8, position + 8 + length);
    requireValue(crc32(bytes.subarray(position + 4, position + 8 + length)) === bytes.readUInt32BE(position + 8 + length), 'PNG CRC mismatch');
    requireValue(width !== undefined || type === 'IHDR', 'Missing PNG header');
    if (type === 'IHDR') {
      requireValue(position === 8 && length === 13, 'Invalid PNG header');
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      requireValue(positiveInteger(width) && positiveInteger(height) && width * height <= 16 * MIB, 'Source PNG dimension limit');
      requireValue(body[8] === 8 && body[9] === 6 && body[10] === 0 && body[11] === 0 && body[12] === 0,
        'Source PNG must use non-interlaced RGBA8');
    } else if (type === 'IDAT') {
      requireValue(!idatEnded, 'Non-contiguous PNG IDAT'); data.push(body);
    } else if (type === 'IEND') {
      requireValue(length === 0 && data.length > 0 && position + 12 === bytes.length, 'Invalid PNG end');
      ended = true; break;
    } else {
      requireValue((type[0] === type[0].toLowerCase() || type === 'PLTE')
        && !['acTL', 'fcTL', 'fdAT'].includes(type), 'Unsupported PNG chunk');
    }
    if (data.length && type !== 'IDAT') idatEnded = true;
    position += length + 12;
  }
  requireValue(ended, 'Incomplete PNG');
  const stride = width * 4, expected = (stride + 1) * height;
  const raw = zlib.inflateSync(Buffer.concat(data), { maxOutputLength: expected + 1 });
  requireValue(raw.length === expected, 'PNG scanline size mismatch');
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]; requireValue(filter <= 4, 'Invalid PNG filter');
    for (let x = 0; x < stride; x++) {
      const offset = y * stride + x, a = x >= 4 ? rgba[offset - 4] : 0;
      const b = y ? rgba[offset - stride] : 0, c = y && x >= 4 ? rgba[offset - stride - 4] : 0;
      let prediction = 0;
      if (filter === 1) prediction = a;
      if (filter === 2) prediction = b;
      if (filter === 3) prediction = Math.floor((a + b) / 2);
      if (filter === 4) prediction = paeth(a, b, c);
      rgba[offset] = raw[y * (stride + 1) + 1 + x] + prediction;
    }
  }
  return { width, height, rgba };
}

/**
 * readPage(page) -> Promise<Buffer> containing the exact PNG named by schema1.
 * writeFile(relativePath, bytes, metadata) -> Promise<void>; adapter MUST create
 * or verify identical content, never overwrite conflicting/unknown files.
 * No writes occur until the complete input and every output have been validated.
 * rootUrl is a trusted output URL prefix, never a filesystem input path.
 */
async function compileFrameDictionary(input, { readPage, writeFile, rootUrl = '', optimizePng = false } = {}) {
  requireValue(typeof readPage === 'function' && typeof writeFile === 'function', 'readPage/writeFile adapters required');
  requireValue(object(input) && input.schemaVersion === 1, 'Only schemaVersion 1 can be compiled');
  requireValue(typeof rootUrl === 'string' && !/[?#\\]/.test(rootUrl), 'Invalid output rootUrl');
  requireValue(size(input.sourceSize) && pair(input.rootAnchor), 'Invalid sourceSize/rootAnchor');
  requireValue(Array.isArray(input.pages) && input.pages.length > 0 && object(input.frames)
    && Object.keys(input.frames).length > 0 && object(input.clips), 'Missing schema1 pages/frames/clips');
  const manifest = structuredClone(input), sourcePages = new Map(), provenancePages = new Map(), unique = new Map();
  const sourceManifestSha256 = sha256(Buffer.from(JSON.stringify(input)));
  const stats = { logicalFrames: 0, uniqueFrames: 0, sourcePages: 0, sourceCompressedBytes: 0,
    sourceDecodedBytes: 0, logicalDecodedBytes: 0, compressedBytes: 0, decodedBytes: 0,
    maxCompressedBytes: 0, maxDecodedBytes: 0 };
  for (const page of input.pages) {
    requireValue(object(page) && typeof page.id === 'string' && page.id.length > 0 && !sourcePages.has(page.id)
      && typeof page.url === 'string' && page.url.length > 0 && size(page.size)
      && /^[a-f0-9]{64}$/.test(page.sha256), 'Invalid or duplicate source page / missing provenance digest');
    const bytes = await readPage(structuredClone(page));
    const image = decodeRgba(bytes);
    requireValue(image.width === page.size[0] && image.height === page.size[1], `Source dimensions mismatch: ${page.id}`);
    // Existing motion/handpainted metadata hashes RGBA; effects hashes PNG bytes.
    // Verify either known legacy contract, then make its domain explicit.
    const pngSha256 = sha256(bytes), rgbaSha256 = sha256(image.rgba);
    requireValue(page.sha256 === pngSha256 || page.sha256 === rgbaSha256, `Source digest mismatch: ${page.id}`);
    const digestKind = page.sha256 === pngSha256 ? 'png' : 'rgba';
    provenancePages.set(page.id, { ...structuredClone(page), digestKind, pngSha256, rgbaSha256,
      compressedBytes: bytes.length, decodedBytes: image.rgba.length });
    sourcePages.set(page.id, image); stats.sourcePages++;
    stats.sourceCompressedBytes += bytes.length; stats.sourceDecodedBytes += image.rgba.length;
  }
  const frames = Object.create(null);
  for (const [id, frame] of Object.entries(input.frames)) {
    requireValue(object(frame) && sourcePages.has(frame.page) && rectangle(frame.rect) && rectangle(frame.trim), `Invalid frame: ${id}`);
    const image = sourcePages.get(frame.page), [x, y, width, height] = frame.rect;
    requireValue(x + width <= image.width && y + height <= image.height, `Source rectangle outside page: ${id}`);
    requireValue(frame.trim[2] === width && frame.trim[3] === height
      && frame.trim[0] + width <= input.sourceSize[0] && frame.trim[1] + height <= input.sourceSize[1], `Trim/source dimensions mismatch: ${id}`);
    requireValue(object(frame.sockets) && Object.values(frame.sockets).every(pair)
      && (frame.mirror === undefined || typeof frame.mirror === 'boolean'), `Invalid sockets/mirror: ${id}`);
    requireValue(width <= 1024 && height <= 1024 && width * height * 4 <= MIB, `Frame 1024 edge / decoded 1MiB limit: ${id}`);
    const rgba = Buffer.alloc(width * height * 4);
    for (let row = 0; row < height; row++) image.rgba.copy(rgba, row * width * 4,
      ((y + row) * image.width + x) * 4, ((y + row) * image.width + x + width) * 4);
    const rgbaSha256 = sha256(rgba), contentId = `f-${width}x${height}-${rgbaSha256}`;
    let output = unique.get(contentId);
    if (!output) {
      const bytes = (optimizePng ? encodePublishedFrame : encodeRgba)(width, height, rgba);
      requireValue(bytes.length <= MIB, `Frame compressed 1MiB limit: ${id}`);
      const file = `frames/${contentId}.png`;
      output = { bytes, file, page: { id: contentId, url: `${rootUrl.replace(/\/$/, '')}${rootUrl ? '/' : ''}${file}`,
        size: [width, height], sha256: sha256(bytes), rgbaSha256, compressedBytes: bytes.length, decodedBytes: rgba.length } };
      unique.set(contentId, output);
      stats.compressedBytes += bytes.length; stats.decodedBytes += rgba.length;
      stats.maxCompressedBytes = Math.max(stats.maxCompressedBytes, bytes.length);
      stats.maxDecodedBytes = Math.max(stats.maxDecodedBytes, rgba.length);
    }
    const sourcePage = provenancePages.get(frame.page);
    frames[id] = { ...structuredClone(frame), page: contentId, rect: [0, 0, width, height],
      provenance: { page: frame.page, url: sourcePage.url, sha256: sourcePage.sha256, digestKind: sourcePage.digestKind,
        pngSha256: sourcePage.pngSha256, rect: [...frame.rect], rgbaSha256 } };
    stats.logicalFrames++; stats.logicalDecodedBytes += rgba.length;
  }
  for (const [id, clip] of Object.entries(input.clips)) {
    requireValue(object(clip) && typeof clip.loop === 'boolean' && Array.isArray(clip.frames) && clip.frames.length > 0,
      `Invalid clip: ${id}`);
    for (const frame of clip.frames) requireValue(object(frame) && Object.hasOwn(frames, frame.id)
      && Number.isFinite(frame.durationMs) && frame.durationMs > 0, `Invalid clip frame/duration: ${id}`);
  }
  stats.uniqueFrames = unique.size;
  manifest.schemaVersion = 2; manifest.storage = 'frame-dictionary-v1';
  manifest.pages = [...unique.values()].map(entry => entry.page); manifest.frames = frames;
  manifest.provenance = { schemaVersion: 1, manifestSha256: sourceManifestSha256, pages: [...provenancePages.values()] };
  const files = [];
  for (const entry of unique.values()) {
    const metadata = { path: entry.file, sha256: entry.page.sha256, compressedBytes: entry.bytes.length, decodedBytes: entry.page.decodedBytes };
    await writeFile(entry.file, entry.bytes, structuredClone(metadata)); files.push(metadata);
  }
  return { manifest, files, stats };
}

module.exports = { compileFrameDictionary, decodeRgba, encodeRgba };
