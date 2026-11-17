(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f(r,require('./visual'),require('./frame-residency'),require('./resource-codec'),require('./bounded-transport'));else r.WizardStreamedAssets=f(r,r.WizardVisual,r.WizardFrameResidency,r.WizardResourceCodec,r.WizardBoundedTransport);})(typeof globalThis!=='undefined'?globalThis:this,function(root,visual,residency,codec,bounded){
 'use strict';
 const SPRITES='/games/wizard/sprites/';let revisions=0;
 const aborted=()=>Object.assign(new Error('Asset preparation aborted'),{name:'AbortError'});
 function heapBound(value){const seen=new Set();function size(v){if(typeof v==='string')return 32+v.length*2;if(!v||typeof v!=='object')return 8;if(seen.has(v))return 0;seen.add(v);if(v instanceof Map){let n=128;for(const [key,value]of v)n+=64+size(key)+size(value);return n;}if(v instanceof Set){let n=96;for(const value of v)n+=32+size(value);return n;}return Array.isArray(v)?64+v.length*8+v.reduce((s,x)=>s+size(x),0):96+Object.entries(v).reduce((s,[k,x])=>s+64+k.length*2+size(x),0);}return size(value);}
 async function prepare(request={},options={}){
  const index=request.resourceIndex||root.WizardResourceIndex;
  if(index?.schemaVersion!==2||index.storage!=='frame-dictionary-v1'||!index.groups||!index.staticImages)throw Error('Invalid resource index schema/storage');
  const controller=new AbortController(),signal=controller.signal;let destroyed=false;
  const transport=options.transport||bounded.createTransport(options),loadJson=options.loadJson||transport.loadJson;
  const groups=new Map(),resources=new Map(),records=new Set(),metadata=new Map(),faults=[];
  let sequence=0,active=null,pending=null,serializedBytes=0,peakMetadataBytes=0;
  const selection={revision:++revisions,runtimeQuality:request.quality==='low'?'low':'high',budgetTier:request.budgetTier==='compact'?'compact':'standard',artStyle:request.artStyle==='handpainted'?'handpainted':'pixel',
   assetMode:{scene:'formal',wizard:['motion','motion'],fireball:'legacy'},actors:{},spells:{},guardians:{},motionManifest:{a:null,b:null},handpainted:{loaded:[],fallback:[]},images:new Map(),frameVariants:new Map(),variantMemoryBytes:0,variantBudgetBytes:2097152,memoryBytes:0,faults};
  const pool=options.pool||residency.createPool({...options.poolOptions,timeoutMs:options.timeoutMs||15000,loadImage:async(spec,context)=>{try{return await (options.loadImage||transport.loadImage)(spec,context);}catch(error){error.resourceUrl=spec.url;throw error;}}});
  const externalAbort=()=>destroy();options.signal?.addEventListener('abort',externalAbort,{once:true});
  function check(){if(destroyed||signal.aborted)throw aborted();}
  function metadataState(){serializedBytes=[...metadata.keys()].reduce((n,id)=>n+index.groups[id].fileBytes,0);const retained=heapBound([index,selection.actors,selection.spells,selection.guardians,metadata,resources,groups]);peakMetadataBytes=Math.max(peakMetadataBytes,retained);return {serializedBytes,estimatedHeapBytes:retained,peakEstimatedHeapBytes:peakMetadataBytes,groupCount:metadata.size,groups:[...metadata.keys()],retainedOnlyWithin6MiB:retained<=6291456,estimate:'conservative structural estimate; Chrome heap and track/helper overhead required separately'};}
  async function load(id){
   check();if(metadata.has(id))return metadata.get(id);const spec=index.groups[id];if(!spec)throw Error('Unregistered resource group: '+id);
   let packed=await loadJson(spec,{signal});check();peakMetadataBytes=Math.max(peakMetadataBytes,metadataState().estimatedHeapBytes+heapBound(packed));
   let manifest=codec.decode(packed);peakMetadataBytes=Math.max(peakMetadataBytes,metadataState().estimatedHeapBytes+heapBound(packed)+heapBound(manifest));packed=null;
   if(/-wizard-/.test(id)){const previous=[...metadata.entries()].find(([key])=>/-wizard-/.test(key));if(previous)manifest=codec.shareExact(previous[1],manifest);}
   visual.validateMotionManifest(manifest);if(manifest.schemaVersion!==2||manifest.storage!=='frame-dictionary-v1')throw Error('Invalid runtime schema/storage');
   if(manifest.audit?.group!==id||manifest.audit.originalFrameCount!==Object.keys(manifest.frames).length)throw Error('Invalid audit group/frame index');
   metadata.set(id,manifest);metadataState();return manifest;
  }
  function rebuild(){resources.clear();for(const state of groups.values())if(state.manifest)for(const page of state.manifest.pages)resources.set(page.url,page);}
  function apply(state){
   const {type,id,manifest}=state;
   if(type==='wizard')for(const seat of ['a','b']){if(selection.actors[seat]?.preset!==Number(id))continue;const old=selection.actors[seat];selection.actors[seat]=manifest?{...old,kind:'motion',mode:'motion',manifest,sourceSize:manifest.sourceSize,rootAnchor:manifest.rootAnchor}:state.small?{...old,kind:'atlas',mode:'legacy',manifest:undefined,url:SPRITES+'wizard-'+String(id).padStart(2,'0')+'.png',sourceSize:[32,48],rootAnchor:[16,46],frameWidth:32,frameHeight:48,frames:4}:{...old,kind:'procedural',mode:'legacy',manifest:undefined,url:undefined,sourceSize:[32,48],rootAnchor:[16,46]};selection.motionManifest[seat]=manifest;}
   if(type==='spell'){if(manifest)selection.spells[id]={manifest};else delete selection.spells[id];}
   if(type==='guardian'){if(manifest)selection.guardians[id]={manifest};else selection.guardians[id]={procedural:!state.small};}
   selection.assetMode.wizard=['a','b'].map(s=>selection.actors[s]?.mode||'legacy');
   selection.assetMode.fireball=selection.spells.fireball?.manifest?.artStyle==='handpainted'?'legacy':equipped.has('fireball')?'formal':'legacy';
   rebuild();
  }
  async function choose(type,id){
   const key=type+':'+id;if(groups.has(key))return groups.get(key);const pixel='pixel-'+type+'-'+id,painted='handpainted-'+type+'-'+id;
   const state={key,type,id,group:selection.artStyle==='handpainted'&&index.groups[painted]?painted:pixel,manifest:null,small:false};groups.set(key,state);
   if(selection.artStyle==='handpainted'&&!index.groups[painted])selection.handpainted.fallback.push(key);
   try{state.manifest=await load(state.group);if(state.group===painted)selection.handpainted.loaded.push(key);}catch(error){if(signal.aborted||destroyed)throw aborted();await fallback(state,error);}
   apply(state);return state;
  }
  async function fallback(state,error){
   check();faults.push({group:state.key,stage:state.group,message:error.message});
   if(state.group.startsWith('handpainted-')){
    selection.handpainted.loaded=selection.handpainted.loaded.filter(x=>x!==state.key);if(!selection.handpainted.fallback.includes(state.key))selection.handpainted.fallback.push(state.key);
    metadata.delete(state.group);state.manifest=null;apply(state);selection.revision=++revisions;state.group='pixel-'+state.type+'-'+state.id;
    try{state.manifest=await load(state.group);apply(state);selection.revision=++revisions;return;}catch(next){if(signal.aborted||destroyed)throw aborted();faults.push({group:state.key,stage:state.group,message:next.message});}
   }
   metadata.delete(state.group);state.manifest=null;state.small=state.type!=='spell'&&!state.small;apply(state);selection.revision=++revisions;
  }
  const equippedBySeat={};for(const seat of ['a','b'])equippedBySeat[seat]=(request.spells?.[seat]||[]).map(s=>typeof s==='string'?s:s?.id).filter(s=>typeof s==='string');
  const equipped=new Set(Object.values(equippedBySeat).flat());
  function staticSpec(url){const descriptor=index.staticImages[url];if(!descriptor)throw Error('Missing registered static image metadata: '+url);return descriptor;}
  function collectFrameImages(frame){
   check();const staticImages=[],compatibilityImages=[];
   if(selection.assetMode.scene==='formal')for(const item of Object.values(visual.formalManifest().scene))staticImages.push(staticSpec(item.url));
   else if(selection.assetMode.scene!=='procedural'){const prefix=selection.assetMode.scene==='horizontal'?'hall-horizontal-':'hall-';for(const layer of ['back','front'])staticImages.push(staticSpec(SPRITES+prefix+layer+'.png'));}
   for(const seat of ['a','b'])if(!frame.actors?.[seat]?.motion&&selection.actors[seat]?.url)staticImages.push(selection.actors[seat].descriptor||staticSpec(selection.actors[seat].url));
   const game=frame.view?.game||{};
   function guardian(id){if(selection.guardians[id]?.procedural)return;staticImages.push(staticSpec(SPRITES+'guardian-'+id+'.png'));}
   for(const g of game.guardians||[])if(!g.motion)guardian(g.guardianId||'deer');
   for(const p of game.projectiles||[])if(p.spell==='guardian'){if(p.id!=null&&(game.guardians||[]).some(g=>g.state==='charge'&&g.entityId===p.id))continue;const seat=p.ownerSeat||(p.owner==='opponent'?'b':'a');guardian(request.appearances?.[seat]?.guardian||'deer');}
   for(const seat of ['a','b']){const actor=frame.actors?.[seat];if(actor?.status?.guardian>0&&!(game.guardians||[]).some(g=>g.ownerSeat===seat))guardian(request.appearances?.[seat]?.guardian||'deer');}
   const allEffects=[...(game.projectiles||[]),...(frame.fx||[])];
   for(const item of allEffects)if((item.spell==='fireball'||/^fireball-(flight|impact)$/.test(item.type||''))&&item.motion?.artStyle!=='handpainted'&&selection.assetMode.fireball!=='legacy'){
    const impact=item.type==='fireball-impact'||item.stage==='impact'||item.kind==='impact';
    const atlas=selection.assetMode.fireball==='formal'?visual.formalFireballFrame(impact?'impact':'flight',0).atlas:visual.fireballFrame(impact?'impact':'flight',0).atlas;compatibilityImages.push(staticSpec(atlas));
   }
   return residency.collectFrameImages(frame,{resources,staticImages,compatibilityImages}).map(spec=>spec.inputBound&&spec.compressedBytes!==spec.inputBound?Object.freeze({...spec,compressedBytes:spec.inputBound}):spec);
  }
  function disposeRecord(record){if(!records.has(record))return;record.signal?.removeEventListener('abort',record.abort);record.images.clear();pool.releaseLease(record.lease);records.delete(record);}
  function releaseFrame(){selection.images.clear();if(active){active.record.signal?.removeEventListener('abort',active.record.abort);pool.releaseLease(active.lease);active=null;}selection.memoryBytes=pool.snapshot().imageBytes;}
  function cancel(generation){if(pending&&(generation===undefined||pending.generation===generation)){pending.controller.abort();pool.cancel(pending.token);pending=null;}for(const record of [...records])if(generation===undefined||record.generation===generation)disposeRecord(record);if(active&&(generation===undefined||active.generation===generation))releaseFrame();}
  function begin(frame,options){check();cancel();releaseFrame();const work={external:options.signal,generation:options.generation,token:++sequence,controller:new AbortController(),revision:selection.revision,frame};pending=work;work.abort=()=>{work.controller.abort();pool.cancel(work.token);};options.signal?.addEventListener('abort',work.abort,{once:true});if(options.signal?.aborted)work.abort();return work;}
  function ready(work,result){if(destroyed||pending!==work||work.controller.signal.aborted||work.revision!==selection.revision){result.images.clear();pool.releaseLease(result.lease);throw aborted();}const record={status:'ready',frame:work.frame,generation:work.generation,revision:work.revision,signal:work.external,...result};record.abort=()=>{disposeRecord(record);if(active?.record===record)releaseFrame();};record.signal?.addEventListener('abort',record.abort,{once:true});records.add(record);pending=null;return record;}
  async function frameFailure(error,work){
   if(destroyed||pending!==work||work.controller.signal.aborted)throw aborted();pool.cancel(work.token);pending=null;
   const url=error.resourceUrl||(work.specs||[]).map(spec=>spec.url).find(url=>error.message==='image timeout: '+url||error.message==='image dimensions mismatch: '+url);const keys=[...groups.values()].filter(state=>state.manifest?.pages.some(page=>page.url===url)).map(state=>state.key);
   if(keys.length){for(const key of keys)await fallback(groups.get(key),error);return {status:'resample',revision:selection.revision,generation:work.generation,reason:error.message};}
   if(url?.startsWith(SPRITES+'hall-')){faults.push({group:'scene',message:error.message});selection.assetMode.scene=selection.assetMode.scene==='formal'?'horizontal':selection.assetMode.scene==='horizontal'?'legacy':'procedural';}
   else if(url?.includes('fireball')){faults.push({group:'fireball-compatibility',message:error.message});selection.assetMode.fireball=selection.assetMode.fireball==='formal'?'hd':'legacy';}
   else {let changed=false;for(const [key,state]of groups)if(!state.manifest&&state.small&&(url===SPRITES+'wizard-'+String(state.id).padStart(2,'0')+'.png'||url===SPRITES+'guardian-'+state.id+'.png')){state.small=false;apply(state);changed=true;faults.push({group:key,message:error.message});}for(const seat of ['a','b'])if(selection.actors[seat]?.url===url&&selection.actors[seat]?.appearance?.kind==='upload'){if(error.imageSize?.[0]===128&&error.imageSize?.[1]===48&&selection.actors[seat].descriptor.size[0]===32){selection.actors[seat]={...selection.actors[seat],descriptor:{...selection.actors[seat].descriptor,size:[128,48]}};}else selection.actors[seat]={...selection.actors[seat],kind:'procedural',url:undefined,descriptor:undefined};changed=true;faults.push({group:'upload:'+seat,message:error.message});}if(!changed)throw error;}
   selection.revision=++revisions;return {status:'resample',revision:selection.revision,generation:work.generation,reason:error.message};
  }
  async function waitUntil(predicate,{signal:waitingSignal,timeoutMs=15000}={}){
   const deadline=Date.now()+timeoutMs;
   while(!predicate()){
    if(waitingSignal?.aborted)throw aborted();if(Date.now()>=deadline)throw Error('Resource cleanup not confirmed before timeout');
    await new Promise((resolve,reject)=>{const timer=setTimeout(done,10);function done(){waitingSignal?.removeEventListener('abort',stop);resolve();}function stop(){clearTimeout(timer);waitingSignal?.removeEventListener('abort',stop);reject(aborted());}waitingSignal?.addEventListener('abort',stop,{once:true});});
   }
   if(waitingSignal?.aborted)throw aborted();return {pool:pool.snapshot(),transport:transport.snapshot()};
  }
  function waitForIdle(options={}){return waitUntil(()=>{const p=pool.snapshot(),t=transport.snapshot();if(p.images.some(image=>image.status==='release-failed'))throw Error('Image disposal not confirmed');return p.activeLoads===0&&p.requestCount===0&&t.activeLoads===0&&t.queued===0;},options);}
  async function prepareFrame(frame,options={}){const work=begin(frame,options);try{work.specs=collectFrameImages(frame);await waitUntil(()=>!pool.snapshot().images.some(image=>image.abandoned),{signal:work.controller.signal,timeoutMs:options.cleanupTimeoutMs||15000});return ready(work,await pool.prepare(work.specs,{signal:work.controller.signal,generation:work.token}));}catch(error){return await frameFailure(error,work);}finally{options.signal?.removeEventListener('abort',work.abort);}}
  function acquireReady(frame,options={}){const work=begin(frame,options);try{work.specs=collectFrameImages(frame);const result=pool.acquireReady(work.specs,{signal:work.controller.signal,generation:work.token});if(!result){pending=null;return null;}return ready(work,result);}catch(error){if(pending===work)pending=null;throw error;}finally{options.signal?.removeEventListener('abort',work.abort);}}
  function commitFrame(record){check();if(!records.has(record)||record.revision!==selection.revision||record.signal?.aborted){disposeRecord(record);return false;}releaseFrame();for(const [url,image]of record.images)selection.images.set(url,image);record.images.clear();records.delete(record);active={lease:record.lease,generation:record.generation,record};selection.memoryBytes=pool.snapshot().imageBytes;return true;}
  function destroy(){if(destroyed)return;destroyed=true;controller.abort();cancel();releaseFrame();if(!options.pool)pool.destroy();if(!options.transport)transport.destroy();metadata.clear();groups.clear();resources.clear();selection.frameVariants.clear();selection.variantMemoryBytes=0;for(const name of ['actors','spells','guardians','motionManifest'])for(const key of Object.keys(selection[name]))delete selection[name][key];options.signal?.removeEventListener('abort',externalAbort);request={};}
  Object.assign(selection,{prepareFrame,acquireReady,commitFrame,collectFrameImages,waitForIdle,releaseFrame,cancel,destroy,release:destroy,snapshot:()=>({destroyed,revision:selection.revision,pool:pool.snapshot(),transport:transport.snapshot(),metadata:metadataState(),variantBytes:selection.variantMemoryBytes,faults:faults.slice()})});
  try{
   check();if(options.signal?.aborted)throw aborted();
   for(const seat of ['a','b']){
    const appearance=request.appearances?.[seat]||{kind:'preset',preset:seat==='a'?1:2};
    if(appearance.kind==='upload'){
     const url=appearance.spriteUrl;if(typeof url!=='string'||!(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(url)&&url.length<136600||/^\/api\/games\/wizard\/players\/\d+\/sprite(?:\?[^#]*)?$/.test(url)))throw Error('Invalid upload image source');
     const descriptor={url,size:[32,48],fileBytes:102400,inputBound:372736,compressedBytes:372736,allowShort:true};selection.actors[seat]={kind:'single',mode:'legacy',appearance,url,descriptor,sourceSize:[32,48],rootAnchor:[16,46],frameWidth:32,frameHeight:48,frames:1};continue;
    }
    const preset=Number.isInteger(appearance.preset)&&appearance.preset>=1&&appearance.preset<=12?appearance.preset:seat==='a'?1:2;selection.actors[seat]={preset,appearance};await choose('wizard',preset);
   }
   // Same identity on both seats uses the same already selected immutable group.
   for(const state of groups.values())apply(state);
   for(const id of equipped)await choose('spell',id);
   for(const seat of ['a','b'])if(equippedBySeat[seat].includes('guardian')){const id=/^(deer|wolf|fox|owl|hare|otter)$/.test(request.appearances?.[seat]?.guardian)?request.appearances[seat].guardian:'deer';await choose('guardian',id);}
   check();return selection;
  }catch(error){destroy();throw error;}
 }
 return Object.freeze({prepare,heapBound});
});
