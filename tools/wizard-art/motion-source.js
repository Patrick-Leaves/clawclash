'use strict';

// 首套人物的可编辑分层像素源。坐标均为原正式01第一格的96×96坐标。
// 身份纹理直接取正式图。遮挡处使用下列显式多边形补画，修改后运行build-motion.js。
const fs = require('node:fs');
const path = require('node:path');
const { parsePng } = require('../../games/wizard/pixel_validate');
const texture = parsePng(fs.readFileSync(path.join(__dirname, '../../games/wizard/public/sprites/wizard-formal-01.png')));
const sourceSize = [128, 128];
const rootAnchor = [64, 120];
const offset = [16, 28];
const palette = {
  outline: [24, 24, 48, 255], shadow: [32, 32, 80, 255], indigo: [64, 64, 128, 255],
  blue: [64, 96, 160, 255], light: [128, 128, 192, 255], gold: [192, 128, 64, 255],
  goldLight: [224, 192, 128, 255], skin: [224, 192, 160, 255], linen: [192, 192, 224, 255],
  leather: [64, 48, 48, 255], leatherLight: [128, 96, 64, 255],
};

const layers = {
  headHat: { pivot: [48, 33], polygon: [[33, 4], [65, 4], [74, 14], [73, 20], [61, 25], [61, 32], [48, 35], [40, 29], [36, 22], [31, 20]] },
  torso: { pivot: [48, 57], polygon: [[42, 30], [53, 31], [60, 38], [59, 54], [56, 60], [42, 59], [38, 48], [39, 37]] },
  robe: { pivot: [49, 56], polygon: [[42, 53], [58, 53], [63, 64], [73, 82], [67, 86], [57, 86], [50, 85], [35, 86], [35, 76], [38, 65]] },
  upperArmNear: { pivot: [43, 38], end: [38, 46], polygon: [[40, 34], [48, 36], [48, 43], [41, 49], [35, 47], [36, 39]] },
  forearmNear: { pivot: [38, 46], end: [35, 52], polygon: [[34, 43], [42, 44], [43, 49], [38, 56], [33, 54], [31, 49]] },
  handNear: { pivot: [35, 52], polygon: [[31, 49], [38, 49], [39, 54], [35, 57], [30, 54]] },
  upperArmFar: { pivot: [55, 37], end: [59, 47], polygon: [[53, 34], [59, 35], [64, 44], [64, 51], [58, 52], [54, 44]] },
  forearmFar: { pivot: [59, 47], end: [63, 59], polygon: [[58, 46], [65, 46], [67, 55], [67, 61], [61, 64], [58, 55]] },
  handFar: { pivot: [63, 59], polygon: [[61, 56], [67, 56], [68, 61], [65, 65], [61, 63]] },
  wand: { pivot: [35, 52], tip: [32, 25], polygon: [[28, 22], [38, 22], [40, 33], [36, 38], [37, 93], [31, 93], [32, 38], [27, 33]] },
  legFar: { pivot: [53, 73], end: [55, 87], polygon: [[50, 72], [57, 72], [59, 86], [52, 88]] },
  legNear: { pivot: [44, 73], end: [42, 87], polygon: [[40, 72], [48, 72], [47, 88], [39, 89]] },
  footFar: { pivot: [55, 88], polygon: [[52, 85], [59, 85], [64, 89], [64, 92], [51, 92]] },
  footNear: { pivot: [42, 88], polygon: [[38, 85], [46, 85], [48, 90], [46, 92], [37, 92]] },
};

