'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {compileFrameDictionary}=require('./frame-dictionary');
const codec=require('../../games/wizard/public/resource-codec');
const streamed = require('../../games/wizard/public/streamed-assets');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),json=v=>Buffer.from(JSON.stringify(v)+'\n');
const PROJECT=path.resolve(__dirname,'../..'),PUBLIC=path.join(PROJECT,'games/wizard/public');
function approvedGroups(){
 const motion=require('../../games/wizard/public/motion'),effects=require('../../games/wizard/public/effects'),painted=require('../../games/wizard/public/handpainted');const groups=[];
 for(let i=1;i<=12;i++)groups.push({id:'pixel-wizard-'+i,manifest:motion.manifestForPreset(i)});
 for(const [id,manifest]of Object.entries(motion.guardians))groups.push({id:'pixel-guardian-'+id,manifest});
 for(const [id,manifest]of Object.entries(effects.spells))groups.push({id:'pixel-spell-'+id,manifest});
 groups.push({id:'handpainted-wizard-1',manifest:painted.presets?.[1]||painted.manifestForPreset?.(1)});
 groups.push({id:'handpainted-guardian-deer',manifest:painted.guardians.deer});
 for(const id of ['fireball','shield','blast'])groups.push({id:'handpainted-spell-'+id,manifest:painted.spells[id]});
 return groups;
}
async function checkOutputParents(file) {
 const root = path.parse(file).root;
 let current = root;
 for (const part of file.slice(root.length).split(path.sep).slice(0, -1)) {
  current = path.join(current, part);
  try {
   const stat = await fs.lstat(current);
   if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Unsafe output parent: ' + current);
  } catch (error) {
   if (error.code !== 'ENOENT') throw error;
  }
 }
}
async function createOrVerify(file,bytes,verifyOnly=false){
 await checkOutputParents(file);
 try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||!(await fs.readFile(file)).equals(bytes))throw Error('Output conflict: '+file);return;}catch(e){if(e.code!=='ENOENT')throw e;}if(verifyOnly)return;
 await fs.mkdir(path.dirname(file),{recursive:true});try{await fs.writeFile(file,bytes,{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||!(await fs.readFile(file)).equals(bytes))throw Error('Output conflict: '+file);}
}
function heapEstimate(value, seen = new Set()) {
 if (typeof value === 'string') return 32 + value.length * 2;
 if (!value || typeof value !== 'object') return 8;
 if (seen.has(value)) return 0;
 seen.add(value);
 if (value instanceof Map) {
  let bytes = 128;
  for (const [key, entry] of value) bytes += 64 + heapEstimate(key, seen) + heapEstimate(entry, seen);
  return bytes;
 }
 if (Array.isArray(value)) {
  let bytes = 64 + value.length * 8;
  for (const entry of value) bytes += heapEstimate(entry, seen);
  return bytes;
 }
 let bytes = 96;
 for (const [key, entry] of Object.entries(value)) bytes += 64 + key.length * 2 + heapEstimate(entry, seen);
 return bytes;
}
function groupMetadataBounds(id, packed, fileBytes) {
 const manifest = codec.decode(packed);
 const resources = new Map(manifest.pages.map(page => [page.url, page]));
 const retainedBytes = heapEstimate([new Map([[id, manifest]]), resources]);
 const decoderScratch = packed.nodes.length * 16;
 const validationScratch = heapEstimate(new Map(manifest.pages.map(page => [page.id, page]))) +
  16 * (Object.keys(manifest.frames).length + Object.keys(manifest.clips).length);
 // Model the packed tree, decoded graph, decode/validation indexes and parsed text.
 // These structural estimates are separate from measured JS heap and transport reservations.
 const constructionBytes = retainedBytes + heapEstimate(packed) + decoderScratch + validationScratch + fileBytes * 2;
 return { retainedBytes, constructionBytes };
}
const readSpritePage = page => fs.readFile(path.join(PUBLIC,'sprites',path.basename(page.url.split('?')[0])));
async function build({outputRoot,groups=approvedGroups(),readPage=readSpritePage,includeStaticImages=true}={}){
 if(!outputRoot)throw Error('Explicit outputRoot required');if(!Array.isArray(groups)||!groups.length||groups.some(g=>!g||!/^[a-z0-9_-]+$/.test(g.id))||new Set(groups.map(g=>g.id)).size!==groups.length)throw Error('Invalid/duplicate runtime group');const files=new Map(),compiled=[];
 for(const {id,manifest}of groups){
  const result=await compileFrameDictionary(manifest,{rootUrl:'',readPage,writeFile:async(name,bytes)=>{if(files.has(name)&&!files.get(name).equals(bytes))throw Error('Collision');files.set(name,bytes);}});compiled.push({id,...result});
 }
 const version='runtime-v1-'+hash(json({codecSha256:hash(require('node:fs').readFileSync(path.join(PUBLIC,'resource-codec.js'),'utf8').replace(/\r\n/g,'\n')),builderSha256:hash(require('node:fs').readFileSync(__filename,'utf8').replace(/\r\n/g,'\n')),loaderSha256:hash(require('node:fs').readFileSync(path.join(PUBLIC,'streamed-assets.js'),'utf8').replace(/\r\n/g,'\n')),projection:codec.PROJECTION,inputBound:'3*fileBytes+65536',includeStaticImages,groups:compiled.map(g=>({id:g.id,manifest:g.manifest}))})),prefix='/games/wizard/resources/'+version;
 const index={schemaVersion:2,storage:'frame-dictionary-v1',version,runtimeEncoding:codec.ENCODING,runtimeProjection:codec.PROJECTION,groups:{},staticImages:{}};const report={version,groups:[],logicalFrames:0,uniquePNGs:files.size,pngFileBytes:0,offlineRGBABytes:0,runtimeMetadataBytes:0,auditMetadataBytes:0};
 for(const group of compiled){
  for(const p of group.manifest.pages){p.url=prefix+'/'+p.url;p.fileBytes=p.compressedBytes;p.inputBound=p.fileBytes*3+65536;}
  const auditName='audit/'+group.id+'.json',auditBytes=json(group.manifest);files.set(auditName,auditBytes);
  const view=codec.encode(codec.project(group.manifest),{group:group.id,url:prefix+'/'+auditName,sha256:hash(auditBytes),sourceManifestSha256:group.manifest.provenance.manifestSha256,sourcePageCount:group.manifest.provenance.pages.length,originalFrameCount:Object.keys(group.manifest.frames).length,frameIndex:'audit.frames[logicalFrameId]'});
  const name='groups/'+group.id+'.json',bytes=json(view);if(bytes.length*3+65536>2097152)throw Error('Runtime group input exceeds cap: '+group.id+' bytes='+bytes.length);files.set(name,bytes);
  index.groups[group.id]={url:prefix+'/'+name,sha256:hash(bytes),fileBytes:bytes.length,inputBound:bytes.length*3+65536,compressedBytes:bytes.length*3+65536,
   metadataBounds: groupMetadataBounds(group.id, view, bytes.length)};
  report.groups.push({id:group.id,...group.stats,runtimeMetadataBytes:bytes.length,auditMetadataBytes:auditBytes.length});report.logicalFrames+=group.stats.logicalFrames;report.runtimeMetadataBytes+=bytes.length;report.auditMetadataBytes+=auditBytes.length;
 }
 const staticNames=['hall-formal-back','hall-formal-arena','hall-formal-environment','hall-formal-front','hall-horizontal-back','hall-horizontal-front','hall-back','hall-front','spell-fireball-formal','impact-fireball-formal','spell-fireball-hd','impact-fireball-hd'];
 for(let i=1;i<=12;i++)staticNames.push('wizard-'+String(i).padStart(2,'0'));
 for(const id of ['deer','wolf','fox','owl','hare','otter'])staticNames.push('guardian-'+id);
 if(includeStaticImages)for(const name of staticNames){const bytes=await fs.readFile(path.join(PUBLIC,'sprites',name+'.png'));const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);index.staticImages['/games/wizard/sprites/'+name+'.png']={url:'/games/wizard/sprites/'+name+'.png',size:[width,height],sha256:hash(bytes),fileBytes:bytes.length,compressedBytes:bytes.length*3+65536,decodedBytes:width*height*4};}
 // Groups carry their own manifest and URL-map estimate. Reserve the fixed selection
 // containers and a separate descriptor allowance for every selected group state.
 index.metadataBounds = { version: 1, indexBytes: 0, groupStateBytes: 2048 };
 index.metadataBounds.indexBytes = heapEstimate([index, {}, {}, {}, new Map(), new Map(), new Map()]) + 4096;
 for(const [name,bytes]of files)if(name.endsWith('.png')){report.pngFileBytes+=bytes.length;report.offlineRGBABytes+=bytes.readUInt32BE(16)*bytes.readUInt32BE(20)*4;}

 report.sourceAudit=compiled.map(group=>({id:group.id,manifestSha256:group.manifest.provenance.manifestSha256,pages:group.manifest.provenance.pages}));
 report.selectionExamples=[];
 if(groups.length===41){
  const visual=require('../../games/wizard/public/visual'),book=require('../../games/wizard/engine/spellbook').book(2);
  const spells={a:['fireball','frost','shield','dispel','blast','guardian'],b:['stun','cleave','petrify','dance','shadowblade','guardian']};
  for(const ids of Object.values(spells))for(const level of [1,2,3])if(ids.filter(id=>book[id].level===level).length!==2)throw Error('Invalid example equipment');
  for(const artStyle of ['pixel','handpainted']){
   const appearances={a:{kind:'preset',preset:1,guardian:'deer'},b:{kind:'preset',preset:2,guardian:'wolf'}};
   const selection=await streamed.prepare({resourceIndex:index,artStyle,appearances,spells},{loadJson:async spec=>JSON.parse(files.get(spec.url.slice(prefix.length+1)).toString()),loadImage:()=>{throw Error('Metadata preparation must not decode PNG');}});
   const frame={actors:{}};for(const seat of ['a','b']){const manifest=selection.actors[seat].manifest;frame.actors[seat]={motion:visual.sampleMotionFrame(manifest,Object.keys(manifest.clips)[0],0)};}
   const descriptors=selection.collectFrameImages(frame);
   report.selectionExamples.push({artStyle,appearances,spells,metadata:selection.snapshot().metadata,idleFrameURLs:descriptors.map(x=>x.url),idleFramePlannedRGBA:descriptors.reduce((n,x)=>n+x.decodedBytes,0),decodedImagesCreated:selection.images.size,note:'Real metadata selection and idle-frame descriptors only; not Chrome heap, dense-frame or final budget acceptance'});selection.destroy();
  }
 }
 files.set('index.json',json(index));files.set('build-report.json',json(report));
 const whitelist={version,files:{}};for(const [name,bytes]of files)if(name.startsWith('frames/')||name.startsWith('groups/'))whitelist.files[name]={sha256:hash(bytes),fileBytes:bytes.length};files.set('http-whitelist.json',json(whitelist));
 files.set('artifact-inventory.json',json({version,excludes:['artifact-inventory.json'],files:[...files].map(([name,bytes])=>({name,sha256:hash(bytes),fileBytes:bytes.length}))}));
 for(const [name,bytes]of files)await createOrVerify(path.resolve(outputRoot,version,name),bytes,true);
 for(const [name,bytes]of files)await createOrVerify(path.resolve(outputRoot,version,name),bytes);
 return {index,report,files:[...files.keys()].map(name=>path.resolve(outputRoot,version,name))};
}
const INDEX_SCRIPT_PREFIX = "(function(r,v){if(typeof module==='object'&&module.exports)module.exports=v;else r.WizardResourceIndex=v;})(typeof globalThis!=='undefined'?globalThis:this,";
function indexScript(index) {
 return Buffer.from(INDEX_SCRIPT_PREFIX + JSON.stringify(index) + ");\n");
}
async function checkIndexPath(publicRoot, file) {
 await checkOutputParents(file);
 const stat = await fs.lstat(file);
 const relative = path.relative(publicRoot, file);
 if (stat.isSymbolicLink() || !stat.isFile() ||
     relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
     path.relative(publicRoot, await fs.realpath(file)) !== relative) {
  throw Error('Unsafe generated index path: ' + file);
 }
 return stat;
}
async function writeGeneratedIndex(index, publicRoot = PUBLIC) {
 publicRoot = path.resolve(publicRoot);
 const filename = path.join(publicRoot, 'resource-index.js');
 const bytes = indexScript(index);
 let priorStat;
 try {
  priorStat = await checkIndexPath(publicRoot, filename);
 } catch (error) {
  if (error.code !== 'ENOENT') throw error;
  return createOrVerify(filename, bytes);
 }
 const old = await fs.readFile(filename);
 if (old.equals(bytes)) return;

 const source = old.toString();
 if (!source.startsWith(INDEX_SCRIPT_PREFIX) || !source.endsWith(");\n")) {
  throw Error('Unknown index file; refusing overwrite');
 }
 const prior = JSON.parse(source.slice(INDEX_SCRIPT_PREFIX.length, -3));
 if (!/^runtime-v1-[a-f0-9]{64}$/.test(prior?.version)) throw Error('Unknown prior index version');
 const registeredFile = path.join(publicRoot, 'resources', prior.version, 'index.json');
 await checkIndexPath(publicRoot, registeredFile);
 const registered = JSON.parse(await fs.readFile(registeredFile, 'utf8'));
 if (!indexScript(registered).equals(old)) throw Error('Prior index does not match generated version');

 const temporary = path.join(publicRoot, '.resource-index-' + crypto.randomUUID() + '.tmp');
 await checkOutputParents(temporary);
 const handle = await fs.open(temporary, 'wx');
 let renamed = false;
 try {
  try {
   await handle.writeFile(bytes);
  } finally {
   await handle.close();
  }
  const current = await checkIndexPath(publicRoot, filename);
  if (current.dev !== priorStat.dev || current.ino !== priorStat.ino || !(await fs.readFile(filename)).equals(old)) {
   throw Error('Generated index changed before replacement');
  }
  await fs.rename(temporary, filename);
  renamed = true;
 } finally {
  if (!renamed) {
   await checkOutputParents(temporary);
   await fs.unlink(temporary);
  }
 }
}
if(require.main===module)build({outputRoot:path.join(PUBLIC,'resources')}).then(async result=>{await writeGeneratedIndex(result.index);console.log(JSON.stringify({version:result.index.version,logicalFrames:result.report.logicalFrames,uniquePNGs:result.report.uniquePNGs,runtimeMetadataBytes:result.report.runtimeMetadataBytes,pngFileBytes:result.report.pngFileBytes,offlineRGBABytes:result.report.offlineRGBABytes}));}).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={build,approvedGroups,writeGeneratedIndex};
