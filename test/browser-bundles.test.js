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
  else if(game.id==='reversi'){assert.equal(typeof sandbox.ReversiTraining.getTrainingBot,'function');assert.equal(typeof sandbox.ReversiRules.initBoard,'function');}
  else {assert.equal(typeof sandbox.WizardTrainingBots.makeDuelist,'function');assert.equal(typeof sandbox.WizardSpellbook.book,'function');assert.equal(typeof sandbox.WizardEngine.initMatchState,'function');assert.equal(typeof sandbox.WizardReplayValidate.validateReplayRecord,'function');}
  assert.equal(sandbox.PdRules,undefined);assert.equal(sandbox.PdTraining,undefined);
 }
});