// 衣袍后面、袖筒内侧和靴筒是原图不可见区域。颜色与原图一致。
const hiddenPatches = [
  { layer: 'torso', color: 'shadow', polygon: [[41, 33], [54, 33], [58, 54], [50, 60], [40, 56]] },
  { layer: 'torso', color: 'indigo', polygon: [[44, 36], [51, 35], [55, 53], [45, 57]] },
  { layer: 'upperArmNear', color: 'indigo', polygon: [[40, 35], [46, 37], [42, 47], [36, 45]] },
  { layer: 'forearmNear', color: 'linen', polygon: [[35, 45], [40, 46], [38, 54], [32, 52]] },
  { layer: 'handNear', color: 'skin', polygon: [[32, 50], [37, 50], [37, 55], [33, 56]] },
  { layer: 'upperArmFar', color: 'shadow', polygon: [[54, 36], [59, 37], [62, 48], [57, 49]] },
  { layer: 'forearmFar', color: 'indigo', polygon: [[58, 46], [63, 47], [66, 59], [61, 60]] },
  { layer: 'handFar', color: 'skin', polygon: [[61, 58], [66, 58], [66, 63], [62, 63]] },
  { layer: 'robe', color: 'shadow', polygon: [[41, 56], [58, 56], [66, 80], [58, 85], [36, 84]] },
  { layer: 'robe', color: 'linen', polygon: [[47, 61], [54, 61], [57, 83], [44, 83]] },
  { layer: 'robe', color: 'gold', polygon: [[41, 58], [43, 59], [39, 82], [37, 83]] },
  { layer: 'legNear', color: 'shadow', polygon: [[40, 72], [47, 72], [46, 88], [40, 88]] },
  { layer: 'legNear', color: 'indigo', polygon: [[43, 75], [46, 75], [44, 87], [42, 87]] },
  { layer: 'legFar', color: 'outline', polygon: [[51, 72], [57, 72], [59, 88], [52, 88]] },
  { layer: 'legFar', color: 'indigo', polygon: [[53, 75], [55, 75], [57, 86], [54, 86]] },
  { layer: 'footNear', color: 'leather', polygon: [[39, 85], [46, 85], [46, 88], [50, 90], [50, 92], [37, 92], [37, 90]] },
  { layer: 'footNear', color: 'leatherLight', polygon: [[40, 86], [44, 86], [44, 89], [48, 90], [39, 90]] },
  { layer: 'footFar', color: 'leather', polygon: [[52, 85], [58, 85], [59, 88], [64, 90], [64, 92], [51, 92]] },
  { layer: 'footFar', color: 'leatherLight', polygon: [[54, 86], [57, 86], [58, 89], [62, 90], [53, 90]] },
];

function inside(x, y, polygon) {
  let result = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
  }
  return result;
}

const layerPixels = {};
for (const [name, layer] of Object.entries(layers)) {
  const pixels = Buffer.alloc(96 * 96 * 4);
  for (const patch of hiddenPatches.filter(patch => patch.layer === name)) {
    for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
      if (inside(x + 0.5, y + 0.5, patch.polygon)) pixels.set(palette[patch.color], (y * 96 + x) * 4);
    }
  }
  for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
    if (!inside(x + 0.5, y + 0.5, layer.polygon)) continue;
    const from = (y * texture.width + x) * 4;
    if (texture.rgba[from + 3]) texture.rgba.copy(pixels, (y * 96 + x) * 4, from, from + 4);
  }
  layerPixels[name] = pixels;
}

const aimAngles = { up: -72, 'up-mid': -36, flat: 0, 'down-mid': 36, down: 72 };
const radians = value => value * Math.PI / 180;
const lerp = (a, b, t) => a + (b - a) * t;
const mixPoint = (a, b, t) => a.map((value, axis) => lerp(value, b[axis], t));

