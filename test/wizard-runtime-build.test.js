'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {build,approvedGroups}=require('../tools/wizard-art/build-runtime-resources'),index=require('../games/wizard/public/resource-index');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function rgbaPng(bytes){
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),chunks=[];assert.equal(bytes[24],8);assert.equal(bytes[25],6);
 for(let p=8;p<bytes.length;){const length=bytes.readUInt32BE(p);if(bytes.toString('ascii',p+4,p+8)==='IDAT')chunks.push(bytes.subarray(p+8,p+8+length));p+=length+12;}
 const raw=zlib.inflateSync(Buffer.concat(chunks)),rgba=Buffer.alloc(width*height*4),stride=width*4;
 for(let y=0;y<height;y++)for(let x=0;x<stride;x++){
  const filter=raw[y*(stride+1)],a=x<4?0:rgba[y*stride+x-4],b=y?rgba[(y-1)*stride+x]:0,c=y&&x>=4?rgba[(y-1)*stride+x-4]:0;
  const p=a+b-c,distances=[Math.abs(p-a),Math.abs(p-b),Math.abs(p-c)],paeth=distances[0]<=distances[1]&&distances[0]<=distances[2]?a:distances[1]<=distances[2]?b:c;
  const prediction=[0,a,b,Math.floor((a+b)/2),paeth][filter];assert.notEqual(prediction,undefined);rgba[y*stride+x]=raw[y*(stride+1)+1+x]+prediction;
 }
 return {width,height,rgba};
}
test('every formal PNG independently reconstructs exact original RGBA, including hidden RGB and alpha; totals match build report',()=>{
 const versionRoot=path.join(__dirname,'../games/wizard/public/resources',index.version),report=JSON.parse(fs.readFileSync(path.join(versionRoot,'build-report.json'))),files=new Set();let totalFileBytes=0,totalRGBA=0,frames=0;
 for(const group of approvedGroups()){
  const manifest=JSON.parse(fs.readFileSync(path.join(versionRoot,'audit',group.id+'.json'))),sources=new Map(),pages=new Map();
  for(const page of group.manifest.pages)sources.set(page.id,rgbaPng(fs.readFileSync(path.join(__dirname,'../games/wizard/public/sprites',path.basename(page.url.split('?')[0])))));
  for(const page of manifest.pages){const relative=page.url.split('/'+index.version+'/')[1],bytes=fs.readFileSync(path.join(versionRoot,relative));assert.equal(digest(bytes),page.sha256);assert.equal(bytes.length,page.fileBytes);assert.equal(page.compressedBytes,page.fileBytes);assert.equal(page.inputBound,page.fileBytes*3+65536);const decoded=rgbaPng(bytes);assert.deepEqual([decoded.width,decoded.height],page.size);assert.equal(decoded.rgba.length,page.decodedBytes);pages.set(page.id,decoded);
   if(!files.has(relative)){files.add(relative);totalFileBytes+=bytes.length;totalRGBA+=decoded.rgba.length;}
  }
  for(const [id,frame]of Object.entries(group.manifest.frames)){
   const source=sources.get(frame.page),[x,y,w,h]=frame.rect,out=pages.get(manifest.frames[id].page);assert.equal(out.width,w);assert.equal(out.height,h);
   for(let row=0;row<h;row++)assert.ok(source.rgba.subarray(((y+row)*source.width+x)*4,((y+row)*source.width+x+w)*4).equals(out.rgba.subarray(row*w*4,(row+1)*w*4)),group.id+'/'+id+' row '+row);frames++;
  }
 }
 assert.equal(frames,report.logicalFrames);assert.equal(files.size,report.uniquePNGs);assert.equal(totalFileBytes,report.pngFileBytes);assert.equal(totalRGBA,report.offlineRGBABytes);
});
test('runtime build requires explicit outputRoot, writes reproducible independent output, refuses conflicting files and symlinks',async t=>{
 await assert.rejects(build(),/outputRoot/);const outputRoot=fs.mkdtempSync(path.join(os.tmpdir(),'wizard-runtime-build-'));t.after(()=>fs.rmSync(outputRoot,{recursive:true,force:true}));
 const group=approvedGroups().find(x=>x.id==='pixel-spell-stun'),first=await build({outputRoot,groups:[group]}),second=await build({outputRoot,groups:[group]});assert.deepEqual(first.index,second.index);assert.equal(first.files.length,second.files.length);
 const file=first.files.find(x=>x.endsWith(path.join('groups','pixel-spell-stun.json')));fs.writeFileSync(file,'unknown sentinel');await assert.rejects(build({outputRoot,groups:[group]}),/conflict/);assert.equal(fs.readFileSync(file,'utf8'),'unknown sentinel');
 const target=path.join(outputRoot,'safe'),link=path.join(outputRoot,'junction');fs.mkdirSync(target);fs.symlinkSync(target,link,'junction');await assert.rejects(build({outputRoot:link,groups:[group]}),/Unsafe/);
 const duplicate=[group,group];await assert.rejects(build({outputRoot,groups:duplicate}),/duplicate/i);
});

test('generated inventory covers every selected-version file and verifies all artifact hashes; source audit hashes remain current',()=>{
 const versionRoot=path.join(__dirname,'../games/wizard/public/resources',index.version),inventory=JSON.parse(fs.readFileSync(path.join(versionRoot,'artifact-inventory.json'))),report=JSON.parse(fs.readFileSync(path.join(versionRoot,'build-report.json')));
 const listed=new Set(inventory.files.map(file=>file.name));for(const file of inventory.files){const bytes=fs.readFileSync(path.join(versionRoot,file.name));assert.equal(bytes.length,file.fileBytes,file.name);assert.equal(digest(bytes),file.sha256,file.name);}
 function walk(dir,relative=''){for(const name of fs.readdirSync(dir)){const rel=relative?relative+'/'+name:name,absolute=path.join(dir,name);if(fs.statSync(absolute).isDirectory())walk(absolute,rel);else assert.ok(listed.has(rel)||rel==='artifact-inventory.json',rel);}}walk(versionRoot);
 for(const group of report.sourceAudit)for(const page of group.pages){const bytes=fs.readFileSync(path.join(__dirname,'../games/wizard/public/sprites',path.basename(page.url.split('?')[0])));assert.equal(digest(bytes),page.pngSha256);}
 assert.equal(report.selectionExamples.length,2);for(const sample of report.selectionExamples){assert.equal(sample.decodedImagesCreated,0);assert.equal(sample.appearances.a.preset,1);assert.equal(sample.appearances.b.preset,2);assert.equal(sample.metadata.groupCount,15);assert.equal(sample.metadata.retainedOnlyWithin6MiB,sample.metadata.estimatedHeapBytes<=6291456);}
});
