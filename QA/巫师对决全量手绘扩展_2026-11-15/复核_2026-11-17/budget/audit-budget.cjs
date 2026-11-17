'use strict';
// Read-only product audit. All generated files use a new scratch directory.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../../..');
const scratch = path.join(__dirname, `scratch-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`);
fs.mkdirSync(scratch);
const { parsePng, encodePng } = require(path.join(root, 'games/wizard/pixel_validate'));
const painted = require(path.join(root, 'games/wizard/public/handpainted'));
const motion = require(path.join(root, 'games/wizard/public/motion'));
const effects = require(path.join(root, 'games/wizard/public/effects'));
const visual = require(path.join(root, 'games/wizard/public/visual'));
const assets = require(path.join(root, 'games/wizard/public/assets'));
const render = require(path.join(root, 'games/wizard/public/render')).WizardRender;
const book = require(path.join(root, 'games/wizard/engine/spellbook')).book(2);
const { FIRST_BATCH } = require(path.join(root, 'tools/wizard-art/handpainted-full-catalog'));
const MiB = 1024 * 1024, reserve = 2 * MiB;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const writeNew = (file, value) => fs.writeFileSync(file, value, { flag: 'wx' });
function compileAt(filename, source) {
  const module = new Module(filename, moduleParent());
  module.filename = filename;
  module.paths = Module._nodeModulePaths(path.dirname(filename));
  module._compile(source, filename);
  return module.exports;
}
function moduleParent() { return module; }
// Expose the private in-memory function without editing or invoking global build().
const builderFile = path.join(root, 'tools/wizard-art/build-handpainted-motion.js');
const builder = compileAt(builderFile, fs.readFileSync(builderFile, 'utf8') + '\nmodule.exports.auditBuildFullSpell = buildFullSpell;\n');
// Evidence snapshot only: compile after redirecting every output to fresh scratch.
// Reproduction does not depend on the historical .tmp-wizard-preview directory.
const generatorFile = path.join(__dirname, 'source-draft-generator.snapshot.cjs');
const source128 = path.join(scratch, 'sources-128');
const originalGenerator = fs.readFileSync(generatorFile, 'utf8');
const oldRoot = "const root = path.join(__dirname, '..', 'tools/wizard-art/handpainted-full/skills');";
assert(originalGenerator.includes(oldRoot));
const safeGenerator = originalGenerator
  .replace(oldRoot, `const root = ${JSON.stringify(source128)};`)
  .replace("require('../games/wizard/pixel_validate')", `require(${JSON.stringify(path.join(root, 'games/wizard/pixel_validate'))})`);