function poseFor(action, index, count, aim = 'flat') {
  const t = index / Math.max(1, count - 1);
  const phase = index / count * Math.PI * 2;
  const walking = action.startsWith('move.') || action.startsWith('cast.move.');
  const parts = action.split('.');
  const movingStage = action.startsWith('cast.move.') && ['prepare', 'hold', 'release', 'recover'].includes(parts[2]) ? parts[2] : null;
  const direction = action.startsWith('cast.move.') ? parts[movingStage ? 3 : 2] : parts[1] || 'forward';
  const stride = direction === 'back' ? -1 : 1;
  const sideStep = direction === 'near' || direction === 'far';
  const step = walking ? Math.sin(phase) * stride : 0;
  const pose = {
    x: 0, y: action === 'idle' ? Math.sin(phase) * 0.65 : 0,
    lean: 0, head: 0, robe: 0, robeLift: 0, stride: step,
    footNear: [42, 92], footFar: [55, 92],
    elbowNear: [38, 46], handNear: [35, 52], elbowFar: [59, 47], handFar: [63, 59],
    wandAngle: -6, collapse: 0,
  };
  if (walking) {
    pose.y = -Math.abs(Math.sin(phase)) * 1.6;
    pose.lean = sideStep ? 0.8 : stride * 3;
    pose.head = -pose.lean * 0.4;
    pose.robe = Math.sin(phase - 0.7) * 3;
    pose.robeLift = Math.abs(step) * 2;
    const extent = sideStep ? 5.5 : 9;
    const nearLift = Math.max(0, Math.cos(phase)) * 3;
    const farLift = Math.max(0, -Math.cos(phase)) * 3;
    pose.footNear = [42 + step * extent, 92 - nearLift + (direction === 'far' ? -1 : 0)];
    pose.footFar = [55 - step * extent, 92 - farLift];
    pose.handNear = [35 - step * 2, 52 + Math.cos(phase)];
    pose.elbowNear = [38 - step, 46 + Math.cos(phase)];
    pose.handFar = [63 + step * 3, 59 - Math.cos(phase) * 1.5];
    pose.elbowFar = [59 + step * 1.5, 47];
    pose.wandAngle = -6 + step * 5;
  }
  if (action === 'start' || action === 'stop') {
    const ramp = action === 'start' ? t : 1 - t;
    pose.lean = 4 * ramp;
    pose.y = -Math.sin(t * Math.PI);
    pose.robe = -3 * ramp;
    pose.footNear[0] += 4 * ramp;
    pose.footFar[0] -= 3 * ramp;
    pose.handFar[0] -= 3 * ramp;
  }
  if (action.startsWith('cast.')) {
    const stage = movingStage || action.split('.')[1];
    let strength = 1;
    if (stage === 'prepare') strength = t * t * (3 - 2 * t);
    if (stage === 'recover') strength = 1 - t * t * (3 - 2 * t);
    pose.castStrength = strength;
    const pulse = stage === 'hold' || stage === 'move' ? Math.sin(phase) * 0.7 : 0;
    const release = stage === 'release' ? [0.85, 1, 0.8, 0.55, 0.3, 0.15][Math.min(index, 5)] : 0;
    const elevation = Math.sin(radians(aimAngles[aim]));
    const elbow = [50 + release * 2, 43 + elevation * 7 + pulse];
    const hand = [60 + release * 4, 43 + elevation * 13 + pulse];
    pose.elbowNear = mixPoint(pose.elbowNear, elbow, strength);
    pose.handNear = mixPoint(pose.handNear, hand, strength);
    pose.wandAngle = lerp(pose.wandAngle, aimAngles[aim] + 96.34, strength);
    pose.lean += strength * (stage === 'release' ? -2 + release * 5 : -1.5);
    pose.head += strength * elevation * 3;
    pose.handFar = mixPoint(pose.handFar, [58, 51 - pulse], strength);
    pose.elbowFar = mixPoint(pose.elbowFar, [59, 43], strength);
    pose.robe += strength * (stage === 'release' ? -release * 4 : pulse);
  }
  if (action.startsWith('hurt') || action === 'interrupt') {
    const recoil = Math.sin(t * Math.PI);
    const heavy = action === 'hurt.heavy' ? 1.7 : 1;
    pose.lean = -recoil * 9 * heavy;
    pose.head = -recoil * 5;
    pose.y = recoil * 2 * heavy;
    pose.robe = recoil * 4;
    pose.handNear = [35 - recoil * 5, 52 - recoil * 4];
    pose.handFar = [63 + recoil * 3, 59 - recoil * 6];
    pose.wandAngle = -recoil * 28;
  }
  if (action === 'guard') {
    const amount = Math.sin(t * Math.PI) * 0.3 + 0.7;
    pose.elbowNear = mixPoint([38, 46], [47, 39], amount);
    pose.handNear = mixPoint([35, 52], [54, 34], amount);
    pose.wandAngle = 15;
    pose.lean = -3 * amount;
    pose.handFar = [61, 43];
    pose.elbowFar = [59, 41];
  }
  if (action === 'defeated') {
    pose.collapse = t * t * (3 - 2 * t);
    pose.lean = -15 * pose.collapse;
    pose.robe = 8 * pose.collapse;
    pose.handFar = [63, 59 - 8 * pose.collapse];
    pose.wandAngle = -50 * pose.collapse;
  }
  if (action === 'stun') {
    pose.lean = -5 + Math.sin(phase) * 2;
    pose.head = Math.sin(phase) * 5;
    pose.handNear = [33, 57 + Math.sin(phase)];
    pose.wandAngle = -24;
  }
  if (action === 'petrify') {
    pose.lean = -3;
    pose.elbowNear = [39, 44];
    pose.handNear = [39, 49];
    pose.wandAngle = -12;
  }
  if (action === 'hang') {
    pose.handNear = [31 + Math.sin(phase), 54];
    pose.handFar = [68, 61 + Math.sin(phase)];
    pose.robe = Math.sin(phase) * 2;
    pose.wandAngle = -15;
  }
  if (action === 'dance') {
    pose.lean = Math.sin(phase) * 7;
    pose.footNear = [42 + Math.sin(phase) * 6, 92 - Math.max(0, Math.cos(phase)) * 5];
    pose.footFar = [55 - Math.sin(phase) * 6, 92 - Math.max(0, -Math.cos(phase)) * 5];
    pose.handNear = [32, 44 + Math.sin(phase) * 6];
    pose.handFar = [66, 45 - Math.sin(phase) * 6];
    pose.elbowNear = [36, 41];
    pose.elbowFar = [61, 39];
    pose.robe = Math.sin(phase + 0.7) * 4;
    pose.stride = Math.sin(phase);
  }
  if (action === 'disarm') {
    pose.disarmed = true;
    pose.handNear = [38, 53 + Math.sin(phase)];
    pose.handFar = [59, 53];
    pose.elbowNear = [40, 46];
  }
  return pose;
}

