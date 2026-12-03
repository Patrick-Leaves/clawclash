(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f(globalThis);else r.WizardBoundedTransport=f(r);})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const CAP=2097152;
 const RUNTIME_PNG=/^\/games\/wizard\/resources\/runtime-v1-[a-f0-9]{64}\/frames\/f-\d+x\d+-[a-f0-9]{64}\.png$/;
 const RUNTIME_HALL=/^\/games\/wizard\/resources\/runtime-v1-[a-f0-9]{64}\/hall\/hall-[0-3]-[a-f0-9]{64}\.webp$/;
 const SHA256=/^[a-f0-9]{64}$/;
 const BATCH_BYTES=300*1024,BATCH_COUNT=16;
 function aborted(){return Object.assign(new Error('Resource request aborted'),{name:'AbortError'});}
 function downloadJobs(specs) {
  const versions = new Map(), jobs = [];
  for (const spec of specs) {
   if (!RUNTIME_PNG.test(spec.url) || spec.fileBytes > BATCH_BYTES) {
    jobs.push({specs: [spec]});
    continue;
   }
   const version = spec.url.slice(0, spec.url.lastIndexOf('/frames/'));
   let job = versions.get(version);
   if (!job || job.bytes + spec.fileBytes > BATCH_BYTES || job.specs.length === BATCH_COUNT) {
    job = {version, bytes: 0, specs: []};
    versions.set(version, job);
    jobs.push(job);
   }
   job.specs.push(spec);
   job.bytes += spec.fileBytes;
  }
  return jobs;
 }
 function createTransport(options={}){
  const fetcher=options.fetch||root.fetch?.bind(root),bitmap=options.createImageBitmap||root.createImageBitmap?.bind(root);
  const store = options.store;
  const queue=[],running=new Set();let inputBytes=0,peakInputBytes=0,peakActive=0,destroyed=false,receivedBytes=0,overruns=0;
  let networkReads = 0, localReads = 0;
  function snapshot(){return {destroyed,inputBytes,peakInputBytes,activeLoads:running.size,peakActive,queued:queue.length,receivedBytes,overruns,networkReads,localReads,maxInputBytes:CAP,maxConcurrent:2};}
  function pump() {
   if (destroyed) return;
   for (let i = 0; i < queue.length && running.size < 2;) {
    const job = queue[i];
    // Foreground precedes speculation, even if only the latter would fit.
    if (job.yieldForForeground && i > 0) break;
    if (inputBytes + job.bound > CAP) { i++; continue; }
    queue.splice(i, 1);
    running.add(job);
    inputBytes += job.bound;
    peakInputBytes = Math.max(peakInputBytes, inputBytes);
    peakActive = Math.max(peakActive, running.size);
    job.timer = setTimeout(() => job.controller.abort(), options.timeoutMs || 15000);
    Promise.resolve().then(() => job.run(job.controller.signal)).then(job.resolve, job.reject).finally(() => {
     clearTimeout(job.timer);
     job.external?.removeEventListener('abort', job.abort);
     running.delete(job);
     inputBytes -= job.bound;
     pump();
    });
   }
   const foreground = queue.find(job => !job.yieldForForeground);
   if (foreground) {
    for (const job of running) {
     if (foreground.bound <= CAP - inputBytes + job.bound && job.yieldForForeground?.()) break;
    }
   }
  }
  function schedule(spec,{signal:external,yieldForForeground},run){
   if(destroyed||external?.aborted)return Promise.reject(aborted());
   const bound=spec.inputBound??spec.compressedBytes;
   if(!Number.isSafeInteger(spec.fileBytes)||spec.fileBytes<1||!Number.isSafeInteger(bound)||bound<spec.fileBytes*3+65536||bound>CAP)return Promise.reject(Error('Invalid/oversized transport input bound'));
   return new Promise((resolve,reject)=>{
    const job={spec,bound,run,resolve,reject,external,yieldForForeground,controller:new AbortController()};
    job.abort=()=>{job.controller.abort();const i=queue.indexOf(job);if(i>=0){queue.splice(i,1);external?.removeEventListener('abort',job.abort);reject(aborted());pump();}};
    external?.addEventListener('abort',job.abort,{once:true});
    const speculative = yieldForForeground ? -1 : queue.findIndex(queued => queued.yieldForForeground);
    if (speculative < 0) queue.push(job);
    else queue.splice(speculative, 0, job);
    pump();
   });
  }
  async function verifyDigest(spec, bytes) {
   if (!spec.sha256) return;
   if(!root.crypto?.subtle)throw Error('SHA256 verification unavailable');
   const digest=await root.crypto.subtle.digest('SHA-256',bytes);
   const actual=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
   if(actual!==spec.sha256)throw Object.assign(Error('Resource SHA256 mismatch'),{resourceUrl:spec.url});
  }
  async function read(spec,signal,cache='no-store',allowLocal=true){
   if(signal.aborted)throw aborted();
   let response,reader,bytes=new Uint8Array(spec.fileBytes),chunk=null;let used=0,complete=false;
   try{
    response = store && allowLocal ? await store.read(spec) : undefined;
    const local = !!response;
    if (signal.aborted) throw aborted();
    if (local) localReads++;
    else {
     if (typeof fetcher !== 'function') throw Error('Fetch unavailable');
     networkReads++;
     response = await fetcher(spec.url, {signal, cache, credentials: 'same-origin'});
    }
    if(signal.aborted)throw aborted();if(!response.ok)throw Error('Resource HTTP '+response.status+': '+spec.url);
    const length=response.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>spec.fileBytes))throw Error('Response length exceeds file bound');
    if(!response.body?.getReader)throw Error('Bounded readable stream required');reader=response.body.getReader();
    for(;;){const item=await reader.read();if(item.done){complete=true;break;}chunk=item.value;if(!(chunk instanceof Uint8Array))throw Error('Invalid response chunk');receivedBytes+=chunk.byteLength;
     if(chunk.byteLength>spec.fileBytes-used){overruns++;throw Error('Response exceeds file bound');}if(signal.aborted)throw aborted();bytes.set(chunk,used);used+=chunk.byteLength;chunk=null;
    }
    if(!spec.allowShort&&used!==spec.fileBytes)throw Error('Response file length mismatch');
    await verifyDigest(spec,bytes.subarray(0,used));
    const result={bytes,used,local};bytes=null;return result;
   }finally{chunk=null;bytes=null;if(reader){try{if(!complete)await reader.cancel();}finally{reader.releaseLock();}}else if(response?.body){await response.body.cancel();}response=null;}
  }
  function cacheMode(spec) {
   const eligible = (spec.cacheValidatedPng === true && RUNTIME_PNG.test(spec.url))
     || (spec.format === 'webp' && RUNTIME_HALL.test(spec.url));
   return eligible && SHA256.test(spec.sha256) ? 'default' : 'no-store';
  }
  function validateImage(spec, result) {
   const {bytes, used} = result;
   const view = new DataView(bytes.buffer, bytes.byteOffset, used);
   const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
   let width, height, type;
   if (spec.format === 'webp') {
    if (!RUNTIME_HALL.test(spec.url) || !SHA256.test(spec.sha256)
      || spec.size[0] !== 640 || spec.size[1] !== 360) {
     throw Error('WebP is only allowed for a registered hall tile');
    }
    if (used < 25 || tag(0) !== 'RIFF' || view.getUint32(4, true) !== used - 8
      || tag(8) !== 'WEBP' || tag(12) !== 'VP8L' || bytes[20] !== 0x2f) {
     throw Error('Invalid lossless WebP header');
    }
    const chunkSize = view.getUint32(16, true);
    const bits = view.getUint32(21, true);
    if (chunkSize < 5 || 20 + chunkSize + (chunkSize % 2) !== used || (bits >>> 28) !== 0) {
     throw Error('Invalid lossless WebP image chunk');
    }
    width = 1 + (bits & 0x3fff);
    height = 1 + ((bits >>> 14) & 0x3fff);
    type = 'image/webp';
   } else {
    const signature = [137,80,78,71,13,10,26,10];
    if (used < 33 || !signature.every((value, i) => bytes[i] === value)
      || view.getUint32(8) !== 13 || tag(12) !== 'IHDR') {
     throw Error('Invalid PNG header');
    }
    width = view.getUint32(16);
    height = view.getUint32(20);
    type = 'image/png';
   }
   if (width !== spec.size[0] || height !== spec.size[1]) {
    throw Object.assign(Error('Image dimensions differ before decode'), { imageSize: [width, height] });
   }
   return { width, height, type };
  }
  async function persist(spec, result, type, signal) {
   if (!store || result.local) return;
   if (signal.aborted) throw aborted();
   const response = new Response(result.bytes.subarray(0, result.used), {
    headers: { 'content-type': type, 'content-length': String(result.used) },
   });
   await store.putVerified(spec, response);
   if (signal.aborted) throw aborted();
  }
  function prepareFile(spec, options = {}) {
   return schedule(spec, options, async signal => {
    if (!store) throw Error('Battle resources require local storage');
    if (store.has(spec)) return;
    const result = await read(spec, signal, cacheMode(spec));
    try {
     const { type } = validateImage(spec, result);
     await persist(spec, result, type, signal);
    } finally {
     result.bytes = null;
    }
   });
  }
  function prepareBatch(job, signal, onFile) {
   const ids = job.specs.map(spec => spec.url.slice(spec.url.lastIndexOf('/') + 1, -4));
   const header = {url: job.version + '/frames-batch?frames=' + ids.join(','),
    fileBytes: job.bytes, compressedBytes: 3 * job.bytes + 65536};
   return schedule(header, {signal}, async current => {
    if (store.snapshot().sealed) throw Error('Battle resources already sealed');
    const {bytes} = await read(header, current, 'default', false);
    const parsed = [];
    let offset = 0;
    for (const spec of job.specs) {
     if (current.aborted) throw aborted();
     if (!SHA256.test(spec.sha256)) throw Error('Batch resource checksum required');
     const item = {bytes: bytes.subarray(offset, offset + spec.fileBytes), used: spec.fileBytes};
     offset += spec.fileBytes;
     await verifyDigest(spec, item.bytes);
     const {type} = validateImage(spec, item);
     parsed.push({spec, item, type});
    }
    for (const {spec, item, type} of parsed) {
     await persist(spec, item, type, current);
     onFile?.();
    }
   });
  }
  async function prepareFiles(specs, {signal, onFile} = {}) {
   if (!store || store.snapshot().sealed) throw Error('Battle resource download unavailable');
   const jobs = downloadJobs(specs);
   const batch = new AbortController();
   const combined = signal ? AbortSignal.any([signal, batch.signal]) : batch.signal;
   let index = 0;
   async function download() {
    while (index < jobs.length) {
     const job = jobs[index++];
     if (job.specs.length > 1) await prepareBatch(job, combined, onFile);
     else {
      await prepareFile(job.specs[0], {signal: combined});
      if (combined.aborted) throw aborted();
      onFile?.();
     }
    }
   }
   const workers = [download(), download()];
   try { await Promise.all(workers); }
   catch (error) {
    batch.abort();
    await Promise.allSettled(workers);
    throw error;
   }
  }
  async function decodeImage(spec, signal) {
   let bytes = null, blob = null, image = null;
   try {
    const result = await read(spec, signal, cacheMode(spec));
    bytes = result.bytes;
    const { width, height, type } = validateImage(spec, result);
    if (store && !result.local) await persist(spec, result, type, signal);
    if (typeof bitmap !== 'function') throw Error('createImageBitmap unavailable');
    blob = new Blob([bytes.subarray(0, result.used)], { type });
    bytes = null;
    result.bytes = null;
    image = await bitmap(blob);
    blob = null;
    if (signal.aborted) throw aborted();
    if (image.width !== width || image.height !== height) throw Error('Decoded dimensions differ');
    const output = image;
    image = null;
    return output;
   } finally {
    bytes = null;
    blob = null;
    if (image) image.close();
   }
  }
  async function loadImage(spec, options = {}) {
   try {
    return await schedule(spec, options, loadingSignal => decodeImage(spec, loadingSignal));
   } catch (error) {
    try {
     error.resourceUrl = spec.url;
    } catch {
     // An injected or browser error may be immutable. Preserve its classification.
     throw Object.assign(new Error(error?.message ?? String(error), { cause: error }), {
      name: error?.name ?? 'Error', imageSize: error?.imageSize, resourceUrl: spec.url,
     });
    }
    throw error;
   }
  }
  async function loadJson(spec,options={}){
   return schedule(spec, options, async signal => {
    const result = await read(spec, signal);
    try {
     const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(result.bytes.subarray(0, result.used)));
     if (signal.aborted) throw aborted();
     if (store && !result.local) await persist(spec, result, 'application/json', signal);
     return data;
    } finally {
     result.bytes = null;
    }
   });
  }
  function destroy(){if(destroyed)return;destroyed=true;for(const job of queue.splice(0)){job.external?.removeEventListener('abort',job.abort);job.reject(aborted());}for(const job of running)job.controller.abort();}
  return Object.freeze({loadImage,loadJson,prepareFiles,snapshot,destroy});
 }
 return Object.freeze({createTransport});
});