writeNew(path.join(scratch, 'generator-snapshot.cjs.txt'), safeGenerator);
compileAt(generatorFile, safeGenerator);
const sourceInventory = [];
const allPages = new Map();
function manifestMeasure(manifest, generatedPages) {
  let compressed = 0, decoded = 0;
  const pages = manifest.pages.map(page => {
    const generated = generatedPages?.find(value => value.id === page.id);
    const filename = page.url.split('/').pop().split('?')[0];
    const bytes = generated ? encodePng(generated.width, generated.height, generated.rgba) : fs.readFileSync(path.join(root, 'games/wizard/public/sprites', filename));
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    assert.deepEqual([width, height], page.size);
    const value = { url: page.url, width, height, compressed: bytes.length, decoded: width * height * 4, sha256: hash(bytes) };
    compressed += value.compressed; decoded += value.decoded;
    allPages.set(page.url, value);
    return value;
  });
  return { compressed, decoded, pageCount: pages.length, pages };
}
const oldMeasures = {}, newMeasures = {}, reconstructed = {};
for (const id of FIRST_BATCH) {
  const liveDir = path.join(root, 'tools/wizard-art/handpainted-full/skills', id);
  for (const stage of ['cast','flight','impact','blocked','end','status','expire']) {
    const liveBytes = fs.readFileSync(path.join(liveDir, 'source', `${stage}.png`));
    const fullBytes = fs.readFileSync(path.join(source128, id, 'source', `${stage}.png`));
    const live = parsePng(liveBytes), full = parsePng(fullBytes);
    assert.deepEqual([live.width, live.height, full.width, full.height], [64,64,128,128]);
    const reduced = Buffer.alloc(64 * 64 * 4);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      full.rgba.copy(reduced, (y * 64 + x) * 4, (y * 2 * 128 + x * 2) * 4, (y * 2 * 128 + x * 2) * 4 + 4);
    }
    assert(reduced.equals(live.rgba), `${id}/${stage}: expected exact nearest-neighbor 128 -> 64 match`);
    sourceInventory.push({ id, stage, liveSize: [64,64], originalSize: [128,128], exactNearestNeighborMatch: true, liveSha256: hash(liveBytes), reconstructedSha256: hash(fullBytes) });
  }
  const result = builder.auditBuildFullSpell(id, path.join(source128, id));
  reconstructed[id] = result.manifest;
  oldMeasures[id] = manifestMeasure(painted.spells[id]);
  newMeasures[id] = manifestMeasure(result.manifest, result.pages);
  // Do not retain the frame buffers after measurement.
}
const scene = { pages: Object.values(visual.formalManifest().scene).map((item, index) => ({ id: `scene${index}`, url: item.url, size: [item.width, item.height] })) };
const sceneMeasure = manifestMeasure(scene);
const wizards = Object.fromEntries(Array.from({length:12}, (_, i) => [i+1, manifestMeasure(i === 0 ? painted.presets[1] : motion.presets[i+1])]));
const guardians = Object.fromEntries(['deer','wolf','fox','owl','hare','otter'].map(id => [id, manifestMeasure(id === 'deer' ? painted.guardians.deer : motion.guardians[id])]));
const ids = Object.keys(book), idx = Object.fromEntries(ids.map((id,i)=>[id,i]));
const pairs = level => {
  const values = ids.filter(id => book[id].level === level), output = [];
  for(let a=0;a<values.length;a++) for(let b=a+1;b<values.length;b++) output.push([values[a],values[b]]);
  return output;
};
const loadouts = [];
for(const a of pairs(1)) for(const b of pairs(2)) for(const c of pairs(3)) {
  const spells=[...a,...b,...c];
  loadouts.push({ spells, mask: spells.reduce((mask,id)=>mask | 1 << idx[id],0), beast: spells.includes('guardian') ? 1 : 0 });
}
assert.equal(loadouts.length,3375);
function sum(values) { return values.reduce((a,b)=>a+b,0); }
function addStats(values) { return {compressed:sum(values.map(v=>v.compressed)), decoded:sum(values.map(v=>v.decoded)), pageCount:sum(values.map(v=>v.pageCount))}; }
function chooseCombos(groups,count,metric) {
  let best={value:-1, ids:[],stats:addStats([])};
  const entries=Object.entries(groups);
  if(count===0) return {...best,value:0};
  for(let a=0;a<entries.length;a++) for(let b=count===2?a:entries.length-1;b<entries.length;b++) {
    const chosen=count===1?[entries[a]]:a===b?[entries[a]]:[entries[a],entries[b]];
    const stats=addStats(chosen.map(v=>v[1]));
    const value=stats.decoded+(metric==='all'?stats.compressed:0);
    if(value>best.value)best={value,ids:chosen.map(v=>v[0]),stats};
  }
  return best;
}
const firstMask=FIRST_BATCH.reduce((mask,id)=>mask|1<<idx[id],0);
function calculate(measures, manifests) {
  const spellStats=Object.fromEntries(ids.map(id=>[id, measures[id] || manifestMeasure(painted.spells[id] || effects.spells[id])]));
  // Group arithmetic below is exact only when separate identities do not share pages.
  const pageOwners = new Set();
  for(const group of [sceneMeasure,...Object.values(wizards),...Object.values(guardians),...Object.values(spellStats)])for(const page of group.pages) {
    assert(!pageOwners.has(page.url), `cross-group page alias needs union accounting: ${page.url}`);
    pageOwners.add(page.url);
  }
  const decoded = new Float64Array(1 << ids.length), compressed=new Float64Array(1 << ids.length);
  for(let mask=1;mask<decoded.length;mask++) {
    const bit=mask & -mask, index=31-Math.clz32(bit), rest=mask^bit;
    decoded[mask]=decoded[rest]+spellStats[ids[index]].decoded;
    compressed[mask]=compressed[rest]+spellStats[ids[index]].compressed;
  }
  const results={};
  for(const metric of ['rgba','all']) {
    const wizard=chooseCombos(wizards,2,metric);
    const beasts=[0,1,2].map(count=>chooseCombos(guardians,count,metric));
    let best=null,bestTwoBeasts=null,bestBatchOnly=null;
    for(let a=0;a<loadouts.length;a++) for(let b=a;b<loadouts.length;b++) {
      const A=loadouts[a],B=loadouts[b],mask=A.mask|B.mask, beastCount=A.beast+B.beast;
      const value=decoded[mask]+(metric==='all'?compressed[mask]:0)+beasts[beastCount].value;
      const entry={value,a,b,mask,beastCount};
      if(!best||value>best.value)best=entry;
      if(beastCount===2&&(!bestTwoBeasts||value>bestTwoBeasts.value))bestTwoBeasts=entry;
      if((mask&~firstMask)===0&&(!bestBatchOnly||value>bestBatchOnly.value))bestBatchOnly=entry;
    }
    const materialize=winner=>{
      const spells=ids.filter(id=>winner.mask & 1<<idx[id]);
      const beast=beasts[winner.beastCount];
      const stats=addStats([sceneMeasure,wizard.stats,beast.stats,...spells.map(id=>spellStats[id])]);
      return { loadouts:{a:loadouts[winner.a].spells,b:loadouts[winner.b].spells}, wizards:wizard.ids,
        guardians:beast.ids, guardianSeats:winner.beastCount,spells, ...stats,
        rgbaPlusReserve:stats.decoded+reserve, compressedRgbaPlusReserve:stats.compressed+stats.decoded+reserve,
        rgbaCompactRemaining:64*MiB-stats.decoded-reserve, aggregateCompactRemainingBeforeCanvas:64*MiB-stats.compressed-stats.decoded-reserve,
        within96BeforeCanvas:stats.compressed+stats.decoded+reserve<=96*MiB };
    };
    results[metric]={worst:materialize(best),worstTwoGuardianSeats:materialize(bestTwoBeasts),worstOnlyBatchSpells:materialize(bestBatchOnly)};
  }
  const payload={...painted,spells:{...painted.spells,...manifests}};
  return {spellStats,legacyMeasureCombination:builder.measureCombination(payload),results};
}
const current=calculate(oldMeasures,{}), original128=calculate(newMeasures,reconstructed);
const canvas=[];
for(const cssWidth of [375,640,960,1280,1920])for(const dpr of [1,2]) {
  const target={clientWidth:cssWidth,width:0,height:0};
  render.fitCanvas(target,{dpr,artStyle:'handpainted'});
  const bytes=target.width*target.height*4;
  const attach=result=>({knownRgbaCanvasReserveLowerBound:result.rgba.worst.rgbaPlusReserve+bytes,knownLowerBoundCompactHeadroom:64*MiB-result.rgba.worst.rgbaPlusReserve-bytes,knownLowerBoundStandardHeadroom:96*MiB-result.rgba.worst.rgbaPlusReserve-bytes,task0CompressedAggregateModel:result.all.worst.compressedRgbaPlusReserve+bytes,task0ModelCompactHeadroom:64*MiB-result.all.worst.compressedRgbaPlusReserve-bytes,task0ModelStandardHeadroom:96*MiB-result.all.worst.compressedRgbaPlusReserve-bytes});
  canvas.push({cssWidth,dpr,width:target.width,height:target.height,bytes,current64:attach(current.results),original128:attach(original128.results)});
}
// Product loader smoke: fake image dimensions are real PNG headers. This verifies
// selection/accounting only; this is explicitly not browser/GPU measurement.
async function loaderCheck(entry,payload) {
  class HeaderImage {
    set src(url){const p=allPages.get(url);if(!p)throw new Error(`unmeasured image ${url}`);this.width=this.naturalWidth=p.width;this.height=this.naturalHeight=p.height;queueMicrotask(()=>this.onload?.());}
    async decode(){}
  }
  const beastSeats=['a','b'].filter(seat=>entry.loadouts[seat].includes('guardian'));
  const appearances={a:{kind:'preset',preset:Number(entry.wizards[0]),guardian:'deer'},b:{kind:'preset',preset:Number(entry.wizards[1]||entry.wizards[0]),guardian:'deer'}};
  beastSeats.forEach((seat,i)=>appearances[seat].guardian=entry.guardians[i]||entry.guardians[0]);
  const out={};
  for(const tier of ['compact','standard']) {
    const selection=await assets.prepare({artStyle:'handpainted',budgetTier:tier,handpaintedManifest:payload,motionManifest:motion,spellEffects:effects,spells:entry.loadouts,appearances},{ImageCtor:HeaderImage,drawProbe:()=>{}});
    out[tier]={plannedBytes:selection.budgetPlan.plannedBytes,limitBytes:selection.budgetPlan.limitBytes,motionAllowed:selection.budgetPlan.motionAllowed,memoryBytes:selection.memoryBytes,loaded:selection.handpainted.loaded,fallback:selection.handpainted.fallback,pages:selection.images.size};
    selection.release();
  }
  return out;
}
(async()=>{
  current.loader=await loaderCheck(current.results.rgba.worst,painted);
  original128.loader=await loaderCheck(original128.results.rgba.worst,{...painted,spells:{...painted.spells,...reconstructed}});
  const sampleMeasured=addStats([wizards[1],guardians.deer,...['fireball','shield','blast'].map(id=>current.spellStats[id])]);
  const report={date:new Date().toISOString(),scratch,method:{loadoutsPerSeat:3375,unorderedPairsIncludingSame:3375*3376/2,stageCount:sourceInventory.length,original128VerifiedByExact64NearestNeighbor:true,allPagesDeduplicateByUrl:true,crossGroupUrlAliasesCheckedAndAbsent:true,productFilesWritten:false,browserJsHeapMeasured:false,browserGpuMeasured:false,canvasFormula:'actual render.fitCanvas, one backing canvas, RGBA only; no extra compositor copies'},baselineSpecification:{approvedSampleDecodedBytes:37107712,measuredSample:sampleMeasured,frameVariantReserveBytes:reserve,compactLimitBytes:64*MiB,standardLimitBytes:96*MiB},sourceInventory,batchAggregate:{current64:addStats(Object.values(oldMeasures)),original128:addStats(Object.values(newMeasures))},scene:sceneMeasure,wizards,guardians,current,original128,canvas};
  writeNew(path.join(scratch,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({report:path.join(scratch,'report.json'),batchAggregate:report.batchAggregate,current:current.results,original128:original128.results,legacyCurrent:current.legacyMeasureCombination,legacy128:original128.legacyMeasureCombination,canvas,loader:{current:current.loader,original128:original128.loader}},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
