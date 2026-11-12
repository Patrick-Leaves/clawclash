const fs=require('node:fs'),path=require('node:path');
const file=path.join(process.cwd(),'output/imagegen/wizard-formal-v1/billing.json');
const rawDir=path.join(process.cwd(),'output/imagegen/wizard-formal-v1/raw');
const b=JSON.parse(fs.readFileSync(file,'utf8'));
for(const r of b.records){if(!r.success) continue; const p=path.join(rawDir,r.asset+'.png'); const buf=fs.readFileSync(p); r.size=`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;}
fs.writeFileSync(file,JSON.stringify(b,null,2)+'\n');
console.log(fs.readFileSync(file,'utf8'));
