'use strict';
// 巫师对决离线平衡模拟（规则 §十八、可玩性论证 §五）。不随部署包运行，不碰数据库与服务器。
//
// 用法（在仓库根目录）：
//   node tools/wizard-sim/run.js                          # 3375 组合 × 每组合 200 局 ≈ 67.5 万局
//   node tools/wizard-sim/run.js --games 2000 --name r1-confirm --only tools/wizard-sim/out/r1-flagged.json
// 参数：--games 每个组合当「主角」的局数；--seed 总种子；--workers 并行数；--version 六咒规则版本；
//       --only 只跑指定组合（JSON 数组：组合下标）；--name 输出文件名（tools/wizard-sim/out/<name>.json）；
//       --tune 试验参数覆盖（JSON 文件，格式同 spellbook.derive 的 overrides），用于调平衡时试数值。
// 双方都由通用决斗策略 makeDuelist() 操纵；对手组合随机抽取；左右座位由每局种子决定。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const E = require('../../games/wizard/engine/engine');
const B = require('../../games/wizard/engine/training_bots');
const S = require('../../games/wizard/engine/spellbook');
const T = require('./stats');

const REASONS = ['ko', 'time', 'tiebreakDamage', 'tiebreakHits', 'draw', 'error', 'illegal', 'runtime', 'bothFailed'];

function newAgg(nCombos, nSpells) {
  return {
    comboW: new Float64Array(nCombos), comboD: new Float64Array(nCombos), comboG: new Float64Array(nCombos),
    spellW: new Float64Array(nSpells), spellD: new Float64Array(nSpells), spellG: new Float64Array(nSpells),
    mW: new Float64Array(nSpells * nSpells), mD: new Float64Array(nSpells * nSpells), mG: new Float64Array(nSpells * nSpells),
    reasons: new Float64Array(REASONS.length), lengthHist: new Float64Array(91),
    matches: 0, ticks: 0, clashes: 0, invalid: 0, leftWins: 0, draws: 0, damage: 0, hits: 0,
    chants: new Float64Array(4), interrupts: new Float64Array(4),
    spCast: new Float64Array(nSpells), spRel: new Float64Array(nSpells), spHit: new Float64Array(nSpells), spBlk: new Float64Array(nSpells), spIntr: new Float64Array(nSpells),
  };
}

function mergeAgg(dst, src) {
  for (const k of Object.keys(dst)) {
    if (typeof dst[k] === 'number') dst[k] += src[k];
    else for (let i = 0; i < dst[k].length; i++) dst[k][i] += src[k][i];
  }
}

// ---------- worker：跑一批对局并汇总 ----------
function workerMain() {
  const { version, tune } = workerData;
  const book = tune ? S.derive(version, tune) : S.book(version);
  const combos = T.allCombos(version);
  const spellIds = Object.keys(S.book(version));
  const sIdx = Object.fromEntries(spellIds.map((id, i) => [id, i]));
  const comboSpellIdx = combos.map((c) => c.map((id) => sIdx[id]));
  const n = spellIds.length;
  parentPort.on('message', (msg) => {
    if (msg.done) { process.exit(0); }
    const agg = newAgg(combos.length, n);
    const tasks = msg.tasks;
    for (let t = 0; t < tasks.length; t += 3) {
      const i = tasks[t], j = tasks[t + 1], seed = tasks[t + 2];
      const r = E.playMatch({ a: B.makeDuelist(), b: B.makeDuelist() }, seed, { spells: { a: combos[i], b: combos[j] }, timing: false, version, book });
      const res = r.winner === 'a' ? 1 : r.winner === 'b' ? 0 : 0.5;
      agg.matches++;
      agg.ticks += r.ticks;
      agg.clashes += r.stats.clashes;
      agg.invalid += r.stats.invalidCasts;
      agg.damage += r.damage.a + r.damage.b;
      agg.hits += r.hits.a + r.hits.b;
      for (let l = 1; l <= 3; l++) { agg.chants[l] += r.stats.chants[l]; agg.interrupts[l] += r.stats.interrupts[l]; }
      agg.reasons[REASONS.indexOf(r.reason)]++;
      for (let k = 0; k < n; k++) {
        const ss = r.stats.spell[spellIds[k]];
        agg.spCast[k] += ss.cast; agg.spRel[k] += ss.release; agg.spHit[k] += ss.hit; agg.spBlk[k] += ss.blocked; agg.spIntr[k] += ss.intr;
      }
      agg.lengthHist[Math.min(90, Math.floor(r.ticks / 10))]++;
      if (res === 0.5) agg.draws++;
      else if ((res === 1) === (r.leftSeat === 'a')) agg.leftWins++;
      const sides = [[i, res], [j, 1 - res]];
      for (const [c, v] of sides) {
        agg.comboG[c]++;
        if (v === 1) agg.comboW[c]++; else if (v === 0.5) agg.comboD[c]++;
        for (const s of comboSpellIdx[c]) {
          agg.spellG[s]++;
          if (v === 1) agg.spellW[s]++; else if (v === 0.5) agg.spellD[s]++;
        }
      }
      for (const sa of comboSpellIdx[i]) {
        for (const sb of comboSpellIdx[j]) {
          const ab = sa * n + sb, ba = sb * n + sa;
          agg.mG[ab]++; agg.mG[ba]++;
          if (res === 1) agg.mW[ab]++; else if (res === 0) agg.mW[ba]++; else { agg.mD[ab]++; agg.mD[ba]++; }
        }
      }
    }
    parentPort.postMessage({ agg });
  });
}

