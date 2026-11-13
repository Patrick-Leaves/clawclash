'use strict';

// Build the first full-motion wizard atlas from the editable layered source.
// The generated runtime files are deterministic for a fixed source revision.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { encodePng } = require('../../games/wizard/pixel_validate');
const Source = require('./motion-source');

const root = path.join(__dirname, '..', '..');
const spriteDir = path.join(root, 'games', 'wizard', 'public', 'sprites');
const previewDir = path.join(root, 'QA', '巫师动作样例_2026-11-12');
const PAGE_SIZE = 1024;
const CELL_SIZE = 128;
const COLUMNS = PAGE_SIZE / CELL_SIZE;
const ROWS = PAGE_SIZE / CELL_SIZE;
const FRAMES_PER_PAGE = COLUMNS * ROWS;
const REVISION = 'wizard-01-motion-2026-11-13-collapse-1';
const SIDES = ['right', 'left'];
const DIRECTIONS = ['forward', 'back', 'far', 'near'];
const AIMS = ['up', 'up-mid', 'flat', 'down-mid', 'down'];

function frameCount(name) {
  if (name === 'idle.right' || name === 'idle.left') return 6;
  if (name.startsWith('move.forward.')) return 10;
  if (name.startsWith('move.')) return 8;
  if (name === 'defeated.right' || name === 'defeated.left') return 7;
  if (name === 'guard.right' || name === 'guard.left') return 5;
  if (name.startsWith('cast.move.')) return 6;
  return name.startsWith('cast.') ? 5 : 4;
}

function clipsForSide(side) {
  const names = [];
  for (const name of ['idle', 'start', 'stop', 'hurt.light', 'hurt.heavy', 'interrupt', 'guard', 'defeated']) {
    names.push(`${name}.${side}`);
  }
  for (const direction of DIRECTIONS) {
    names.push(`move.${direction}.${side}`);
    for (const aim of AIMS) names.push(`cast.move.${direction}.${side}.${aim}`);
  }
  for (const stage of ['prepare', 'hold', 'release', 'recover']) {
    for (const aim of AIMS) names.push(`cast.${stage}.${side}.${aim}`);
  }
  return names;
}

function aimOf(name) {
  const aim = name.split('.').at(-1);
  return AIMS.includes(aim) ? aim : 'flat';
}

function clipSpec(name) {
  const count = frameCount(name);
  const actionParts = name.split('.');
  const side = actionParts.at(-1) === 'left' || actionParts.at(-1) === 'right'
    ? actionParts.at(-1)
    : actionParts.includes('left') ? 'left' : 'right';
  const action = name.replace(new RegExp(`\\.${side}(?:\\.[^.]+)?$`), '');
  const frames = [];
  for (let index = 0; index < count; index++) {
    const pose = Source.poseFor(action, index, count, aimOf(name));
    const rendered = Source.renderPose(pose, side);
    frames.push({ index, rendered });
  }
  return { name, side, action, frames, count };
}

function copyCell(page, frame, cell) {
  const column = cell % COLUMNS;
  const row = Math.floor(cell / COLUMNS);
  const cellX = column * CELL_SIZE;
  const cellY = row * CELL_SIZE;
  for (let y = 0; y < CELL_SIZE; y++) {
    frame.rgba.copy(
      page,
      ((cellY + y) * PAGE_SIZE + cellX) * 4,
      y * CELL_SIZE * 4,
      (y + 1) * CELL_SIZE * 4,
    );
  }
  return [cellX, cellY, CELL_SIZE, CELL_SIZE];
}

const specs = [];
for (const side of SIDES) {
  for (const name of clipsForSide(side)) specs.push(clipSpec(name));
}

const totalFrames = specs.reduce((sum, clip) => sum + clip.count, 0);
const pageCount = Math.ceil(totalFrames / FRAMES_PER_PAGE);
const pages = Array.from({ length: pageCount }, (_, index) => ({
  id: `p${index}`,
  buffer: Buffer.alloc(PAGE_SIZE * PAGE_SIZE * 4),
  used: 0,
}));
const frames = {};
const clips = {};
let frameNumber = 0;

