const path = require('node:path');
const A = require(path.join(process.cwd(), 'tools/wizard-art/formal-assets.js'));
const root = path.join(process.cwd(), '.tmp-wizard-preview', 'scaled');
const out = A.ROOT;
for (const [name, kind] of [['hall-formal-back','scene-back'],['hall-formal-arena','scene-arena'],['hall-formal-environment','scene-environment'],['hall-formal-front','scene-front']]) A.normalizeSceneLayer(path.join(root, `${name}.png`), path.join(out, `${name}.png`), kind);
for (const [name, kind] of [['wizard-formal-01','wizard'],['wizard-formal-02','wizard'],['spell-fireball-formal','fireball'],['impact-fireball-formal','impact']]) A.normalizeAtlas(path.join(root, `${name}.png`), path.join(out, `${name}.png`), kind);
console.log(JSON.stringify(A.checkBatch(), null, 2));
