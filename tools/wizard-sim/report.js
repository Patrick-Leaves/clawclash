'use strict';
// 把模拟原始输出（tools/wizard-sim/out/<name>.json）整理成中文胜率报告要用的数据与表格片段。
// 用法：node tools/wizard-sim/report.js <主轮.json> [确认轮.json] > 摘要.md
// 报告正文由人（Agent）在此基础上撰写结论；本脚本只负责算数和出表，保证数字可复算。
const fs = require('fs');
const S = require('../../games/wizard/engine/spellbook');
const T = require('./stats');

const pct = (x) => (x * 100).toFixed(1) + '%';
const ci = (r) => `${pct(r.p)}（${pct(r.lo)}–${pct(r.hi)}）`;

function load(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

// 主轮 + 确认轮合并：确认轮只覆盖被复查的组合，按局数相加
function mergeCombos(main, confirm) {
  const combos = main.combos.map((c) => ({ ...c }));
  if (confirm) confirm.combos.forEach((c, i) => { combos[i].w += c.w; combos[i].d += c.d; combos[i].g += c.g; });
  return combos;
}

function analyze(main, confirm) {
  const book = S.book(main.meta.version);
  const combos = mergeCombos(main, confirm).map((c, i) => ({ i, ...c, r: T.rate(c.w, c.d, c.g) }));
  for (const c of combos) { c.cls = T.classify(c.r); c.gate = T.classify(c.r, T.GATE); }
  const counts = { in: 0, unsure: 0, out: 0 }, gate = { in: 0, unsure: 0, out: 0 };
  for (const c of combos) { counts[c.cls]++; gate[c.gate]++; }
  const sorted = combos.slice().sort((a, b) => b.r.p - a.r.p);
  const spells = main.spells.map((s) => ({ ...s, r: T.rate(s.w, s.d, s.g), name: book[s.id].name, level: book[s.id].level }));
  const n = main.spellIds.length;
  let mMax = null, mMin = null;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    if (a === b) continue;
    const k = a * n + b;
    const r = T.rate(main.matrix.w[k], main.matrix.d[k], main.matrix.g[k]);
    const cell = { a: main.spellIds[a], b: main.spellIds[b], r };
    if (!mMax || r.p > mMax.r.p) mMax = cell;
    if (!mMin || r.p < mMin.r.p) mMin = cell;
  }
  const group = (pred) => {
    let w = 0, d = 0, g = 0, k = 0;
    for (const c of combos) if (pred(c.ids)) { w += c.w; d += c.d; g += c.g; k++; }
    return { k, r: T.rate(w, d, g) };
  };
  const groups = {
    noBlock: group((ids) => !ids.includes('shield') && !ids.includes('dispel') && !ids.includes('guardian')),
    doubleArea: group((ids) => ids.includes('blast') && ids.includes('hellfire')),
    doubleDark: group((ids) => ids.includes('shadowblade') && ids.includes('hellfire')),
  };
  return { combos, counts, gate, sorted, spells, mMax, mMin, groups };
}

function comboLabel(ids, book) { return ids.map((id) => book[id].name).join('、'); }

