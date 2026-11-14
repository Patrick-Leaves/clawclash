'use strict';

// Deterministic full-identity bake. Cropping and exact-pixel deduplication only
// affect storage. All source coordinates and per-frame sockets remain intact.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { encodePng } = require('../../games/wizard/pixel_validate');
const Source = require('./motion-source');
const Guardian = require('./guardian-motion-source');
const root = path.join(__dirname, '..', '..');
const spriteDir = path.join(root, 'games/wizard/public/sprites');
const previewDir = path.join(root, 'QA/巫师全量动作素材_2026-11-13');
const REVISION = 'wizard-full-motion-2026-11-13-v1';
const SIDES = ['right', 'left'];
const DIRECTIONS = ['forward', 'back', 'far', 'near'];
const AIMS = ['up', 'up-mid', 'flat', 'down-mid', 'down'];
const STAGES = ['prepare', 'hold', 'release', 'recover'];
const WIZARD_SOCKETS = ['wandTip', 'hand', 'handFar', 'hitCenter', 'footNear', 'footFar', 'robeHem'];
const GUARDIAN_SOCKETS = ['bodyCenter', 'head', 'contact', 'footNear', 'footFar', 'wingNear', 'wingFar'];
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function frameCount(name) {
  if (name.startsWith('idle.')) return 6;
  if (name.startsWith('move.forward.')) return 10;
  if (name.startsWith('move.')) return 8;
  if (name.startsWith('defeated.')) return 7;
  if (name.startsWith('guard.')) return 5;
  if (name.startsWith('cast.move.')) return 6;
  if (/^(stun|petrify|hang|dance|disarm)\./.test(name)) return 6;
  return name.startsWith('cast.') ? 5 : 4;
}
function wizardSpecs() {
  const specs = [];
  for (const side of SIDES) {
    const names = ['idle', 'start', 'stop', 'hurt.light', 'hurt.heavy', 'interrupt', 'guard', 'defeated', 'stun', 'petrify', 'hang', 'dance', 'disarm'].map(name => `${name}.${side}`);
    for (const direction of DIRECTIONS) {
      names.push(`move.${direction}.${side}`);
      for (const aim of AIMS) {
        names.push(`cast.move.${direction}.${side}.${aim}`);
        for (const stage of STAGES) names.push(`cast.move.${stage}.${direction}.${side}.${aim}`);
      }
    }
    for (const stage of STAGES) for (const aim of AIMS) names.push(`cast.${stage}.${side}.${aim}`);
    for (const name of names) {
      const aim = AIMS.includes(name.split('.').at(-1)) ? name.split('.').at(-1) : 'flat';
      const action = name.replace(new RegExp(`\\.${side}(?:\\.[^.]+)?$`), '');
      const loop = /^(idle\.|move\.|cast\.hold\.|stun\.|petrify\.|hang\.|dance\.|disarm\.|cast\.move\.(?!(prepare|release|recover)\.))/.test(name);
      specs.push({ name, side, aim, action, count: frameCount(name), loop });
    }
  }
  return specs;
}
function clipTable(specs) {
  const clips = {};
  let next = 0;
  for (const spec of specs) {
    const frames = Array.from({ length: spec.count }, () => ({ id: `f${next++}`, durationMs: 50 }));
    const clip = { loop: spec.loop, frames };
    if (spec.loop) clip.loopRange = [0, frames.length - 1];
    if (spec.name.startsWith('move.') || spec.name.startsWith('cast.move.')) clip.cycleDistance = 0.9;
    if (spec.name.startsWith('cast.release.') || spec.name.startsWith('cast.move.release.')) clip.markers = { release: 50 };
    if (spec.name.startsWith('cast.prepare.') || spec.name.startsWith('cast.move.prepare.')) clip.markers = { prepare: 100 };
    clips[spec.name] = clip;
  }
  return clips;
}
function trimFrame(frame) {
  let minX = frame.width, minY = frame.height, maxX = -1, maxY = -1;
  for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
    if (!frame.rgba[(y * frame.width + x) * 4 + 3]) continue;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (maxX < 0) return { rgba: Buffer.alloc(4), trim: [0, 0, 1, 1], width: 1, height: 1 };
  const width = maxX - minX + 1, height = maxY - minY + 1;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) frame.rgba.copy(rgba, y * width * 4, ((minY + y) * frame.width + minX) * 4, ((minY + y) * frame.width + minX + width) * 4);
  return { rgba, trim: [minX, minY, width, height], width, height };
}
function pack(unique) {
  const pages = [];
  for (const frame of [...unique].sort((a, b) => b.height - a.height || b.width - a.width || a.ordinal - b.ordinal)) {
    const width = frame.width + 4, height = frame.height + 4;
    let location;
    for (const page of pages) {
      const shelf = page.shelves.find(row => height <= row.height && row.x + width <= 1024);
      if (shelf) { location = { page, x: shelf.x, y: shelf.y }; shelf.x += width; break; }
      const y = page.shelves.reduce((sum, row) => sum + row.height, 0);
      if (y + height <= 1024) { page.shelves.push({ x: width, y, height }); location = { page, x: 0, y }; break; }
    }
    if (!location) {
      const page = { id: `p${pages.length}`, shelves: [{ x: width, y: 0, height }], frames: [] };
      pages.push(page); location = { page, x: 0, y: 0 };
    }
    frame.page = location.page.id;
    frame.rect = [location.x + 2, location.y + 2, frame.width, frame.height];
    location.page.frames.push(frame);
  }
  return pages;
}
function buildManifest(id, specs, sourceSize, rootAnchor, socketNames, render, identity) {
  const clips = clipTable(specs), frames = {}, unique = [], byHash = new Map();
  let index = 0;
  for (const spec of specs) for (let local = 0; local < spec.count; local++) {
    const rendered = render(spec, local);
    const cropped = trimFrame(rendered);
    const mirror = spec.side === 'left';
    if (mirror) {
      const reversed = Buffer.alloc(cropped.rgba.length);
      for (let y = 0; y < cropped.height; y++) for (let x = 0; x < cropped.width; x++) {
        const from = (y * cropped.width + x) * 4;
        cropped.rgba.copy(reversed, (y * cropped.width + cropped.width - 1 - x) * 4, from, from + 4);
      }
      cropped.rgba = reversed;
    }
    const hash = `${cropped.width}x${cropped.height}/${digest(cropped.rgba)}`;
    let packed = byHash.get(hash);
    if (!packed) { packed = { ...cropped, ordinal: index }; byHash.set(hash, packed); unique.push(packed); }
    frames[`f${index++}`] = { packed, trim: cropped.trim, sockets: rendered.sockets, mirror };
  }
  const pages = pack(unique).map(page => {
    const width = Math.ceil(Math.max(...page.shelves.map(row => row.x)) / 16) * 16;
    const height = Math.ceil(page.shelves.reduce((sum, row) => sum + row.height, 0) / 16) * 16;
    const rgba = Buffer.alloc(width * height * 4);
    for (const frame of page.frames) {
      const [x, y] = frame.rect;
      for (let row = 0; row < frame.height; row++) frame.rgba.copy(rgba, ((y + row) * width + x) * 4, row * frame.width * 4, (row + 1) * frame.width * 4);
    }
    const file = `${id}-motion-v2-${page.id}.png`;
    fs.writeFileSync(path.join(spriteDir, file), encodePng(width, height, rgba));
    return { id: page.id, url: `/games/wizard/sprites/${file}?v=${REVISION}`, size: [width, height], sha256: digest(rgba) };
  });
  for (const frame of Object.values(frames)) { frame.page = frame.packed.page; frame.rect = frame.packed.rect; delete frame.packed; }
  const bytes = Buffer.alloc(index * (9 + socketNames.length * 2));
  let at = 0;
  for (const frame of Object.values(frames)) {
    bytes.writeUInt8(pages.findIndex(page => page.id === frame.page) + (frame.mirror ? 128 : 0), at++);
    bytes.writeUInt16LE(frame.rect[0], at); at += 2;
    bytes.writeUInt16LE(frame.rect[1], at); at += 2;
    for (const value of [frame.rect[2], frame.rect[3], frame.trim[0], frame.trim[1]]) bytes.writeUInt8(value, at++);
    for (const name of socketNames) for (const value of frame.sockets[name]) bytes.writeUInt8(value, at++);
  }
  return { compact: { sourceSize, rootAnchor, pages, identity, data: bytes.toString('base64') },
    stats: { identity, clips: specs.length, frames: index, uniqueFrames: unique.length, pages: pages.length,
      decodedBytes: pages.reduce((sum, page) => sum + page.size[0] * page.size[1] * 4, 0),
      sourceBytes: pages.reduce((sum, page) => sum + fs.statSync(path.join(spriteDir, page.url.split('/').pop().split('?')[0])).size, 0) } };
}
function contactSheet(id, specs, render, sourceSize) {
  const [width, height] = sourceSize;
  const columns = width > 128 ? 4 : 7;
  const rgba = Buffer.alloc(columns * width * specs.length * height * 4);
  specs.forEach((spec, row) => {
    for (let column = 0; column < columns; column++) {
      const frame = render(spec, Math.round(column * (spec.count - 1) / (columns - 1)));
      for (let y = 0; y < height; y++) frame.rgba.copy(rgba, ((row * height + y) * columns * width + column * width) * 4, y * width * 4, (y + 1) * width * 4);
    }
  });
  fs.writeFileSync(path.join(previewDir, `${id}-contact-sheet.png`), encodePng(columns * width, specs.length * height, rgba));
}
function updateBudgetStats(stats) {
  if (!stats) stats = JSON.parse(fs.readFileSync(path.join(previewDir, 'motion-build.json'), 'utf8'));
  const effectFile = path.join(root, 'games/wizard/public/effects.js');
  if (fs.existsSync(effectFile)) {
    const effects = require(effectFile).spells;
    const decoded = manifest => manifest.pages.reduce((sum, page) => sum + page.size[0] * page.size[1] * 4, 0);
    const skills = Object.values(effects).map(decoded).sort((a, b) => b - a);
    const beasts = Object.values(stats.guardians).map(item => item.decodedBytes).sort((a, b) => b - a);
    const skillBytes = skills.slice(0, 12).reduce((sum, bytes) => sum + bytes, 0);
    const guardianBytes = beasts[0] + beasts[1];
    const formalFireballBytes = 512 * 64 * 4 + 576 * 96 * 4;
    stats.measuredCombinationUpperBound = { equippedSpellLimit: 12, spellBytes: skillBytes, guardianBytes,
      formalFireballBytes, decodedAndVariantBytes: stats.worstDistinctWizardPairBytes + skillBytes + guardianBytes
        + formalFireballBytes + stats.budget.sceneBytes + stats.budget.variantReserveBytes };
    if (stats.measuredCombinationUpperBound.decodedAndVariantBytes > stats.budget.compactBytes) throw new Error('Actual skill and character combination exceeds compact budget');
  }
  fs.writeFileSync(path.join(previewDir, 'motion-build.json'), JSON.stringify(stats, null, 2) + '\n');
  return stats;
}
function build() {
  fs.mkdirSync(spriteDir, { recursive: true });
  fs.mkdirSync(previewDir, { recursive: true });
  const specs = wizardSpecs();
  const wizardClips = clipTable(specs);
  const guardianSpecs = ['form', 'guard', 'intercept', 'charge', 'end'].map(name => ({ name, count: 8, loop: name === 'guard' || name === 'charge' }));
  const guardianClips = clipTable(guardianSpecs);
  const presets = {}, guardians = {}, stats = { revision: REVISION, presets: {}, guardians: {} };
  for (let preset = 1; preset <= 12; preset++) {
    const source = Source.forPreset(preset);
    const id = `wizard-${String(preset).padStart(2, '0')}`;
    const render = (spec, index) => source.renderPose(source.poseFor(spec.action, index, spec.count, spec.aim), spec.side);
    const result = buildManifest(id, specs, source.sourceSize, source.rootAnchor, WIZARD_SOCKETS, render, source.identity);
    presets[preset] = result.compact; stats.presets[preset] = result.stats;
    const names = ['idle.right', 'move.forward.right', 'cast.prepare.right.up-mid', 'cast.release.right.down-mid', 'cast.move.release.forward.right.flat', 'dance.right', 'disarm.right', 'defeated.right', 'defeated.left'];
    contactSheet(id, names.map(name => specs.find(spec => spec.name === name)), render, source.sourceSize);
    console.log(`${id}: ${result.stats.frames} frames, ${result.stats.uniqueFrames} unique, ${(result.stats.decodedBytes / 1024 / 1024).toFixed(2)} MiB`);
  }
  for (const id of Guardian.ids) {
    const render = (spec, index) => Guardian.renderFrame(id, spec.name, index, spec.count);
    const identity = { guardian: id, textureFile: `guardian-${id}.png`, nativeSize: [48, 32], detail: 'original-species-layered' };
    const result = buildManifest(`guardian-${id}`, guardianSpecs, Guardian.sourceSize, Guardian.rootAnchor, GUARDIAN_SOCKETS, render, identity);
    guardians[id] = result.compact; stats.guardians[id] = result.stats;
    contactSheet(`guardian-${id}`, guardianSpecs, render, Guardian.sourceSize);
  }
  const payload = { revision: REVISION, wizardClips, guardianClips, wizardSockets: WIZARD_SOCKETS, guardianSockets: GUARDIAN_SOCKETS, presets, guardians };
  const moduleSource = `'use strict';
// Generated by tools/wizard-art/build-motion.js. Compact metadata expands lazily
// into the unchanged public motion contract. Shared clips hold timing once.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.WizardMotion = factory(root);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const source = ${JSON.stringify(payload)};
  function collection(records, clips, sockets) {
    const output = {};
    for (const key of Object.keys(records)) {
      let cached;
      Object.defineProperty(output, key, { enumerable: true, get() {
        if (cached) return cached;
        const record = records[key];
        const data = root.atob(record.data);
        const frames = {};
        let at = 0, index = 0;
        const byte = () => data.charCodeAt(at++);
        const word = () => byte() + byte() * 256;
        while (at < data.length) {
          const flags = byte();
          const page = record.pages[flags & 127].id;
          const x = word(), y = word();
          const width = byte(), height = byte(), tx = byte(), ty = byte();
          const points = {};
          for (const name of sockets) points[name] = [byte(), byte()];
          frames['f' + index++] = { page, rect: [x, y, width, height], trim: [tx, ty, width, height], sockets: points, mirror: !!(flags & 128) };
        }
        cached = { schemaVersion: 1, assetRevision: source.revision, sourceSize: record.sourceSize, rootAnchor: record.rootAnchor,
          pages: record.pages, frames, clips, identity: record.identity,
          capabilities: { fullMotion: true, sides: ['right', 'left'], aims: ['up', 'up-mid', 'flat', 'down-mid', 'down'] } };
        return cached;
      } });
    }
    return output;
  }
  return { presets: collection(source.presets, source.wizardClips, source.wizardSockets),
    guardians: collection(source.guardians, source.guardianClips, source.guardianSockets),
    manifestForPreset(preset) { return this.presets[preset] || null; } };
}));
`;
  fs.writeFileSync(path.join(root, 'games/wizard/public/motion.js'), moduleSource);
  stats.manifestBytes = Buffer.byteLength(moduleSource);
  const largest = Object.values(stats.presets).map(item => item.decodedBytes).sort((a, b) => b - a);
  stats.worstDistinctWizardPairBytes = largest[0] + largest[1];
  stats.budget = { compactBytes: 64 * 1024 * 1024, standardBytes: 96 * 1024 * 1024, variantReserveBytes: 2 * 1024 * 1024,
    sceneBytes: 640 * 360 * 4 * 4, skillReserveBytes: 12 * 1024 * 1024, guardianReserveBytes: 2 * 1024 * 1024 };
  stats.estimatedWorstMatchBytes = stats.worstDistinctWizardPairBytes + stats.budget.variantReserveBytes + stats.budget.sceneBytes + stats.budget.skillReserveBytes + stats.budget.guardianReserveBytes;
  if (stats.manifestBytes >= 1024 * 1024) throw new Error('Shared motion directory exceeds 1 MiB');
  if (stats.estimatedWorstMatchBytes > stats.budget.compactBytes) throw new Error('Expanded motion combination exceeds compact budget');
  updateBudgetStats(stats);
  console.log(JSON.stringify({ manifestBytes: stats.manifestBytes, worstWizardPairMiB: stats.worstDistinctWizardPairBytes / 1024 / 1024, estimatedMatchMiB: stats.estimatedWorstMatchBytes / 1024 / 1024 }, null, 2));
}
module.exports = { build, wizardSpecs, clipTable, trimFrame, pack, updateBudgetStats };
