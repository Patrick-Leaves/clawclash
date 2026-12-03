'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { encodePng } = require('../games/wizard/pixel_validate');
const implementation = path.join(__dirname, '../tools/wizard-art/frame-dictionary.js');
const catalogImplementation = path.join(__dirname, '../tools/wizard-art/build-frame-dictionary.js');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const clone = value => structuredClone(value);

// Independent RGBA8 decoder for verification: deliberately retains RGB at alpha 0.
function rgbaPng(bytes) {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  assert.equal(bytes[25], 6);
  const chunks = [];
  for (let p = 8; p < bytes.length;) {
    const length = bytes.readUInt32BE(p);
    if (bytes.toString('ascii', p + 4, p + 8) === 'IDAT') chunks.push(bytes.subarray(p + 8, p + 8 + length));
    p += length + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const rgba = Buffer.alloc(width * height * 4), stride = width * 4;
  for (let y = 0; y < height; y++) for (let x = 0; x < stride; x++) {
    const filter = raw[y * (stride + 1)], a = x < 4 ? 0 : rgba[y * stride + x - 4];
    const b = y ? rgba[(y - 1) * stride + x] : 0, c = y && x >= 4 ? rgba[(y - 1) * stride + x - 4] : 0;
    const p = a + b - c, distances = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    const paeth = distances[0] <= distances[1] && distances[0] <= distances[2] ? a : distances[1] <= distances[2] ? b : c;
    const prediction = [0, a, b, Math.floor((a + b) / 2), paeth][filter];
    assert.notEqual(prediction, undefined);
    rgba[y * stride + x] = raw[y * (stride + 1) + 1 + x] + prediction;
  }
  return { width, height, rgba };
}
function crop(image, rect) {
  const [x, y, width, height] = rect, bytes = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++) image.rgba.copy(bytes, row * width * 4,
    ((y + row) * image.width + x) * 4, ((y + row) * image.width + x + width) * 4);
  return bytes;
}
function fixture(width = 4, height = 2, rgba) {
  const pixels = rgba || Buffer.from([9,8,7,0, 30,40,50,1, 9,8,7,0, 30,40,50,1,
    60,70,80,128, 90,100,110,255, 60,70,80,128, 90,100,110,255]);
  const png = encodePng(width, height, pixels);
  const manifest = { schemaVersion: 1, assetRevision: 'fixture-v1', sourceSize: [2,2], rootAnchor: [1,2],
    pixelsPerUnit: 2, fitRect: [0,0,2,2], pages: [{ id: 'p0', url: '/source.png', size: [width,height], sha256: hash(png) }],
    frames: { a: { page: 'p0', rect: [0,0,2,2], trim: [0,0,2,2], sockets: { wandTip: [1.5,0.25] }, mirror: false,
      sourcePose: 'pose/a', lowerBodyPose: 'walk/3' }, b: { page: 'p0', rect: [2,0,2,2], trim: [0,0,2,2], sockets: {}, mirror: true } },
    clips: { cast: { loop: false, frames: [{id:'a',durationMs:73},{id:'b',durationMs:91}] },
      'cast.move.left.up-mid': { loop: true, frames: [{id:'b',durationMs:117}] } } };
  return { png, manifest, pixels };
}
async function compile(manifest, png, options = {}) {
  assert.ok(require('node:fs').existsSync(implementation), 'frame dictionary compiler interface must exist');
  const { compileFrameDictionary } = require(implementation);
  const written = new Map();
  const result = await compileFrameDictionary(manifest, { ...options, rootUrl:'/new/v1', readPage: async () => png,
    writeFile: async (name, bytes) => {
      assert.ok(!written.has(name), 'deduplicated content is written once');
      written.set(name, Buffer.from(bytes));
    } });
  return { ...result, written };
}

