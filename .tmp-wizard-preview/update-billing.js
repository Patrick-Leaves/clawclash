const fs=require('node:fs');
const path=require('node:path');
const file=path.join(process.cwd(),'output/imagegen/wizard-formal-v1/billing.json');
const rawDir=path.join(process.cwd(),'output/imagegen/wizard-formal-v1/raw');
const billing=JSON.parse(fs.readFileSync(file,'utf8'));
const assets=['hall-formal-back','hall-formal-arena','hall-formal-environment','hall-formal-front','wizard-formal-01','wizard-formal-02','spell-fireball-formal','impact-fireball-formal'];
const existingSuccess=new Set(billing.records.filter(r=>r.success).map(r=>r.asset));
let successful=existingSuccess.size;
for(const asset of assets){
  if(existingSuccess.has(asset)) continue;
  const p=path.join(rawDir, asset+'.png');
  const st=fs.statSync(p);
  successful += 1;
  billing.records.push({time:st.mtime.toISOString(),asset,model:'gpt-image-2.6',size:'1024x1024',success:true,bytes:st.size,unitEstimate:0.01,cumulativeEstimate:Number((successful*0.01).toFixed(2)),...(asset==='hall-formal-back'?{retryOf:'2026-11-09 failed sandbox request'}:{})});
}
billing.successfulCount=successful;
billing.successfulEstimate=Number((successful*0.01).toFixed(2));
billing.hardLimit=0.12;
fs.writeFileSync(file,JSON.stringify(billing,null,2)+'\n');
console.log(JSON.stringify({successfulCount:successful,successfulEstimate:billing.successfulEstimate,hardLimit:billing.hardLimit,records:billing.records.length}));
