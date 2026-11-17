(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f();else r.WizardResourceCodec=f();})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const ENCODING='immutable-dag-v2',MAX_NODES=100000,MAX_JSON=2097152;
 function encode(source,audit){
  const nodes=[],intern=new Map();
  function visit(v){
   let n;if(Array.isArray(v))n=['a',v.map(visit)];
   else if(v&&typeof v==='object')n=['o',Object.entries(v).filter(([k])=>k!=='provenance').flatMap(([k,value])=>[visit(k),visit(value)])];
   else {if(v!==null&&!['string','number','boolean'].includes(typeof v)||typeof v==='number'&&!Number.isFinite(v))throw Error('Invalid runtime value');n=['v',v];}
   const key=JSON.stringify(n);if(intern.has(key))return intern.get(key);const id=nodes.length;nodes.push(n);intern.set(key,id);return id;
  }
  const input={...source,audit};const root=visit(input);return {encoding:ENCODING,root,nodes};
 }
 function decode(packed){
  if(!packed||packed.encoding!==ENCODING)throw Error('Invalid runtime encoding');
  if(!Array.isArray(packed.nodes)||packed.nodes.length>MAX_NODES)throw Error('Oversized runtime metadata');
  const nodes=packed.nodes,out=new Array(nodes.length),state=new Uint8Array(nodes.length);let edges=0,storageBound=nodes.length*8;
  function visit(id,depth=0){
   if(!Number.isSafeInteger(id)||id<0||id>=nodes.length)throw Error('Invalid runtime reference/root');
   if(depth>128||state[id]===1)throw Error('Runtime cycle/depth');if(state[id]===2)return out[id];state[id]=1;
   const n=nodes[id];if(!Array.isArray(n)||n.length!==2)throw Error('Invalid runtime node');let value;
   if(n[0]==='v'){value=n[1];storageBound+=typeof value==='string'?value.length*2:16;if(storageBound>MAX_JSON)throw Error('Oversized runtime metadata');if(value!==null&&!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value))throw Error('Invalid scalar');}
   else if(n[0]==='a'||n[0]==='o'){
    if(!Array.isArray(n[1])||(edges+=n[1].length)>500000||(storageBound+=n[1].length*8)>MAX_JSON)throw Error('Oversized runtime structure');
    if(n[0]==='a')value=n[1].map(ref=>visit(ref,depth+1));
    else {if(n[1].length%2)throw Error('Invalid object structure');value={};for(let i=0;i<n[1].length;i+=2){const key=visit(n[1][i],depth+1);if(typeof key!=='string'||['__proto__','prototype','constructor'].includes(key)||Object.hasOwn(value,key))throw Error('Invalid object key');value[key]=visit(n[1][i+1],depth+1);}}
    Object.freeze(value);
   }else throw Error('Invalid runtime node kind');
   out[id]=value;state[id]=2;return value;
  }
  const value=visit(packed.root);for(let i=0;i<nodes.length;i++)if(!state[i])visit(i);return value;
 }

 function pick(source,keys){const out={};for(const key of keys)if(Object.hasOwn(source,key))out[key]=source[key];return out;}
 // Geometry/timing are runtime data. Complete source poses and RGBA provenance
 // stay in audit.frames[id]; logical frame IDs are unchanged cross references.
 function project(source){
  const out=pick(source,['schemaVersion','storage','assetRevision','identity','spell','sourceSize','rootAnchor','pixelsPerUnit','sampling','artStyle','fitRect','contact']);
  out.pages=source.pages.map(page=>pick(page,['id','url','size','sha256','fileBytes','compressedBytes','inputBound','decodedBytes']));
  out.frames=Object.fromEntries(Object.entries(source.frames).map(([id,frame])=>[id,pick(frame,['page','rect','trim','sockets','mirror','rotated'])]));
  out.clips=Object.fromEntries(Object.entries(source.clips).map(([id,clip])=>[id,pick(clip,['frames','loop','loopRange','cycleDistance','markers'])]));return out;
 }
 function shareExact(previous,next){
  if(previous===next)return previous;
  if(!previous||!next||typeof previous!=='object'||typeof next!=='object'||Array.isArray(previous)!==Array.isArray(next)||!Object.isFrozen(previous))return next;
  const keys=Object.keys(next),oldKeys=Object.keys(previous);let equal=keys.length===oldKeys.length&&keys.every((key,i)=>oldKeys[i]===key),changed=false;
  const out=Array.isArray(next)?[]:{};
  for(const key of keys){const value=Object.hasOwn(previous,key)?shareExact(previous[key],next[key]):next[key];out[key]=value;if(value!==previous[key]||!Object.hasOwn(previous,key))equal=false;if(value!==next[key])changed=true;}
  if(equal)return previous;return changed?Object.freeze(out):next;
 }
 return Object.freeze({encode,decode,project,shareExact,ENCODING,PROJECTION:'runtime-fields-v1'});
});