test('published frames can use smaller PNG encoding while preserving every RGBA byte and frame identity', async () => {
  const width = 200, height = 120, pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4;
    pixels[offset] = x;
    pixels[offset + 1] = y;
    pixels[offset + 2] = x + y;
    pixels[offset + 3] = (x + 3 * y) % 256;
  }
  const {manifest, png} = fixture(width, height, pixels);
  manifest.sourceSize = [width, height];
  manifest.frames = {a: {page: 'p0', rect: [0, 0, width, height], trim: [0, 0, width, height], sockets: {}}};
  manifest.clips = {idle: {loop: true, frames: [{id: 'a', durationMs: 100}]}};
  const original = await compile(manifest, png);
  const optimized = await compile(manifest, png, {optimizePng: true});
  const [originalBytes] = original.written.values(), [optimizedBytes] = optimized.written.values();
  assert.ok(optimizedBytes.length < originalBytes.length);
  assert.deepEqual(rgbaPng(optimizedBytes).rgba, pixels);
  assert.equal(optimized.manifest.pages[0].id, original.manifest.pages[0].id);
  assert.equal(optimized.manifest.pages[0].rgbaSha256, original.manifest.pages[0].rgbaSha256);
  assert.deepEqual(optimized.manifest.frames, original.manifest.frames);
  assert.deepEqual(optimized.manifest.clips, original.manifest.clips);
});

test('preserves exact cropped RGBA including hidden RGB and alpha 1, semantic frames and clips; deduplicates across clips', async () => {
  const f = fixture(), before = clone(f.manifest), result = await compile(f.manifest, f.png);
  assert.deepEqual(f.manifest, before);
  assert.equal(result.manifest.schemaVersion, 2);
  assert.equal(result.manifest.storage, 'frame-dictionary-v1');
  assert.equal(result.manifest.pages.length, 1);
  assert.equal(result.written.size, 1);
  const page = result.manifest.pages[0], bytes = result.written.get(page.url.replace('/new/v1/', ''));
  assert.deepEqual(rgbaPng(bytes).rgba, Buffer.from([9,8,7,0,30,40,50,1,60,70,80,128,90,100,110,255]));
  assert.equal(page.sha256, hash(bytes));
  assert.equal(page.compressedBytes, bytes.length);
  assert.equal(page.decodedBytes, 16);
  for (const key of ['sourceSize','rootAnchor','pixelsPerUnit','fitRect','clips']) assert.deepEqual(result.manifest[key], before[key]);
  for (const [id, frame] of Object.entries(before.frames)) {
    const actual = result.manifest.frames[id];
    for (const key of Object.keys(frame).filter(x => !['page','rect'].includes(x))) assert.deepEqual(actual[key], frame[key]);
    assert.deepEqual(actual.rect, [0,0,2,2]);
    assert.equal(actual.provenance.sha256, before.pages[0].sha256);
    assert.deepEqual(actual.provenance.rect, frame.rect);
  }
  assert.equal(result.stats.logicalFrames, 2);
  assert.equal(result.stats.uniqueFrames, 1);
});

test('rejects malformed source dimensions, digest, bounds, trim, clips and unsupported schema before any write', async () => {
  const f = fixture();
  const mutations = [
    m => { m.schemaVersion = 2; }, m => { m.pages[0].size = [5,2]; },
    m => { m.pages[0].sha256 = '0'.repeat(64); }, m => { delete m.pages[0].sha256; },
    m => { m.pages.push(clone(m.pages[0])); }, m => { m.frames.a.page = 'missing'; },
    m => { m.frames.a.rect = [3,0,2,2]; }, m => { m.frames.a.rect = [-1,0,2,2]; },
    m => { m.frames.a.trim = [0,0,1,2]; }, m => { m.frames.a.trim = [1,0,2,2]; },
    m => { m.clips.cast.frames[0].id = 'missing'; }, m => { m.clips.cast.frames[0].durationMs = 0; },
  ];
  assert.ok(require('node:fs').existsSync(implementation), 'compiler must exist');
  const { compileFrameDictionary } = require(implementation);
  for (const mutate of mutations) {
    const manifest = clone(f.manifest); mutate(manifest); let writes = 0;
    await assert.rejects(compileFrameDictionary(manifest, { readPage: async () => f.png, writeFile: async () => { writes++; } }));
    assert.equal(writes, 0);
  }
  await assert.rejects(compileFrameDictionary(f.manifest, { readPage: async () => Buffer.from('not PNG'), writeFile: async () => {} }));
});

