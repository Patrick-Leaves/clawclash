'use strict';

// 横向战场与后续图集的离线检查器：只读 PNG，不启动服务、不改数据库。
const path = require('node:path');
const { checkAsset } = require('./horizontal-battle');

function kindOf(file) {
  const name = path.basename(file).toLowerCase();
  if (name.includes('horizontal-back') || name.endsWith('hall-back.png')) return 'back';
  if (name.includes('horizontal-front') || name.endsWith('hall-front.png')) return 'front';
  if (name === 'wizard-hd-01.png' || name === 'wizard-hd-02.png') return 'wizard-hd';
  if (name === 'spell-fireball-hd.png') return 'fireball-hd';
  if (name === 'impact-fireball-hd.png') return 'impact-hd';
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
  if (!files.length) files.push(
    path.join(__dirname, '../../games/wizard/public/sprites/wizard-hd-01.png'),
    path.join(__dirname, '../../games/wizard/public/sprites/wizard-hd-02.png'),
    path.join(__dirname, '../../games/wizard/public/sprites/spell-fireball-hd.png'),
    path.join(__dirname, '../../games/wizard/public/sprites/impact-fireball-hd.png'),
  );
  {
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
