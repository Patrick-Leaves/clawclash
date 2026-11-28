'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {resourceIndex: artIndex, stageIndex, indexScripts, readResource} = require('./helpers/wizard-art-catalog');
const {png} = require('./helpers/wizard-png');
function api(){const p=path.join(__dirname,'../games/wizard/public/streamed-assets.js');assert.ok(fs.existsSync(p),'streamed assets must exist');return require(p);}
const request={appearances:{a:{kind:'preset',preset:1,guardian:'deer'},b:{kind:'preset',preset:12,guardian:'wolf'}},spells:{a:['fireball','frost','shield','dispel','blast','guardian'],b:['fireball','frost','shield','dispel','blast','guardian']},artStyle:'handpainted'};
function disk(){const urls=[];return {urls,async loadJson(spec){urls.push(spec.url);return JSON.parse(readResource(spec.url));}};}
test('prepare selects only two identities/equipped groups, decodes no PNG and frame handoff releases images before lease',async()=>{
 const a=api(),d=disk(),loaded=[];const s=await a.prepare(indexed(),{...d,loadImage:async spec=>{loaded.push(spec.url);return image(spec);}});
 assert.equal(loaded.length,0);assert.equal(s.images.size,0);assert.equal(s.actors.b.preset,12);assert.ok(!d.urls.some(x=>x.includes('wizard-2.json')));
 const visual=require('../games/wizard/public/visual');const actor=s.actors.a.manifest;const clip=Object.keys(actor.clips)[0];
 const f={actors:{a:{motion:visual.sampleMotionFrame(actor,clip,0)},b:{motion:visual.sampleMotionFrame(s.actors.b.manifest,Object.keys(s.actors.b.manifest.clips)[0],0)}}};
 const p=await s.prepareFrame(f,{generation:1});assert.equal(p.status,'ready');assert.equal(s.images.size,0);assert.ok(s.commitFrame(p));assert.ok(s.images.size>=6);
 const hot=s.acquireReady(f,{generation:2});assert.equal(hot.status,'ready');s.commitFrame(hot);assert.equal(s.snapshot().pool.leaseCount,1);
 s.releaseFrame();assert.equal(s.images.size,0);s.destroy();assert.equal(s.snapshot().pool.imageBytes,0);assert.equal(s.actors.a,undefined);
});
test('browser transport exists and rejects wrong PNG header before decode; no-store and late bitmap disposal',async()=>{
 api();const {createTransport}=require('../games/wizard/public/bounded-transport');let options,decode=0;
 const bytes=new Uint8Array(33);bytes.set([137,80,78,71,13,10,26,10]);bytes.set([73,72,68,82],12);new DataView(bytes.buffer).setUint32(8,13);new DataView(bytes.buffer).setUint32(16,999);new DataView(bytes.buffer).setUint32(20,2);
 const transport=createTransport({fetch:async(_u,o)=>{options=o;return new Response(bytes);},createImageBitmap:async()=>{decode++;return {close(){}};}});
 await assert.rejects(transport.loadImage({url:'/x',size:[2,2],fileBytes:33,compressedBytes:65700}),/dimensions/);assert.equal(decode,0);assert.equal(options.cache,'no-store');assert.equal(transport.snapshot().inputBytes,0);
});

const visual=require('../games/wizard/public/visual');
function sample(s,t=0){return {actors:Object.fromEntries(['a','b'].map(seat=>[seat,s.actors[seat]?.manifest?{motion:visual.sampleMotionFrame(s.actors[seat].manifest,Object.keys(s.actors[seat].manifest.clips)[0],t)}:{}])),view:{game:{projectiles:[],guardians:[],zones:[]}},fx:[]};}
const turn=()=>new Promise(r=>setImmediate(r));
const image=spec=>({width:spec.size[0],height:spec.size[1],closed:0,close(){this.closed++;}});
const indexed=()=>({...structuredClone(request),resourceIndex:artIndex});

test('live lookahead warms the next pose without replacing the visible pose', async t => {
  const loads = [];
  const selection = await api().prepare(indexed(), {
    ...disk(), stageIndex,
    loadImage: async spec => { loads.push(spec.url); return image(spec); },
  });
  t.after(() => selection.destroy());
  const manifest = selection.actors.a.manifest;
  const clip = Object.keys(manifest.clips).find(name => {
    const [first, next] = manifest.clips[name].frames;
    return next && manifest.frames[first.id].page !== manifest.frames[next.id].page;
  });
  const transition = manifest.clips[clip].frames[0].durationMs;
  const frame = sample(selection);
  const prior = visual.sampleMotionFrame(manifest, clip, transition - 1);
  const next = visual.sampleMotionFrame(manifest, clip, transition);
  frame.actors.a = { action: { clip }, motion: prior };
  assert.ok(selection.commitFrame(await selection.prepareFrame(frame)));
  assert.deepEqual(loads.filter(url => url === next.url), []);
  assert.equal(await selection.prefetch(() => frame, { adjacentPoses: true }), true);
  assert.equal(selection.images.has(prior.url), true);
  assert.equal(selection.images.has(next.url), false);
  const target = { ...frame, actors: { ...frame.actors, a: { ...frame.actors.a, motion: next } } };
  assert.ok(selection.commitFrame(selection.acquireReady(target)));
  assert.deepEqual(loads.filter(url => url === next.url), [next.url]);
});

