(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f(r,require('./visual'),require('./frame-residency'),require('./resource-codec'),require('./bounded-transport'),require('./battle-store'));else r.WizardStreamedAssets=f(r,r.WizardVisual,r.WizardFrameResidency,r.WizardResourceCodec,r.WizardBoundedTransport,r.WizardBattleStore);})(typeof globalThis!=='undefined'?globalThis:this,function(root,visual,residency,codec,bounded,battleStorage){
 'use strict';
 const SPRITES='/games/wizard/sprites/';let revisions=0;
 const aborted=()=>Object.assign(new Error('Asset preparation aborted'),{name:'AbortError'});
 const boundValue = value => Number.isSafeInteger(value) && value > 0 ? value : null;
 const textBytes = value => typeof value === 'string' ? 32 + value.length * 2 : 0;
 const STAGE_CACHE_BYTES = 2 * 1024 * 1024;
 const STAGE_PREFETCH_HEADROOM = 512 * 1024;
 async function prepare(request={},options={}){
  const index=request.resourceIndex||root.WizardResourceIndex;
  if(index?.schemaVersion!==2||index.storage!=='frame-dictionary-v1'||!index.groups||!index.staticImages)throw Error('Invalid resource index schema/storage');
  const handpaintedOnly = index.handpaintedOnly === true;
  const stageIndex = options.stageIndex || root.WizardStageIndex;
  if (stageIndex && (stageIndex.version !== index.version || !stageIndex.groups)) throw Error('Incompatible stage index version');
  const stageLimit = options.stageCacheBytes ?? STAGE_CACHE_BYTES;
  if (!boundValue(stageLimit) || stageLimit > STAGE_CACHE_BYTES) throw Error('Invalid stage cache capacity');
  const battleReady = options.battleReady === true && handpaintedOnly;
  const reusePaintedPng = (options.reusePaintedPng === true || battleReady) &&
    (handpaintedOnly || request.artStyle === 'handpainted' && request.quality !== 'low');
  const mixedBundle = '/games/wizard/resources/' + index.version + '/';
  // Iteration order is least recently used first. Bytes include unpublished
  // decoded slices and the one in-flight decode, even while it is cancelling.
  const stageEntries = new Map(), stagePages = new Map();
  let stageBytes = 0, stageReserved = 0, stagePeak = 0, stageEvictions = 0, staging = false;
  const controller=new AbortController(),signal=controller.signal;let destroyed=false;
  const battleStore = battleReady ? await battleStorage.open({ signal: options.signal, cacheStorage: options.cacheStorage }) : null;
  const ownsTransport = battleReady || !options.transport, ownsPool = battleReady || !options.pool;
  const transport = ownsTransport ? bounded.createTransport({...options, store: battleStore}) : options.transport;
  const loadJson = battleReady ? transport.loadJson : options.loadJson || transport.loadJson;
  const groups=new Map(),resources=new Map(),records=new Set(),metadata=new Map(),faults=[];
  let active=null,pending=null,serializedBytes=0;
  let speculation = null;
  let battleStages = null, battlePins = null, battlePinnedBytes = 0, battleClose = null, battleCloseError = null;
  const bounds = index.metadataBounds?.version === 1 ? index.metadataBounds : {};
  const baseIndexBytes = boundValue(bounds.indexBytes);
  const stageIndexBytes = stageIndex ? boundValue(stageIndex.metadataBounds?.indexBytes) : 0;
  const indexBytes = baseIndexBytes === null || stageIndexBytes === null ? null : baseIndexBytes + stageIndexBytes;
  const groupStateBytes = boundValue(bounds.groupStateBytes);
  let retainedGroupBytes = 0, unknownGroupBounds = 0;
  let constructingBytes = 0, unknownConstructionBounds = 0;
  let peakMetadataBytes = indexBytes;
  let selectionInputBytes = 0, faultBytes = 0;
  const selection={revision:++revisions,runtimeQuality:!handpaintedOnly&&request.quality==='low'?'low':'high',budgetTier:request.budgetTier==='compact'?'compact':'standard',artStyle:handpaintedOnly||request.artStyle==='handpainted'?'handpainted':'pixel',handpaintedOnly,
   assetMode:{scene:handpaintedOnly?'handpainted':'formal',wizard:['motion','motion'],fireball:'legacy'},actors:{},spells:{},guardians:{},motionManifest:{a:null,b:null},handpainted:{loaded:[],fallback:[]},images:new Map(),frameVariants:new Map(),variantMemoryBytes:0,variantBudgetBytes:2097152,memoryBytes:0,faults};
  let pool;
  try {
   pool = ownsPool ? residency.createPool({...(battleReady ? {prefetchHeadroomBytes: 4 * 1048576} : {}),
    ...options.poolOptions,timeoutMs:options.timeoutMs||15000,
    loadImage: async (spec, context) => {
     try {return await (battleReady ? transport.loadImage : options.loadImage || transport.loadImage)(spec, context);}
     catch(error){error.resourceUrl=spec.url;throw error;}
    }}) : options.pool;
  } catch (error) {
   if (ownsTransport) transport.destroy();
   await battleStore?.close();
   throw error;
  }
  const poolImageBytes = () => pool.imageBytes ?? pool.snapshot().imageBytes;
  const externalAbort=()=>destroy();options.signal?.addEventListener('abort',externalAbort,{once:true});
  function check(){if(destroyed||signal.aborted)throw aborted();}
  function retainedMetadataBytes() {
   if (indexBytes === null || groupStateBytes === null || unknownGroupBounds) return null;
   return indexBytes + groupStateBytes * groups.size + retainedGroupBytes + selectionInputBytes + faultBytes + stageBytes;
  }
  function observeMetadataPeak() {
   if (peakMetadataBytes === null) return;
   const retained = retainedMetadataBytes();
   peakMetadataBytes = retained === null || unknownConstructionBounds ? null :
    Math.max(peakMetadataBytes, retained + constructingBytes + stageReserved);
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
   for (const page of manifest.pages) resources.set(page.url, page);
   serializedBytes += index.groups[id].fileBytes;
   const bytes = groupBound(id, 'retainedBytes');
   if (bytes === null) unknownGroupBounds++;
   else retainedGroupBytes += bytes;
   observeMetadataPeak();
  }
  function dropGroup(id) {
   if (!metadata.delete(id)) return;
   // On fallback rebuild from surviving owners: multiple groups can share a URL.
   resources.clear();
   for (const manifest of metadata.values()) {
    for (const page of manifest.pages) resources.set(page.url, page);
   }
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
    ...(stageIndex ? {stageCache: {
      limitBytes: stageLimit, retainedBytes: stageBytes, constructingBytes: stageReserved,
      peakBytes: stagePeak, evictions: stageEvictions, keys: [...stageEntries.keys()],
    }} : {}),
    retainedOnlyWithin6MiB: retained !== null && retained <= 6291456,
    estimate: 'build-time structural estimates without cross-group sharing discounts; Chrome heap and track/helper overhead required separately',
   };
  }
  async function readManifest(id, spec, stage, ownerCheck, ownerSignal, yieldForForeground) {
    let packed = await loadJson(spec, { signal: ownerSignal, yieldForForeground });
    ownerCheck();
    const manifest = codec.decode(packed);
    packed = null;
    visual.validateMotionManifest(manifest);
    if (manifest.schemaVersion !== 2 || manifest.storage !== 'frame-dictionary-v1') throw Error('Invalid runtime schema/storage');
    if (manifest.audit?.group !== id || manifest.audit.originalFrameCount !== Object.keys(manifest.frames).length) {
     throw Error('Invalid audit group/frame index');
    }
    if (stage && (manifest.audit.stage !== stage || !Object.hasOwn(manifest.clips, stage) || Object.keys(manifest.clips).length !== 1)) {
     throw Error('Incorrect stage in resource manifest');
    }
    return manifest;
  }
  async function readGroup(id, ownerCheck, ownerSignal) {
   ownerCheck();
   if (metadata.has(id)) return metadata.get(id);
   const spec = index.groups[id];
   if (!spec) throw Error('Unregistered resource group: ' + id);
   const construction = groupBound(id, 'constructionBytes');
   adjustConstruction(construction, 1);
   try {
    return await readManifest(id, spec, null, ownerCheck, ownerSignal);
   } finally {
    adjustConstruction(construction, -1);
   }
  }
  function apply(state){
   const {type,id,manifest}=state;
   if(type==='wizard')for(const seat of ['a','b']){if(selection.actors[seat]?.preset!==Number(id))continue;const old=selection.actors[seat];selection.actors[seat]=manifest?{...old,kind:'motion',mode:'motion',manifest,sourceSize:manifest.sourceSize,rootAnchor:manifest.rootAnchor}:state.small?{...old,kind:'atlas',mode:'legacy',manifest:undefined,url:SPRITES+'wizard-'+String(id).padStart(2,'0')+'.png',sourceSize:[32,48],rootAnchor:[16,46],frameWidth:32,frameHeight:48,frames:4}:{...old,kind:'procedural',mode:'legacy',manifest:undefined,url:undefined,sourceSize:[32,48],rootAnchor:[16,46]};selection.motionManifest[seat]=manifest;}
   if (state.stages) {
    const target = type === 'spell' ? selection.spells : selection.guardians;
    target[id] = {stages: state.stages, bodyBounds: stageIndex.groups[state.group]?.bodyBounds,
      artStyle: state.group.startsWith('handpainted-') ? 'handpainted' : 'pixel'};
   } else {
    if(type==='spell'){if(manifest)selection.spells[id]={manifest};else delete selection.spells[id];}
    if(type==='guardian'){if(manifest)selection.guardians[id]={manifest};else selection.guardians[id]={procedural:!state.small};}
   }
   selection.assetMode.wizard=['a','b'].map(s=>selection.actors[s]?.mode||'legacy');
   const fireball = groups.get('spell:fireball');
   selection.assetMode.fireball=selection.spells.fireball?.manifest?.artStyle==='handpainted'||(fireball?.stages && fireball.group.startsWith('handpainted-'))?'legacy':equipped.has('fireball')?'formal':'legacy';
  }
  async function choose(type, id) {
   const key = type + ':' + id;
   if (groups.has(key)) return groups.get(key);
   const pixel = 'pixel-' + type + '-' + id;
   const painted = 'handpainted-' + type + '-' + id;
   const group = handpaintedOnly || selection.artStyle === 'handpainted' && index.groups[painted] ? painted : pixel;
   if (handpaintedOnly && !index.groups[group]) throw Error('Missing hand-painted resource group: ' + group);
   const state = { key, type, id, group, manifest: null, small: false };
   groups.set(key, state);
   observeMetadataPeak();
   if (selection.artStyle === 'handpainted' && !index.groups[painted]) selection.handpainted.fallback.push(key);
   if (stageIndex && type !== 'wizard' && index.groups[group]) {
    if (!stageIndex.groups[group]?.stages) throw Error('Missing stage descriptors for ' + group);
    state.stages = new Map();
    apply(state);
    return state;
   }
   try {
    const manifest = await readGroup(group, check, signal);
    check();
    state.manifest = manifest;
    retainGroup(group, manifest);
    if (group === painted) selection.handpainted.loaded.push(key);
    apply(state);
   } catch (error) {
    if (handpaintedOnly) throw error;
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
    if (state.stages && stageIndex.groups[group]?.stages) {
     return {state, group, painted, failures, stages: new Map(), manifest: null, small: false};
    }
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
  function commitFallback({ state, group, painted, failures, manifest, small, stages }) {
   for (const fault of failures) saveFault(fault);
   if (painted) {
    selection.handpainted.loaded = selection.handpainted.loaded.filter(key => key !== state.key);
    if (!selection.handpainted.fallback.includes(state.key)) selection.handpainted.fallback.push(state.key);
   }
   dropGroup(state.group);
   if (state.stages) {
    for (const [key, entry] of stageEntries) if (entry.state === state) dropStage(key, entry);
    rebuildStagePages();
   }
   if (manifest) retainGroup(group, manifest);
   Object.assign(state, { group, manifest, small, stages });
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
  const hallSpecs = () => (index.hallTiles ?? visual.HANDPAINTED_HALL).map(staticSpec);
  function withInputBound(spec) {
   const compressedBytes = spec.inputBound ?? spec.compressedBytes;
   // The mixed bundle keeps the old path. For other versioned PNGs the
   // server decides cache eligibility from its registered hand-painted bundles.
   const cacheValidatedPng = reusePaintedPng && spec.url.startsWith('/games/wizard/resources/runtime-v1-') &&
     !spec.url.startsWith(mixedBundle);
   if (cacheValidatedPng) return Object.freeze({ ...spec, compressedBytes, cacheValidatedPng });
   return compressedBytes !== spec.compressedBytes ? Object.freeze({ ...spec, compressedBytes }) : spec;
  }
  function collectFrameImages(frame){
   check();const staticImages=[],compatibilityImages=[];
   if (handpaintedOnly) {
    staticImages.push(...hallSpecs());
    return residency.collectFrameImages(frame,{resources,stageResources:stagePages,staticImages}).map(withInputBound);
   }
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
   return residency.collectFrameImages(frame,{resources,stageResources:stagePages,staticImages,compatibilityImages}).map(withInputBound);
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
    selection.memoryBytes = poolImageBytes();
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
    if ((work.speculative ? speculation : pending) !== work
      || work.controller.signal.aborted || work.revision !== selection.revision) throw aborted();
  }
  function finishWork(work) {
    work.external?.removeEventListener('abort', work.abort);
    if (pending === work) pending = null;
  }
  function stageTarget(type, id, stage) {
    const state = groups.get(type + ':' + id);
    if (!state?.stages || !stage) return null;
    const spec = stageIndex.groups[state.group].stages[stage];
    return spec ? {key: state.group + '/' + stage, state, stage, spec} : null;
  }
  function zoneStage(spell) {
    return spell === 'blast' ? 'flight' : 'status';
  }
  function wantedStages(frame) {
    const wanted = new Map();
    function add(type, id, stage) {
      const target = stageTarget(type, id, stage);
      if (target) wanted.set(target.key, target);
    }
    const game = frame.view?.game;
    for (const item of game?.projectiles || []) add('spell', item.spell, 'flight');
    for (const item of game?.zones || []) add('spell', item.spell, zoneStage(item.spell));
    for (const item of game?.guardians || []) add('guardian', item.guardianId, item.state);
    for (const item of frame.fx || []) if (item.stage && !item.replacedBySpell) add('spell', item.spell, item.stage);
    return wanted;
  }
  function touchStages(wanted, visible = true) {
    for (const key of wanted.keys()) {
      const entry = stageEntries.get(key);
      if (entry) {
        stageEntries.delete(key);
        stageEntries.set(key, entry);
        const {state} = entry;
        if (visible && state.group.startsWith('handpainted-') && !selection.handpainted.loaded.includes(state.key)) {
          selection.handpainted.loaded.push(state.key);
        }
      }
    }
  }
  function dropStage(key, entry) {
    stageEntries.delete(key);
    entry.state.stages.delete(entry.stage);
    stageBytes -= entry.bytes;
    serializedBytes -= entry.spec.fileBytes;
  }
  function rebuildStagePages() {
    stagePages.clear();
    for (const entry of stageEntries.values()) for (const page of entry.manifest.pages) stagePages.set(page.url, page);
  }
  function reserveStage(bytes) {
    stageReserved += bytes;
    stagePeak = Math.max(stagePeak, stageBytes + stageReserved);
    observeMetadataPeak();
  }
  function planStages(wanted) {
    let pinned = 0;
    const missing = [];
    for (const [key, item] of wanted) {
      if (stageEntries.has(key)) { pinned += stageEntries.get(key).bytes; continue; }
      const bytes = boundValue(item.spec.metadataBounds?.retainedBytes);
      const build = boundValue(item.spec.metadataBounds?.constructionBytes);
      if (!bytes || !build || build < bytes) throw Error('Unknown stage cache capacity requirement: ' + key);
      missing.push({...item, bytes, build});
    }
    // Build the largest temporary surplus first to minimize simultaneous bytes.
    missing.sort((a, b) => (b.build - b.bytes) - (a.build - a.bytes));
    let growth = 0, peakGrowth = 0;
    for (const item of missing) {
      peakGrowth = Math.max(peakGrowth, growth + item.build);
      growth += item.bytes;
    }
    return {pinned, missing, peakGrowth};
  }
  async function fillStages(wanted, work) {
    const ownerCheck = () => checkWork(work);
    // An adapter ignoring abort still owns its decode reservation until settlement.
    while (staging) {
      await waitUntil(() => !staging, {signal: work.controller.signal});
      ownerCheck();
    }
    ownerCheck();
    const {pinned, missing, peakGrowth} = planStages(wanted);
    if (!missing.length) return true;
    if (work.speculative && !battleReady && stageBytes + peakGrowth > stageLimit - STAGE_PREFETCH_HEADROOM) return false;
    if (work.speculative && pinned + peakGrowth > stageLimit) return false;
    if (pinned + peakGrowth > stageLimit) throw Error('Visible stages exceed stage cache capacity');
    let evicted = false;
    for (const [key, entry] of stageEntries) {
      if (stageBytes + peakGrowth <= stageLimit) break;
      if (!wanted.has(key)) {
        dropStage(key, entry);
        stageEvictions++;
        evicted = true;
      }
    }
    if (evicted) rebuildStagePages();
    staging = true;
    try {
      for (const item of missing) {
        ownerCheck();
        reserveStage(item.build);
        try {
          item.manifest = await readManifest(item.state.group, item.spec, item.stage, ownerCheck, work.controller.signal,
            work.speculative ? work.yieldForForeground : undefined);
        } catch (error) {
          ownerCheck();
          error.stageState = item.state;
          throw error;
        }
        ownerCheck();
        reserveStage(item.bytes - item.build);
      }
      for (const item of missing) {
        stageReserved -= item.bytes;
        stageBytes += item.bytes;
        serializedBytes += item.spec.fileBytes;
        item.state.stages.set(item.stage, item.manifest);
        stageEntries.set(item.key, item);
        for (const page of item.manifest.pages) stagePages.set(page.url, page);
      }
      touchStages(wanted, !work.speculative);
      return true;
    } finally {
      stageReserved = 0;
      staging = false;
    }
  }

  function addDescriptor(target, spec) {
    const old = target.get(spec.url);
    if (old && (old.sha256 !== spec.sha256 || old.fileBytes !== spec.fileBytes)) {
      throw Error('Conflicting battle resource: ' + spec.url);
    }
    if (!old) target.set(spec.url, spec.size ? withInputBound(spec) : spec);
  }

  async function describeBattle({mode, signal: external, onProgress} = {}) {
    if (!battleStore || !['live', 'replay'].includes(mode)) throw Error('Battle preparation unavailable');
    const ownerSignal = external ? AbortSignal.any([signal, external]) : signal;
    function ownerCheck() {
      check();
      if (ownerSignal.aborted) throw aborted();
    }
    ownerCheck();
    onProgress?.({phase: 'plan'});
    const descriptors = new Map();
    const stages = new Map();
    const opening = hallSpecs();
    for (const spec of opening) addDescriptor(descriptors, spec);
    for (const state of groups.values()) {
      ownerCheck();
      if (!state.stages) {
        addDescriptor(descriptors, index.groups[state.group]);
        for (const page of state.manifest.pages) addDescriptor(descriptors, page);
        continue;
      }
      // Use the registered stage inventory for both players. It also covers brief
      // phases during replay seeks and outcomes that appear only after reflection.
      for (const [stage, spec] of Object.entries(stageIndex.groups[state.group].stages)) {
        ownerCheck();
        const item = {key: state.group + '/' + stage, state, stage, spec};
        const build = boundValue(spec.metadataBounds?.constructionBytes);
        if (!build || build > stageLimit) throw Error('Stage exceeds preparation capacity: ' + item.key);
        reserveStage(build);
        try {
          const manifest = await readManifest(state.group, spec, stage, ownerCheck, ownerSignal);
          addDescriptor(descriptors, spec);
          for (const page of manifest.pages) addDescriptor(descriptors, page);
          stages.set(item.key, item);
        } finally {
          reserveStage(-build);
        }
      }
    }
    ownerCheck();
    battleStages = stages;
    return {descriptors: [...descriptors.values()], firstDrawDescriptors: opening.map(withInputBound)};
  }

  async function prepareBattle({mode, track, signal: external, onProgress} = {}) {
    if (!battleStore) throw Error('Battle preparation unavailable');
    const ownerSignal = external ? AbortSignal.any([signal, external]) : signal;
    const plan = await describeBattle({mode, track, signal: ownerSignal, onProgress});
    let completed = 0;
    const total = plan.descriptors.length;
    const files = plan.descriptors.filter(spec => {
      if (!battleStore.has(spec)) return true;
      completed++;
      return false;
    });
    onProgress?.({phase: 'download', completed, total});
    await transport.prepareFiles(files, {
      signal: ownerSignal,
      onFile() {
        onProgress?.({phase: 'download', completed: ++completed, total});
      },
    });
    if (ownerSignal.aborted) throw aborted();
    await battleStore.seal(plan.descriptors);
    return plan;
  }

  function clipImages(manifest, clip, limit) {
    const pages = new Map(manifest.pages.map(page => [page.id, page]));
    return clip.frames.slice(0, limit).map(ref => pages.get(manifest.frames[ref.id].page));
  }

  function orderedOpeningStages() {
    const first = new Map([['cast', 0], ['form', 0], ['flight', 1], ['guard', 1], ['status', 2]]);
    return [...(battleStages?.values() ?? [])].sort((a, b) => (first.get(a.stage) ?? 3) - (first.get(b.stage) ?? 3));
  }

  async function primeBattle(sample, {mode, signal: external} = {}) {
    if (!battleStore?.snapshot().sealed) throw Error('Battle resources not sealed');
    const sampleFrame = typeof sample === 'function' ? sample : () => sample;
    const work = begin(sampleFrame(), {signal: external});
    try {
      const primed = wantedStages(work.frame);
      if (mode === 'live') for (const item of orderedOpeningStages()) {
        if (primed.has(item.key)) continue;
        const expanded = new Map(primed).set(item.key, item);
        const {pinned, peakGrowth} = planStages(expanded);
        if (pinned + peakGrowth <= stageLimit) primed.set(item.key, item);
      }
      await fillStages(primed, work);
      checkWork(work);
      const frame = sampleFrame();
      const specs = new Map(collectFrameImages(frame).map(spec => [spec.url, spec]));
      let bytes = [...specs.values()].reduce((sum, spec) => sum + spec.decodedBytes, 0);
      const limit = Math.floor(pool.snapshot().maxBytes * 0.56);
      function add(spec) {
        if (!spec || specs.has(spec.url) || bytes + spec.decodedBytes > limit) return;
        specs.set(spec.url, withInputBound(spec));
        bytes += spec.decodedBytes;
      }
      if (mode === 'live') {
        const manifests = new Set(Object.values(selection.actors).map(actor => actor.manifest));
        function actorClips(pattern, count) {
          for (const manifest of manifests) for (const [name, clip] of Object.entries(manifest.clips)) {
            if (pattern.test(name)) clipImages(manifest, clip, count).forEach(add);
          }
        }
        actorClips(/^(idle|start|stop|move)\./, Infinity);
        actorClips(/^(hurt\.|interrupt\.|guard\.|defeated\.)/, 2);
        if (equipped.has('disarm')) actorClips(/^disarm\./, Infinity);
        for (const status of ['stun', 'hang', 'petrify', 'dance']) {
          if (equipped.has(status)) actorClips(new RegExp('^' + status + '\\.'), Infinity);
        }
        actorClips(/^cast\.(move\.)?prepare\./, 2);
        for (const {manifest, stage} of stageEntries.values()) clipImages(manifest, manifest.clips[stage], 1).forEach(add);
        actorClips(/^cast\.(move\.)?(hold|release|recover)\..*\.flat$/, 2);
        for (const {manifest, stage} of stageEntries.values()) clipImages(manifest, manifest.clips[stage], 2).forEach(add);
      }
      if (battlePins) pool.releaseLease(battlePins);
      battlePins = null;
      battlePinnedBytes = 0;
      const result = await pool.prepare([...specs.values()], {signal: work.controller.signal});
      result.images.clear();
      if (destroyed || work.controller.signal.aborted) {
        pool.releaseLease(result.lease);
        throw aborted();
      }
      battlePins = result.lease;
      battlePinnedBytes = bytes;
      return {pinnedBytes: bytes};
    } finally {
      finishWork(work);
    }
  }

  async function primeWindow(samples, {signal: external} = {}) {
    if (!battleStore?.snapshot().sealed) throw Error('Battle resources not sealed');
    if (!samples.length) return;
    const work = begin(samples[0](), {signal: external});
    try {
      const requested = new Map();
      for (const sample of samples) {
        checkWork(work);
        await fillStages(wantedStages(sample()), work);
        for (const spec of collectFrameImages(sample())) addDescriptor(requested, spec);
      }
      // The pool keeps these as idle decoded images, below the same hard ceiling.
      const room = pool.snapshot().maxBytes - battlePinnedBytes;
      const limit = Math.max(0, room - 2 * 1048576);
      const specs = [];
      let bytes = 0;
      for (const spec of requested.values()) {
        if (bytes + spec.decodedBytes > limit) break;
        specs.push(spec);
        bytes += spec.decodedBytes;
      }
      if (specs.length) {
        const result = await pool.prepare(specs, {signal: work.controller.signal});
        result.images.clear();
        pool.releaseLease(result.lease);
      }
    } finally {
      finishWork(work);
    }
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
    cancelPrefetch({force: true});
    pool.cancel(work.token);
    if (handpaintedOnly) throw error;
    const url = error.resourceUrl || work.specs?.find(({url}) =>
      error.message === 'image timeout: ' + url || error.message === 'image dimensions mismatch: ' + url)?.url;
    const affected = new Set([...groups.values()].filter(state => state.manifest?.pages.some(page => page.url === url)));
    if (error.stageState) affected.add(error.stageState);
    if (url && work.wanted) for (const key of work.wanted.keys()) {
      const entry = stageEntries.get(key);
      if (entry?.manifest.pages.some(page => page.url === url)) affected.add(entry.state);
    }
    if (affected.size) {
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
  async function waitForIdle(options={}) {
    await battleClose;
    if (battleCloseError) throw battleCloseError;
    return waitUntil(()=>{
      const p=pool.snapshot(),t=transport.snapshot();
      if(p.images.some(image=>image.status==='release-failed'))throw Error('Image disposal not confirmed');
      return !staging&&p.activeLoads===0&&p.requestCount===0&&t.activeLoads===0&&t.queued===0;
    },options);
  }
  function cancelPrefetch({force = false} = {}) {
    if (!speculation) return;
    speculation.stopping = true;
    // A foreground stage waiter joins the existing decode. Let that item
    // finish when playback stops, without starting another speculative item.
    if (force || !pending?.wanted?.has(speculation.stageKey)) speculation.controller.abort();
  }
  function cancelInterruptedChant(frame, wanted) {
    const chant = speculation?.chant;
    if (!chant || wanted.has(speculation.stageKey)) return;
    const casting = frame.actors?.[chant.seat]?.casting;
    if (casting?.castId !== chant.castId || casting.spell !== chant.spell) cancelPrefetch();
  }
  function transportIdle() {
    const {activeLoads, queued} = transport.snapshot();
    return activeLoads === 0 && queued === 0;
  }
  function canPrefetch() {
    return !destroyed && !speculation && !pending && !staging && !!stageIndex && transportIdle();
  }
  function nextPoseImages(frame) {
    const next = [];
    function addPose(manifest, pose, currentUrl) {
      const key = manifest.frames[pose.id].page;
      const page = manifest.pages.find(item => item.id === key);
      const spec = page && (resources.get(page.url) || stagePages.get(page.url));
      if (spec && spec.url !== currentUrl) next.push(withInputBound(spec));
    }
    function add(item, manifest, clipName) {
      const current = item?.motion;
      const clip = manifest?.clips?.[clipName];
      if (!current || !clip) return;
      let until = current.durationMs - current.elapsedMs;
      let index = current.index;
      const wrapEnd = clip.loopRange?.[1] ?? clip.frames.length - 1;
      const maxPoses = battleReady ? 4 : 1;
      const leadMs = battleReady ? 280 : 100;
      for (let count = 0; count < maxPoses && until <= leadMs; count++) {
        index++;
        if (clip.loop && index > wrapEnd) index = clip.loopRange?.[0] ?? 0;
        const pose = clip.frames[index];
        if (!pose) break;
        addPose(manifest, pose, current.url);
        until += pose.durationMs;
      }
    }
    function upcomingCast(actor, manifest) {
      if (!battleReady || !actor?.action?.castStage) return;
      const {clip, castStage} = actor.action;
      const phase = castStage.split('.')[1];
      const future = phase === 'prepare' ? ['hold', 'release'] : phase === 'hold' ? ['release'] :
        phase === 'release' ? ['recover'] : [];
      const spellReleaseIn = actor.casting?.releaseIn;
      for (const phaseName of future) {
        if (phaseName === 'release' && spellReleaseIn > 0.35) continue;
        const target = manifest?.clips[clip.replace('.' + phase + '.', '.' + phaseName + '.')];
        for (const pose of target?.frames.slice(0, 2) ?? []) addPose(manifest, pose, actor.motion?.url);
      }
    }
    for (const seat of ['a', 'b']) {
      const actor = frame.actors[seat];
      const manifest = selection.actors[seat]?.manifest;
      add(actor, manifest, actor?.action?.clip);
      upcomingCast(actor, manifest);
    }
    function phaseHead(group, stage) {
      const manifest = group?.stages?.get(stage) || group?.manifest;
      for (const pose of manifest?.clips[stage]?.frames.slice(0, 2) ?? []) addPose(manifest, pose);
    }
    function spell(item, stage) {
      const group = selection.spells[item.spell];
      add(item, group?.stages?.get(stage) || group?.manifest, stage);
    }
    const game = frame.view?.game;
    for (const item of game?.guardians || []) {
      const { guardianId, state } = item;
      const group = selection.guardians[guardianId];
      add(item, group?.stages?.get(state) || group?.manifest, state);
      if (battleReady) {
        if (state === 'form') phaseHead(group, 'guard');
        if (state === 'guard') {
          phaseHead(group, 'charge');
          phaseHead(group, 'intercept');
        }
        if (state === 'charge') {
          phaseHead(group, 'hit');
          phaseHead(group, 'end');
        }
      }
    }
    for (const item of game?.projectiles || []) {
      spell(item, 'flight');
      if (battleReady) {
        const group = selection.spells[item.spell];
        phaseHead(group, 'impact');
        phaseHead(group, 'blocked');
        phaseHead(group, 'end');
      }
    }
    for (const item of game?.zones || []) spell(item, zoneStage(item.spell));
    for (const item of frame.fx || []) if (item.stage && !item.replacedBySpell) {
      spell(item, item.stage);
      if (battleReady && item.stage === 'status') phaseHead(selection.spells[item.spell], 'expire');
    }
    return next;
  }
  function nextChantStage(frame) {
    let next = null;
    for (const seat of ['a', 'b']) {
      const casting = frame.actors?.[seat]?.casting;
      if (casting?.castId == null || !(casting.releaseIn > 0) ||
        (next && next.releaseIn <= casting.releaseIn)) continue;
      const type = frame.view?.game?.spellbook?.[casting.spell]?.type;
      const stage = type === 'area' ? zoneStage(casting.spell) : ['proj', 'beam', 'cone'].includes(type) ? 'flight' : null;
      if (!stage) continue;
      const target = stageTarget('spell', casting.spell, stage);
      if (!target?.state.group.startsWith('handpainted-') || stageEntries.has(target.key)) continue;
      next = {target, seat, castId: casting.castId, spell: casting.spell, releaseIn: casting.releaseIn};
    }
    return next;
  }
  async function prefetch(sampleFuture, { adjacentPoses = false, chantStages = false } = {}) {
    if (!canPrefetch()) return false;
    const work = {speculative: true, controller: new AbortController(), revision: selection.revision, stageKey: null};
    work.yieldForForeground = () => {
      if (work.controller.signal.aborted || pending?.wanted?.has(work.stageKey)) return false;
      work.controller.abort();
      return true;
    };
    speculation = work;
    const canStart = () => !pending && !work.stopping && work.revision === selection.revision
      && !work.controller.signal.aborted && transportIdle();
    try {
      let frame = sampleFuture();
      const visible = battleReady && active?.record.frame ? wantedStages(active.record.frame) : new Map();
      const upcoming = wantedStages(frame);
      for (const [key, value] of visible) {
        if (stageEntries.has(key)) upcoming.set(key, value);
      }
      const {missing, peakGrowth} = planStages(upcoming);
      if (!battleReady && stageBytes + peakGrowth > stageLimit - STAGE_PREFETCH_HEADROOM) return false;
      for (const item of missing) {
        if (!canStart()) return false;
        work.stageKey = item.key;
        if (!await fillStages(new Map(visible).set(item.key, item), work)) return false;
        work.stageKey = null;
        checkWork(work);
      }
      if (!canStart()) return false;
      if (missing.length) frame = sampleFuture();
      if (chantStages && selection.artStyle === 'handpainted' && selection.runtimeQuality === 'high') {
        const chant = nextChantStage(frame);
        if (chant) {
          const {target, seat, castId, spell} = chant;
          const wanted = new Map(visible).set(target.key, target);
          if (battleReady || stageBytes + planStages(wanted).peakGrowth <= stageLimit - STAGE_PREFETCH_HEADROOM) {
            work.stageKey = target.key;
            work.chant = {seat, castId, spell};
            const filled = await fillStages(wanted, work);
            if (!battleReady) return filled;
            if (!canStart()) return filled;
          }
        }
      }
      const specs = collectFrameImages(frame);
      if (adjacentPoses) specs.push(...nextPoseImages(frame));
      return await pool.prefetch(specs, {
        signal: work.controller.signal, canStart, reclaimIdle: selection.artStyle === 'handpainted',
      });
    } catch {
      // Only a visible request can change the selection or record a fault.
      return false;
    } finally {
      speculation = null;
    }
  }
  async function prepareFrame(frame, options = {}) {
    const work = begin(frame, options);
    try {
      if (stageIndex) {
        work.wanted = wantedStages(frame);
        if (speculation?.stageKey && !work.wanted.has(speculation.stageKey)) cancelPrefetch();
        if ([...work.wanted.keys()].some(key => !stageEntries.has(key))) {
          await fillStages(work.wanted, work);
          checkWork(work);
          return {status: 'resample', revision: selection.revision, generation: work.generation};
        }
        touchStages(work.wanted);
      }
      work.specs = collectFrameImages(frame);
      const needsCleanup = () => pool.hasAbandonedForeground?.() ?? pool.snapshot().images.some(image => image.abandoned);
      if (needsCleanup()) {
        await waitUntil(() => !needsCleanup(), {
          signal: work.controller.signal,
          timeoutMs: options.cleanupTimeoutMs || 15000,
        });
      }
      checkWork(work);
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
      if (stageIndex) {
        const wanted = wantedStages(frame);
        cancelInterruptedChant(frame, wanted);
        if ([...wanted.keys()].some(key => !stageEntries.has(key))) return null;
        touchStages(wanted);
      }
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
    selection.memoryBytes = poolImageBytes();
    return true;
  }
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelPrefetch({force: true});
    controller.abort();
    cancel();
    releaseFrame();
    if (ownsPool) pool.destroy();
    if (ownsTransport) transport.destroy();
    if (battleStore) battleClose = battleStore.close().catch(error => { battleCloseError = error; });
    battleStages = null;
    battlePins = null;
    battlePinnedBytes = 0;
    metadata.clear();
    serializedBytes = 0;
    retainedGroupBytes = 0;
    unknownGroupBounds = 0;
    groups.clear();
    resources.clear();
    for (const {state} of stageEntries.values()) state.stages.clear();
    stageEntries.clear();
    stagePages.clear();
    stageBytes = 0;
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
  Object.assign(selection,{prepareFrame,prefetch,canPrefetch,cancelPrefetch,acquireReady,commitFrame,collectFrameImages,waitForIdle,releaseFrame,cancel,destroy,release:destroy,snapshot:()=>({destroyed,revision:selection.revision,pool:pool.snapshot(),transport:transport.snapshot(),metadata:metadataState(),variantBytes:selection.variantMemoryBytes,faults:faults.slice(),...(battleStore ? {battle:{...battleStore.snapshot(),pinnedBytes:battlePinnedBytes}} : {})})});
  if (battleStore) Object.assign(selection, {describeBattle, prepareBattle, primeBattle, primeWindow});
  try{
   check();if(options.signal?.aborted)throw aborted();
   for(const seat of ['a','b']){
    const appearance=request.appearances?.[seat]||{kind:'preset',preset:seat==='a'?1:2};
    if(!handpaintedOnly&&appearance.kind==='upload'){
     const url=appearance.spriteUrl;if(typeof url!=='string'||!(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(url)&&url.length<136600||/^\/api\/games\/wizard\/players\/\d+\/sprite(?:\?[^#]*)?$/.test(url)))throw Error('Invalid upload image source');
     const descriptor={url,size:[32,48],fileBytes:102400,inputBound:372736,compressedBytes:372736,allowShort:true};selection.actors[seat]={kind:'single',mode:'legacy',appearance,url,descriptor,sourceSize:[32,48],rootAnchor:[16,46],frameWidth:32,frameHeight:48,frames:1};continue;
    }
    const preset=Number.isInteger(appearance.preset)&&appearance.preset>=1&&appearance.preset<=12?appearance.preset:seat==='a'?1:2;selection.actors[seat]={preset,appearance};await choose('wizard',preset);
   }
   // Same identity on both seats uses the same already selected immutable group.
   for(const state of groups.values())apply(state);
   for(const id of equipped)if(!handpaintedOnly||id!=='guardian')await choose('spell',id);
   for(const seat of ['a','b'])if(equippedBySeat[seat].includes('guardian')){const id=/^(deer|wolf|fox|owl|hare|otter)$/.test(request.appearances?.[seat]?.guardian)?request.appearances[seat].guardian:'deer';await choose('guardian',id);}
   check();return selection;
  }catch(error){destroy();throw error;}
 }
 return Object.freeze({prepare});
});