// ---------- 主线程：生成对局清单、分发、合并、落盘 ----------
function parseArgs(argv) {
  const o = { games: 200, seed: 20261103, workers: Math.max(1, os.cpus().length - 1), version: S.LATEST, only: null, name: null, tune: null };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--games') { o.games = +v; i++; } else if (k === '--seed') { o.seed = +v; i++; }
    else if (k === '--workers') { o.workers = +v; i++; } else if (k === '--version') { o.version = +v; i++; }
    else if (k === '--only') { o.only = v; i++; } else if (k === '--name') { o.name = v; i++; }
    else if (k === '--tune') { o.tune = v; i++; }
  }
  return o;
}

async function main() {
  const opt = parseArgs(process.argv);
  if (opt.version === S.THREE_SPELL_RULES_VERSION) throw new Error('此工具只重跑历史六咒平衡模拟，支持规则版本 1 和 2');
  const combos = T.allCombos(opt.version);
  const spellIds = Object.keys(S.book(opt.version));
  const tune = opt.tune ? JSON.parse(fs.readFileSync(opt.tune, 'utf8')) : null;
  if (tune) S.derive(opt.version, tune); // 先在主线程校验一遍
  const subjects = opt.only ? JSON.parse(fs.readFileSync(opt.only, 'utf8')) : combos.map((_, i) => i);
  const rng = T.prng(opt.seed);
  const total = subjects.length * opt.games;
  const CHUNK = 3000;
  const chunks = [];
  let cur = [];
  for (const i of subjects) {
    for (let k = 0; k < opt.games; k++) {
      const j = Math.floor(rng() * combos.length);
      const seed = Math.floor(rng() * 2147483647);
      cur.push(i, j, seed);
      if (cur.length >= CHUNK * 3) { chunks.push(Int32Array.from(cur)); cur = []; }
    }
  }
  if (cur.length) chunks.push(Int32Array.from(cur));

  const agg = newAgg(combos.length, spellIds.length);
  const t0 = Date.now();
  let done = 0, next = 0;
  await new Promise((resolve, reject) => {
    const workers = [];
    let alive = 0;
    const feed = (w) => {
      if (next < chunks.length) w.postMessage({ tasks: chunks[next++] });
      else { w.postMessage({ done: true }); }
    };
    for (let k = 0; k < Math.min(opt.workers, chunks.length); k++) {
      const w = new Worker(__filename, { workerData: { version: opt.version, tune } });
      alive++;
      w.on('message', (m) => {
        mergeAgg(agg, m.agg);
        done += m.agg.matches;
        if (process.stdout.isTTY || done % 60000 < CHUNK) {
          const pct = ((done / total) * 100).toFixed(1);
          process.stdout.write(`\r已完成 ${done} / ${total} 局（${pct}%），用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒   `);
        }
        feed(w);
      });
      w.on('error', reject);
      w.on('exit', () => { if (--alive === 0) resolve(); });
      workers.push(w);
      feed(w);
    }
  });
  process.stdout.write('\n');

  const out = {
    meta: {
      name: opt.name || `round-v${opt.version}`, version: opt.version, gamesPerSubject: opt.games, seed: opt.seed,
      subjects: subjects.length, matches: agg.matches, seconds: Math.round((Date.now() - t0) / 1000),
      date: new Date().toISOString(), cpus: os.cpus().length, workers: opt.workers, node: process.version, tune,
    },
    totals: {
      matches: agg.matches, avgSeconds: agg.ticks / agg.matches / 10, clashesPerMatch: agg.clashes / agg.matches,
      invalidCasts: agg.invalid, drawRate: agg.draws / agg.matches, leftWinRate: agg.leftWins / (agg.matches - agg.draws),
      damagePerMatch: agg.damage / agg.matches, hitsPerMatch: agg.hits / agg.matches,
      reasons: Object.fromEntries(REASONS.map((r, i) => [r, agg.reasons[i]])),
      chantsPerMatch: [1, 2, 3].map((l) => agg.chants[l] / agg.matches),
      interruptRate: [1, 2, 3].map((l) => (agg.chants[l] ? agg.interrupts[l] / agg.chants[l] : 0)),
      lengthHist: Array.from(agg.lengthHist),
    },
    spellIds,
    combos: combos.map((ids, i) => ({ ids, w: agg.comboW[i], d: agg.comboD[i], g: agg.comboG[i] })),
    spells: spellIds.map((id, i) => ({ id, w: agg.spellW[i], d: agg.spellD[i], g: agg.spellG[i],
      cast: agg.spCast[i], release: agg.spRel[i], hit: agg.spHit[i], blocked: agg.spBlk[i], intr: agg.spIntr[i] })),
    matrix: { w: Array.from(agg.mW), d: Array.from(agg.mD), g: Array.from(agg.mG) },
  };
  const dir = path.join(__dirname, 'out');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${out.meta.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`完成：${agg.matches} 局，用时 ${out.meta.seconds} 秒 → ${path.relative(process.cwd(), file)}`);
}

if (isMainThread) main().catch((e) => { console.error(e); process.exit(1); });
else workerMain();