for (const clip of specs) {
  const refs = [];
  for (const frame of clip.frames) {
    const page = pages[Math.floor(frameNumber / FRAMES_PER_PAGE)];
    const cell = page.used++;
    if (cell >= FRAMES_PER_PAGE) throw new Error('Motion atlas page overflow');
    const id = `${clip.side}-${String(frameNumber).padStart(4, '0')}`;
    const rect = copyCell(page.buffer, frame.rendered, cell);
    frames[id] = {
      page: page.id,
      rect,
      trim: [0, 0, CELL_SIZE, CELL_SIZE],
      sockets: Object.fromEntries(Object.entries(frame.rendered.sockets).map(([key, point]) => [key, point.slice()])),
    };
    refs.push({ id, durationMs: 50 });
    frameNumber++;
  }
  const isLoop = /^(idle\.|move\.|cast\.hold\.|cast\.move\.)/.test(clip.name);
  const entry = { loop: isLoop, frames: refs };
  if (clip.name.startsWith('move.') || clip.name.startsWith('cast.move.')) entry.cycleDistance = 0.9;
  if (isLoop) entry.loopRange = [0, refs.length - 1];
  if (clip.name.startsWith('cast.release.')) entry.markers = { release: 50 };
  if (clip.name.startsWith('cast.prepare.')) entry.markers = { prepare: 100 };
  clips[clip.name] = entry;
}

fs.mkdirSync(spriteDir, { recursive: true });
fs.mkdirSync(previewDir, { recursive: true });
const runtimePages = pages.map(page => {
  const file = `wizard-01-motion-v1-${page.id}.png`;
  const output = path.join(spriteDir, file);
  fs.writeFileSync(output, encodePng(PAGE_SIZE, PAGE_SIZE, page.buffer));
  return {
    id: page.id,
    url: `/games/wizard/sprites/${file}?v=${REVISION}`,
    size: [PAGE_SIZE, PAGE_SIZE],
    sha256: crypto.createHash('sha256').update(page.buffer).digest('hex'),
  };
});

const manifest = {
  schemaVersion: 1,
  assetRevision: REVISION,
  sourceSize: Source.sourceSize,
  rootAnchor: Source.rootAnchor,
  capabilities: { fullMotion: true, sides: SIDES.slice(), aims: AIMS.slice() },
  pages: runtimePages,
  frames,
  clips,
};

const moduleSource = `'use strict';
// Generated by tools/wizard-art/build-motion.js. Edit motion-source.js instead.
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.WizardMotion = value;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  return ${JSON.stringify({ presets: { 1: manifest }, manifestForPreset(preset) { return this.presets[preset] || null; } }, null, 2)};
}));
`;
const manifestFile = path.join(root, 'games', 'wizard', 'public', 'motion.js');
fs.writeFileSync(manifestFile, moduleSource);

// Contact sheet is a visual inspection aid, not a runtime dependency.
const contactColumns = 7;
const sampleNames = [
  'idle.right',
  'move.forward.right',
  'cast.prepare.right.up-mid',
  'cast.hold.right.flat',
  'cast.release.right.down-mid',
  'defeated.right',
  'defeated.left',
];
const contactRows = sampleNames.length;
const contact = Buffer.alloc(contactColumns * CELL_SIZE * contactRows * CELL_SIZE * 4);
for (let row = 0; row < contactRows; row++) {
  const sample = specs.find(clip => clip.name === sampleNames[row]);
  for (let column = 0; column < contactColumns; column++) {
    const sourceFrame = sample.frames[Math.round(column * (sample.count - 1) / (contactColumns - 1))];
    for (let y = 0; y < CELL_SIZE; y++) {
      sourceFrame.rendered.rgba.copy(
        contact,
        ((row * CELL_SIZE + y) * contactColumns * CELL_SIZE + column * CELL_SIZE) * 4,
        y * CELL_SIZE * 4,
        (y + 1) * CELL_SIZE * 4,
      );
    }
  }
}
fs.writeFileSync(
  path.join(previewDir, 'motion-contact-sheet.png'),
  encodePng(contactColumns * CELL_SIZE, contactRows * CELL_SIZE, contact),
);

const stats = {
  revision: REVISION,
  clips: Object.keys(clips).length,
  frames: Object.keys(frames).length,
  pages: runtimePages.length,
  decodedBytes: runtimePages.length * PAGE_SIZE * PAGE_SIZE * 4,
  sourceBytes: runtimePages.reduce((sum, page) => sum + fs.statSync(path.join(spriteDir, page.url.split('/').pop().split('?')[0])).size, 0),
};
fs.writeFileSync(path.join(previewDir, 'motion-build.json'), JSON.stringify(stats, null, 2) + '\n');
console.log(JSON.stringify(stats, null, 2));
