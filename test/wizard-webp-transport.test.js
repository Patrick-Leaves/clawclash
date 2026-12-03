'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {createTransport} = require('../games/wizard/public/bounded-transport');

// One opaque 640×360 solid tile encoded as a single VP8L chunk.
const tile = Buffer.from('UklGRi4AAABXRUJQVlA4TCEAAAAvf8JZAAdQnnpUq/8BIUHi//FWIvqf8Z///Oc///nP/wsA', 'base64');
function descriptor(bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    url: '/games/wizard/resources/runtime-v1-' + 'a'.repeat(64) + '/hall/hall-0-' + sha256 + '.webp',
    format: 'webp', size: [640, 360], sha256,
    fileBytes: bytes.length, compressedBytes: bytes.length * 3 + 65536,
  };
}
function fixture(bytes, resultSize = [640, 360]) {
  const decodes = [], requests = [];
  const transport = createTransport({
    fetch(url, options) {
      requests.push({url, cache: options.cache});
      return new Response(bytes, {headers: {'content-type': 'image/webp'}});
    },
    async createImageBitmap(blob) {
      decodes.push(blob.type);
      return {width: resultSize[0], height: resultSize[1], close() {}};
    },
  });
  return {transport, decodes, requests};
}

test('registered lossless hall WebP uses its MIME and cache policy and checks decoded dimensions', async () => {
  const spec = descriptor(tile), f = fixture(tile);
  const image = await f.transport.loadImage(spec);
  assert.deepEqual([image.width, image.height], [640, 360]);
  assert.deepEqual(f.decodes, ['image/webp']);
  assert.deepEqual(f.requests, [{url: spec.url, cache: 'default'}]);
  const wrongSize = fixture(tile, [640, 361]);
  await assert.rejects(wrongSize.transport.loadImage(spec), /dimension/i);
});

test('WebP transport rejects alternate paths, a mismatched digest, malformed chunks and header dimensions', async () => {
  const badTag = Buffer.from(tile); badTag.write('VP8 ', 12, 'ascii');
  const badSize = Buffer.from(tile); badSize[21] = 126;
  const badChunk = Buffer.from(tile); badChunk.writeUInt32LE(5, 16);
  for (const [bytes, change] of [
    [tile, spec => { spec.url = '/games/wizard/sprites/hall.webp'; }],
    [tile, spec => { spec.sha256 = '0'.repeat(64); }],
    [badTag, () => {}], [badSize, () => {}], [badChunk, () => {}],
  ]) {
    const spec = descriptor(bytes), f = fixture(bytes);
    change(spec);
    await assert.rejects(f.transport.loadImage(spec), /WebP|SHA256|dimension/i);
    assert.deepEqual(f.decodes, []);
  }
});
