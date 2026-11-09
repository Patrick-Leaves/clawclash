'use strict';

// 从正式批次 raw 母图确定性重建运行时 PNG，不调用网络、不读密钥。
const fs = require('node:fs');
const path = require('node:path');
const A = require('./formal-assets');

const root = path.join(__dirname, '..', '..');
const rawDir = path.resolve(process.argv[2] || path.join(root, 'output', 'imagegen', 'wizard-formal-v1', 'raw'));
const outDir = path.resolve(process.argv[3] || A.ROOT);
const mappings = [
  ['hall-formal-back', 'scene-back'],
  ['hall-formal-arena', 'scene-arena'],
  ['hall-formal-environment', 'scene-environment'],
  ['hall-formal-front', 'scene-front'],
  ['wizard-formal-01', 'wizard'],
  ['wizard-formal-02', 'wizard'],
  ['spell-fireball-formal', 'fireball'],
  ['impact-fireball-formal', 'impact'],
];

for (const [name, kind] of mappings) {
  const input = path.join(rawDir, `${name}.png`);
  const output = path.join(outDir, `${name}.png`);
  if (!fs.existsSync(input)) throw new Error(`缺少 raw 母图：${input}`);
  if (kind.startsWith('scene-')) A.normalizeSceneLayer(input, output, kind);
  else A.normalizeAtlas(input, output, kind);
  console.log(`${path.relative(root, input)} -> ${path.relative(root, output)}`);
}

const results = A.checkBatch(A.runtimeFiles().map((file) => path.join(outDir, path.basename(file))));
console.log(JSON.stringify(results, null, 2));
if (results.some((result) => result.errors.length)) process.exitCode = 1;
