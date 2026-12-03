'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {startApp}=require('./helpers/app');
test('registered wizard version/group/PNG work via actual HTTP with no-store and strict path whitelist',async t=>{
 const p=path.join(__dirname,'../games/wizard/public/resource-index.js');assert.ok(fs.existsSync(p),'resource index must exist');const index=require(p),s=await startApp(t);
 const group=Object.values(index.groups)[0],r=await fetch(s.base+group.url);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/application\/json/);assert.match(r.headers.get('cache-control'),/no-store/);
 const manifest=require('../games/wizard/public/resource-codec').decode(await r.json());const image=await fetch(s.base+manifest.pages[0].url);assert.equal(image.status,200);assert.match(image.headers.get('content-type'),/image\/png/);assert.match(image.headers.get('cache-control'),/no-store/);
 for(const url of [group.url.replace(index.version,'unknown'),group.url.replace(/[^/]+$/,'unknown.json'),group.url.replace('/groups/','/groups/extra/'),group.url.replace('/groups/','/%2e%2e/groups/'),group.url.replace('/groups/','/%252e%252e/groups/'),'/games/reversi/resources/'+index.version+'/index.json'])assert.equal((await fetch(s.base+url)).status,404,url);
 for(const url of ['/games/wizard/visual.js','/games/wizard/sprites/wizard-handpainted-01.png'])assert.equal((await fetch(s.base+url)).status,200);
 for(const url of [
  '/games/wizard/sprites/wizard-01.png',
  '/games/wizard/sprites/hall-formal-back.png',
  '/games/wizard/sprites/spell-guardian-lifecycle-v2.png',
  '/games/wizard/resources/runtime-v1-f73393aae6a11dfc1d6ea2ce0a015778c2483de085fa39685975861ca9aa1907/groups/pixel-wizard-1.json',
 ]) assert.equal((await fetch(s.base+url)).status,404,url);
});

test('serves only the four registered WebP hall tiles with cache and keeps deployed resources readable', async t => {
  const index = require('../games/wizard/public/resource-index');
  const app = await startApp(t);
  assert.equal(index.hallTiles?.length, 4);
  for (const url of index.hallTiles) {
    const spec = index.staticImages[url], response = await fetch(app.base + url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    assert.equal(response.headers.get('cache-control'), 'private, max-age=300');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, spec.fileBytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), spec.sha256);
    assert.equal((await fetch(app.base + url.replace(spec.sha256, '0'.repeat(64)))).status, 404);
  }
  const legacy = require('../games/wizard/legacy-resource-versions.json').find(item => item.version !== index.version);
  assert.ok(legacy);
  const group = Object.values(legacy.groups).flatMap(entry => Object.values(entry.stages))[0];
  assert.equal((await fetch(app.base + group.url)).status, 200);
  const oldManifest = group.url.replace(/\/stages\/([^/]+)\/[^/]+$/, '/groups/$1.json');
  const manifest = require('../games/wizard/public/resource-codec').decode(await (await fetch(app.base + oldManifest)).json());
  assert.equal((await fetch(app.base + manifest.pages[0].url)).status, 200);
});

function batchFrames(version) {
  const bundle = path.join(__dirname, '../games/wizard/public/resources', version);
  const { files } = require(path.join(bundle, 'http-whitelist.json'));
  return Object.entries(files).filter(([name]) => /^frames\/f-\d+x\d+-[a-f0-9]{64}\.png$/.test(name))
    .map(([name, spec]) => ({ id: name.slice(7, -4), bytes: spec.fileBytes, file: path.join(bundle, name) }))
    .sort((a, b) => a.bytes - b.bytes);
}

