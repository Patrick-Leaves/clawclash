'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { startApp } = require('./helpers/app');
const index = require('../games/wizard/public/resource-index');
const codec = require('../games/wizard/public/resource-codec');
const visual = require('../games/wizard/public/visual');
const publicRoot = path.resolve(__dirname, '../games/wizard/public');
const indexFile = 'stage-index.js';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function registered() {
  const filename = path.join(publicRoot, indexFile);
  assert.ok(fs.existsSync(filename), 'candidate stage index must exist');
  return require(filename);
}

test('all registered spell and guardian stages preserve exactly their timings, logical frames, geometry and original PNG descriptors', () => {
  const sidecar = registered();
  assert.equal(sidecar.version, index.version);
  const groupIds = Object.keys(index.groups).filter(id => !id.includes('-wizard-'));
  assert.deepEqual(Object.keys(sidecar.groups).sort(), groupIds.sort());
  const pack = fs.readFileSync(path.join(publicRoot, 'resources', sidecar.pack));
  assert.equal(sidecar.pack, 'stages-v1-' + hash(pack) + '.pack');
  let offset = 0, stages = 0;
  for (const [id, group] of Object.entries(sidecar.groups)) {
    const full = codec.decode(require(path.join(publicRoot, 'resources', index.version, 'groups', id + '.json')));
    assert.deepEqual(Object.keys(group.stages), Object.keys(full.clips));
    const { pages, frames, clips, audit, ...header } = full;
    const allStageFrames = new Set(), allStagePages = new Set();
    if (id.includes('-guardian-')) {
      const px = full.pixelsPerUnit || 1, [rootX, rootY] = full.rootAnchor;
      const rects = Object.values(frames).map(f => f.trim).filter(r => r[2] > 1 || r[3] > 1);
      assert.deepEqual(group.bodyBounds, {
        left: Math.min(...rects.map(r => r[0] - rootX)) / px,
        top: Math.min(...rects.map(r => r[1] - rootY)) / px,
        right: Math.max(...rects.map(r => r[0] + r[2] - rootX)) / px,
        bottom: Math.max(...rects.map(r => r[1] + r[3] - rootY)) / px,
      });
    }
    for (const [name, descriptor] of Object.entries(group.stages)) {
      stages++;
      assert.equal(descriptor.offset, offset);
      const bytes = pack.subarray(offset, offset += descriptor.fileBytes);
      assert.equal(hash(bytes), descriptor.sha256);
      assert.equal(descriptor.inputBound, 3 * bytes.length + 65536);
      assert.ok(descriptor.inputBound <= 2097152);
      assert.ok(descriptor.metadataBounds.constructionBytes > descriptor.metadataBounds.retainedBytes);
      const stage = codec.decode(JSON.parse(bytes));
      visual.validateMotionManifest(stage);
      for (const id of Object.keys(stage.frames)) allStageFrames.add(id);
      for (const page of stage.pages) allStagePages.add(page.id);
      const needed = new Set(clips[name].frames.map(ref => ref.id));
      const expectedFrames = Object.fromEntries(Object.entries(frames).filter(([key]) => needed.has(key)));
      const pageIds = new Set(Object.values(expectedFrames).map(frame => frame.page));
      assert.deepEqual(stage, { ...header, pages: pages.filter(p => pageIds.has(p.id)),
        frames: expectedFrames, clips: { [name]: clips[name] },
        audit: { ...audit, stage: name, originalFrameCount: needed.size } });
    }
    assert.deepEqual(allStageFrames, new Set(Object.keys(frames)), id + ' lost a logical frame');
    assert.deepEqual(allStagePages, new Set(pages.map(page => page.id)), id + ' lost a PNG reference');
  }
  assert.equal(stages, 182);
  assert.equal(offset, pack.length);
  assert.ok(sidecar.metadataBounds.indexBytes > 0);
});

test('offline stage build is reproducible, refuses unknown outputs and directory links before writing anything', t => {
  assert.ok(fs.existsSync(path.resolve(__dirname, '../tools/wizard-art/build-stage-resources.js')), 'offline stage builder required');
  const { buildStages } = require('../tools/wizard-art/build-stage-resources');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-stage-build-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const outputRoot = path.join(parent, 'output');
  fs.mkdirSync(outputRoot);
  const file = path.join(outputRoot, indexFile);
  fs.writeFileSync(file, 'unknown');
  assert.throws(() => buildStages({outputRoot}), /conflict/i);
  assert.deepEqual(fs.readdirSync(outputRoot), [indexFile]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'unknown');
  const clean = path.join(parent, 'clean');
  fs.mkdirSync(clean);
  const alias = path.join(parent, 'alias');
  fs.symlinkSync(clean, alias, 'junction');
  assert.throws(() => buildStages({outputRoot: alias}), /unsafe|link/i);
  assert.deepEqual(fs.readdirSync(clean), []);
  buildStages({outputRoot: clean});
  buildStages({outputRoot: clean});
  assert.deepEqual(fs.readFileSync(path.join(clean, indexFile)), fs.readFileSync(path.join(publicRoot, indexFile)));
  const groups = registered(), pack = path.join('resources', groups.pack);
  assert.deepEqual(fs.readFileSync(path.join(clean, pack)), fs.readFileSync(path.join(publicRoot, pack)));
});

test('HTTP serves only the registered individual stage bytes, with the declared digest and size', async t => {
  const map = registered(), app = await startApp(t);
  const spec = map.groups['handpainted-guardian-deer'].stages.intercept;
  const res = await fetch(app.base + spec.url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.equal(Number(res.headers.get('content-length')), spec.fileBytes);
  assert.equal(hash(Buffer.from(await res.arrayBuffer())), spec.sha256);
  for (const url of [spec.url.replace(index.version,'unknown'), spec.url.replace('intercept.json','unknown.json'),
    spec.url.replace('intercept.json','%69ntercept.json'), '/games/wizard/resources/' + map.pack]) {
    assert.equal((await fetch(app.base + url)).status, 404, url);
  }
  assert.equal((await fetch(app.base + spec.url, {method: 'POST'})).status, 404);
});
