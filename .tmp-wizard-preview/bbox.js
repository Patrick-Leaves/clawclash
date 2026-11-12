const fs=require('node:fs'),path=require('node:path'),p=require(path.join(process.cwd(),'games/wizard/pixel_validate'));
const info=p.parsePng(fs.readFileSync(path.join(process.cwd(),'games/wizard/public/sprites/impact-fireball-formal.png')));
for(let f=0;f<6;f++){let min=999,max=-1,cnt=0;for(let y=0;y<96;y++)for(let x=0;x<96;x++){const a=info.rgba[(y*info.width+f*96+x)*4+3];if(a>0){cnt++;min=Math.min(min,y);max=Math.max(max,y)}}console.log(f,min,max,cnt,'pivot',Array.from({length:96},(_,x)=>info.rgba[(64*info.width+f*96+x)*4+3]).some(a=>a>0));}