test('live lookahead loads a guardian’s next pose from the current phase', async t => {
  const loads = [];
  const selection = await api().prepare(indexed(), {
    stageIndex,
    ...disk(),
    loadImage: async spec => { loads.push(spec.url); return image(spec); },
  });
  t.after(() => selection.destroy());
  const frame = sample(selection);
  const guardian = { guardianId: 'deer', state: 'guard', ownerSeat: 'a' };
  frame.view.game.guardians.push(guardian);
  assert.equal((await selection.prepareFrame(frame)).status, 'resample');
  const manifest = selection.guardians.deer.stages.get('guard');
  const frames = manifest.clips.guard.frames;
  const nextIndex = frames.findIndex((next, index) => index > 0 &&
    manifest.frames[next.id].page !== manifest.frames[frames[index - 1].id].page);
  assert.ok(nextIndex > 0, 'fixture needs distinct consecutive guardian images');
  const transition = frames.slice(0, nextIndex).reduce((time, pose) => time + pose.durationMs, 0);
  guardian.motion = visual.sampleMotionFrame(manifest, 'guard', transition - 1);
  const next = visual.sampleMotionFrame(manifest, 'guard', transition);
  assert.ok(selection.commitFrame(await selection.prepareFrame(frame)));
  assert.ok(!loads.includes(next.url));
  assert.equal(await selection.prefetch(() => frame, { adjacentPoses: true }), true);
  assert.ok(selection.images.has(guardian.motion.url));
  guardian.motion = next;
  assert.ok(selection.commitFrame(selection.acquireReady(frame)));
  assert.equal(loads.filter(url => url === next.url).length, 1);
});

test('warm frame handoffs read the image byte counter without copying pool diagnostics', async () => {
  const pool = require('../games/wizard/public/frame-residency').createPool({ loadImage: async spec => image(spec) });
  const selection = await api().prepare(indexed(), { ...disk(), pool });
  const snapshot = pool.snapshot;
  let snapshotReads = 0;
  pool.snapshot = () => {
    snapshotReads++;
    return snapshot();
  };
  try {
    const frame = sample(selection);
    assert.ok(selection.commitFrame(await selection.prepareFrame(frame)));
    const expected = snapshot().imageBytes;
    assert.ok(expected > 0);
    snapshotReads = 0;
    for (let generation = 1; generation <= 3; generation++) {
      const next = selection.acquireReady(frame, { generation });
      assert.ok(selection.commitFrame(next));
      assert.equal(selection.memoryBytes, expected);
    }
    selection.releaseFrame();
    assert.equal(selection.memoryBytes, expected);
    assert.equal(snapshot().leaseCount, 0);
    assert.equal(snapshotReads, 0);
  } finally {
    selection.destroy();
    pool.destroy();
  }
});

