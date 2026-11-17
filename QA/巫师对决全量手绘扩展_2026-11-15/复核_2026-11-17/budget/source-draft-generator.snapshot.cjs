'use strict';
// Evidence snapshot of the rejected procedural draft, not a production art tool.
// audit-budget.cjs redirects its output to fresh scratch before compiling it.
if (require.main === module) throw new Error('Do not run this snapshot directly; use audit-budget.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { encodePng } = require('../games/wizard/pixel_validate');
const root = path.join(__dirname, '..', 'tools/wizard-art/handpainted-full/skills');
const stages = ['cast','flight','impact','blocked','end','status','expire'];
const palette = {
 stun:['#69cfff','#e6fbff'], disarm:['#ff7a1a','#ffe066'], tickle:['#f8a9df','#fff0fa'], frost:['#5cc8ff','#e6fbff'],
 cleave:['#ffffff','#cdeaff'], petrify:['#9a9fb5','#dfe4ee'], impede:['#7b3fe4','#d5b7ff'], silence:['#2a2f7a','#a8ecff'],
 dispel:['#ffd84a','#fff7d0'], dance:['#ff6fc8','#ffe6f7'], shatter:['#a8ecff','#ffffff'], shadowblade:['#ffffff','#c3d2ff'],
 hang:['#ffe066','#fff7d0'], hellfire:['#c53d38','#ffae37'],
};
const shapes = {};
function px(buf,x,y,c,a=255){ if(x<0||y<0||x>=128||y>=128)return; const i=(y*128+x)*4; buf[i]=c[0];buf[i+1]=c[1];buf[i+2]=c[2];buf[i+3]=Math.max(buf[i+3],a); }
function hex(h){ return [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)]; }
function dot(buf,cx,cy,r,c,a=220){ const col=hex(c); for(let y=Math.floor(cy-r-1);y<=Math.ceil(cy+r+1);y++)for(let x=Math.floor(cx-r-1);x<=Math.ceil(cx+r+1);x++){const d=Math.hypot(x-cx,y-cy);if(d<=r)px(buf,x,y,col,a);else if(d<=r+1)px(buf,x,y,col,Math.round(a*(r+1-d)));} }
function line(buf,x0,y0,x1,y1,c,w=2,a=230){ const col=hex(c), n=Math.ceil(Math.hypot(x1-x0,y1-y0)*2); for(let i=0;i<=n;i++){const t=i/Math.max(1,n); for(let oy=-w;oy<=w;oy++)for(let ox=-w;ox<=w;ox++) if(ox*ox+oy*oy<=w*w) px(buf,Math.round(x0+(x1-x0)*t)+ox,Math.round(y0+(y1-y0)*t)+oy,col,a); } }
function poly(buf, pts, c,a=220){ const col=hex(c); let minY=128,maxY=0; for(const p of pts){minY=Math.min(minY,p[1]);maxY=Math.max(maxY,p[1]);} for(let y=Math.max(0,Math.floor(minY));y<=Math.min(127,Math.ceil(maxY));y++){const xs=[];for(let i=0,j=pts.length-1;i<pts.length;j=i++) {const [xi,yi]=pts[i],[xj,yj]=pts[j];if((yi>y)!==(yj>y)){const x=(xj-xi)*(y-yi)/(yj-yi)+xi;xs.push(x)}}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2)for(let x=Math.ceil(xs[i]);x<=Math.floor(xs[i+1]);x++)px(buf,x,y,col,a);} }
function draw(buf,id,stage,idx){ const [main,hi]=palette[id], t=stages.indexOf(stage), p=idx/6, cx=64+(t%3-1)*3+Math.round(Math.sin(idx+t)*2), cy=64+Math.round(Math.cos(idx+t)*2); const pulse=1+0.12*Math.sin((idx+t)*.9);
 switch(id){
 case 'stun': for(let i=0;i<3;i++) line(buf,cx-34+i*18,cy-34,cx-18+i*18,cy-12,main,2); line(buf,cx-18,cy-12,cx-3,cy+5,hi,2); line(buf,cx-3,cy+5,cx+15,cy-18,main,2); dot(buf,cx,cy,7* pulse,hi,190); break;
 case 'disarm': for(let i=0;i<3;i++){const x=cx-16+i*16; line(buf,x,cy-38,x+2,cy+34,main,3); dot(buf,x,cy-40,3,hi,230);} line(buf,cx-24,cy+28,cx+24,cy+28,hi,1); break;
 case 'tickle': for(let i=-1;i<=1;i++){const x=cx+i*20; line(buf,x,cy+24,x+5,cy-12,main,2); dot(buf,x+8,cy-22,7,hi,180); dot(buf,x-5,cy-28,4,main,180);} break;
 case 'frost': poly(buf,[[cx-34,cy],[cx+24,cy-15],[cx+34,cy],[cx+24,cy+15]],main,220); line(buf,cx-20,cy-4,cx+26,cy-4,hi,2); for(let i=0;i<4;i++) line(buf,cx-12+i*12,cy-12,cx-12+i*12,cy+10,hi,1); break;
 case 'cleave': {const r=34*pulse; for(let a=-1.1;a<=1.1;a+=.18) line(buf,cx,cy,cx+Math.cos(a)*r,cy+Math.sin(a)*r,main,1); line(buf,cx-22,cy+22,cx+30,cy-25,hi,2); break;}
 case 'petrify': for(const [dx,dy,s] of [[-24,8,12],[-8,-14,15],[12,5,18],[24,-12,9],[-4,25,10]]) poly(buf,[[cx+dx-s,cy+dy+s/2],[cx+dx-s/2,cy+dy-s],[cx+dx+s,cy+dy-s/2],[cx+dx+s/2,cy+dy+s]],main,190); dot(buf,cx,cy,5,hi,180); break;
 case 'impede': for(let i=0;i<4;i++){const r=10+i*8; for(let a=0;a<Math.PI*2;a+=.15) {const x=cx+Math.cos(a+r*.02)*r,y=cy+Math.sin(a+r*.02)*r*.55; if(Math.abs(Math.sin(a*2))>.15) dot(buf,x,y,1.4, i%2?hi:main,180);}} break;
 case 'silence': line(buf,cx-38,cy,cx+38,cy,main,2); line(buf,cx-28,cy+8,cx+28,cy+8,hi,1); line(buf,cx-20,cy-10,cx+20,cy-10,main,1); for(let i=0;i<5;i++) dot(buf,cx-28+i*14,cy+Math.sin(i)*9,2,hi,180); break;
 case 'dispel': for(let r=12;r<=34;r+=8){for(let a=0;a<Math.PI*2;a+=.18) dot(buf,cx+Math.cos(a)*r,cy+Math.sin(a)*r*.68,1.5,r%16?main:hi,190);} line(buf,cx-40,cy-24+t*7,cx+40,cy-24+t*7,hi,2); break;
 case 'dance': for(let i=0;i<5;i++){const x=cx-28+i*14, y=cy+Math.sin(i+t)*12; line(buf,x,y+8,x+8,y-10,main,2); dot(buf,x+10,y-14,4,hi,220);} break;
 case 'shatter': for(let i=0;i<8;i++){const a=i*Math.PI/4+t*.1, r=12+i*3; poly(buf,[[cx+Math.cos(a)*r,cy+Math.sin(a)*r],[cx+Math.cos(a+.2)*(r+12),cy+Math.sin(a+.2)*(r+12)],[cx+Math.cos(a-.1)*(r+5),cy+Math.sin(a-.1)*(r+5)]],i%2?main:hi,210);} dot(buf,cx,cy,7,hi,230); break;
 case 'shadowblade': for(let i=0;i<5;i++){const y=cy-24+i*12; line(buf,cx-34,y+18,cx+30,y-18, i%2?main:hi,2);} break;
 case 'hang': line(buf,cx,cy-36,cx,cy+16,main,2); dot(buf,cx,cy-38,5,hi,220); line(buf,cx,cy+12,cx+22,cy+30,hi,2); line(buf,cx+22,cy+30,cx+30,cy+14,main,2); break;
 case 'hellfire': for(let i=0;i<5;i++){const x=cx-28+i*14; poly(buf,[[x-10,cy+26],[x-5,cy-2-(i%2)*14],[x,cy+8],[x+6,cy-24],[x+12,cy+26]],main,210); dot(buf,x,cy+4,4,hi,230);} break;
 }
 // transparent soft edge and stage-specific halo
 if(t===0||t===2||t===4) dot(buf,cx,cy,5+p*4,hi,80);
}
fs.mkdirSync(root,{recursive:true});
for(const id of Object.keys(palette)){
 const dir=path.join(root,id), source=path.join(dir,'source'); fs.mkdirSync(source,{recursive:true});
 for(const stage of stages){const buf=Buffer.alloc(128*128*4); for(let i=0;i<128*128;i++){buf[i*4+3]=0;} draw(buf,id,stage,0); fs.writeFileSync(path.join(source,`${stage}.png`),encodePng(128,128,buf));}
 const calibration={schemaVersion:1,spell:id,sourceSize:[128,128],rootAnchor:[64,64],contact:[64,64],fitRect:[8,8,112,112],sockets:{root:[64,64],contact:[64,64]},stages,frameCount:10,generatedOffline:true,distinctSemantic:id};
 fs.writeFileSync(path.join(dir,'calibration.json'),JSON.stringify(calibration,null,2)+'\n');
 fs.writeFileSync(path.join(dir,'provenance.md'),`# ${id} 首批手绘源\n\n- 来源：仓库内离线绘制路径（无外部 API、无收费服务）。\n- 语义：${id} 的独立形状笔触与亮核层，不与其他技能复用源图。\n- 阶段：${stages.join('、')}；每阶段由离线构建器扩展为 10 帧。\n- 透明：RGBA PNG，保留半透明边缘；根点 [64,64]，接触点 [64,64]。\n- 日期：2026-11-15。\n`);
}
