'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function harness({ broken = false } = {}) {
  const calls = [], filters = [], savedFilters = [];
  class Image {
    set src(v) { this.url = v; this.width = v.includes('guardian-') ? 144 : v.startsWith('data:') || v.includes('/sprite?') ? 32 : 128; this.height = this.width === 144 ? 32 : 48; broken ? this.onerror && this.onerror() : this.onload && this.onload(); }
  }
  const context = vm.createContext({ Image, Math, Date });
  vm.runInContext(fs.readFileSync(require.resolve('../games/wizard/public/render.js'), 'utf8'), context);
  const ctx = new Proxy({ filter: 'none', save() { savedFilters.push(this.filter); }, restore() { this.filter = savedFilters.pop(); }, measureText: () => ({ width: 10 }), drawImage: (...v) => { calls.push(v); filters.push(ctx.filter); }, scale: (...v) => calls.push(['scale', ...v]) }, { get(t, k) { return k in t ? t[k] : () => {}; } });
  const wizard = (extra = {}) => ({ pos: [3, 3], hp: 100, status: {}, casting: null, shield: 0, guardian: null, ...extra });
  const draw = (extra = {}, right = {}, appearances = { a: { kind: 'preset', preset: 3 }, b: { kind: 'preset', preset: 12 } }, flash = {}) => context.WizardRender.drawScene(ctx, { view: { me: wizard(extra), opponent: wizard({ pos: [15, 3], ...right }), game: { zones: [], projectiles: [], clash: null } }, fx: [], time: 1000, flash, appearances });
  return { calls, filters, ctx, draw, context };
}
test('精灵渲染按站立/施法/受击/倒地选帧，并把右方镜像', () => {
  const h = harness(); h.draw();
  assert.equal(h.calls.filter((c) => c[0] && c[0].url).length, 2);
  assert.match(h.calls[0][0].url, /wizard-03\.png$/);
  assert.equal(h.calls[0][1], 0);
  assert.ok(h.calls.some((c) => c[0] === 'scale' && c[1] === -1));
  h.calls.length = 0; h.draw({ casting: { spell: 'stun', releaseIn: 1 } }, {}, undefined, {});
  assert.equal(h.calls.find((c) => c[0] && c[0].url)[1], 32);
  h.calls.length = 0; h.draw({}, {}, undefined, { left: 120 });
  assert.equal(h.calls.find((c) => c[0] && c[0].url)[1], 64);
  h.calls.length = 0; h.draw({ hp: 0 });
  assert.equal(h.calls.find((c) => c[0] && c[0].url)[1], 96);
  assert.equal(h.ctx.imageSmoothingEnabled, false);
});
test('上传单帧立绘与六种守护兽走各自图片，失败仍能画完整场景', () => {
  const h = harness();
  h.draw({ casting: { spell: 'stun', releaseIn: 1 }, guardian: { charges: 1 } }, {}, { a: { kind: 'upload', spriteUrl: '/api/games/wizard/players/1/sprite?v=1', guardian: 'fox' }, b: { kind: 'preset', preset: 2 } });
  const imageCalls = h.calls.filter((c) => c[0] && c[0].url);
  assert.equal(imageCalls[0][1], 0, '上传只有一帧');
  assert.ok(imageCalls.some((c) => c[0].url.endsWith('guardian-fox.png')));
  const bad = harness({ broken: true }); assert.doesNotThrow(() => bad.draw());
  assert.equal(bad.calls.filter((c) => c[0] && c[0].url).length, 0, '图片失败回到纸片人');
});

test('石缚中的精灵变灰，解除后与另一方恢复原配色', () => {
  const h = harness();
  h.draw({ status: { petrify: 2 } });
  assert.match(h.filters[0], /grayscale\(1\)/);
  assert.equal(h.filters[1], 'none', '石化滤镜不能漏到另一方');
  h.filters.length = 0;
  h.draw({ status: { petrify: 0 } });
  assert.equal(h.filters[0], 'none');
});

test('战斗特效有 96 个上限，过期特效会立即回收', () => {
  const context = harness();
  assert.equal(context.context.WizardRender.PARTICLE_LIMIT, 96);
  const old = { type: 'burst', at: [1, 1], color: '#fff', time: 100, life: 50 };
  const live = Array.from({ length: 110 }, (_, i) => ({ type: 'burst', at: [i, 1], color: '#fff', time: 0, life: 1000 }));
  assert.equal(context.context.WizardRender.pruneEffects([old, ...live]).length, 96);
});