test('ready candidate and committed frame retain abort ownership until released; stale commit cannot resurrect',async()=>{
 const a=api(),d=disk(),s=await a.prepare(indexed(),{...d,loadImage:async spec=>image(spec)}),controller=new AbortController();
 const r=await s.prepareFrame(sample(s),{generation:'candidate',signal:controller.signal});assert.ok(r.images.size);controller.abort();assert.equal(r.images.size,0);assert.equal(s.commitFrame(r),false);assert.equal(s.snapshot().pool.leaseCount,0);
 const c=new AbortController(),next=await s.prepareFrame(sample(s),{signal:c.signal});s.commitFrame(next);c.abort();assert.equal(s.images.size,0);assert.equal(s.snapshot().pool.leaseCount,0);s.destroy();
});
test('last frame generation wins and destroy retains pending decode accounting until true late cleanup',async()=>{
 const a=api(),d=disk(),late=[];let slow=false;
 const s=await a.prepare(indexed(),{...d,loadImage:spec=>{const out=image(spec);if(!slow)return Promise.resolve(out);return new Promise(resolve=>late.push(()=>{resolve(out);return out;}));}});
 const initial=await s.prepareFrame(sample(s));s.commitFrame(initial);assert.ok(s.images.size);slow=true;
 // Different pose clip guarantees a new independent PNG.
 const f=sample(s);const manifest=s.actors.a.manifest;const first=f.actors.a.motion.url;const id=Object.keys(manifest.frames).find(id=>manifest.pages.find(p=>p.id===manifest.frames[id].page).url!==first);const page=manifest.pages.find(p=>p.id===manifest.frames[id].page);f.actors.a.motion={url:page.url};
 const pending=s.prepareFrame(f,{generation:7});const rejected=assert.rejects(pending,e=>e.name==='AbortError');await turn();assert.equal(s.images.size,0);s.destroy();assert.ok(s.snapshot().pool.pendingBytes>0);const outputs=late.map(done=>done());await rejected;await turn();assert.ok(outputs.every(out=>out.closed===1));assert.equal(s.snapshot().pool.imageBytes,0);assert.equal(s.snapshot().metadata.groupCount,0);
});
test('a failed painted frame preserves identity metadata and can retry the same images', async t => {
 const d = disk(); let badUrl;
 const s = await api().prepare(indexed(), {...d, loadImage: async spec => {
  if (spec.url === badUrl) throw Error('injected missing painted PNG');
  return image(spec);
 }});
 t.after(() => s.destroy());
 const frame = sample(s), manifest = s.actors.a.manifest, revision = s.revision;
 badUrl = frame.actors.a.motion.url;
 await assert.rejects(s.prepareFrame(frame, {generation: 1}), /injected missing painted PNG/);
 assert.equal(s.images.size, 0);
 assert.equal(s.actors.a.manifest, manifest);
 assert.equal(s.revision, revision);
 assert.ok(d.urls.every(url => !url.includes('/pixel-')));
 badUrl = undefined;
 assert.ok(s.commitFrame(await s.prepareFrame(frame, {generation: 2})));
 assert.ok(s.images.has(frame.actors.a.motion.url));
});
test('one frame collects only its painted battlefield, actors, spell and beast images', async t => {
 const s = await api().prepare(indexed(), {...disk(), loadImage: async spec => image(spec)});
 t.after(() => s.destroy());
 const frame = sample(s);
 const flight = visual.sampleMotionFrame(s.spells.fireball.manifest, 'flight', 0);
 const impact = visual.sampleMotionFrame(s.spells.fireball.manifest, 'impact', 0);
 const beast = visual.sampleMotionFrame(s.guardians.deer.manifest, 'guard', 0);
 frame.view.game.projectiles = [{spell: 'fireball', motion: flight}];
 frame.view.game.guardians = [{guardianId: 'deer', motion: beast}];
 frame.fx = [{type: 'spell-phase', spell: 'fireball', stage: 'impact', motion: impact}];
 const expected = new Set([...visual.HANDPAINTED_HALL, flight.url, impact.url, beast.url,
  ...Object.values(frame.actors).map(actor => actor.motion.url)]);
 assert.deepEqual(new Set(s.collectFrameImages(frame).map(spec => spec.url)), expected);
 assert.ok(s.commitFrame(await s.prepareFrame(frame)));
 assert.deepEqual(new Set(s.images.keys()), expected);
});
test('requests only selected painted identities and equipped spells', async t => {
 const d = disk(), request = indexed();
 request.spells.b = ['stun','cleave','petrify','dance','shadowblade','guardian'];
 const s = await api().prepare(request, d);
 t.after(() => s.destroy());
 const book = require('../games/wizard/engine/spellbook').book(2);
 for (const ids of Object.values(request.spells)) for (const level of [1,2,3]) {
  assert.equal(ids.filter(id => book[id].level === level).length, 2);
 }
 assert.ok(d.urls.every(url => !/\/groups\/(?:pixel-|handpainted-wizard-(?:[2-9]|1[01])\.json|handpainted-spell-(?:hellfire|guardian)\.json)/.test(url)));
 assert.equal(s.actors.b.preset, 12);
 assert.equal(s.spells.guardian, undefined);
});
test('pool capacity failure stops instead of disguising fallback as successful handpainted',async()=>{
 const a=api(),s=await a.prepare(indexed(),{...disk(),poolOptions:{maxBytes:4},loadImage:async spec=>image(spec)});await assert.rejects(s.prepareFrame(sample(s)),/capacity/);assert.equal(s.faults.length,0);assert.equal(s.images.size,0);s.destroy();
});
test('shared pool and transport keep total ownership across selection switch, including cold cache',async()=>{
 const a=api(),transport=require('../games/wizard/public/bounded-transport').createTransport(),pool=require('../games/wizard/public/frame-residency').createPool({loadImage:async spec=>image(spec)});
 const first=await a.prepare(indexed(),{...disk(),pool,transport}),ready=await first.prepareFrame(sample(first));first.commitFrame(ready);first.destroy();assert.ok(pool.snapshot().coldBytes>0);
 const r=indexed();r.appearances.a.preset=2;const second=await a.prepare(r,{...disk(),pool,transport});second.commitFrame(await second.prepareFrame(sample(second)));assert.ok(pool.snapshot().imageBytes<=8388608);second.destroy();pool.destroy();transport.destroy();assert.equal(pool.snapshot().imageBytes,0);
});

