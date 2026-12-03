'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parsePng } = require('../games/wizard/pixel_validate');
const { HANDPAINTED_HALL, HANDPAINTED_HALL_SOURCE } = require('../games/wizard/public/visual');
const { hallTiles, staticImages, version } = require('../games/wizard/public/resource-index');

test('PC battlefield has four smaller lossless WebP tiles and keeps their PNG masters', () => {
  assert.equal(HANDPAINTED_HALL.length, 4);
  assert.deepEqual(HANDPAINTED_HALL, hallTiles);
  const publicRoot = path.resolve(__dirname, '../games/wizard/public');
  const whitelist = require(path.join(publicRoot, 'resources', version, 'http-whitelist.json'));
  let pngBytes = 0, webpBytes = 0;
  for (const [tile, url] of HANDPAINTED_HALL.entries()) {
    const source = fs.readFileSync(path.join(publicRoot, 'sprites', path.posix.basename(HANDPAINTED_HALL_SOURCE[tile])));
    const image = parsePng(source);
    const name = url.split('/' + version + '/')[1];
    const bytes = fs.readFileSync(path.join(publicRoot, 'resources', version, name));
    const indexed = staticImages[url];
    assert.deepEqual([image.width, image.height], [640, 360]);
    assert.equal(name, 'hall/hall-' + tile + '-' + indexed.sha256 + '.webp');
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8L');
    assert.equal(bytes[20], 0x2f);
    const dimensions = bytes.readUInt32LE(21);
    assert.deepEqual([1 + (dimensions & 0x3fff), 1 + ((dimensions >>> 14) & 0x3fff)], [640, 360]);
    assert.equal(dimensions >>> 28, 0);
    assert.deepEqual(indexed.size, [640, 360]);
    assert.equal(indexed.format, 'webp');
    assert.equal(indexed.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(indexed.fileBytes, bytes.length);
    assert.equal(indexed.decodedBytes, image.rgba.length);
    assert.deepEqual(whitelist.files[name], {sha256: indexed.sha256, fileBytes: bytes.length});
    for (let i = 3; i < image.rgba.length; i += 4) assert.equal(image.rgba[i], 255);
    pngBytes += source.length;
    webpBytes += bytes.length;
  }
  assert.ok(webpBytes < pngBytes * 0.55);
  const [largest, second] = Object.values(staticImages).map(spec => spec.compressedBytes).sort((a, b) => b - a);
  assert.ok(largest + second <= 2 * 1024 * 1024);
});
