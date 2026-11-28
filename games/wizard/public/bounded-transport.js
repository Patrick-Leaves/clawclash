(function(r,f){if(typeof module==='object'&&module.exports)module.exports=f(globalThis);else r.WizardBoundedTransport=f(r);})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const CAP=2097152;
 const RUNTIME_PNG=/^\/games\/wizard\/resources\/runtime-v1-[a-f0-9]{64}\/frames\/f-\d+x\d+-[a-f0-9]{64}\.png$/;
 function aborted(){return Object.assign(new Error('Resource request aborted'),{name:'AbortError'});}
 function createTransport(options={}){
  const fetcher=options.fetch||root.fetch?.bind(root),bitmap=options.createImageBitmap||root.createImageBitmap?.bind(root);
  const queue=[],running=new Set();let inputBytes=0,peakInputBytes=0,peakActive=0,destroyed=false,receivedBytes=0,overruns=0;
  function snapshot(){return {destroyed,inputBytes,peakInputBytes,activeLoads:running.size,peakActive,queued:queue.length,receivedBytes,overruns,maxInputBytes:CAP,maxConcurrent:2};}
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
  async function read(spec,signal,cache='no-store'){
   if(signal.aborted)throw aborted();if(typeof fetcher!=='function')throw Error('Fetch unavailable');
   let response,reader,bytes=new Uint8Array(spec.fileBytes),chunk=null;let used=0,complete=false;
   try{
    response=await fetcher(spec.url,{signal,cache,credentials:'same-origin'});if(signal.aborted)throw aborted();if(!response.ok)throw Error('Resource HTTP '+response.status+': '+spec.url);
    const length=response.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>spec.fileBytes))throw Error('Response length exceeds file bound');
    if(!response.body?.getReader)throw Error('Bounded readable stream required');reader=response.body.getReader();
    for(;;){const item=await reader.read();if(item.done){complete=true;break;}chunk=item.value;if(!(chunk instanceof Uint8Array))throw Error('Invalid response chunk');receivedBytes+=chunk.byteLength;
     if(chunk.byteLength>spec.fileBytes-used){overruns++;throw Error('Response exceeds file bound');}if(signal.aborted)throw aborted();bytes.set(chunk,used);used+=chunk.byteLength;chunk=null;
    }
    if(!spec.allowShort&&used!==spec.fileBytes)throw Error('Response file length mismatch');
    if(spec.sha256){if(!root.crypto?.subtle)throw Error('SHA256 verification unavailable');const digest=await root.crypto.subtle.digest('SHA-256',bytes.subarray(0,used));const actual=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');if(actual!==spec.sha256)throw Error('Resource SHA256 mismatch');}
    const result={bytes,used};bytes=null;return result;
   }finally{chunk=null;bytes=null;if(reader){try{if(!complete)await reader.cancel();}finally{reader.releaseLock();}}else if(response?.body){await response.body.cancel();}response=null;}
  }
  async function decodeImage(spec, signal) {
   let bytes = null, blob = null, image = null;
   try {
    const useCache = spec.cacheValidatedPng === true && RUNTIME_PNG.test(spec.url) && /^[a-f0-9]{64}$/.test(spec.sha256);
    const result = await read(spec, signal, useCache ? 'default' : 'no-store');
    bytes = result.bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const signature = [137,80,78,71,13,10,26,10];
    if (result.used < 33 || !signature.every((value, i) => bytes[i] === value) ||
        view.getUint32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') {
     throw Error('Invalid PNG header');
    }
    const width = view.getUint32(16), height = view.getUint32(20);
    if (width !== spec.size[0] || height !== spec.size[1]) {
     throw Object.assign(Error('PNG dimensions differ before decode'), { imageSize: [width, height] });
    }
    if (typeof bitmap !== 'function') throw Error('createImageBitmap unavailable');
    blob = new Blob([bytes.subarray(0, result.used)], { type: 'image/png' });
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
   return schedule(spec,options,async signal=>{let bytes=null,text=null;try{const result=await read(spec,signal);bytes=result.bytes;text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,result.used));bytes=null;result.bytes=null;if(signal.aborted)throw aborted();return JSON.parse(text);}finally{bytes=null;text=null;}});
  }
  function destroy(){if(destroyed)return;destroyed=true;for(const job of queue.splice(0)){job.external?.removeEventListener('abort',job.abort);job.reject(aborted());}for(const job of running)job.controller.abort();}
  return Object.freeze({loadImage,loadJson,snapshot,destroy});
 }
 return Object.freeze({createTransport});
});