const {createTransport}=require('../games/wizard/public/bounded-transport');

test('visible stage JSON preempts an unrelated speculative PNG at the shared input ceiling', async t => {
  const {createPool} = require('../games/wizard/public/frame-residency');
  const bytes = pngBytes();
  const requests = [];
  let finish;
  const started = new Promise(resolve => { finish = resolve; });
  let finishDecode;
  const transport = createTransport({
    async fetch(url, {signal}) {
      requests.push({url, signal});
      return new Response(url === '/stage' ? '{}' : bytes);
    },
    createImageBitmap: () => new Promise(resolve => {
      finishDecode = () => resolve({width: 128, height: 48, close() {}});
      finish();
    }),
  });
  const pool = createPool({loadImage: transport.loadImage});
  t.after(() => { finishDecode?.(); pool.destroy(); transport.destroy(); });
  const warm = pool.prefetch([{...descriptor(bytes, '/ahead'), fileBytes: bytes.length,
    inputBound: 2 * 1048576 - 1, compressedBytes: 2 * 1048576 - 1}]);
  await started;
  const visible = transport.loadJson({url: '/stage', fileBytes: 2, inputBound: 65542});
  visible.catch(() => {});
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(transport.snapshot().inputBytes, 2 * 1048576 - 1);
  assert.deepEqual(requests.map(job => job.url), ['/ahead']);
  finishDecode();
  assert.deepEqual(await visible, {});
  assert.equal(await warm, false);
  assert.deepEqual(requests.map(job => job.url), ['/ahead', '/stage']);
});
const pngBytes=()=>new Uint8Array(png(128, 48));
function descriptor(bytes,id='/png'){return {url:id,size:[128,48],fileBytes:bytes.length,compressedBytes:bytes.length*3+65536};}
test('opted-in runtime PNGs can use browser cache while retaining input validation', async t => {
  const bytes = pngBytes();
  const url = '/games/wizard/resources/runtime-v1-' + 'a'.repeat(64) + '/frames/f-128x48-' + 'b'.repeat(64) + '.png';
  const sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const requested = [];
  let corrupt = false;
  let decodes = 0;
  const transport = createTransport({
    async fetch(path, { cache }) {
      requested.push(cache);
      return new Response(path.endsWith('.json') ? '{}' : corrupt ? new Uint8Array(bytes.length) : bytes);
    },
    createImageBitmap: async () => {
      decodes++;
      return image(descriptor(bytes));
    },
  });
  t.after(() => transport.destroy());
  const spec = { ...descriptor(bytes, url), sha256, cacheValidatedPng: true };
  await transport.loadImage(spec);
  await transport.loadImage({ ...spec, cacheValidatedPng: false });
  await transport.loadImage({ ...spec, url: visual.HANDPAINTED_HALL[0] });
  await transport.loadImage({ ...spec, sha256: undefined });
  await transport.loadJson({ url: '/phase.json', fileBytes: 2, inputBound: 65542, cacheValidatedPng: true });
  corrupt = true;
  await assert.rejects(transport.loadImage(spec), /SHA256 mismatch/);
  assert.deepEqual(requested, ['default', 'no-store', 'no-store', 'no-store', 'no-store', 'default']);
  assert.equal(decodes, 4);
});

test('high-quality painted live selection marks versioned image requests without copying its manifest pages', async t => {
  const { resources } = require('../games/wizard/public/handpainted-completion-presets-index');
  const live = indexed();
  live.appearances.a.preset = 8;
  const loaded = [];
  const selection = await api().prepare(live, {
    ...disk(), reusePaintedPng: true,
    loadImage: async spec => { loaded.push(spec); return image(spec); },
  });
  t.after(() => selection.destroy());
  const manifest = selection.actors.a.manifest;
  assert.ok(Object.isFrozen(manifest) && Object.isFrozen(manifest.pages[0]));
  assert.equal(manifest.pages[0].cacheValidatedPng, undefined);
  assert.ok(selection.commitFrame(await selection.prepareFrame(sample(selection))));
  const painted = loaded.filter(spec => spec.url.includes(resources.version));
  assert.ok(painted.length > 0);
  assert.ok(painted.every(spec => spec.cacheValidatedPng === true));
  assert.ok(loaded.filter(spec => spec.url.includes('/sprites/')).every(spec => !spec.cacheValidatedPng));
});

