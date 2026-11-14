'use strict';

// Each identity reads its own original pixels. Joint calibration is expressed in
// that source's native coordinates. Occluded joints are painted with its palette.
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../../games/wizard/pixel_validate');
const { WIZARDS } = require('./gen');
const cache = new Map();
const identitySpecs = {
  2: { nativeSize: [96, 96], scale: 1, headBottom: 32, pelvis: [48, 61], shoulderNear: [56, 38], elbowNear: [61, 43], handNear: [65, 47], shoulderFar: [43, 39], elbowFar: [38, 49], handFar: [40, 60], hipNear: [43, 73], hipFar: [54, 73], footNear: [41, 92], footFar: [58, 92], wandTip: [66, 28], wandBox: [62, 22, 9, 70], attachments: ['flameHat', 'wideCape', 'fireStaff'] },
  3: { attachments: ['leafHood', 'branchStaff'], staff: [27, 22, 27, 42] },
  4: { attachments: ['iceCrown', 'furCollar'] },
  5: { attachments: ['hood', 'faceScarf'], shortRobe: true },
  6: { attachments: ['roundCap', 'sunMedallion'] },
  7: { attachments: ['grayBeard', 'lightningBelt'], beard: true },
  8: { attachments: ['headWrap', 'shoulderScarf', 'backScroll'], backAccessory: [3, 22, 7, 15] },
  9: { attachments: ['shellHairClip', 'longHair', 'waveHem'] },
  10: { attachments: ['brassGoggles', 'toolPouch'], shortRobe: true, frontAccessory: [20, 30, 6, 7] },
  11: { attachments: ['catEars', 'tailBelt'], backAccessory: [3, 32, 7, 10] },
  12: { attachments: ['pumpkinMask', 'raggedCape'], headBottom: 26 },
};
const lowJoints = { nativeSize: [32, 48], scale: 2, headBottom: 25, pelvis: [16, 32], shoulderNear: [21, 27], elbowNear: [24, 30], handNear: [25, 34], shoulderFar: [12, 27], elbowFar: [10, 31], handFar: [10, 34], hipNear: [20, 36], hipFar: [12, 36], footNear: [20, 46], footFar: [12, 46], wandTip: [28, 41], wandBox: [26, 34, 5, 10] };
function contains(x, y, box) { return box && x >= box[0] && y >= box[1] && x < box[0] + box[2] && y < box[1] + box[3]; }
function rgba(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255]; }
function length(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }

