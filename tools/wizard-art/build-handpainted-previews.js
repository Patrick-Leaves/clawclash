'use strict';

const fs = require('node:fs');
const path = require('node:path');
const codec = require('../../games/wizard/public/resource-codec');
const { decodeRgba, encodeRgba } = require('./frame-dictionary');
const base = require('../../games/wizard/public/resource-index');
const presets = require('../../games/wizard/public/handpainted-completion-presets-index').resources;
const guardians = require('../../games/wizard/public/handpainted-completion-guardians-index').resources;
const root = path.resolve(__dirname, '../../games/wizard/public');

function crop(index, id, clip) {
  const resourceRoot = path.join(root, 'resources', index.version);
  const manifest = codec.decode(JSON.parse(fs.readFileSync(path.join(resourceRoot, 'groups', id + '.json'))));
  const frame = manifest.frames[manifest.clips[clip].frames[0].id];
  const page = manifest.pages.find(item => item.id === frame.page);
  const image = decodeRgba(fs.readFileSync(path.join(resourceRoot, 'frames', path.posix.basename(page.url))));
  const [left, top, width, height] = frame.rect;
  const stride = width * 4;
  const output = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) {
    const start = ((top + row) * image.width + left) * 4;
    if (frame.mirror) {
      for (let column = 0; column < width; column++) {
        const reverse = start + (width - column - 1) * 4;
        image.rgba.copy(output, row * stride + column * 4, reverse, reverse + 4);
      }
    } else image.rgba.copy(output, row * stride, start, start + stride);
  }
  return encodeRgba(width, height, output);
}

function writePreview(name, image) {
  const file = path.join(root, 'sprites', name + '.png');
  if (fs.existsSync(file)) {
    if (!fs.readFileSync(file).equals(image)) throw Error('Existing preview differs: ' + file);
  } else fs.writeFileSync(file, image, { flag: 'wx' });
}

for (let id = 1; id <= 12; id++) {
  const code = String(id).padStart(2, '0');
  writePreview('wizard-handpainted-' + code, crop(id === 1 ? base : presets, 'handpainted-wizard-' + id, 'idle.right'));
}
for (const id of ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter']) {
  writePreview('guardian-handpainted-' + id, crop(guardians, 'handpainted-guardian-' + id, 'guard'));
}
console.log('已核对 12 张手绘角色预览和 6 张手绘守护兽预览。');