test('transport globally gates JSON/PNG together to two concurrent requests and includes copies in 2MiB reservations',async()=>{
 const bytes=pngBytes(),started=[],complete=[];const transport=createTransport({fetch:async url=>{started.push(url);await new Promise(r=>complete.push(r));return new Response(bytes);},createImageBitmap:async()=>({width:128,height:48,close(){}})});
 const jobs=[1,2,3].map(n=>transport.loadImage(descriptor(bytes,'/p'+n)));await turn();assert.equal(started.length,2);assert.equal(transport.snapshot().activeLoads,2);assert.equal(transport.snapshot().inputBytes,descriptor(bytes).compressedBytes*2);complete.shift()();await jobs[0];await turn();assert.equal(started.length,3);for(const done of complete)done();await Promise.all(jobs);await turn();assert.equal(transport.snapshot().inputBytes,0);assert.equal(transport.snapshot().peakActive,2);assert.ok(transport.snapshot().peakInputBytes<=2097152);transport.destroy();
});
test('transport abort/timeout waits for real delayed bitmap close and never returns a late image',async()=>{
 const bytes=pngBytes(),control=new AbortController();let complete,closed=0;const transport=createTransport({fetch:async()=>new Response(bytes),createImageBitmap:()=>new Promise(r=>complete=()=>r({width:128,height:48,close(){closed++;}}))});
 const job=transport.loadImage(descriptor(bytes),{signal:control.signal}),rejected=assert.rejects(job,e=>e.name==='AbortError');for(let i=0;i<10&&!complete;i++)await turn();assert.ok(complete);control.abort();assert.ok(transport.snapshot().inputBytes>0);assert.equal(closed,0);complete();await rejected;await turn();assert.equal(closed,1);assert.equal(transport.snapshot().inputBytes,0);transport.destroy();
 const timed=createTransport({timeoutMs:5,fetch:async(_u,{signal})=>new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{name:'AbortError'})),{once:true}))});await assert.rejects(timed.loadJson({url:'/slow',fileBytes:2,compressedBytes:65542}),/aborted/);await turn();assert.equal(timed.snapshot().inputBytes,0);timed.destroy();
});
test('transport rejects excess length, wrong digest, invalid UTF8, oversized metadata bound and destroy queued work',async()=>{
 let decodes=0;const bytes=pngBytes();const bad=createTransport({fetch:async()=>new Response(bytes),createImageBitmap:async()=>{decodes++;}});await assert.rejects(bad.loadImage({...descriptor(bytes),fileBytes:33,compressedBytes:65635}),/exceeds/);await assert.rejects(bad.loadImage({...descriptor(bytes),sha256:'0'.repeat(64)}),/SHA256/);assert.equal(decodes,0);bad.destroy();
 const utf=createTransport({fetch:async()=>new Response(new Uint8Array([255]))});await assert.rejects(utf.loadJson({url:'/bad',fileBytes:1,compressedBytes:65539}),/encoded data/);await assert.rejects(utf.loadJson({url:'/big',fileBytes:1048576,compressedBytes:3211264}),/oversized/);utf.destroy();
 const controllers=[];const queue=createTransport({fetch:async(_u,{signal})=>new Promise((_r,reject)=>{controllers.push(signal);signal.addEventListener('abort',()=>reject(Object.assign(Error('abort'),{name:'AbortError'})),{once:true});})});const jobs=[1,2,3].map(n=>queue.loadJson({url:'/q'+n,fileBytes:2,compressedBytes:65542}));const assertions=jobs.map(job=>assert.rejects(job,/abort/i));await turn();assert.equal(controllers.length,2);queue.destroy();await Promise.all(assertions);await turn();assert.equal(queue.snapshot().inputBytes,0);assert.equal(queue.snapshot().queued,0);
});
const vm=require('node:vm');
test('runtime decodes each selected person independently and preserves the full manifest', async () => {
 const codec = require('../games/wizard/public/resource-codec');
 let crossGroupCopies = 0;
 const context = vm.createContext({
  AbortController, Map, Set, setTimeout, clearTimeout,
  WizardVisual: visual,
  WizardFrameResidency: require('../games/wizard/public/frame-residency'),
  WizardResourceCodec: { ...codec, shareExact(...args) { crossGroupCopies++; return codec.shareExact(...args); } },
  WizardBoundedTransport: require('../games/wizard/public/bounded-transport'),
 });
 const loader = path.join(__dirname, '../games/wizard/public/streamed-assets.js');
 vm.runInContext(fs.readFileSync(loader, 'utf8'), context, { filename: loader });
 const request = indexed();
 const source = disk();
 const selection = await context.WizardStreamedAssets.prepare(request, source);
 try {
  for (const [seat, preset] of [['a', 1], ['b', 12]]) {
   const packed = await source.loadJson(request.resourceIndex.groups['handpainted-wizard-' + preset]);
   assert.deepEqual(selection.actors[seat].manifest, codec.decode(packed));
  }
  assert.equal(crossGroupCopies, 0);
 } finally {
  selection.destroy();
 }
});
test('browser entry with only small index selects new assets without any full manifest globals',async()=>{
 const context=vm.createContext({AbortController,Map,Set,WeakMap,Uint8Array,DataView,TextDecoder,Blob,Response,crypto:globalThis.crypto,setTimeout,clearTimeout,
  fetch:async url=>{const filename=path.join(__dirname,'../games/wizard/public',url.startsWith('/games/wizard/resources/')?'resources/'+url.split('/resources/')[1]:'sprites/'+url.split('/sprites/')[1]);return new Response(fs.readFileSync(filename));},
  createImageBitmap:async blob=>{const bytes=new Uint8Array(await blob.arrayBuffer()),data=new DataView(bytes.buffer);return {width:data.getUint32(16),height:data.getUint32(20),close(){}};}});
 for(const name of ['visual','frame-residency','resource-codec',...indexScripts,'bounded-transport','streamed-assets','assets'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../games/wizard/public',name+'.js'),'utf8'),context,{filename:name+'.js'});
 assert.equal(context.WizardMotion,undefined);assert.equal(context.WizardHandPainted,undefined);assert.equal(context.WizardSpellEffects,undefined);
 const s=await context.WizardAssets.prepare(structuredClone(request));assert.equal(s.images.size,0);assert.ok(s.actors.a.manifest);const f=sample(s),p=await s.prepareFrame(f);assert.equal(p.status,'ready');s.commitFrame(p);assert.ok(s.images.size>=6);assert.ok(s.snapshot().transport.peakActive<=2);s.destroy();await turn();assert.equal(s.snapshot().pool.imageBytes,0);
});
test('plain assets explicit schema1 compatibility path remains independent from new index',async()=>{
 const assets=require('../games/wizard/public/assets');let loaded=0;class Image{set src(url){if(!url)return;loaded++;this.width=url.includes('wizard')?128:640;this.height=url.includes('wizard')?48:360;queueMicrotask(()=>this.onerror?.());}}
 const s=await assets.prepare({motionManifest:require('../games/wizard/public/motion'),spells:{a:[],b:[]}}, {ImageCtor:Image,drawProbe(){}});assert.ok(loaded>0);assert.equal(s.prepareFrame,undefined);s.release();
});
test('metadata timeout and user cancellation reject without loading another identity', async () => {
 const d = disk(), attempts = [];
 await assert.rejects(api().prepare(indexed(), {loadJson: async spec => {
  attempts.push(spec.url);
  throw Object.assign(Error('metadata timed out'), {name: 'AbortError'});
 }}), /metadata timed out/);
 assert.equal(attempts.length, 1);
 assert.match(attempts[0], /handpainted-wizard-1\.json$/);
 const control = new AbortController();
 control.abort();
 await assert.rejects(api().prepare(indexed(), {signal: control.signal, ...d}), {name: 'AbortError'});
 assert.deepEqual(d.urls, []);
});
test('painted image timeout keeps a late decode charged until retry can safely use the same image', async t => {
 let delayed, late, slowUrl;
 const s = await api().prepare(indexed(), {...disk(), timeoutMs: 10, loadImage(spec) {
  const out = image(spec);
  if (spec.url !== slowUrl) return Promise.resolve(out);
  late = out;
  return new Promise(resolve => { delayed = () => resolve(out); });
 }});
 t.after(() => { delayed?.(); s.destroy(); });
 const frame = sample(s);
 slowUrl = frame.actors.a.motion.url;
 await assert.rejects(s.prepareFrame(frame), /timeout/);
 assert.ok(s.snapshot().pool.pendingBytes > 0);
 slowUrl = undefined;
 let settled = false;
 const retry = s.prepareFrame(frame).finally(() => { settled = true; });
 retry.catch(() => {});
 await turn();
 assert.equal(settled, false);
 delayed();
 assert.ok(s.commitFrame(await retry));
 assert.equal(late.closed, 1);
 s.destroy();
 await s.waitForIdle();
 assert.equal(s.snapshot().pool.imageBytes, 0);
});
test('a missing painted hall tile stops preparation before changing the scene', async t => {
 const attempts = [];
 const s = await api().prepare(indexed(), {...disk(), loadImage: async spec => {
  attempts.push(spec.url);
  if (spec.url === visual.HANDPAINTED_HALL[0]) throw Error('painted hall tile missing');
  return image(spec);
 }});
 t.after(() => s.destroy());
 await assert.rejects(s.prepareFrame(sample(s)), /painted hall tile missing/);
 assert.equal(s.assetMode.scene, 'handpainted');
 assert.equal(s.images.size, 0);
 assert.ok(attempts.filter(url => url.includes('/sprites/')).every(url => visual.HANDPAINTED_HALL.includes(url)));
});
test('streamed default budget tier matches historical standard and explicit compact remains independent of quality',async()=>{
 const first=await api().prepare(indexed(),{...disk(),loadImage:async spec=>image(spec)});assert.equal(first.budgetTier,'standard');first.destroy();const second=await api().prepare({...indexed(),quality:'high',budgetTier:'compact'},{...disk(),loadImage:async spec=>image(spec)});assert.equal(second.budgetTier,'compact');assert.equal(second.runtimeQuality,'high');second.destroy();
});
const { createPool } = require('../games/wizard/public/frame-residency');

test('review I1 shared selections use unique private pool generations for pending cancellation', async () => {
 const gate = Promise.withResolvers();
 const pool = createPool({ loadImage: async spec => { await gate.promise; return image(spec); } });
 const a = await api().prepare(indexed(), { ...disk(), pool });
 const b = await api().prepare(indexed(), { ...disk(), pool });
 try {
  const pa = a.prepareFrame(sample(a), { generation: 'A' });
  const pb = b.prepareFrame(sample(b), { generation: 'B' });
  pb.catch(() => {});
  const rejected = assert.rejects(pa, { name: 'AbortError' });
  await turn();
  a.cancel('A');
  await rejected;
  gate.resolve();
  const candidate = await pb;
  assert.equal(candidate.status, 'ready');
  assert.equal(b.commitFrame(candidate), true);
  assert.equal(pool.snapshot().leaseCount, 1);
 } finally {
  gate.resolve();
  a.destroy();
  b.destroy();
  pool.destroy();
 }
});

for (const phase of ['candidate', 'committed']) {
 test('review I1 cancellation cannot release another selection ' + phase + ' lease', async () => {
  let slowUrl;
  const gate = Promise.withResolvers();
  const pool = createPool({ loadImage: async spec => {
   if (spec.url === slowUrl) await gate.promise;
   return image(spec);
  } });
  const a = await api().prepare(indexed(), { ...disk(), pool });
  const b = await api().prepare(indexed(), { ...disk(), pool });
  try {
   const candidate = await b.prepareFrame(sample(b), { generation: 'B' });
   if (phase === 'committed') assert.equal(b.commitFrame(candidate), true);
   const images = phase === 'committed' ? b.images : candidate.images;
   const frame = sample(a);
   const page = a.actors.a.manifest.pages.find(page => page.url !== frame.actors.a.motion.url);
   slowUrl = page.url;
   frame.actors.a.motion = { url: slowUrl };
   const rejected = assert.rejects(a.prepareFrame(frame, { generation: 'A' }), { name: 'AbortError' });
   await turn();
   a.cancel('A');
   await rejected;
   const state = pool.snapshot();
   assert.equal(state.leaseCount, 1);
   assert.ok(images.size > 0);
   const expectedBytes = [...images.values()].reduce((sum, image) => sum + image.width * image.height * 4, 0);
   assert.equal(state.leasedBytes, expectedBytes);
  } finally {
   gate.resolve();
   a.destroy();
   b.destroy();
   pool.destroy();
  }
 });
}

function sharedTransportFixture(fetchOverride) {
 const publicDir = path.join(__dirname, '../games/wizard/public');
 const transport = createTransport({
  fetch: async url => {
   const override = fetchOverride(url);
   if (override) return override;
   const file = url.slice('/games/wizard/'.length);
   return new Response(fs.readFileSync(path.join(publicDir, file)));
  },
  createImageBitmap: async blob => {
   const header = new DataView(await blob.slice(0, 24).arrayBuffer());
   return image({ size: [header.getUint32(16), header.getUint32(20)] });
  },
 });
 const pool = createPool({ loadImage: transport.loadImage });
 return { transport, pool };
}

test('shared transport identifies the painted PNG that failed and can retry it', async () => {
 let missing;
 const {transport, pool} = sharedTransportFixture(url => url === missing ? new Response(null, {status: 404}) : null);
 const selection = await api().prepare(indexed(), {...disk(), pool, transport});
 try {
  const frame = sample(selection);
  missing = frame.actors.a.motion.url;
  await assert.rejects(selection.prepareFrame(frame), {message: /HTTP 404/, resourceUrl: missing});
  assert.equal(selection.actors.a.manifest.audit.group, 'handpainted-wizard-1');
  missing = undefined;
  assert.ok(selection.commitFrame(await selection.prepareFrame(frame)));
 } finally {
  selection.destroy(); pool.destroy(); transport.destroy();
 }
});

test('review I3 transport attributes queued aborts, digest and PNG header errors', async () => {
 const bytes = pngBytes();
 const transport = createTransport({ fetch: async () => new Response(bytes) });
 const signal = AbortSignal.abort();
 try {
  await assert.rejects(transport.loadImage(descriptor(bytes, '/abort'), { signal }), {
   name: 'AbortError', resourceUrl: '/abort',
  });
  await assert.rejects(transport.loadImage({ ...descriptor(bytes, '/digest'), sha256: '0'.repeat(64) }), {
   message: 'Resource SHA256 mismatch', resourceUrl: '/digest',
  });
  await assert.rejects(transport.loadImage({ ...descriptor(bytes, '/header'), size: [32, 48] }), {
   imageSize: [128, 48], resourceUrl: '/header',
  });
 } finally {
  transport.destroy();
 }
});

test('metadata bounds are read from the index without scanning the retained resource graph', async () => {
 const request = indexed();
 const resourceIndex = structuredClone(request.resourceIndex);
 request.resourceIndex = resourceIndex;
 resourceIndex.metadataBounds = { version: 1, indexBytes: 8192, groupStateBytes: 2048 };
 for (const spec of Object.values(resourceIndex.groups)) {
  spec.metadataBounds = { retainedBytes: 50000, constructionBytes: 200000 };
 }
 let indexReads = 0, failedUrl;
 Object.defineProperty(resourceIndex, 'diagnosticProbe', {
  enumerable: true,
  get() { indexReads++; return 'unrelated index data'; },
 });
 const selection = await api().prepare(request, {
  ...disk(),
  loadImage: async spec => {
   if (spec.url === failedUrl) throw Error('missing painted frame');
   return image(spec);
  },
 });
 try {
  const before = selection.snapshot().metadata;
  assert.equal(indexReads, 0);
  assert.equal(before.groupCount, 9);
  assert.ok(before.estimatedHeapBytes >= 8192 + 9 * (50000 + 2048));
  const frame = sample(selection);
  failedUrl = frame.actors.a.motion.url;
  await assert.rejects(selection.prepareFrame(frame), /missing painted frame/);
  const after = selection.snapshot().metadata;
  assert.equal(after.serializedBytes, before.serializedBytes);
  assert.equal(after.estimatedHeapBytes, before.estimatedHeapBytes);
  assert.ok(after.peakEstimatedHeapBytes >= before.estimatedHeapBytes);
  assert.deepEqual(selection.snapshot().metadata, after);
  selection.destroy();
  const released = selection.snapshot().metadata;
  assert.ok(released.estimatedHeapBytes >= 8192 && released.estimatedHeapBytes < 10000);
  assert.equal(released.serializedBytes, 0);
  assert.equal(released.groupCount, 0);
  assert.equal(indexReads, 0);
 } finally {
  selection.destroy();
 }
});

test('metadata diagnostics keep the budget unverified when the index has no generated bounds', async () => {
 const request = indexed();
 request.resourceIndex = structuredClone(request.resourceIndex);
 delete request.resourceIndex.metadataBounds;
 const selection = await api().prepare(request, { ...disk(), loadImage: async spec => image(spec) });
 try {
  const { estimatedHeapBytes, peakEstimatedHeapBytes, retainedOnlyWithin6MiB } = selection.snapshot().metadata;
  assert.equal(estimatedHeapBytes, null);
  assert.equal(peakEstimatedHeapBytes, null);
  assert.equal(retainedOnlyWithin6MiB, false);
 } finally {
  selection.destroy();
 }
});

test('missing construction bounds leave the high-water estimate unknown after a failed frame', async () => {
 const request = indexed();
 request.resourceIndex = structuredClone(request.resourceIndex);
 request.resourceIndex.metadataBounds = { version: 1, indexBytes: 8192, groupStateBytes: 2048 };
 for (const spec of Object.values(request.resourceIndex.groups)) {
  spec.metadataBounds = { retainedBytes: 50000, constructionBytes: 200000 };
 }
 delete request.resourceIndex.groups['handpainted-wizard-1'].metadataBounds.constructionBytes;
 let failedUrl;
 const selection = await api().prepare(request, {
  ...disk(),
  loadImage: async spec => {
   if (spec.url === failedUrl) throw Error('missing painted frame');
   return image(spec);
  },
 });
 try {
  const before = selection.snapshot().metadata;
  assert.ok(before.estimatedHeapBytes > 0);
  assert.equal(before.peakEstimatedHeapBytes, null);
  const frame = sample(selection);
  failedUrl = frame.actors.a.motion.url;
  await assert.rejects(selection.prepareFrame(frame), /missing painted frame/);
  assert.ok(selection.snapshot().metadata.estimatedHeapBytes > 0);
  assert.equal(selection.snapshot().metadata.peakEstimatedHeapBytes, null);
 } finally {
  selection.destroy();
 }
});