test('batched wizard frame HTTP response concatenates 2 to 16 registered PNG frames in request order', async t => {
  const current = require('../games/wizard/public/resource-index').version;
  const legacy = require('../games/wizard/legacy-resource-versions.json')[0].version;
  const app = await startApp(t);
  for (const [version, count] of [[current, 16], [legacy, 2]]) {
    const frames = batchFrames(version).slice(0, count).reverse();
    assert.equal(frames.length, count);
    const ids = frames.map(({ id }) => id).join(',');
    const response = await fetch(`${app.base}/games/wizard/resources/${version}/frames-batch?frames=${ids}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.equal(response.headers.get('cache-control'), 'private, max-age=300');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const expected = Buffer.concat(frames.map(({ file }) => fs.readFileSync(file)));
    assert.ok(expected.length <= 300 * 1024);
    assert.equal(response.headers.get('content-length'), String(expected.length));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
  }
});

test('batched wizard frame HTTP rejects noncanonical queries, duplicate frames and batch limits', async t => {
  const { version, hallTiles } = require('../games/wizard/public/resource-index');
  const frames = batchFrames(version);
  const [a, b] = frames.map(({ id }) => id);
  const largest = frames.slice(-16);
  assert.ok(largest.reduce((sum, frame) => sum + frame.bytes, 0) > 300 * 1024);
  const app = await startApp(t);
  const prefix = `${app.base}/games/wizard/resources/${version}/frames-batch`;
  const invalid = [
    prefix,
    `${prefix}?frames=`,
    `${prefix}?frames=${a}`,
    `${prefix}?frames=${a},${a}`,
    `${prefix}?frames=${a},${b},`,
    `${prefix}?frames=${a},${b}&frames=${a},${b}`,
    `${prefix}?frames=${a},${b}&extra=1`,
    `${prefix}?frames=${a}%2C${b}`,
    `${prefix}?frames=%66${a.slice(1)},${b}`,
    `${prefix}?frames=${a},${hallTiles[0].split('/').at(-1)}`,
    `${prefix}?frames=${a},f-1x1-${'0'.repeat(64)}`,
    `${prefix}?frames=${frames.slice(0, 17).map(({ id }) => id).join(',')}`,
    `${prefix}?frames=${largest.map(({ id }) => id).join(',')}`,
    `${prefix.replace(version, 'unknown')}?frames=${a},${b}`,
  ];
  for (const url of invalid) {
    const response = await fetch(url);
    assert.equal(response.status, 404, url);
    assert.equal(response.headers.get('cache-control'), 'no-store', url);
    await response.text();
  }
});

const http=require('node:http');
function rawGet(base,path){return new Promise((resolve,reject)=>{http.get(base+ '/', {path},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject);});}
test('raw HTTP rejects encoded paths/backslashes/traversal and unregistered otherwise valid files; POST never serves resources',async t=>{
 const index=require('../games/wizard/public/resource-index'),s=await startApp(t),prefix='/games/wizard/resources/'+index.version;
 for(const path of [prefix+'/groups/%2e%2e/index.json',prefix+'/groups/%252e%252e/index.json',prefix+'/groups%2fpixel-wizard-1.json',prefix+'/groups%5cpixel-wizard-1.json',prefix+'/groups/../index.json',prefix+'/index.json',prefix+'/build-report.json',prefix+'/frames/f-1x1-'+ '0'.repeat(64)+'.png',prefix+'/groups/pixel-wizard-1.json/extra'])assert.equal(await rawGet(s.base,path),404,path);
 assert.equal((await fetch(s.base+Object.values(index.groups)[0].url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,404);
});

test('only registered PNGs from the five handpainted-only versions permit a short private cache', async t => {
  const { decode } = require('../games/wizard/public/resource-codec');
  const base = require('../games/wizard/public/resource-index');
  const app = await startApp(t);
  const fixtures = [
    [require('../games/wizard/public/handpainted-samples-index'), 'private, max-age=300'],
    [require('../games/wizard/public/handpainted-expansion-index'), 'private, max-age=300'],
    [require('../games/wizard/public/handpainted-completion-spells-index'), 'private, max-age=300'],
    [require('../games/wizard/public/handpainted-completion-guardians-index'), 'private, max-age=300'],
    [require('../games/wizard/public/handpainted-completion-presets-index'), 'private, max-age=300'],
    [{ resources: base, stages: require('../games/wizard/public/stage-index') }, 'no-store'],
  ];
  for (const [{ resources, stages }, imagePolicy] of fixtures) {
    const group = Object.values(resources.groups)[0];
    const manifest = await fetch(app.base + group.url);
    assert.equal(manifest.status, 200, group.url);
    assert.equal(manifest.headers.get('cache-control'), 'no-store', group.url);
    const { pages } = decode(await manifest.json());
    const { url, fileBytes, sha256 } = pages[0];
    const image = await fetch(app.base + url);
    assert.equal(image.status, 200, url);
    assert.equal(image.headers.get('cache-control'), imagePolicy, url);
    assert.equal(image.headers.get('content-type'), 'image/png', url);
    const bytes = Buffer.from(await image.arrayBuffer());
    assert.equal(bytes.length, fileBytes, url);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, url);

    const stage = Object.values(stages.groups).flatMap(group => Object.values(group.stages))[0];
    if (stage) {
      const response = await fetch(app.base + stage.url);
      assert.equal(response.status, 200, stage.url);
      assert.equal(response.headers.get('cache-control'), 'no-store', stage.url);
      await response.arrayBuffer();
    }
    const missingUrl = url.replace(/-[a-f0-9]{64}\.png$/, '-' + '0'.repeat(64) + '.png');
    const missing = await fetch(app.base + missingUrl);
    assert.equal(missing.status, 404, missingUrl);
    assert.equal(missing.headers.get('cache-control'), 'no-store', missingUrl);
    await missing.text();
  }
});

test('second handpainted batch has only its three spells and serves the exact registered stages and images', async t => {
  const { resources, stages } = require('../games/wizard/public/handpainted-expansion-index');
  const originals = require('../games/wizard/public/handpainted-samples-index').resources;
  const { decode } = require('../games/wizard/public/resource-codec');
  const { decodeRgba } = require('../tools/wizard-art/frame-dictionary');
  const { buildSpell } = require('../tools/wizard-art/build-repair-samples');
  const publicRoot = path.join(__dirname, '../games/wizard/public');
  assert.notEqual(resources.version, originals.version);
  assert.deepEqual(Object.keys(resources.groups).sort(), ['cleave', 'dispel', 'petrify']
    .map(spell => 'handpainted-spell-' + spell));
  assert.deepEqual(Object.keys(stages.groups).sort(), Object.keys(resources.groups).sort());
  assert.deepEqual(resources.staticImages, {});
  const app = await startApp(t);
  async function fetchRegistered(spec, contentType, cacheControl = 'no-store') {
    const response = await fetch(app.base + spec.url);
    assert.equal(response.status, 200, spec.url);
    assert.match(response.headers.get('content-type'), contentType);
    assert.equal(response.headers.get('cache-control'), cacheControl);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, spec.fileBytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), spec.sha256);
    return bytes;
  }
  for (const [group, spec] of Object.entries(resources.groups)) {
    const full = decode(JSON.parse(await fetchRegistered(spec, /application\/json/)));
    assert.equal(full.artStyle, 'handpainted');
    const spell = group.slice('handpainted-spell-'.length);
    const { crops, calibration } = buildSpell(spell);
    assert.deepEqual(calibration, require('../tools/wizard-art/handpainted-repair/skills/' + spell + '/calibration.json'));
    const pages = new Map(full.pages.map(page => [page.id, page]));
    assert.equal(Object.keys(full.frames).length, crops.size);
    for (const [id, crop] of crops) {
      const frame = full.frames[id];
      const page = pages.get(frame.page);
      const location = path.join(publicRoot, page.url.slice('/games/wizard/'.length));
      const image = decodeRgba(fs.readFileSync(location));
      assert.deepEqual(frame.rect, [0, 0, crop.width, crop.height], id);
      assert.ok(image.rgba.equals(crop.pixels), id + ' differs from the native artwork');
    }
    for (const [phase, stage] of Object.entries(stages.groups[group].stages)) {
      const single = decode(JSON.parse(await fetchRegistered(stage, /application\/json/)));
      assert.equal(single.audit.stage, phase);
      assert.deepEqual(single.clips[phase], full.clips[phase]);
    }
    await fetchRegistered(full.pages[0], /image\/png/, 'private, max-age=300');
  }
  const prefix = '/games/wizard/resources/' + resources.version;
  assert.equal((await fetch(app.base + prefix + '/groups/handpainted-spell-stun.json')).status, 404);
  assert.equal((await fetch(app.base + prefix + '/audit/handpainted-spell-cleave.json')).status, 404);
  assert.equal((await fetch(app.base + '/games/wizard/resources/' + stages.pack)).status, 404);
  await fetchRegistered(originals.groups['handpainted-spell-stun'], /application\/json/);
});
