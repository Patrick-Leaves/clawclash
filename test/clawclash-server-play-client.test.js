'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { client } = require('../games/clawclash');
const { runPlay } = require('../games/clawclash/engine/play_session');
const { findBuiltin } = require('../games/clawclash/engine/builtins');

const source = fs.readFileSync(path.join(__dirname, '../games/clawclash/public/app.js'), 'utf8');

function readPage() {
  const elements = new Map();
  function makeElement() {
    return {
      value: '', textContent: '', options: [], selectedIndex: 0,
      innerHTML: '', dataset: {}, appendChild() {}, addEventListener() {}, scrollIntoView() {}, querySelector() { return null; },
      classList: { add() {}, remove() {}, toggle() {} },
    };
  }
  function $(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  }
  const cell = makeElement(), requests = [], toasts = [];
  const fixture = { selectedFailure: false, delayMatch: null };
  const selectedOpponent = $('oppSel');
  selectedOpponent.value = '牧童';
  selectedOpponent.options = [{ dataset: { name: '测试棋手' }, textContent: '测试棋手' }];
  $('sideSel').value = 'black';
  const context = vm.createContext({
    $, makeTabs: () => ({ show() {} }), esc: String, toast: (s) => toasts.push(s),
    openModal() {}, closeModal() {}, AbortController, AbortSignal, setTimeout, clearTimeout,
    document: { querySelectorAll: () => [], querySelector: () => cell, addEventListener() {}, createElement: makeElement },
    Platform: {
      registerGame(game) { fixture.game = game; },
      boardAnim: { stillFrame() {}, async slide() {}, async captureOut() {}, async wait() {} },
    },
    async apiFetch(method, url, body, options) {
      if (method === 'GET' && url === '/api/templates') return { templates: [{ name: '基础型', summary: '仅用于显示' }] };
      requests.push({ url, body: JSON.parse(JSON.stringify(body)), options });
      if (fixture.delayMatch) await fixture.delayMatch;
      if (fixture.selectedFailure) return { ok: false, error: '连接失败' };
      const opponent = body.mode === 'local' ? null : { kind: 'builtin', name: body.template };
      const result = runPlay({ ...body, opponent }, { findBuiltin });
      return result.ok ? result.payload : result;
    },
  });
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, 'globalThis.gameState = { play, state, startPlay, startLocalPlay, doHumanMove, undoLocal, resetPlayBoard };\n})();'), context);
  return { ...context.gameState, $, requests, toasts, fixture };
}

test('钳王页面不引用规则核心和训练棋手包', () => {
  assert.deepEqual(client.scripts, ['/games/clawclash/app.js']);
});

test('双人同屏的开局、落子和悔棋由服务器返回并校验', async () => {
  const page = readPage();
  await page.fixture.game.init();
  await page.startLocalPlay();
  assert.equal(page.requests[0].url, '/api/play');
  assert.deepEqual(page.requests[0].body, { mode: 'local', history: [] });
  assert.equal(page.state.frames.length, 1);
  await page.doHumanMove([{ side: 'black', ...page.play.legal[0], pass: false }]);
  assert.equal(page.play.history.length, 1);
  assert.equal(page.play.toMove, 'red');
  await page.undoLocal();
  assert.equal(page.play.history.length, 0);
  assert.equal(page.play.toMove, 'black');
  assert.ok(page.play.legal.length > 0);
});

test('游客执红挑战内置棋手时，使用服务器返回的黑方首着和应手', async () => {
  const page = readPage();
  await page.fixture.game.init();
  page.$('sideSel').value = 'red';
  await page.startPlay();
  assert.deepEqual(page.requests[0].body, { humanSide: 'red', template: '牧童', history: [] });
  assert.equal(page.play.history.length, 1);
  assert.equal(page.play.history[0].side, 'black');
  assert.equal(page.play.toMove, 'red');
  await page.doHumanMove(page.play.history.concat({ side: 'red', ...page.play.legal[0], pass: false }));
  assert.equal(page.play.history.length, 3);
  assert.equal(page.play.history[2].side, 'black');
});

test('网络失败可重试，切换后忽略旧请求与旧棋盘', async () => {
  const page = readPage();
  await page.fixture.game.init();
  await page.startLocalPlay();
  const move = [{ side: 'black', ...page.play.legal[0], pass: false }];
  page.fixture.selectedFailure = true;
  await page.doHumanMove(move);
  assert.equal(page.play.history.length, 0);
  assert.equal(page.play.busy, false);
  assert.equal(page.toasts.at(-1), '连接失败');
  page.fixture.selectedFailure = false;
  let resolve;
  page.fixture.delayMatch = new Promise((r) => { resolve = r; });
  const previous = page.doHumanMove(move);
  assert.equal(page.play.busy, true);
  page.resetPlayBoard();
  assert.equal(page.requests.at(-1).options.signal.aborted, true);
  resolve();
  await previous;
  assert.equal(page.play.history.length, 0);
  assert.equal(page.play.started, false);
  assert.equal(page.play.busy, false);
  page.fixture.delayMatch = null;
  await page.startLocalPlay();
  await page.doHumanMove(move);
  assert.equal(page.play.history.length, 1);
});