function forPreset(preset, base) {
  if (cache.has(preset)) return cache.get(preset);
  if (!identitySpecs[preset]) throw new RangeError('Unknown motion identity');
  const spec = { ...lowJoints, ...identitySpecs[preset] };
  const filename = preset === 2 ? 'wizard-formal-02.png' : `wizard-${String(preset).padStart(2, '0')}.png`;
  const texture = parsePng(fs.readFileSync(path.join(__dirname, '../../games/wizard/public/sprites', filename)));
  const [width, height] = spec.nativeSize;
  const scale = spec.scale;
  const canvasSize = preset <= 3 ? 160 : 128;
  const margin = (canvasSize - 128) / 2;
  // A single whole-character scale keeps the original head/body proportions.
  const origin = preset === 2 ? [0, 0] : [16, 0];
  const point = p => [p[0] * scale + origin[0], p[1] * scale + origin[1]];
  const joints = Object.fromEntries(['pelvis', 'shoulderNear', 'elbowNear', 'handNear', 'shoulderFar', 'elbowFar', 'handFar', 'hipNear', 'hipFar', 'footNear', 'footFar', 'wandTip'].map(name => [name, point(spec[name])]));
  if (spec.staff) joints.wandTip = point(spec.staff.slice(0, 2));
  const layers = {};
  for (const name of ['headHat', 'torso', 'robe', 'upperArmNear', 'forearmNear', 'handNear', 'upperArmFar', 'forearmFar', 'handFar', 'wand', 'legNear', 'legFar', 'footNear', 'footFar', 'accessoryBack', 'accessoryFront']) layers[name] = [];
  const paint = (name, x, y, color) => layers[name].push({ at: point([x, y]), color });
  const palette = preset === 2 ? { body: [160, 48, 32, 255], shade: [80, 16, 32, 255], light: [224, 96, 32, 255], trim: [224, 160, 32, 255], skin: [224, 160, 128, 255] }
    : Object.fromEntries(['body', 'shade', 'light', 'trim'].map(name => [name, rgba(WIZARDS[preset - 1][name])]));
  palette.skin ||= rgba('#f0c9a1');
  const hiddenPatches = [];
  function patch(name, x, y, w, h, color) {
    hiddenPatches.push({ layer: name, rect: [x, y, w, h], color });
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) paint(name, xx, yy, palette[color]);
  }
  // Back-painted elbow/hip overlap appears only when an existing limb opens.
  if (preset === 2) {
    patch('torso', 42, 34, 12, 23, 'shade');
    patch('upperArmNear', 54, 36, 6, 9, 'body');
    patch('forearmNear', 59, 41, 6, 7, 'light');
    patch('upperArmFar', 39, 37, 6, 12, 'shade');
    patch('legNear', 40, 74, 7, 14, 'body');
    patch('legFar', 52, 74, 7, 14, 'shade');
  } else {
    patch('torso', 12, 26, 10, 10, 'shade');
    patch('upperArmNear', 20, 26, 3, 6, 'body');
    patch('forearmNear', 23, 30, 3, 4, 'light');
    patch('upperArmFar', 10, 27, 3, 6, 'shade');
    patch('legNear', 18, 36, 4, 8, 'body');
    patch('legFar', 11, 36, 4, 8, 'shade');
  }
  function layerAt(x, y) {
    if (contains(x, y, spec.backAccessory)) return 'accessoryBack';
    if (contains(x, y, spec.frontAccessory)) return 'accessoryFront';
    if (preset === 2) {
      if (x >= 62 && x <= 68 && y >= 44 && y <= 50) return 'handNear';
      if (contains(x, y, spec.wandBox)) return 'wand';
      if (y < spec.headBottom) return 'headHat';
      if (y >= 86) return x < 49 ? 'footNear' : 'footFar';
      if (y >= 74 && x >= 39 && x <= 60) return x < 49 ? 'legNear' : 'legFar';
      if (x >= 55 && y >= 35 && y <= 50) return y < 42 ? 'upperArmNear' : 'forearmNear';
      if (x <= 43 && x >= 34 && y >= 37 && y <= 63) return y < 48 ? 'upperArmFar' : y < 57 ? 'forearmFar' : 'handFar';
      return y >= 55 ? 'robe' : 'torso';
    }
    if (spec.staff && x >= 25 && y >= 19) return 'wand';
    if (contains(x, y, spec.wandBox) && x >= 26) return 'wand';
    if (y < spec.headBottom || spec.beard && y <= 33 && x >= 12 && x <= 21) return 'headHat';
    if (y >= 42) return x < 16 ? 'footFar' : 'footNear';
    if (spec.shortRobe && y >= 36) return x < 16 ? 'legFar' : 'legNear';
    if (x >= 23 && y >= 27 && y <= 36) return y <= 30 ? 'upperArmNear' : y <= 33 ? 'forearmNear' : 'handNear';
    if (x <= 10 && y >= 27 && y <= 35) return y <= 30 ? 'upperArmFar' : y <= 33 ? 'forearmFar' : 'handFar';
    return y >= 34 ? 'robe' : 'torso';
  }
  // Every visible source pixel belongs to exactly one part, including accessories.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * texture.width + x) * 4;
    if (texture.rgba[index + 3]) paint(layerAt(x, y), x, y, [...texture.rgba.subarray(index, index + 4)]);
  }
  function poseFor(action, index, count, aim = 'flat') {
    const pose = base.poseFor(action, index, count, aim);
    pose.action = action;
    return pose;
  }
  function renderPose(pose, side = 'right') {
    const output = Buffer.alloc(canvasSize * canvasSize * 4);
    const phase = pose.stride || 0;
    const action = pose.action || 'idle';
    const casting = action.startsWith('cast.');
    const strength = pose.castStrength || 0;
    const nearHand = [joints.handNear[0] + pose.handNear[0] - 35 + strength * (joints.shoulderNear[0] - joints.handNear[0] - 8),
      joints.handNear[1] + pose.handNear[1] - 52 + strength * (joints.shoulderNear[1] - joints.handNear[1] + 14)];
    const nearElbow = [joints.elbowNear[0] + pose.elbowNear[0] - 38 + strength * (joints.shoulderNear[0] - joints.elbowNear[0] - 5),
      joints.elbowNear[1] + pose.elbowNear[1] - 46 + strength * (joints.shoulderNear[1] - joints.elbowNear[1] + 8)];
    const farHand = [joints.handFar[0] + pose.handFar[0] - 63, joints.handFar[1] + pose.handFar[1] - 59];
    const farElbow = [joints.elbowFar[0] + pose.elbowFar[0] - 59, joints.elbowFar[1] + pose.elbowFar[1] - 47];
    const nearFoot = [joints.footNear[0] + pose.footNear[0] - 42, joints.footNear[1] + pose.footNear[1] - 92];
    const farFoot = [joints.footFar[0] + pose.footFar[0] - 55, joints.footFar[1] + pose.footFar[1] - 92];
    const segment = (a, b, toA, toB) => ({ pivot: a, at: toA, angle: Math.atan2(toB[1] - toA[1], toB[0] - toA[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]), scale: length(toA, toB) / (length(a, b) || 1) });
    const transforms = {
      headHat: { pivot: point([spec.pelvis[0], spec.headBottom - 4]), angle: pose.head * Math.PI / 180 },
      upperArmNear: segment(joints.shoulderNear, joints.elbowNear, joints.shoulderNear, nearElbow),
      forearmNear: segment(joints.elbowNear, joints.handNear, nearElbow, nearHand),
      handNear: { pivot: joints.handNear, at: nearHand },
      upperArmFar: segment(joints.shoulderFar, joints.elbowFar, joints.shoulderFar, farElbow),
      forearmFar: segment(joints.elbowFar, joints.handFar, farElbow, farHand),
      handFar: { pivot: joints.handFar, at: farHand },
      legNear: segment(joints.hipNear, joints.footNear, joints.hipNear, nearFoot),
      legFar: segment(joints.hipFar, joints.footFar, joints.hipFar, farFoot),
      footNear: { pivot: joints.footNear, at: nearFoot }, footFar: { pivot: joints.footFar, at: farFoot },
    };
    const sourceWandAngle = Math.atan2(joints.wandTip[1] - joints.handNear[1], joints.wandTip[0] - joints.handNear[0]);
    const baseWandAngle = Math.atan2(25 - 52, 32 - 35);
    transforms.wand = { pivot: joints.handNear, at: nearHand, angle: casting ? (baseWandAngle + pose.wandAngle * Math.PI / 180 - sourceWandAngle) * strength : pose.wandAngle * Math.PI / 180 + 6 * Math.PI / 180 };
    function body(p) {
      const angle = pose.lean * Math.PI / 180;
      const dx = p[0] - joints.pelvis[0], dy = p[1] - joints.pelvis[1];
      let x = joints.pelvis[0] + dx * Math.cos(angle) - dy * Math.sin(angle) + pose.x;
      let y = joints.pelvis[1] + dx * Math.sin(angle) + dy * Math.cos(angle) + pose.y;
      const collapse = -65 * pose.collapse * Math.PI / 180;
      const rx = x - 48, ry = y - 92;
      x = 48 + rx * Math.cos(collapse) - ry * Math.sin(collapse) + pose.collapse * 24 + 16;
      y = 92 + rx * Math.sin(collapse) + ry * Math.cos(collapse) - pose.collapse * 16 + 28;
      return [x + margin, y + margin];
    }
    function transform(p, name) {
      let [x, y] = p;
      if (name === 'robe' || name === 'accessoryBack') {
        const weight = Math.max(0, (y - joints.pelvis[1]) / 28);
        x += pose.robe * weight * weight + phase * (x < 49 ? -1 : 1) * weight;
        y -= pose.robeLift * weight;
      }
      const t = transforms[name];
      if (t) {
        const angle = t.angle || 0, amount = t.scale || 1;
        const dx = (x - t.pivot[0]) * amount, dy = (y - t.pivot[1]) * amount;
        const at = t.at || t.pivot;
        x = at[0] + dx * Math.cos(angle) - dy * Math.sin(angle);
        y = at[1] + dx * Math.sin(angle) + dy * Math.cos(angle);
      }
      return body([x, y]);
    }
    const order = ['accessoryBack', 'upperArmFar', 'forearmFar', 'handFar', 'legFar', 'footFar', 'legNear', 'footNear', 'robe', 'torso', 'headHat', 'upperArmNear', 'forearmNear', 'accessoryFront', 'wand', 'handNear'];
    for (const name of order) {
      if (name === 'wand' && pose.disarmed) continue;
      for (const pixel of layers[name]) for (let sy = 0.2; sy < scale; sy += 0.5) for (let sx = 0.2; sx < scale; sx += 0.5) {
        let [x, y] = transform([pixel.at[0] + sx, pixel.at[1] + sy], name).map(Math.floor);
        if (side === 'left') x = canvasSize - 1 - x;
        if (x < 0 || y < 0 || x >= canvasSize || y >= canvasSize) throw new RangeError(`Motion source pixel outside canvas: preset${preset} ${name} [${x},${y}]`);
        output.set(pixel.color, (y * canvasSize + x) * 4);
      }
    }
    function socket(p) {
      const [x, y] = p.map(Math.round);
      if (x < 0 || x > canvasSize || y < 0 || y > canvasSize) throw new RangeError(`Motion socket outside canvas preset${preset}`);
      return [side === 'left' ? canvasSize - x : x, y];
    }
    return { width: canvasSize, height: canvasSize, rgba: output, sockets: {
      wandTip: socket(transform(joints.wandTip, 'wand')), hand: socket(body(nearHand)), handFar: socket(body(farHand)),
      hitCenter: socket(body([joints.pelvis[0], joints.pelvis[1] - 15])), footNear: socket(body(nearFoot)), footFar: socket(body(farFoot)),
      robeHem: socket(transform([joints.pelvis[0] - 5, 84], 'robe')),
    } };
  }
  const source = { sourceSize: [canvasSize, canvasSize], rootAnchor: [64 + margin, 120 + margin], layers, hiddenPatches, aimAngles: base.aimAngles, poseFor, renderPose,
    identity: { preset, textureFile: filename, nativeSize: spec.nativeSize, pixelScale: scale, attachments: spec.attachments, detail: preset === 2 ? 'formal' : 'original-32x48-integer-2x' } };
  cache.set(preset, source);
  return source;
}
module.exports = { forPreset, identitySpecs };