test('accepts verified legacy RGBA digests and records explicit digest kind plus actual PNG provenance', async () => {
  const f = fixture(); f.manifest.pages[0].sha256 = hash(f.pixels);
  const result = await compile(f.manifest, f.png);
  assert.equal(result.manifest.provenance.pages[0].digestKind, 'rgba');
  assert.equal(result.manifest.provenance.pages[0].pngSha256, hash(f.png));
  assert.equal(result.manifest.frames.a.provenance.pngSha256, hash(f.png));
});

test('enforces longest edge and separate decoded/compressed 1MiB limits without shrinking', async () => {
  assert.ok(require('node:fs').existsSync(implementation), 'compiler must exist');
  for (const [width,height,random] of [[1025,1,false],[513,512,false],[512,512,true]]) {
    const f = fixture(width,height, random ? crypto.randomBytes(width*height*4) : Buffer.alloc(width*height*4));
    f.manifest.sourceSize = [width,height];
    f.manifest.frames = { a: {page:'p0',rect:[0,0,width,height],trim:[0,0,width,height],sockets:{}} };
    f.manifest.clips = {idle:{loop:true,frames:[{id:'a',durationMs:100}]}};
    await assert.rejects(compile(f.manifest, f.png), /limit|上限|1MiB|1024/i);
  }
});

test('keeps same RGBA with different dimensions distinct, accepts exact decoded/edge limits and propagates adapter failure', async () => {
  const f = fixture(4,2,Buffer.alloc(32,127));
  f.manifest.sourceSize = [4,2];
  f.manifest.frames.a.rect = [0,0,4,1]; f.manifest.frames.a.trim = [0,0,4,1];
  const result = await compile(f.manifest,f.png);
  assert.equal(result.manifest.pages.length,2);
  const boundary = fixture(1024,256,Buffer.alloc(1024*256*4));
  boundary.manifest.sourceSize = [1024,256];
  boundary.manifest.frames = {a:{page:'p0',rect:[0,0,1024,256],trim:[0,0,1024,256],sockets:{}}};
  boundary.manifest.clips = {idle:{loop:true,frames:[{id:'a',durationMs:100}]}};
  const allowed = await compile(boundary.manifest,boundary.png);
  assert.equal(allowed.manifest.pages[0].decodedBytes,1024*1024);
  const { compileFrameDictionary } = require(implementation);
  await assert.rejects(compileFrameDictionary(f.manifest,{readPage:async()=>{throw new Error('source unavailable');},writeFile:async()=>{assert.fail('no output');}}), /source unavailable/);
  await assert.rejects(compileFrameDictionary(f.manifest,{readPage:async()=>f.png,writeFile:async()=>{throw new Error('disk unavailable');}}), /disk unavailable/);
});

