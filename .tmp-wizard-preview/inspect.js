const fs=require('node:fs'),path=require('node:path'),p=require(path.join(process.cwd(),'games/wizard/pixel_validate'));
for(const n of ['wizard-formal-01.png','spell-fireball-formal.png','impact-fireball-formal.png']){const f=path.join(process.cwd(),'games/wizard/public/sprites',n); const i=p.parsePng(fs.readFileSync(f)); console.log(n,i.width,i.height,i.colors);}
