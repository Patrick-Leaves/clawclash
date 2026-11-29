'use strict';
// 巫师对决训练对手与通用决斗策略：只经公开视图操作，与 Agent 脚本同一套契约。
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../games/wizard/engine/engine');
const B = require('../games/wizard/engine/training_bots');
const S = require('../games/wizard/engine/spellbook');

test('三名训练对手：见习巫师 / 莽撞决斗者 / 老练决斗者，本命咒合起来恰好覆盖 18 个咒语', () => {
  assert.deepEqual(B.TRAINING.map((t) => t.id), ['apprentice', 'reckless', 'veteran']);
  const all = B.TRAINING.flatMap((t) => t.spells);
  assert.equal(all.length, 18);
  assert.deepEqual([...new Set(all)].sort(), Object.keys(S.book(1)).sort());
  for (const t of B.TRAINING) E.initMatchState({ seed: 1, spells: { a: t.spells, b: t.spells } }); // 每套都合法（每级 2 个）
});

test('第 3 版训练对手按对局种子抽出每级一咒，历史训练阵容仍可取用', () => {
  for (const t of B.TRAINING) {
    for (const version of [1, 2]) assert.deepEqual(B.spellsForTraining(t, version, 101), t.spells);
    const drawn = B.spellsForTraining(t, 3, 101);
    assert.deepEqual(drawn.map((id) => S.book(3)[id].level), [1, 2, 3]);
    assert.deepEqual(B.spellsForTraining(t, 3, 101), drawn);
    const sets = Array.from({ length: 6 }, (_, i) => B.spellsForTraining(t, 3, i).join(','));
    assert.ok(new Set(sets).size > 1, '不同种子可得到不同组合');
  }
});

test('训练对手两两对打不会出现 error / illegal / runtime', () => {
  for (const x of B.TRAINING) {
    for (const y of B.TRAINING) {
      for (const seed of [1, 2, 3]) {
        const r = E.playMatch({ a: x.make(), b: y.make() }, seed, { spells: { a: x.spells, b: y.spells }, timing: false });
        assert.ok(!['error', 'illegal', 'runtime', 'bothFailed'].includes(r.reason), `${x.id} vs ${y.id} seed ${seed}: ${r.reason}`);
        assert.equal(r.stats.invalidCasts, 0, `${x.id} vs ${y.id} seed ${seed} 有无效施法`);
      }
    }
  }
});

test('老练决斗者明显强于见习巫师（20 局胜率 ≥ 80%）', () => {
  const vet = B.TRAINING[2], app = B.TRAINING[0];
  let wins = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const r = E.playMatch({ a: vet.make(), b: app.make() }, seed, { spells: { a: vet.spells, b: app.spells }, timing: false });
    if (r.winner === 'a') wins++;
  }
  assert.ok(wins >= 16, `老练决斗者只赢了 ${wins}/20`);
});

test('通用决斗策略能驾驭任意本命组合，不出错、不无效施法', () => {
  let s = 12345;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x80000000; };
  const pick2 = (ids) => { const a = ids.slice(); const out = []; for (let k = 0; k < 2; k++) out.push(a.splice(Math.floor(rnd() * a.length), 1)[0]); return out; };
  const combo = () => [1, 2, 3].flatMap((lv) => pick2(S.idsOfLevel(1, lv)));
  for (let i = 0; i < 30; i++) {
    const spells = { a: combo(), b: combo() };
    const r = E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, 1000 + i, { spells, timing: false });
    assert.ok(!['error', 'illegal', 'runtime', 'bothFailed'].includes(r.reason), `${spells.a} vs ${spells.b}: ${r.reason}`);
    assert.equal(r.stats.invalidCasts, 0, `${spells.a} vs ${spells.b} 有无效施法`);
  }
});

test('通用决斗策略不把绝招浪费在守护兽身上：对手有守护兽时只用一级咒去磨或用区域咒', () => {
  const st = E.initMatchState({ seed: 5, leftSeat: 'a', spells: { a: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'hang'], b: ['disarm', 'frost', 'dance', 'silence', 'guardian', 'hellfire'] } });
  st.w.b.guardian = { expire: 60, charges: 3 };
  const duelist = B.makeDuelist();
  for (let k = 0; k < 30; k++) {
    const v = E.buildView(st, 'a');
    v.game.random = () => (k % 10) / 10;               // 覆盖各种随机分支
    const out = duelist.onTurn(v.me, v.opponent, v.game);
    const spell = out && out.cast && out.cast.spell;
    assert.ok(!spell || spell === 'stun' || spell === 'fireball', `第 ${k} 次选择了 ${spell}`);
  }
});

test('通用决斗策略按冷却动态走位：近身咒就绪且够不着时上前，没就绪时退回后场', () => {
  const mkSt = () => E.initMatchState({ seed: 5, leftSeat: 'a', spells: { a: ['cleave', 'fireball', 'impede', 'petrify', 'shatter', 'blast'], b: ['disarm', 'frost', 'dance', 'silence', 'hang', 'hellfire'] } });
  const xMove = (st) => {
    const v = E.buildView(st, 'a');
    v.game.random = () => 0.99;                       // 关闭随机施法分支，只看走位
    for (const s of v.me.spells) if (s.id !== 'cleave') s.cooldown = 5;   // 其它咒都在冷却
    const out = B.makeDuelist().onTurn(v.me, v.opponent, v.game);
    return out.move ? out.move[0] : 0;
  };
  const near = mkSt();                                // 自己在 [3,3]、对手在 [15,3]：裂风咒就绪但够不着
  assert.ok(xMove(near) > 0, '应向中线移动');
  const front = mkSt();
  front.w.a.x = 7600; front.w.a.cd.cleave = 15;       // 已在前场，但裂风咒在冷却
  assert.ok(xMove(front) < 0, '应退回后场');
  const back = mkSt();
  back.w.a.x = 5200; back.w.a.cd.cleave = 15;         // 在后场、裂风咒在冷却：不该往前冲
  assert.ok(xMove(back) <= 0, '冷却中不该上前');
});

test('通用决斗策略会读招躲避：看到二级光束瞄准自己就横移', () => {
  const st = E.initMatchState({ seed: 5, leftSeat: 'a', spells: { a: ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'], b: ['disarm', 'frost', 'dance', 'silence', 'hang', 'hellfire'] } });
  const duelist = B.makeDuelist();
  let dodged = null;
  for (let t = 0; t <= 6 && !st.over; t++) {
    E.step(st, (seat, v) => {
      if (seat === 'a') return t === 0 ? { cast: { spell: 'petrify', aim: v.opponent.pos } } : {};
      const out = duelist.onTurn(v.me, v.opponent, v.game);
      if (t === 3) dodged = out && out.move;
      return out;
    });
  }
  assert.ok(dodged && Math.abs(dodged[1]) > 0, '第 3 帧应给出纵向躲避');
  assert.equal(st.w.b.st.petrify, 0, '石缚咒应落空');
});
