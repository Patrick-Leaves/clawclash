(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f(r,require('./visual'),require('./frame-residency'),require('./resource-codec'),require('./bounded-transport'));else r.WizardStreamedAssets=f(r,r.WizardVisual,r.WizardFrameResidency,r.WizardResourceCodec,r.WizardBoundedTransport);})(typeof globalThis!=='undefined'?globalThis:this,function(root,visual,residency,codec,bounded){
 'use strict';
 const SPRITES='/games/wizard/sprites/';let revisions=0;
 const aborted=()=>Object.assign(new Error('Asset preparation aborted'),{name:'AbortError'});
 const boundValue = value => Number.isSafeInteger(value) && value > 0 ? value : null;
 const textBytes = value => typeof value === 'string' ? 32 + value.length * 2 : 0;
 async function prepare(request={},options={}){
  const index=request.resourceIndex||root.WizardResourceIndex;
  if(index?.schemaVersion!==2||index.storage!=='frame-dictionary-v1'||!index.groups||!index.staticImages)throw Error('Invalid resource index schema/storage');
  const controller=new AbortController(),signal=controller.signal;let destroyed=false;
  const transport=options.transport||bounded.createTransport(options),loadJson=options.loadJson||transport.loadJson;
  const groups=new Map(),resources=new Map(),records=new Set(),metadata=new Map(),faults=[];
  let active=null,pending=null,serializedBytes=0;
  const bounds = index.metadataBounds?.version === 1 ? index.metadataBounds : {};
  const indexBytes = boundValue(bounds.indexBytes);
  const groupStateBytes = boundValue(bounds.groupStateBytes);
  let retainedGroupBytes = 0, unknownGroupBounds = 0;
  let constructingBytes = 0, unknownConstructionBounds = 0;
  let peakMetadataBytes = indexBytes;
  let selectionInputBytes = 0, faultBytes = 0;
  const selection={revision:++revisions,runtimeQuality:request.quality==='low'?'low':'high',budgetTier:request.budgetTier==='compact'?'compact':'standard',artStyle:request.artStyle==='handpainted'?'handpainted':'pixel',
   assetMode:{scene:'formal',wizard:['motion','motion'],fireball:'legacy'},actors:{},spells:{},guardians:{},motionManifest:{a:null,b:null},handpainted:{loaded:[],fallback:[]},images:new Map(),frameVariants:new Map(),variantMemoryBytes:0,variantBudgetBytes:2097152,memoryBytes:0,faults};
  const pool=options.pool||residency.createPool({...options.poolOptions,timeoutMs:options.timeoutMs||15000,loadImage:async(spec,context)=>{try{return await (options.loadImage||transport.loadImage)(spec,context);}catch(error){error.resourceUrl=spec.url;throw error;}}});
  const externalAbort=()=>destroy();options.signal?.addEventListener('abort',externalAbort,{once:true});
  function check(){if(destroyed||signal.aborted)throw aborted();}
  function retainedMetadataBytes() {
   if (indexBytes === null || groupStateBytes === null || unknownGroupBounds) return null;
   return indexBytes + groupStateBytes * groups.size + retainedGroupBytes + selectionInputBytes + faultBytes;
  }
  function observeMetadataPeak() {
   if (peakMetadataBytes === null) return;
   const retained = retainedMetadataBytes();
   peakMetadataBytes = retained === null || unknownConstructionBounds ? null :
    Math.max(peakMetadataBytes, retained + constructingBytes);
  }
  function adjustConstruction(bytes, direction) {
   if (bytes === null) unknownConstructionBounds += direction;
   else constructingBytes += direction * bytes;
   if (direction > 0) observeMetadataPeak();
  }
  function groupBound(id, field) {
   return boundValue(index.groups[id]?.metadataBounds?.[field]);
  }
  function retainGroup(id, manifest) {
   if (metadata.has(id)) return;
   metadata.set(id, manifest);
   serializedBytes += index.groups[id].fileBytes;
   const bytes = groupBound(id, 'retainedBytes');
   if (bytes === null) unknownGroupBounds++;
   else retainedGroupBytes += bytes;
   observeMetadataPeak();
  }
  function dropGroup(id) {
   if (!metadata.delete(id)) return;
   serializedBytes -= index.groups[id].fileBytes;
   const bytes = groupBound(id, 'retainedBytes');
   if (bytes === null) unknownGroupBounds--;
   else retainedGroupBytes -= bytes;
  }
  function saveFault(fault) {
   faults.push(fault);
   faultBytes += 384 + textBytes(fault.group) + textBytes(fault.stage) + textBytes(fault.message);
   observeMetadataPeak();
  }
  function metadataState() {
   const retained = retainedMetadataBytes();
   return {
    serializedBytes,
    estimatedHeapBytes: retained,
    peakEstimatedHeapBytes: peakMetadataBytes,
    groupCount: metadata.size,
    groups: [...metadata.keys()],
    retainedOnlyWithin6MiB: retained !== null && retained <= 6291456,
    estimate: 'build-time structural estimates without cross-group sharing discounts; Chrome heap and track/helper overhead required separately',
   };
  }
  async function readGroup(id, ownerCheck, ownerSignal) {
   ownerCheck();
   if (metadata.has(id)) return metadata.get(id);
   const spec = index.groups[id];
   if (!spec) throw Error('Unregistered resource group: ' + id);
   const construction = groupBound(id, 'constructionBytes');
   adjustConstruction(construction, 1);
   try {
    let packed = await loadJson(spec, { signal: ownerSignal });
    ownerCheck();
    const manifest = codec.decode(packed);
    packed = null;
    visual.validateMotionManifest(manifest);
    if (manifest.schemaVersion !== 2 || manifest.storage !== 'frame-dictionary-v1') throw Error('Invalid runtime schema/storage');
    if (manifest.audit?.group !== id || manifest.audit.originalFrameCount !== Object.keys(manifest.frames).length) {
     throw Error('Invalid audit group/frame index');
    }
    return manifest;
   } finally {
    adjustConstruction(construction, -1);
   }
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
  async function choose(type, id) {
   const key = type + ':' + id;
   if (groups.has(key)) return groups.get(key);
   const pixel = 'pixel-' + type + '-' + id;
   const painted = 'handpainted-' + type + '-' + id;
   const group = selection.artStyle === 'handpainted' && index.groups[painted] ? painted : pixel;
   const state = { key, type, id, group, manifest: null, small: false };
   groups.set(key, state);
   observeMetadataPeak();
   if (selection.artStyle === 'handpainted' && !index.groups[painted]) selection.handpainted.fallback.push(key);
   try {
    const manifest = await readGroup(group, check, signal);
    check();
    state.manifest = manifest;
    retainGroup(group, manifest);
    if (group === painted) selection.handpainted.loaded.push(key);
    apply(state);
   } catch (error) {
    const staged = await stageFallback(state, error, check, signal);
    check();
    commitFallback(staged);
    selection.revision = ++revisions;
   }
   return state;
  }
  async function stageFallback(state, error, ownerCheck, ownerSignal) {
   ownerCheck();
   const painted = state.group.startsWith('handpainted-');
   const failures = [{ group: state.key, stage: state.group, message: error.message }];
   let group = state.group;
   if (painted) {
    group = 'pixel-' + state.type + '-' + state.id;
    try {
     const manifest = await readGroup(group, ownerCheck, ownerSignal);
     return { state, group, painted, failures, manifest, small: false };
    } catch (next) {
     ownerCheck();
     failures.push({ group: state.key, stage: group, message: next.message });
    }
   }
   return {
    state, group, painted, failures,
    manifest: null,
    small: state.type !== 'spell' && !state.small,
   };
  }
  function commitFallback({ state, group, painted, failures, manifest, small }) {
   for (const fault of failures) saveFault(fault);
   if (painted) {
    selection.handpainted.loaded = selection.handpainted.loaded.filter(key => key !== state.key);
    if (!selection.handpainted.fallback.includes(state.key)) selection.handpainted.fallback.push(state.key);
   }
   dropGroup(state.group);
   if (manifest) retainGroup(group, manifest);
   Object.assign(state, { group, manifest, small });
   apply(state);
  }
  const equippedBySeat={};for(const seat of ['a','b'])equippedBySeat[seat]=(request.spells?.[seat]||[]).map(s=>typeof s==='string'?s:s?.id).filter(s=>typeof s==='string');
  const equipped=new Set(Object.values(equippedBySeat).flat());
  for (const seat of ['a', 'b']) {
   const appearance = request.appearances?.[seat];
   selectionInputBytes += textBytes(appearance?.kind) + textBytes(appearance?.guardian) + textBytes(appearance?.spriteUrl);
   for (const spell of equippedBySeat[seat]) selectionInputBytes += 32 + textBytes(spell);
  }
  observeMetadataPeak();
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
  function disposeRecord(record) {
    if (!records.has(record)) return;
    record.signal?.removeEventListener('abort', record.abort);
    record.images.clear();
    pool.releaseLease(record.lease);
    records.delete(record);
  }
  function releaseFrame() {
    selection.images.clear();
    if (active) {
      active.record.signal?.removeEventListener('abort', active.record.abort);
      pool.releaseLease(active.lease);
      active = null;
    }
    selection.memoryBytes = pool.snapshot().imageBytes;
  }
  function cancel(generation) {
    if (pending && (generation === undefined || pending.generation === generation)) {
      const work = pending;
      pending = null;
      work.abort();
    }
    for (const record of [...records]) {
      if (generation === undefined || record.generation === generation) disposeRecord(record);
    }
    if (active && (generation === undefined || active.generation === generation)) releaseFrame();
  }
  function begin(frame, options) {
    check();
    cancel();
    releaseFrame();
    const work = {
      external: options.signal,
      generation: options.generation,
      // Pool ownership must be unique across all selections sharing that pool.
      token: Object.freeze({}),
      controller: new AbortController(),
      revision: selection.revision,
      frame,
    };
    pending = work;
    work.abort = () => {
      work.controller.abort();
      pool.cancel(work.token);
    };
    options.signal?.addEventListener('abort', work.abort, { once: true });
    if (options.signal?.aborted) work.abort();
    return work;
  }
  function checkWork(work) {
    check();
    if (pending !== work || work.controller.signal.aborted || work.revision !== selection.revision) throw aborted();
  }
  function finishWork(work) {
    work.external?.removeEventListener('abort', work.abort);
    if (pending === work) pending = null;
  }
  function ready(work, result) {
    try {
      checkWork(work);
    } catch (error) {
      result.images.clear();
      pool.releaseLease(result.lease);
      throw error;
    }
    const record = {
      status: 'ready', frame: work.frame, generation: work.generation,
      revision: work.revision, signal: work.external, ...result,
    };
    record.abort = () => {
      disposeRecord(record);
      if (active?.record === record) releaseFrame();
    };
    record.signal?.addEventListener('abort', record.abort, { once: true });
    records.add(record);
    return record;
  }
  function fallbackStaticImage(url, error) {
    if (!url) throw error;
    if (url?.startsWith(SPRITES + 'hall-')) {
      saveFault({ group: 'scene', message: error.message });
      const nextScene = { formal: 'horizontal', horizontal: 'legacy' };
      selection.assetMode.scene = nextScene[selection.assetMode.scene] || 'procedural';
      return;
    }
    if (url?.includes('fireball')) {
      saveFault({ group: 'fireball-compatibility', message: error.message });
      selection.assetMode.fireball = selection.assetMode.fireball === 'formal' ? 'hd' : 'legacy';
      return;
    }
    let changed = false;
    for (const [key, state] of groups) {
      if (state.manifest || !state.small) continue;
      const filename = state.type === 'wizard' ? 'wizard-' + String(state.id).padStart(2, '0') : 'guardian-' + state.id;
      if (url !== SPRITES + filename + '.png') continue;
      state.small = false;
      apply(state);
      changed = true;
      saveFault({ group: key, message: error.message });
    }
    for (const seat of ['a', 'b']) {
      const actor = selection.actors[seat];
      if (actor?.url !== url || actor?.appearance?.kind !== 'upload') continue;
      if (error.imageSize?.[0] === 128 && error.imageSize?.[1] === 48 && actor.descriptor.size[0] === 32) {
        selection.actors[seat] = { ...actor, descriptor: { ...actor.descriptor, size: [128, 48] } };
      } else {
        selection.actors[seat] = { ...actor, kind: 'procedural', url: undefined, descriptor: undefined };
      }
      changed = true;
      saveFault({ group: 'upload:' + seat, message: error.message });
    }
    if (!changed) throw error;
  }
  async function frameFailure(error, work) {
    const ownerCheck = () => checkWork(work);
    ownerCheck();
    pool.cancel(work.token);
    const url = error.resourceUrl || work.specs?.find(({url}) =>
      error.message === 'image timeout: ' + url || error.message === 'image dimensions mismatch: ' + url)?.url;
    const affected = [...groups.values()].filter(state => state.manifest?.pages.some(page => page.url === url));
    if (affected.length) {
      const staged = [];
      let committed = 0;
      try {
        for (const state of affected) {
          const change = await stageFallback(state, error, ownerCheck, work.controller.signal);
          ownerCheck();
          const bytes = change.manifest ? groupBound(change.group, 'retainedBytes') : 0;
          staged.push({ change, bytes });
          adjustConstruction(bytes, 1);
        }
        ownerCheck();
        while (committed < staged.length) {
          const { change, bytes } = staged[committed++];
          adjustConstruction(bytes, -1);
          commitFallback(change);
        }
      } finally {
        for (let i = committed; i < staged.length; i++) adjustConstruction(staged[i].bytes, -1);
      }
    } else {
      fallbackStaticImage(url, error);
    }
    selection.revision = ++revisions;
    return { status: 'resample', revision: selection.revision, generation: work.generation, reason: error.message };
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
  async function prepareFrame(frame, options = {}) {
    const work = begin(frame, options);
    try {
      work.specs = collectFrameImages(frame);
      await waitUntil(() => !pool.snapshot().images.some(image => image.abandoned), {
        signal: work.controller.signal,
        timeoutMs: options.cleanupTimeoutMs || 15000,
      });
      const result = await pool.prepare(work.specs, { signal: work.controller.signal, generation: work.token });
      return ready(work, result);
    } catch (error) {
      return await frameFailure(error, work);
    } finally {
      finishWork(work);
    }
  }
  function acquireReady(frame, options = {}) {
    const work = begin(frame, options);
    try {
      const specs = collectFrameImages(frame);
      const result = pool.acquireReady(specs, { signal: work.controller.signal, generation: work.token });
      return result ? ready(work, result) : null;
    } finally {
      finishWork(work);
    }
  }
  function commitFrame(record) {
    check();
    if (!records.has(record) || record.revision !== selection.revision || record.signal?.aborted) {
      disposeRecord(record);
      return false;
    }
    releaseFrame();
    for (const [url, image] of record.images) selection.images.set(url, image);
    record.images.clear();
    records.delete(record);
    active = { lease: record.lease, generation: record.generation, record };
    selection.memoryBytes = pool.snapshot().imageBytes;
    return true;
  }
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    controller.abort();
    cancel();
    releaseFrame();
    if (!options.pool) pool.destroy();
    if (!options.transport) transport.destroy();
    metadata.clear();
    serializedBytes = 0;
    retainedGroupBytes = 0;
    unknownGroupBounds = 0;
    groups.clear();
    resources.clear();
    selection.frameVariants.clear();
    selection.variantMemoryBytes = 0;
    for (const name of ['actors', 'spells', 'guardians', 'motionManifest']) {
      for (const key of Object.keys(selection[name])) delete selection[name][key];
    }
    options.signal?.removeEventListener('abort', externalAbort);
    request = {};
    selectionInputBytes = 0;
    equipped.clear();
    equippedBySeat.a = [];
    equippedBySeat.b = [];
  }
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
 return Object.freeze({prepare});
});