function render(main, confirm) {
  const book = S.book(main.meta.version);
  const a = analyze(main, confirm);
  const t = main.totals;
  const L = [];
  L.push(`- 主轮：${main.meta.matches} 局（${main.meta.subjects} 个组合 × 每组合 ${main.meta.gamesPerSubject} 局当主角），用时 ${main.meta.seconds} 秒，${main.meta.workers} 个并行进程，Node ${main.meta.node}`);
  if (confirm) L.push(`- 确认轮：${confirm.meta.matches} 局（${confirm.meta.subjects} 个组合 × 每组合 ${confirm.meta.gamesPerSubject} 局），用时 ${confirm.meta.seconds} 秒`);
  const gs = a.combos.map((c) => c.g);
  L.push(`- 每个组合参与的局数：最少 ${Math.min(...gs)}、最多 ${Math.max(...gs)}`);
  L.push('');
  L.push('| 指标 | 结果 | 门槛 |');
  L.push('|---|---|---|');
  L.push(`| **组合胜率在 30%–70%（硬门槛：无必胜 / 必败）** | ${a.gate.in} / 3375 | 全部 |`);
  L.push(`| 点估计越过 30% / 70% 但统计上不确定 | ${a.gate.unsure} | 需大样本复核 |`);
  L.push(`| 统计上确定越过 30% / 70% | ${a.gate.out} | 0 |`);
  L.push(`| 组合胜率在 45%–55%（参考线） | ${a.counts.in} / 3375 | 越多越好 |`);
  L.push(`| 组合胜率范围 | ${pct(a.sorted[a.sorted.length - 1].r.p)} – ${pct(a.sorted[0].r.p)} | 30%–70% |`);
  const sp = a.spells.slice().sort((x, y) => y.r.p - x.r.p);
  L.push(`| 咒语携带方胜率范围 | ${pct(sp[sp.length - 1].r.p)}（${sp[sp.length - 1].name}）– ${pct(sp[0].r.p)}（${sp[0].name}） | 参考 45%–55% |`);
  L.push(`| 咒语两两对打最大胜率（代理指标） | ${pct(a.mMax.r.p)}（携带${book[a.mMax.a].name} 对 携带${book[a.mMax.b].name}） | ≤ 70% |`);
  L.push(`| 平局率 | ${pct(t.drawRate)} | < 2% |`);
  L.push(`| 平均一局时长 | ${t.avgSeconds.toFixed(1)} 秒 | 30–75 秒 |`);
  L.push(`| 左右座位胜率 | 左 ${pct(t.leftWinRate)} | 约 50% |`);
  L.push(`| 光束对撞 | 每局 ${t.clashesPerMatch.toFixed(2)} 次 | 1–4 次（观察指标） |`);
  L.push(`| 被打断比例（一 / 二 / 三级） | ${t.interruptRate.map(pct).join(' / ')} | 三级 30%–60%（观察指标） |`);
  L.push(`| 结束方式 | ${Object.entries(t.reasons).filter(([, v]) => v).map(([k, v]) => `${k} ${pct(v / t.matches)}`).join('，')} | — |`);
  L.push('');
  L.push('**各咒语携带方胜率**');
  L.push('');
  L.push('| 级别 | 咒语 | 胜率（95% 区间） | 判定 | 每局发起 | 命中率 | 被挡率 | 被打断率 |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const s of a.spells.slice().sort((x, y) => x.level - y.level || y.r.p - x.r.p)) {
    const per = (x) => (s.g ? (x / s.g).toFixed(2) : '—');      // 每名携带者每局
    const ratio = (x, y) => (y ? pct(x / y) : '—');
    L.push(`| ${s.level} | ${s.name}（\`${s.id}\`） | ${ci(s.r)} | ${T.classify(s.r) === 'in' ? '达标' : T.classify(s.r) === 'out' ? '**越界**' : '不确定'} | ${per(s.cast)} | ${ratio(s.hit, s.release)} | ${ratio(s.blocked, s.release)} | ${ratio(s.intr, s.cast)} |`);
  }
  L.push('');
  L.push('**最强 10 个组合**');
  L.push('');
  L.push('| 组合 | 胜率（95% 区间） | 局数 |');
  L.push('|---|---|---|');
  for (const c of a.sorted.slice(0, 10)) L.push(`| ${comboLabel(c.ids, book)} | ${ci(c.r)} | ${c.g} |`);
  L.push('');
  L.push('**最弱 10 个组合**');
  L.push('');
  L.push('| 组合 | 胜率（95% 区间） | 局数 |');
  L.push('|---|---|---|');
  for (const c of a.sorted.slice(-10).reverse()) L.push(`| ${comboLabel(c.ids, book)} | ${ci(c.r)} | ${c.g} |`);
  L.push('');
  L.push('**风险组合组**');
  L.push('');
  L.push('| 组别 | 组合数 | 合计胜率（95% 区间） |');
  L.push('|---|---|---|');
  L.push(`| 没有任何「挡」（无护壁咒、止咒令、守护兽召唤） | ${a.groups.noBlock.k} | ${ci(a.groups.noBlock.r)} |`);
  L.push(`| 两个三级咒都是区域咒（爆燃咒 + 魔焰） | ${a.groups.doubleArea.k} | ${ci(a.groups.doubleArea.r)} |`);
  L.push(`| 同时带两个黑魔法（无影刃 + 魔焰） | ${a.groups.doubleDark.k} | ${ci(a.groups.doubleDark.r)} |`);
  return { markdown: L.join('\n'), analysis: a };
}

if (require.main === module) {
  const [, , mainFile, confirmFile] = process.argv;
  const main = load(mainFile);
  const confirm = confirmFile ? load(confirmFile) : null;
  const { markdown, analysis } = render(main, confirm);
  process.stdout.write(markdown + '\n');
  if (process.env.WIZ_FLAGGED_OUT) {
    // 需要大样本复核的组合：点估计离 30% / 70% 不足 3 个百分点或已越过
    const flagged = analysis.combos.filter((c) => c.r.p < 0.33 || c.r.p > 0.67).map((c) => c.i);
    fs.writeFileSync(process.env.WIZ_FLAGGED_OUT, JSON.stringify(flagged));
  }
}

module.exports = { analyze, render };
