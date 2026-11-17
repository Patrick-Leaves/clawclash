'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs');
const file='../games/wizard/public/resource-codec';
function codec(){assert.ok(fs.existsSync(require('node:path').join(__dirname,file+'.js')),'runtime codec must exist');return require(file);}
test('runtime codec preserves schema2 geometry/timing/mirror and immutable exact shared substructures',()=>{
 const c=codec(), source={schemaVersion:2,storage:'frame-dictionary-v1',sourceSize:[2,2],rootAnchor:[1,2],pages:[],frames:{a:{rect:[0,0,2,2],mirror:true,sourcePose:'a',provenance:{rect:[3,4,2,2]}},b:{rect:[0,0,2,2],mirror:false,sourcePose:'b'}},clips:{cast:{loop:false,frames:[{id:'a',durationMs:73}]}},provenance:{manifestSha256:'a'.repeat(64)}};
 const packed=c.encode(source,{group:'fixture',auditUrl:'/audit.json'}), out=c.decode(packed);
 assert.equal(out.frames.a.mirror,true); assert.equal(out.clips.cast.frames[0].durationMs,73); assert.equal(out.frames.a.sourcePose,'a');
 assert.equal(out.frames.a.rect,out.frames.b.rect); assert.ok(Object.isFrozen(out.frames.a.rect));
 assert.equal(out.frames.a.provenance,undefined); assert.equal(out.audit.group,'fixture');
 const bad=structuredClone(packed); bad.root=999999; assert.throws(()=>c.decode(bad),/reference|root/);
 const cycle=structuredClone(packed);cycle.nodes.push(['a',[cycle.nodes.length]]);cycle.root=cycle.nodes.length-1;assert.throws(()=>c.decode(cycle),/cycle|reference/);
 assert.throws(()=>c.decode({...packed,encoding:'unknown'}),/encoding/);
});
test('formal runtime build exports only approved handpainted groups and complete pixel groups',()=>{
 codec(); const index=require('../games/wizard/public/resource-index');
 assert.equal(index.schemaVersion,2);assert.equal(index.storage,'frame-dictionary-v1');assert.equal(Object.keys(index.groups).length,41);
 for(let id=1;id<=12;id++)assert.ok(index.groups['pixel-wizard-'+id]);
 assert.deepEqual(Object.keys(index.groups).filter(x=>x.startsWith('handpainted-')).sort(),['handpainted-guardian-deer','handpainted-spell-blast','handpainted-spell-fireball','handpainted-spell-shield','handpainted-wizard-1']);
});
test('codec rejects malformed/duplicate keys, unreachable cycles, invalid scalars and excessive structures',()=>{
 const c=codec(),pack=c.encode({schemaVersion:2,a:1},{group:'x'});
 assert.throws(()=>c.decode({encoding:c.ENCODING,root:0,nodes:[['o',[1,2,1,2]],['v','a'],['v',1]]}),/key/);
 assert.throws(()=>c.decode({encoding:c.ENCODING,root:0,nodes:[['v',NaN]]}),/scalar/);
 assert.throws(()=>c.decode({encoding:c.ENCODING,root:0,nodes:[['o',[1,2]],['v','__proto__'],['v',1]]}),/key/);
 assert.throws(()=>c.decode({...pack,nodes:new Array(100001)}),/Oversized/);
 assert.throws(()=>c.decode({encoding:c.ENCODING,root:0,nodes:[['v','a'.repeat(2097153)]]}),/Oversized/);
});
test('all formal runtime manifests preserve every source geometry/timing/mirror field and full provenance stays in separate audit',()=>{
 const c=codec(),index=require('../games/wizard/public/resource-index'),path=require('node:path'),crypto=require('node:crypto');let frames=0,clips=0;
 const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 for(const group of require('../tools/wizard-art/build-runtime-resources').approvedGroups()){
  const spec=index.groups[group.id],data=fs.readFileSync(path.join(__dirname,'../games/wizard/public/resources',spec.url.split('/resources/')[1]));assert.equal(digest(data),spec.sha256);
  const out=c.decode(JSON.parse(data));require('../games/wizard/public/visual').validateMotionManifest(out);
  for(const key of ['sourceSize','rootAnchor','pixelsPerUnit','fitRect','sampling','artStyle','clips'])assert.deepEqual(out[key],group.manifest[key],group.id+':'+key);
  const auditBytes=fs.readFileSync(path.join(__dirname,'../games/wizard/public/resources',out.audit.url.split('/resources/')[1])),audit=JSON.parse(auditBytes);assert.equal(digest(auditBytes),out.audit.sha256);assert.equal(out.audit.originalFrameCount,Object.keys(group.manifest.frames).length);
  for(const [id,source]of Object.entries(group.manifest.frames)){
   const actual=out.frames[id];for(const key of Object.keys(source).filter(k=>!['page','rect','provenance','sourcePose','lowerBodyPose'].includes(k)))assert.deepEqual(actual[key],source[key],group.id+'/'+id+':'+key);
   for(const key of ['sourcePose','lowerBodyPose']){assert.equal(actual[key],undefined);assert.deepEqual(audit.frames[id][key],source[key]);}assert.equal(out.audit.frameIndex,'audit.frames[logicalFrameId]');assert.equal(actual.provenance,undefined);assert.deepEqual(audit.frames[id].provenance.rect,source.rect);assert.equal(audit.frames[id].provenance.page,source.page);frames++;
  }
  for(const name of Object.keys(group.manifest.clips)){clips++;const old=group.manifest,newM=out;for(const facing of ['left','right']){
   const options={mirror:facing==='left'};const expected=require('../games/wizard/public/visual').sampleMotionFrame(old,name,123,options),sample=require('../games/wizard/public/visual').sampleMotionFrame(newM,name,123,options);
   for(const key of ['trim','sourceSize','rootAnchor','pixelsPerUnit','fitRect','draw','sockets','mirror','durationMs','elapsedMs'])assert.deepEqual(sample[key],expected[key],group.id+'/'+name+':'+key);
  }}
 }
 assert.equal(frames,20858);assert.ok(clips>3000);
});
test('projection removes only audit-only explanations and cross-group sharing preserves exact frozen values and key order',()=>{
 const c=codec(),source={schemaVersion:2,storage:'frame-dictionary-v1',assetRevision:'x',sourceSize:[2,2],rootAnchor:[1,2],pages:[{id:'p',url:'/p',size:[2,2],sha256:'a'.repeat(64),fileBytes:80,compressedBytes:65776,decodedBytes:16,rgbaSha256:'b'.repeat(64)}],frames:{a:{page:'p',rect:[0,0,2,2],trim:[0,0,2,2],sockets:{hand:[1,1]},mirror:true,sourcePose:'editable/source',lowerBodyPose:'walk/3'}},clips:{cast:{loop:false,frames:[{id:'a',durationMs:73}]}},animationLayers:{explanation:'offline-only'}};
 const projected=c.project(source);assert.equal(projected.frames.a.sourcePose,undefined);assert.equal(projected.animationLayers,undefined);assert.equal(projected.pages[0].rgbaSha256,undefined);assert.equal(source.frames.a.sourcePose,'editable/source');
 const first=c.decode(c.encode(projected,{group:'a'})),second=c.decode(c.encode({...projected,assetRevision:'y'},{group:'b'})),shared=c.shareExact(first,second);assert.notEqual(shared,first);assert.equal(shared.frames,first.frames);assert.equal(shared.clips,first.clips);assert.equal(shared.assetRevision,'y');assert.ok(Object.isFrozen(shared));assert.deepEqual(shared,second);
 const before=Object.freeze({a:1,b:2}),after=Object.freeze({b:2,a:1});assert.notEqual(c.shareExact(before,after),before);assert.deepEqual(Object.keys(c.shareExact(before,after)),['b','a']);
});
