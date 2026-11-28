'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parsePng } = require('../games/wizard/pixel_validate');
const { HANDPAINTED_HALL } = require('../games/wizard/public/visual');
const { staticImages } = require('../games/wizard/public/resource-index');

test('PC hand-painted battlefield has four opaque full-size tiles and exact indexed bytes', () => {
  assert.equal(HANDPAINTED_HALL.length, 4);
  for (const url of HANDPAINTED_HALL) {
    const file = path.join(__dirname, '../games/wizard/public/sprites', path.posix.basename(url));
    const bytes = fs.readFileSync(file);
    const image = parsePng(bytes);
    const indexed = staticImages[url];
    assert.deepEqual([image.width, image.height], [640, 360]);
    assert.deepEqual(indexed.size, [image.width, image.height]);
    assert.equal(indexed.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(indexed.fileBytes, bytes.length);
    assert.equal(indexed.decodedBytes, image.rgba.length);
    for (let i = 3; i < image.rgba.length; i += 4) assert.equal(image.rgba[i], 255);
  }
});