function segmentTransform(layer, start, end) {
  const dx = layer.end[0] - layer.pivot[0], dy = layer.end[1] - layer.pivot[1];
  const tx = end[0] - start[0], ty = end[1] - start[1];
  return { at: start, angle: Math.atan2(ty, tx) - Math.atan2(dy, dx), scale: Math.hypot(tx, ty) / Math.hypot(dx, dy) };
}

function renderPose(pose, side = 'right') {
  const rgba = Buffer.alloc(128 * 128 * 4);
  const lean = radians(pose.lean);
  // 身体绕骨盆旋转。倒地绕统一脚底旋转，并落到地面。
  function bodyPoint(point) {
    const dx = point[0] - 49, dy = point[1] - 61;
    const upright = [49 + dx * Math.cos(lean) - dy * Math.sin(lean) + pose.x, 61 + dx * Math.sin(lean) + dy * Math.cos(lean) + pose.y];
    // 骨盆前倾另有最多15度，绕脚底65度使最终总倾角为80度。
    // 帽顶保持在地面上方，避免旋过水平后落到统一根点以下被画布裁断。
    const rotation = radians(-65 * pose.collapse);
    const rx = upright[0] - 48, ry = upright[1] - 92;
    return [48 + rx * Math.cos(rotation) - ry * Math.sin(rotation) + pose.collapse * 24 + 16, 92 + rx * Math.sin(rotation) + ry * Math.cos(rotation) - pose.collapse * 16 + 28];
  }
  function transformPoint(point, layer, transform = {}) {
    let [x, y] = point;
    if (transform.warp) {
      const weight = Math.max(0, (y - 57) / 29);
      x += pose.robe * weight * weight + pose.stride * (x < 49 ? -1 : 1) * weight;
      y -= pose.robeLift * weight + Math.sin((x - 35) * 0.45) * pose.stride * weight;
    }
    const angle = transform.angle || 0, scale = transform.scale || 1;
    const dx = (x - layer.pivot[0]) * scale, dy = (y - layer.pivot[1]) * scale;
    const at = transform.at || layer.pivot;
    return bodyPoint([at[0] + dx * Math.cos(angle) - dy * Math.sin(angle), at[1] + dx * Math.sin(angle) + dy * Math.cos(angle)]);
  }
  function drawLayer(name, transform = {}) {
    const layer = layers[name], pixels = layerPixels[name];
    // Forward mapping supplies fixed pixel edges. Supersampling the source pixel footprint
    // fills rotation holes without blending or creating new colors.
    for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
      const index = (y * 96 + x) * 4;
      if (!pixels[index + 3]) continue;
      for (const sy of [0.2, 0.7]) for (const sx of [0.2, 0.7]) {
        let [xx, yy] = transformPoint([x + sx, y + sy], layer, transform).map(Math.floor);
        if (side === 'left') xx = 127 - xx;
        if (xx < 0 || xx >= sourceSize[0] || yy < 0 || yy >= sourceSize[1]) {
          throw new RangeError(`Motion source pixel outside canvas: ${name} ${side} [${xx},${yy}]`);
        }
        pixels.copy(rgba, (yy * 128 + xx) * 4, index, index + 4);
      }
    }
  }
  const shoulderNear = [43, 38], shoulderFar = [55, 37];
  const nearAnkle = [pose.footNear[0], pose.footNear[1] - 4];
  const farAnkle = [pose.footFar[0], pose.footFar[1] - 4];
  drawLayer('upperArmFar', segmentTransform(layers.upperArmFar, shoulderFar, pose.elbowFar));
  drawLayer('forearmFar', segmentTransform(layers.forearmFar, pose.elbowFar, pose.handFar));
  drawLayer('handFar', { at: pose.handFar });
  drawLayer('legFar', segmentTransform(layers.legFar, [53, 73], farAnkle));
  drawLayer('footFar', { at: farAnkle });
  drawLayer('legNear', segmentTransform(layers.legNear, [44, 73], nearAnkle));
  drawLayer('footNear', { at: nearAnkle });
  drawLayer('robe', { warp: true });
  drawLayer('torso');
  drawLayer('headHat', { angle: radians(pose.head) });
  drawLayer('upperArmNear', segmentTransform(layers.upperArmNear, shoulderNear, pose.elbowNear));
  drawLayer('forearmNear', segmentTransform(layers.forearmNear, pose.elbowNear, pose.handNear));
  const wand = { at: pose.handNear, angle: radians(pose.wandAngle) };
  if (!pose.disarmed) drawLayer('wand', wand);
  drawLayer('handNear', { at: pose.handNear });
  function socket(point) {
    const result = point.map(value => Math.round(Math.max(0, Math.min(128, value))));
    if (side === 'left') result[0] = 128 - result[0];
    return result;
  }
  const sockets = {
    wandTip: socket(transformPoint(layers.wand.tip, layers.wand, wand)),
    hand: socket(bodyPoint(pose.handNear)),
    handFar: socket(bodyPoint(pose.handFar)),
    hitCenter: socket(bodyPoint([49, 48])),
    footNear: socket(bodyPoint(pose.footNear)),
    footFar: socket(bodyPoint(pose.footFar)),
    robeHem: socket(transformPoint([44, 84], layers.robe, { warp: true })),
  };
  return { width: 128, height: 128, rgba, sockets };
}

const source = { sourceSize, rootAnchor, offset, palette, layers, hiddenPatches, aimAngles, poseFor, renderPose };
source.identity = { preset: 1, textureFile: 'wizard-formal-01.png', nativeSize: [96, 96], pixelScale: 1,
  attachments: ['wideBrimHat', 'goldStars', 'staff'], detail: 'formal' };
source.forPreset = function (preset) {
  if (preset === 1) return source;
  return require('./motion-identities').forPreset(preset, source);
};
module.exports = source;
