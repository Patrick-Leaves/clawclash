'use strict';

// gpt-image 输出的巫师图集按视觉顺序排列，但相邻帧的披风/火光会越过
// 64×96 宫格边界。直接固定裁切会在每一帧里叠入下一帧的碎片。
// 本工具在每个宫格中提取最大的连续主体，再居中装回标准宫格。

const fs = require('node:fs');
const path = require('node:path');
const { encodePng, parsePng } = require('../../games/wizard/pixel_validate');

const FRAME_WIDTH = 64;
const FRAME_HEIGHT = 96;
const FRAME_COUNT = 8;

function principalComponent(info, frame) {
  const x0 = frame * FRAME_WIDTH;
  const alphaAt = (x, y) => info.rgba[(y * info.width + x0 + x) * 4 + 3] > 8;
  const seen = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT);
  let principal = null;
  for (let y = 0; y < FRAME_HEIGHT; y++) {
    for (let x = 0; x < FRAME_WIDTH; x++) {
      const key = y * FRAME_WIDTH + x;
      if (seen[key] || !alphaAt(x, y)) continue;
      const queue = [[x, y]];
      const pixels = [];
      seen[key] = 1;
      for (let cursor = 0; cursor < queue.length; cursor++) {
        const [px, py] = queue[cursor];
        pixels.push([px, py]);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            const ny = py + dy;
            if (nx < 0 || ny < 0 || nx >= FRAME_WIDTH || ny >= FRAME_HEIGHT) continue;
            const nextKey = ny * FRAME_WIDTH + nx;
            if (!seen[nextKey] && alphaAt(nx, ny)) {
              seen[nextKey] = 1;
              queue.push([nx, ny]);
            }
          }
        }
      }
      if (!principal || pixels.length > principal.pixels.length) principal = { pixels };
    }
  }
  if (!principal) throw new Error(`第 ${frame} 帧没有可见巫师`);
  const xs = principal.pixels.map(([x]) => x);
  const ys = principal.pixels.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  return { pixels: principal.pixels, minX, width: maxX - minX + 1, shiftY: 92 - Math.max(...ys) };
}

function repackWizardAtlas(input, output) {
  const info = parsePng(fs.readFileSync(input));
  if (info.width !== FRAME_WIDTH * FRAME_COUNT || info.height !== FRAME_HEIGHT) {
    throw new Error(`巫师图集必须为 ${FRAME_WIDTH * FRAME_COUNT}×${FRAME_HEIGHT}`);
  }
  const rgba = Buffer.alloc(FRAME_WIDTH * FRAME_COUNT * FRAME_HEIGHT * 4);

  for (let frame = 0; frame < FRAME_COUNT; frame++) {
    const component = principalComponent(info, frame);
    if (component.width > FRAME_WIDTH) throw new Error(`第 ${frame} 帧宽度 ${component.width} 超过 ${FRAME_WIDTH}`);
    const targetX = frame * FRAME_WIDTH + Math.floor((FRAME_WIDTH - component.width) / 2);
    for (const [sourceX, y] of component.pixels) {
      const sourceOffset = (y * info.width + frame * FRAME_WIDTH + sourceX) * 4;
      const targetOffset = ((y + component.shiftY) * info.width + targetX + sourceX - component.minX) * 4;
      info.rgba.copy(rgba, targetOffset, sourceOffset, sourceOffset + 4);
    }
  }

  fs.writeFileSync(output, encodePng(FRAME_WIDTH * FRAME_COUNT, FRAME_HEIGHT, rgba));
}

function main(argv) {
  if (argv.length !== 2) {
    throw new Error('用法：node tools/wizard-art/repack-wizard-atlas.js <输入.png> <输出.png>');
  }
  repackWizardAtlas(path.resolve(argv[0]), path.resolve(argv[1]));
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { FRAME_WIDTH, FRAME_HEIGHT, FRAME_COUNT, principalComponent, repackWizardAtlas };