test('catalog writes versioned JSON and small JS index, shares pixels across groups and refuses conflicting existing files', async t => {
  assert.ok(require('node:fs').existsSync(catalogImplementation), 'catalog compiler interface must exist');
  const { compileCatalog } = require(catalogImplementation), f = fixture();
  const outputRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wizard-dictionary-'));
  t.after(() => fs.rm(outputRoot, {recursive:true,force:true}));
  const sourcePath = path.join(outputRoot,'original.png'); await fs.writeFile(sourcePath,f.png);
  const options = { outputRoot, groups: ['first','second'].map(id => ({id,manifest:f.manifest,readPage:async()=>fs.readFile(sourcePath)})) };
  const first = await compileCatalog(options), again = await compileCatalog(options);
  assert.deepEqual(first, again);
  assert.equal(first.index.groups.length,2);
  assert.equal(first.report.uniqueFrames,1);
  assert.deepEqual(await fs.readFile(sourcePath), f.png);
  const js = await fs.readFile(path.join(outputRoot,first.index.version,'index.js'),'utf8');
  assert.ok(!js.includes('wandTip'));
  assert.ok(js.length < 4096);
  const groupFile = path.join(outputRoot,first.index.version,'groups','first.json');
  const group = JSON.parse(await fs.readFile(groupFile,'utf8'));
  const pngPath = path.join(outputRoot, first.index.version, 'frames', path.basename(group.pages[0].url));
  assert.deepEqual(rgbaPng(await fs.readFile(pngPath)).rgba,crop(rgbaPng(f.png),[0,0,2,2]));
  await fs.writeFile(groupFile,'unknown user file');
  await assert.rejects(compileCatalog(options), /conflict|已存在|内容不符/i);
  assert.equal(await fs.readFile(groupFile,'utf8'),'unknown user file');
  await assert.rejects(compileCatalog({...options,groups:[{...options.groups[0],id:'../escape'}]}));
});

test('catalog includes rootUrl in version identity and rejects symlink redirection without altering outside files', async t => {
  const { compileCatalog } = require(catalogImplementation), f = fixture();
  const outputRoot = await fs.mkdtemp(path.join(os.tmpdir(),'wizard-dictionary-safe-'));
  t.after(()=>fs.rm(outputRoot,{recursive:true,force:true}));
  const groups = [{id:'one',manifest:f.manifest,readPage:async()=>f.png}];
  const a = await compileCatalog({outputRoot,groups,rootUrl:'/a'});
  const b = await compileCatalog({outputRoot,groups,rootUrl:'/b'});
  assert.notEqual(a.index.version,b.index.version);
  const outside = path.join(outputRoot,'outside'); await fs.mkdir(outside);
  const redirected = path.join(outputRoot,'redirected'); await fs.symlink(outside,redirected,'junction');
  await assert.rejects(compileCatalog({outputRoot:redirected,groups}), /Unsafe output directory/);
  assert.deepEqual(await fs.readdir(outside),[]);
});

test('approved handpainted wizard 1, three spells and deer restore every source rectangle byte-for-byte', async t => {
  const hand = require('../games/wizard/public/handpainted');
  const groups = [hand.presets[1], hand.guardians.deer, ...['fireball', 'shield', 'blast'].map(id => hand.spells[id])];
  let verified = 0;
  for (const source of groups) {
    const pages = new Map();
    for (const page of source.pages) pages.set(page.id, await fs.readFile(path.join(__dirname,'../games/wizard/public',page.url.split('?')[0].replace('/games/wizard/',''))));
    assert.ok(require('node:fs').existsSync(implementation), 'compiler must exist');
    const written = new Map();
    const result = await require(implementation).compileFrameDictionary(source, {rootUrl:'',readPage: async page=>pages.get(page.id),
      writeFile: async (name,bytes)=>written.set(name,bytes)});
    const originals = new Map([...pages].map(([id,bytes])=>[id,rgbaPng(bytes)]));
    const outputs = new Map(result.manifest.pages.map(p=>[p.id,rgbaPng(written.get(p.url))]));
    for (const [id,frame] of Object.entries(source.frames)) {
      const converted = result.manifest.frames[id];
      assert.deepEqual(outputs.get(converted.page).rgba, crop(originals.get(frame.page),frame.rect), `${source.assetRevision} ${id}`);
      assert.deepEqual(converted.trim,frame.trim); assert.deepEqual(converted.sockets,frame.sockets);
      assert.equal(converted.mirror,frame.mirror); verified++;
    }
    assert.deepEqual(result.manifest.clips,source.clips);
  }
  assert.equal(verified, 614);
  t.diagnostic(`Verified ${groups.length} approved handpainted manifests and ${verified} logical frames byte-for-byte.`);
});
