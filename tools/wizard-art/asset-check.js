'use strict';

// 横向战场与后续图集的离线检查器：只读 PNG，不启动服务、不改数据库。
const path = require('node:path');
const { checkAsset } = require('./horizontal-battle');

function kindOf(file) {
  const name = path.basename(file).toLowerCase();
  if (name.includes('horizontal-back') || name.endsWith('hall-back.png')) return 'back';
  if (name.includes('horizontal-front') || name.endsWith('hall-front.png')) return 'front';
  return null;
}

function report(file) {
  const result = checkAsset(file, kindOf(file));
  const a = result.alpha;
  const lines = [
    `文件：${result.file}`,
    `尺寸：${result.width}×${result.height}；帧数：${result.frames} (frames:${result.frames})；色板：${result.colors} 色`,
    `Alpha：不透明 ${a.opaque}，透明 ${a.transparent}，半透明 ${a.partial}`,
    `锚点：舞台 ${result.anchors.arena.left},${result.anchors.arena.back} → ${result.anchors.arena.right},${result.anchors.arena.front}`,
    result.errors.length ? `错误：${result.errors.join('；')}` : '错误：无',
  ];
  return { ...result, text: lines.join('\n') };
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('用法：node tools/wizard-art/asset-check.js <PNG> [PNG...]');
    process.exitCode = 2;
  } else {
    let bad = false;
    for (const file of files) {
      try {
        const r = report(file);
        console.log(r.text);
        if (r.errors.length) bad = true;
      } catch (e) {
        bad = true;
        console.log(`文件：${file}\n错误：${e.message || e}`);
      }
    }
    if (bad) process.exitCode = 1;
  }
}

module.exports = { kindOf, report };
