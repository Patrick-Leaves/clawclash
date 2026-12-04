'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {startApp}=require('./helpers/app');
test('全部已登记游戏的实际浏览器包可冷加载，且不再携带囚徒运行时',async t=>{
 const {base}=await startApp(t);const {games}=await(await fetch(base+'/api/games')).json();
 assert.deepEqual(games.map(g=>g.id),['clawclash','darkchess','reversi','wizard']);
 for(const game of games){const sandbox={};sandbox.window=sandbox;sandbox.self=sandbox;const context=vm.createContext(sandbox);
  for(const src of game.scripts){if(src.startsWith('/games/'))break;const res=await fetch(base+src);assert.equal(res.status,200);vm.runInContext(await res.text(),context,{filename:src});}
  if(game.id==='clawclash'){assert.equal(typeof sandbox.ClawTraining.getTrainingBot,'function');assert.equal(typeof sandbox.ClawBuiltins.findBuiltin,'function');}
  else if(game.id==='darkchess'){assert.equal(typeof sandbox.DarkchessTraining.getTrainingBot,'function');}
  else if(game.id==='reversi'){assert.equal(sandbox.ReversiTraining,undefined);assert.equal(sandbox.ReversiRules,undefined);}
  else {assert.equal(typeof sandbox.WizardTrainingBots.makeDuelist,'function');assert.equal(typeof sandbox.WizardSpellbook.book,'function');assert.equal(typeof sandbox.WizardEngine.initMatchState,'function');assert.equal(typeof sandbox.WizardReplayValidate.validateReplayRecord,'function');}
  assert.equal(sandbox.PdRules,undefined);assert.equal(sandbox.PdTraining,undefined);
 }
});

test('黑白棋页面和游戏清单只提供界面脚本', async (t) => {
  const { base } = await startApp(t);
  const [listing, page, app] = await Promise.all([
    fetch(base + '/api/games'),
    fetch(base + '/g/reversi'),
    fetch(base + '/games/reversi/app.js'),
  ]);
  assert.equal(listing.status, 200);
  assert.equal(page.status, 200);
  assert.equal(app.status, 200);
  const { games } = await listing.json();
  assert.deepEqual(games.find((game) => game.id === 'reversi').scripts, ['/games/reversi/app.js']);
  const html = await page.text();
  assert.match(html, /<script src="\/games\/reversi\/app\.js"><\/script>/);
  assert.doesNotMatch(html, /reversi-bots\.js/);
  assert.match(app.headers.get('content-type'), /^text\/javascript/);
  new vm.Script(await app.text(), { filename: '/games/reversi/app.js' });
});

test('未登录无法下载已退役的黑白棋引擎和训练棋手包', async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(base + '/reversi-bots.js');
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('etag'), null);
  assert.equal(await response.text(), 'Not Found');
});
