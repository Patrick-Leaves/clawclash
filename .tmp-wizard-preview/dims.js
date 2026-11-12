const fs=require('node:fs'),path=require('node:path');
for (const f of fs.readdirSync(path.join(process.cwd(),'output/imagegen/wizard-formal-v1/raw')).filter(x=>x.endsWith('.png'))){const b=fs.readFileSync(path.join(process.cwd(),'output/imagegen/wizard-formal-v1/raw',f)); console.log(f, b.readUInt32BE(16), b.readUInt32BE(20), b.length);}
