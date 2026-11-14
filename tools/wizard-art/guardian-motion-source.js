'use strict';

// Six independently textured beasts retain their original anatomy. Native pixel
// parts articulate in the offline bake, while stage ages remain runtime inputs.
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../../games/wizard/pixel_validate');
const ids = ['deer', 'wolf', 'fox', 'owl', 'hare', 'otter'];
const textures = new Map();
const species = {
  deer: { head: [31, 16], tail: [13, 20], stride: 0.9, lean: -0.12 },
  wolf: { head: [30, 17], tail: [13, 20], stride: 1.25, lean: -0.18 },
  fox: { head: [30, 17], tail: [13, 20], stride: 1.05, lean: -0.08 },
  owl: { head: [25, 16], tail: [25, 24], stride: 0.8, lean: -0.24 },
  hare: { head: [31, 16], tail: [14, 20], stride: 1.7, lean: -0.18 },
  otter: { head: [31, 18], tail: [13, 20], stride: 0.75, lean: -0.06 },
};
function textureFor(id) {
  if (!ids.includes(id)) throw new RangeError('Unknown guardian');
  if (!textures.has(id)) textures.set(id, parsePng(fs.readFileSync(path.join(__dirname, `../../games/wizard/public/sprites/guardian-${id}.png`))));
  return textures.get(id);
}
function rotate(point, pivot, angle) {
  const x = point[0] - pivot[0], y = point[1] - pivot[1];
  return [pivot[0] + x * Math.cos(angle) - y * Math.sin(angle), pivot[1] + x * Math.sin(angle) + y * Math.cos(angle)];
}
function partFor(id, x, y) {
  if (id === 'owl') {
    if (x < 20 && y >= 13) return 'wingNear';
    if (x > 29 && y >= 13) return 'wingFar';
    return y < 18 ? 'head' : 'body';
  }
  if (x < 14 && y > 9 && y < 27) return 'tail';
  if (x >= 27 && y < 21) return 'head';
  if (y >= 23) return x < 23 ? 'legNear' : 'legFar';
  return 'body';
}
function renderFrame(id, state, index, count) {
  if (!['form', 'guard', 'intercept', 'charge', 'end'].includes(state)) throw new RangeError('Unknown guardian stage');
  const texture = textureFor(id), spec = species[id];
  const rgba = Buffer.alloc(96 * 64 * 4);
  const t = index / Math.max(1, count - 1);
  const phase = index / count * Math.PI * 2;
  const rushing = state === 'charge';
  const intercept = state === 'intercept' ? Math.sin(t * Math.PI) : 0;
  const stride = Math.sin(phase) * spec.stride;
  const bob = state === 'guard' ? Math.sin(phase) * 1.3 : rushing ? -Math.abs(Math.sin(phase)) * (id === 'hare' ? 4 : 2) : 0;
  function transform(point, part) {
    let result = point.slice();
    if (part === 'head') result = rotate(result, spec.head, rushing ? spec.lean : Math.sin(phase + 0.6) * 0.06 - intercept * 0.15);
    if (part === 'tail') result = rotate(result, spec.tail, Math.sin(phase - 0.5) * (id === 'fox' ? 0.35 : 0.2));
    if (part === 'legNear') result = rotate(result, [17, 23], stride * (rushing ? 0.8 : 0.25));
    if (part === 'legFar') result = rotate(result, [28, 23], -stride * (rushing ? 0.8 : 0.25));
    if (part.startsWith('wing')) {
      const near = part === 'wingNear';
      result = rotate(result, [near ? 20 : 30, 17], (near ? 1 : -1) * (Math.sin(phase) * (rushing ? 0.35 : 0.65) + intercept * 0.3));
    }
    if (id === 'otter') result[1] += Math.sin(phase + point[0] * 0.18) * (rushing ? 1.6 : 0.6);
    result[0] += intercept * (part === 'head' ? 5 : 3);
    result[1] += bob;
    if (rushing && id !== 'owl') result = rotate(result, [24, 22], spec.lean);
    return [24 + result[0], 24 + result[1]];
  }
  for (let y = 0; y < 32; y++) for (let x = 0; x < 48; x++) {
    const from = (y * texture.width + x) * 4;
    if (!texture.rgba[from + 3]) continue;
    const noise = ((Math.floor(x / 2) * 37 + Math.floor(y / 2) * 19 + ids.indexOf(id) * 11) % 31) / 31;
    const threshold = (x / 48 * 0.35 + y / 32 * 0.25 + noise * 0.4);
    if (state === 'form' && threshold > t) continue;
    if (state === 'end' && threshold < t) continue;
    const part = partFor(id, x, y);
    for (const sy of [0.2, 0.7]) for (const sx of [0.2, 0.7]) {
      const at = transform([x + sx, y + sy], part);
      if (state === 'form') { at[0] += (1 - t) * (noise - 0.5) * 8; at[1] -= (1 - t) * noise * 7; }
      if (state === 'end') { at[0] += t * (noise - 0.5) * 12; at[1] -= t * noise * 10; }
      const [xx, yy] = at.map(Math.floor);
      if (xx < 0 || yy < 0 || xx >= 96 || yy >= 64) throw new RangeError(`Guardian source outside canvas ${id} ${state}`);
      texture.rgba.copy(rgba, (yy * 96 + xx) * 4, from, from + 4);
      if (intercept > 0.5 && (x + y + index) % 4 === 0) rgba.set([255, 255, 255, 255], (yy * 96 + xx) * 4);
    }
  }
  const socket = (p, part) => transform(p, part).map(Math.round);
  return { width: 96, height: 64, rgba, sockets: {
    bodyCenter: socket([24, 20], 'body'), head: socket(spec.head, 'head'), contact: socket([40, 16], 'head'),
    footNear: socket([16, 28], 'legNear'), footFar: socket([28, 28], 'legFar'),
    wingNear: socket([10, 18], 'wingNear'), wingFar: socket([38, 18], 'wingFar'),
  } };
}
module.exports = { ids, species, sourceSize: [96, 64], rootAnchor: [48, 52], renderFrame };
