# 巫师对决正式入口按需加载与内存上限调整 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 正式页面 `/g/wizard` 的试玩和回放改用按需加载，内存上限按"只考虑桌面电脑"放宽，让手绘混合长回放不再因为反复等图而变慢。

**Architecture:** 分四步走：
1. 用现成的隔离 Chrome 诊断脚本做上限实验。实验只在诊断时替换发给浏览器的上限数字，从中选出能流畅播放的最小图片池和阶段清单缓存。
2. 把各项额度集中成 `frame-residency.js` 里的 `LIMITS` 常量，并同步修改测试。
3. 把 `games/wizard/index.js` 的脚本清单换成按需加载链。
4. 在整页上实测回放和整局试玩，然后更新文档、在本地提交。

**Tech Stack:** 游戏代码为 Node ≥ 22、零第三方依赖（本机 v26.4.0）；测试用 `node:test`；QA 诊断用本机 Playwright 1.62.1 驱动无界面 Chrome。

## 给主人的三句话

1. **要做的事**：正式页面改用按需加载，同时放宽图片缓存、辅助内存和总预算的限制，只按桌面电脑验收。
2. **做法**：先实测几档缓存大小，选能流畅播放的最小一档；再改代码；然后在本机 Chrome 里完整看回放、打试玩；最后更新文档，在本地存档。
3. **需要你的地方**：如果实验里没有任何一档能让回放达到正常速度的 95%，我会停下来找你商量。全程不推送代码、不上线、不碰服务器。

## Global Constraints

- **只在本地**：不推送到 Gitee/GitHub，不部署，不碰服务器。生产环境 clawclash.cn 仍是三款游戏。
- **分支**：`codex/wizard-animation-upgrade`，基线提交 `882f00b`。不要动未跟踪目录 `.superpowers/wizard-event-actor-Jp68Ho/`。
- **产品决定**（主人，2026-11-22）：
  - 正式入口采用按需加载；
  - 调大内存上限；
  - 不考虑低配手机，只按桌面电脑验收。
- **新预算**（主人批准本计划，即视为同意以下数值）：

  | 项目 | 新额度 |
  |---|---|
  | 图片池 | N MiB，N ∈ {8, 16, 24, 32}，由 Task 1 选定 |
  | 阶段清单缓存 | S KiB，S ∈ {512, 2048}，由 Task 1 选定 |
  | 辅助 JS（Chrome 自然堆峰值增量） | ≤ 48 MiB |
  | 保守合计（紧凑、标准两种画布档共用） | ≤ 192 MiB |

- **保持不变的额度**：帧变体 2 MiB；并行响应/解码输入 2 MiB；并发 2；画布后备 2560×1440（低画质）和 3840×2160。
- **流畅度门槛**（四项都要满足）：
  - 折合速度（媒体时长 ÷ 实际耗时）≥ 0.95×；
  - 可见帧间隔 P95 ≤ 33.4 ms；
  - 处理耗时 P95 ≤ 8.3 ms；
  - 长时间播放无持续增长：最后一个完整 10 秒窗口的堆低点，减去第一个完整窗口的低点，不超过 2 MiB。
- **不改动的部分**：
  - 规则引擎、回放校验；
  - `assets.js` 的旧路径，包括其中的 64/96 MiB 判定；
  - `motion.js`、`effects.js`、`handpainted.js` 文件本身（测试和制作工具还要用）；
  - 资源路由、`deploy.js`。
- **依赖**：游戏代码零第三方依赖。Chrome 诊断沿用以下两项：
  - Playwright：`C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright`，可用环境变量 `WIZARD_PLAYWRIGHT` 覆盖；
  - Chrome：`C:/Program Files/Google/Chrome/Application/chrome.exe`，可用 `WIZARD_CHROME` 覆盖。
- **诊断纪律**：同一时间只跑一个 Chrome 诊断，并行会互相拖慢，测出的速度失真。超过 2 分钟的命令放到后台跑。
- **测试命令**：
  - 全量：`node --test --test-concurrency=1`
  - 巫师专项：`node --test --test-concurrency=1 test/wizard*.test.js`
  - 规则：`node test_rules.js`（`npm run` 在本机偶发 `spawn EPERM`，所以直接用 node）
  - 差异检查：`git diff --check`
  - 宣布"全绿"之前，全量和规则两条都必须跑过。
- **全量手绘仍暂停**：不新增素材，不开工昏雷、霜冻、魔焰。
- **提交信息**：以 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` 结尾。
- **文档规范**：用中文写，结论先行；不写密钥、密码、服务器 IP。
- **汇报规范**：每个任务结束后，用一两句大白话告诉主人改了什么、对他有什么影响、下一步做什么。

## 开工前必读

- `AGENTS.md`：项目说明与红线。
- `QA/巫师对决资源返修_2026-11-17/辅助堆峰值成因与预算口径分析_2026-11-22.md`：6 MiB 门槛为什么过不了，0.65× 是怎么来的。
- `docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md` §4、§5：原预算合同。
- `QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs`：Chrome 诊断脚本，本计划在它上面加参数。

## 背景事实（2026-11-22 已逐条核对）

- **切换的原理**：
  - 正式页面的脚本清单在 `games/wizard/index.js` 的 `client.scripts`。
  - `assets.js` 的 `prepare()` 规则是：请求里带了 `motionManifest`，就走旧路径。`render.js` 总是传 `root.WizardMotion`，所以页面加载了 `motion.js` 就一定走旧路径。
  - 页面没加载 `motion.js`、又有 `WizardResourceIndex` 时，走按需加载。
  - 因此切换的做法是：去掉 `motion.js`、`effects.js`、`handpainted.js`，加入按需加载链。诊断脚本里的候选页就是这样替换的。2026-11-22 已用临时服务器验证过这条接线。
- **图片池上限**：写在 `games/wizard/public/frame-residency.js` 的 `createPool`，默认 8 MiB，超过 8 MiB 直接报错。预算判定在同一文件的 `measureResidencyBudget`，数值为 8 / 2 / 6 / 2 MiB 与 64/96 MiB。`app.js` 用默认值建共享池，不需要改。
- **阶段清单缓存上限**：写在 `games/wizard/public/streamed-assets.js` 第 12–13 行，默认 512 KiB，超过即报错。
- **图片不缓存**：图片下载使用 `cache:'no-store'`，服务器也回 `no-store`。图片被挤出缓存后再要用，得重新下载、重新解码。
- **依赖这些数字的测试**：
  - `test/wizard-frame-residency.test.js` 第 25 行：断言默认池放不下一张 2048×2048 的图；
  - `test/wizard-residency-budget.test.js`：全部 4 项；
  - `test/wizard-replay-ui.test.js` 第 44–56 行：脚本清单的精确值。
- **诊断脚本 `--long-only` 的输出字段**：
  - `longPlayback` 下：`wallMs`、`coldSteps`、`frames`、`paintGapP95Ms`、`cpuP95Ms`、`jsPeakDeltaFromIdle`，以及 `heap.timeline`（每项为 `[时间, usedSize, …]`）；
  - `afterLong.sharedPool` 下：`maxBytes`、`peakImageBytes`；
  - `afterLong.debug.residency.metadata.stageCache` 下：`limitBytes`、`evictions`；
  - 媒体时长固定为 91.2 秒：900 步 × 100 ms，加 1.2 秒终局尾段。
- **基线测试数**（AGENTS.md，2026-11-22）：
  - 全量 974 项：973 通过、1 跳过、0 失败；
  - 巫师专项 632 项：631 通过、1 跳过；
  - 规则 12/12。

## 文件地图

| 文件 | 动作 | 职责 |
|---|---|---|
| `QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs` | 改 | Task 1：新增 `--pool-mib`、`--stage-kib` 参数与下载次数统计。Task 4：新增 `--live-long` 整局试玩，预算模型改读新值 |
| `QA/巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs` | 新 | 堆曲线的 10 秒窗口统计，实验和验收共用 |
| `…/harness-run.cjs` | 新 | 跑一次诊断并压缩归档结果，实验和验收共用 |
| `…/run-experiment.cjs` | 新 | 依次跑 16 组上限实验，以及复核 |
| `…/experiment-summary.cjs` | 新 | 输出实验对照表，按规则选值 |
| `…/run-acceptance.cjs` | 新 | 依次跑五组整页验收 |
| `…/acceptance-summary.cjs` | 新 | 按 `LIMITS` 和流畅度门槛逐项判定 |
| `…/README.md` | 新 | 中文记录：实验、选值、验收结论 |
| `…/raw/smoke/`、`…/raw/experiment/`、`…/raw/acceptance/`（均为 `*.json.gz`） | 生成 | Chrome 原始结果 |
| `games/wizard/public/frame-residency.js` | 改 | 新增并导出 `LIMITS`；池默认值、上限检查和预算判定都改读它 |
| `games/wizard/public/streamed-assets.js` | 视 Task 1 结果改 | 阶段清单缓存上限，只在选定 2048 KiB 时改 |
| `games/wizard/index.js` | 改 | 正式页面脚本清单换成按需加载链 |
| `test/wizard-frame-residency.test.js` | 改 | 新增 2 项；第 25 行改为按上限计算 |
| `test/wizard-residency-budget.test.js` | 改 | 期望值改为桌面单档合同 |
| `test/wizard-stage-player.test.js` | 视 Task 1 结果改 | 新增 1 项，只在阶段缓存调为 2048 KiB 时加 |
| `test/wizard-replay-ui.test.js` | 改 | 脚本清单精确值 |
| `test/wizard-streamed-entry.test.js` | 新 | 起临时服务器，确认正式页面已接上按需加载 |
| `docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md` | 改 | 追加 §5.3 新预算 |
| `QA/巫师对决资源返修_2026-11-17/辅助堆峰值成因与预算口径分析_2026-11-22.md` | 改 | 第 6 节末尾追加决定记录 |
| `AGENTS.md`、`QA/README.md` | 改 | 顶部状态行和测试数 |

---

### Task 1: 上限实验（只测量，不改游戏代码）

预计 1.5 小时，其中机器自动跑约 50 分钟。

**Files:**
- Modify: `QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/README.md`

**Interfaces:**
- Consumes: 现有诊断参数 `--staged --history --matrix --long-only --only=<pixel|handpainted> --layout=desktop`。
- Produces:
  - 诊断参数 `--pool-mib=<8|16|24|32>`、`--stage-kib=<512|2048>`。结果字段为 `report.experimentOverride = { poolMiB, stageKiB }`，没传这两个参数时为 `null`。
  - 长回放结果字段 `longPlayback.fetches = { png: { total, unique }, json: { total, unique } }`，从页面打开起累计。
  - 页内监视对象 `window.__resourceQa.fetches` 和 `window.__resourceQa.liveStarts`，后者供 Task 4 使用。
  - `heap-windows.cjs` 导出 `{ MiB, heapWindows(timeline, baseBytes), mib(bytes, digits?) }`。其中 `heapWindows` 返回 `{ full, firstLow, lastLow, growth, peak }`。
  - `harness-run.cjs` 导出 `runHarness(name, args, outDir)`，返回归档文件路径。
  - 选定值 **N**（图片池，MiB）和 **S**（阶段清单缓存，KiB），写进 README。

- [ ] **Step 1: 确认基线是绿的**

运行以下命令，约 3 分钟：
```bash
node --test --test-concurrency=1 test/wizard*.test.js
node test_rules.js
git rev-parse --short HEAD
```
预期结果：
- 巫师专项输出 `# tests 632`、`# pass 631`、`# skipped 1`、`# fail 0`；
- 规则 12 项全过；
- HEAD 为 `882f00b`。若已有更新的提交，记下实际值。

只要 0 失败就继续。数字和记录不一致时，如实写进 README。

- [ ] **Step 2: 诊断脚本加上限替换参数**

在 `chrome-streamed-player.cjs` 中 `const sources = readSources();` 这一行之后插入：

```js
// 仅供上限实验：把发给浏览器的 frame-residency / streamed-assets 源码里的默认上限换成指定值。
// 生产代码改用 LIMITS 后这些锚点会消失，那时再传这两个参数会直接报错，防止误用。
const experimentOverride = {};
function patchOnce(name, from, to) {
  const text = sources[name].toString('utf8');
  const at = text.indexOf(from);
  assert.ok(at >= 0 && text.indexOf(from, at + 1) < 0, `${name}: expected exactly one "${from}"`);
  sources[name] = Buffer.from(text.slice(0, at) + to + text.slice(at + from.length));
}
const poolMiB = argument('pool-mib');
if (poolMiB) {
  assert.match(poolMiB, /^(8|16|24|32)$/);
  patchOnce('frame-residency', 'maxBytes = 8 * MiB,', `maxBytes = ${poolMiB} * MiB,`);
  patchOnce('frame-residency', 'maxBytes > 8 * MiB', `maxBytes > ${poolMiB} * MiB`);
  experimentOverride.poolMiB = Number(poolMiB);
}
const stageKiB = argument('stage-kib');
if (stageKiB) {
  assert.match(stageKiB, /^(512|2048)$/);
  patchOnce('streamed-assets', 'options.stageCacheBytes ?? 512 * 1024;', `options.stageCacheBytes ?? ${stageKiB} * 1024;`);
  patchOnce('streamed-assets', 'stageLimit > 512 * 1024', `stageLimit > ${stageKiB} * 1024`);
  experimentOverride.stageKiB = Number(stageKiB);
}
```

在 `report.unmeasured = [...]` 这一行之后加一行：

```js
report.experimentOverride = Object.keys(experimentOverride).length ? experimentOverride : null;
```

插入点位于 `const report = {...}` 之前，所以 `report.sourceDigests` 记录的是替换后源码的摘要，事后可以追溯。2026-11-22 已核对：四个锚点字符串在各自文件里都恰好出现一次。

- [ ] **Step 3: 诊断脚本统计资源下载次数**

把 `instrument()` 里的这一行：

```js
    const monitor = window.__resourceQa = { player: null, frame: null, resources: null, created: 0, frames: 0, errors: [] };
```

改为：

```js
    const monitor = window.__resourceQa = { player: null, frame: null, resources: null, created: 0, frames: 0, errors: [],
      fetches: { png: { total: 0, urls: new Set() }, json: { total: 0, urls: new Set() } } };
```

在 `if (url?.includes('/resources/') && url.endsWith('.png')) mark('firstImageFetch');` 之后加：

```js
      const kind = url?.includes('/resources/') ? (url.endsWith('.png') ? 'png' : url.endsWith('.json') ? 'json' : null) : null;
      if (kind) { monitor.fetches[kind].total++; monitor.fetches[kind].urls.add(url); }
```

在 `window.WizardRender = { ...render, createLive(canvas, options, hooks) {` 之后、`monitor.live = render.createLive(canvas, options, {` 之前加下面两行。Task 4 的整局试玩靠它识别新开局：

```js
      monitor.liveStarts = (monitor.liveStarts || 0) + 1;
      monitor.liveFrame = null;
```

在 `measureWholeMatch()` 里，把：

```js
      coldWaitP95Ms: quantile(waits), end: q.frame, endTick: q.player.endTick(), result: q.end,
```

改为：

```js
      coldWaitP95Ms: quantile(waits), end: q.frame, endTick: q.player.endTick(), result: q.end,
      fetches: Object.fromEntries(Object.entries(q.fetches).map(([kind, c]) => [kind, { total: c.total, unique: c.urls.size }])),
```

`total − unique` 就是同一张图被重复下载的次数，用来验证"挤出缓存后重新下载"这个猜测。

- [ ] **Step 4: 新建共用的堆曲线统计**

`QA/巫师对决按需加载与上限调整_2026-11-22/heap-windows.cjs`：

```js
'use strict';
// 长回放 / 整局试玩的 JS 堆曲线窗口统计。读数是相对空闲堆的增量；
// 10 秒一窗，样本少于 50 个的残窗不计（采样约每 100 ms 一次）。
const MiB = 1048576;
const WINDOW_MS = 10_000;
const MIN_WINDOW_SAMPLES = 50;

function heapWindows(timeline, baseBytes) {
  if (!Array.isArray(timeline) || timeline.length === 0 || !Number.isFinite(baseBytes)) {
    throw Error('heap timeline and idle baseline required');
  }
  const t0 = timeline[0][0];
  const windows = new Map();
  for (const [t, used] of timeline) {
    const key = Math.floor((t - t0) / WINDOW_MS);
    const w = windows.get(key) || { n: 0, min: Infinity, max: -Infinity };
    w.n++;
    w.min = Math.min(w.min, used - baseBytes);
    w.max = Math.max(w.max, used - baseBytes);
    windows.set(key, w);
  }
  const full = [...windows.entries()].sort((a, b) => a[0] - b[0]).map(([, w]) => w)
    .filter(w => w.n >= MIN_WINDOW_SAMPLES);
  if (full.length < 2) throw Error('need at least two full 10-second windows');
  const firstLow = full[0].min, lastLow = full[full.length - 1].min;
  return { full, firstLow, lastLow, growth: lastLow - firstLow, peak: Math.max(...full.map(w => w.max)) };
}
const mib = (bytes, digits = 2) => (bytes == null ? '—' : (bytes / MiB).toFixed(digits));
module.exports = { MiB, heapWindows, mib };
```

- [ ] **Step 5: 新建共用的"跑一次并归档"**

`QA/巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs`：

```js
'use strict';
// 跑一次隔离 Chrome 诊断（总是带 --staged --history），把 result.json 压缩归档到 outDir/<name>.json.gz。
// 已有归档就跳过（中断后重跑可续上）；失败时另存 <name>.FAILED.json.gz 并抛错，不会被当成已完成跳过。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const harness = path.join(root, 'QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs');

function runHarness(name, args, outDir) {
  const target = path.join(outDir, name + '.json.gz');
  if (fs.existsSync(target)) { console.log('已有结果，跳过', name); return target; }
  fs.mkdirSync(outDir, { recursive: true });
  console.log('开始', name, new Date().toISOString());
  const run = spawnSync(process.execPath, [harness, '--staged', '--history', ...args],
    { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  let summary;
  try { summary = JSON.parse(run.stdout.trim().split(/\r?\n/).pop()); }
  catch { throw Error(`${name}: 诊断脚本没有输出结果摘要\n${run.stdout}\n${run.stderr}`); }
  const raw = zlib.gzipSync(fs.readFileSync(path.join(summary.output, 'result.json')));
  if (run.status !== 0 || summary.completed !== true) {
    fs.writeFileSync(path.join(outDir, name + '.FAILED.json.gz'), raw);
    throw Error(`${name} 失败：${JSON.stringify(summary.errors)}`);
  }
  fs.writeFileSync(target, raw, { flag: 'wx' });
  console.log('完成', name, new Date().toISOString());
  return target;
}
module.exports = { runHarness };
```

- [ ] **Step 6: 新建实验运行器**

`QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs`：

```js
'use strict';
// 图片池 / 阶段清单缓存上限实验：桌面 900 步长回放，
// 像素与手绘混合 × 图片池 8/16/24/32 MiB × 阶段清单缓存 512/2048 KiB，共 16 组。
// 用法（仓库根目录）：
//   node "QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs"                # 跑全部（已有的跳过）
//   node "QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs" --confirm=32:512  # 选定组合两种美术各复跑一次
const path = require('node:path');
const { runHarness } = require('./harness-run.cjs');

const out = path.join(__dirname, 'raw', 'experiment');
const POOLS = [8, 16, 24, 32], STAGES = [512, 2048], STYLES = ['pixel', 'handpainted'];
const confirm = process.argv.find(arg => arg.startsWith('--confirm='));
const plan = [];
if (confirm) {
  const [poolMiB, stageKiB] = confirm.slice('--confirm='.length).split(':').map(Number);
  if (!POOLS.includes(poolMiB) || !STAGES.includes(stageKiB)) throw Error('用法：--confirm=<8|16|24|32>:<512|2048>');
  for (const style of STYLES) plan.push({ style, poolMiB, stageKiB, suffix: '-confirm' });
} else {
  for (const stageKiB of STAGES) for (const poolMiB of POOLS) for (const style of STYLES) {
    plan.push({ style, poolMiB, stageKiB, suffix: '' });
  }
}
for (const { style, poolMiB, stageKiB, suffix } of plan) {
  runHarness(`${style}-desktop-pool${poolMiB}-stage${stageKiB}${suffix}`,
    ['--matrix', '--long-only', `--only=${style}`, '--layout=desktop', `--pool-mib=${poolMiB}`, `--stage-kib=${stageKiB}`], out);
}
console.log('全部完成。下一步：node "QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs"');
```

- [ ] **Step 7: 新建实验对照表与选值规则**

`QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs`：

```js
'use strict';
// 图片池 / 阶段清单缓存上限实验对照表。只读 raw/experiment/*.json.gz，不启动浏览器、不写文件。
// 选值规则：按内存代价从小到大（图片池 8→32 MiB；同一图片池内阶段缓存 512→2048 KiB），
// 取第一组「像素与手绘混合两种美术、所有已跑结果（含复核）的折合速度都 ≥ 0.95×」的组合。
// 用法（仓库根目录）：node "QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs"
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { MiB, heapWindows, mib } = require('./heap-windows.cjs');

const RAW = path.join(__dirname, 'raw', 'experiment');
const MEDIA_MS = 91_200; // 900 规则步 × 100 ms + 1.2 秒终局尾段
const SPEED_GATE = 0.95;
const POOLS = [8, 16, 24, 32], STAGES = [512, 2048], STYLES = ['pixel', 'handpainted'];

const rows = fs.readdirSync(RAW).filter(name => name.endsWith('.json.gz') && !name.includes('FAILED')).sort().map(name => {
  const report = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(RAW, name))).toString('utf8'));
  if (report.completed !== true || report.errors.length) throw Error(`${name} 未完成：${report.errors.join('\n')}`);
  const c = report.cases[0], long = c.longPlayback, pool = c.afterLong.sharedPool;
  const stage = c.afterLong.debug.residency.metadata.stageCache;
  const override = report.experimentOverride || {};
  if (pool.maxBytes !== override.poolMiB * MiB) throw Error(`${name}: 图片池替换未生效（实际 ${pool.maxBytes} B）`);
  if (stage.limitBytes !== override.stageKiB * 1024) throw Error(`${name}: 阶段缓存替换未生效（实际 ${stage.limitBytes} B）`);
  const w = heapWindows(long.heap.timeline, c.openingHeap.initial.usedSize);
  return {
    style: c.fixture.style, poolMiB: override.poolMiB, stageKiB: override.stageKiB, confirm: name.includes('-confirm'),
    speed: MEDIA_MS / long.wallMs, coldSteps: long.coldSteps, frames: long.frames,
    png: long.fetches.png, json: long.fetches.json, stageEvictions: stage.evictions,
    poolPeak: pool.peakImageBytes, jsPeak: long.jsPeakDeltaFromIdle, firstLow: w.firstLow, lastLow: w.lastLow,
    gap: long.paintGapP95Ms, cpu: long.cpuP95Ms,
  };
});
for (const style of STYLES) for (const poolMiB of POOLS) for (const stageKiB of STAGES) {
  if (!rows.some(r => !r.confirm && r.style === style && r.poolMiB === poolMiB && r.stageKiB === stageKiB)) {
    throw Error(`缺少结果：${style} / 图片池 ${poolMiB} MiB / 阶段缓存 ${stageKiB} KiB，先跑完 run-experiment.cjs`);
  }
}
const order = (a, b) => a.stageKiB - b.stageKiB || a.poolMiB - b.poolMiB || a.style.localeCompare(b.style) || a.confirm - b.confirm;
console.log('| 美术 | 图片池 | 阶段缓存 | 折合速度 | 冷等待帧/总帧 | 图片下载 总/不同 | 清单下载 总/不同 | 阶段淘汰 | 图片池峰值 | JS 峰值增量 | 首→末窗低点 | 帧间隔 P95 | 处理 P95 |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const r of rows.sort(order)) {
  console.log(`| ${r.style === 'pixel' ? '像素' : '手绘混合'}${r.confirm ? '（复核）' : ''} | ${r.poolMiB} MiB | ${r.stageKiB} KiB | ` +
    `${r.speed.toFixed(3)}× | ${r.coldSteps}/${r.frames} | ${r.png.total}/${r.png.unique} | ${r.json.total}/${r.json.unique} | ` +
    `${r.stageEvictions} | ${mib(r.poolPeak)} MiB | ${mib(r.jsPeak)} MiB | ${mib(r.firstLow)}→${mib(r.lastLow)} MiB | ` +
    `${r.gap.toFixed(1)} ms | ${r.cpu.toFixed(1)} ms |`);
}
const passes = (poolMiB, stageKiB) => STYLES.every(style => {
  const group = rows.filter(r => r.style === style && r.poolMiB === poolMiB && r.stageKiB === stageKiB);
  return group.length > 0 && group.every(r => r.speed >= SPEED_GATE);
});
let pick = null;
for (const poolMiB of POOLS) for (const stageKiB of STAGES) if (!pick && passes(poolMiB, stageKiB)) pick = { poolMiB, stageKiB };
if (!pick) {
  console.log(`\n结论：没有任何组合让两种美术都达到 ${SPEED_GATE}×。停止，向主人汇报，不进入 Task 2。`);
  process.exitCode = 2;
} else {
  const confirmed = STYLES.every(style => rows.some(r => r.confirm && r.style === style
    && r.poolMiB === pick.poolMiB && r.stageKiB === pick.stageKiB));
  console.log(`\n${confirmed ? '最终选定' : '推荐（待复核）'}：图片池 ${pick.poolMiB} MiB，阶段清单缓存 ${pick.stageKiB} KiB`);
  if (!confirmed) console.log(`下一步：node "QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs" --confirm=${pick.poolMiB}:${pick.stageKiB}`);
}
```

- [ ] **Step 8: 单跑一组，确认替换真的生效**

运行以下命令，约 3 分钟：
```bash
node -e "require('./QA/巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs').runHarness('smoke-pixel-pool16-stage2048', ['--matrix','--long-only','--only=pixel','--layout=desktop','--pool-mib=16','--stage-kib=2048'], 'QA/巫师对决按需加载与上限调整_2026-11-22/raw/smoke')"
node -e "const z=require('zlib'),fs=require('fs');const r=JSON.parse(z.gunzipSync(fs.readFileSync('QA/巫师对决按需加载与上限调整_2026-11-22/raw/smoke/smoke-pixel-pool16-stage2048.json.gz')));const c=r.cases[0];console.log(JSON.stringify({override:r.experimentOverride,maxBytes:c.afterLong.sharedPool.maxBytes,stageLimit:c.afterLong.debug.residency.metadata.stageCache.limitBytes,fetches:c.longPlayback.fetches,wallMs:c.longPlayback.wallMs}))"
```
预期结果：
- 第一条命令打印"完成 smoke-pixel-pool16-stage2048"；
- 第二条命令输出中，`override` 为 `{"poolMiB":16,"stageKiB":2048}`，`maxBytes` 为 `16777216`，`stageLimit` 为 `2097152`，且满足 `fetches.png.total ≥ fetches.png.unique > 0`。

任何一项不对就停下，回头检查 Step 2、Step 3 的插入位置。

- [ ] **Step 9: 后台跑完 16 组**

放到后台运行，约 40–50 分钟，期间不要跑别的 Chrome 诊断：
```bash
node "QA/巫师对决按需加载与上限调整_2026-11-22/run-experiment.cjs"
```
预期结果：16 行"完成 …"，最后一行是"全部完成"。

中途某组失败时，会留下 `*.FAILED.json.gz` 并报错。先看报错，修好原因后删掉那个 FAILED 文件，再重跑同一条命令。已完成的组会自动跳过。

- [ ] **Step 10: 出对照表、选值、复核**

运行：
```bash
node "QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs"
```
- **输出"推荐（待复核）：图片池 N MiB，阶段清单缓存 S KiB"**：照它打印的下一步命令复跑，约 5 分钟，然后再运行一次 summary。复核不达标时，summary 会自动改推荐下一组；继续照提示复核，直到出现"最终选定"。
- **输出"没有任何组合……停止"**：**停在这里**。把整张表交给主人，说明放大缓存仍然不够快，需要另想办法（例如提前预载下一段画面），这已超出本计划的范围。

- [ ] **Step 11: 写实验记录**

新建 `QA/巫师对决按需加载与上限调整_2026-11-22/README.md`，结构如下。表中数字全部照抄 summary 输出，不要手算：

```markdown
# 巫师对决：正式入口按需加载与内存上限调整 · 2026-11-22

**结论先行**：（Task 4 完成后补写三句话：选定了多大的缓存、正式页面是否已切换、回放和试玩是否流畅。）

> 范围：仅本地。没有推送，没有部署，也没有改动服务器。

## 1. 上限实验（Task 1）

**为什么做**：图片池为 8 MiB 时，手绘混合长回放只有约 0.65 倍速。推测原因是：图片被挤出缓存后，又被重新下载、重新解码。这里把图片池和阶段清单缓存分别放大，看哪一档能让播放回到正常速度。

**怎么做**：在 1280×1000 的桌面窗口里，播放同一场 900 步的合法长回放，每组完整播放一遍。变量有三个：美术分像素和手绘混合两种，图片池分 8/16/24/32 MiB 四档，阶段清单缓存分 512/2048 KiB 两档，共 16 组。实验只在诊断时临时替换发给浏览器的上限数字，不改游戏代码。代码基线为 `（Step 1 记下的提交号）`。

**结果**：（粘贴 experiment-summary.cjs 输出的整张表）

**怎么读这张表**：
- "折合速度"为 1.000× 时，表示和正常速度一样快。
- "图片下载 总/不同"两个数相差越大，说明同一张图被重复下载的次数越多。

**选定**：图片池 N MiB，阶段清单缓存 S KiB。理由用一句话写：这是两种美术都达到 0.95× 的最小组合，并且已复跑确认。

**复算**：`node "QA/巫师对决按需加载与上限调整_2026-11-22/experiment-summary.cjs"`
```

- [ ] **Step 12: 提交**

```bash
git add "QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs" "QA/巫师对决按需加载与上限调整_2026-11-22" docs/superpowers/plans/2026-11-22-wizard-streamed-entry-raised-limits.md
git commit -F - <<'EOF'
qa(wizard): 图片池与阶段缓存上限长回放实验

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

- [ ] **Step 13: 向主人汇报（停点）**

用两三句话告诉主人三件事：选定了多大的缓存；手绘回放从多少倍速变成了多少倍速；内存多用了多少。

如果规则选中了某个组合，汇报后直接进入 Task 2；如果 Step 10 停下了，就等主人决定。

---

### Task 2: 把新上限写进代码（TDD）

预计 30 分钟。

**Files:**
- Modify: `games/wizard/public/frame-residency.js`。改动位置：第 8 行之后新增 `LIMITS`；第 41–45 行的 `createPool`；第 274–288 行的 `measureResidencyBudget`；第 297 行的导出。
- Modify: `test/wizard-frame-residency.test.js`：改第 25 行；文件末尾新增 2 项。
- Modify: `test/wizard-residency-budget.test.js`：整份期望值。
- 仅当 S = 2048 时：Modify `games/wizard/public/streamed-assets.js` 第 5、12、13 行；`test/wizard-stage-player.test.js` 末尾新增 1 项。

**Interfaces:**
- Consumes: Task 1 选定的 N（MiB）和 S（KiB）。
- Produces:
  - `WizardFrameResidency.LIMITS`（Node 中为 `require('…/frame-residency').LIMITS`），是一个冻结对象：
    `{ imageBytes: N * MiB, variantBytes: 2 * MiB, responseBytes: 2 * MiB, auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB }`；
  - `createPool()` 默认 `maxBytes = LIMITS.imageBytes`，超过即抛出 `invalid pool limits`；
  - `measureResidencyBudget()` 两个 profile 的 `limitBytes` 都等于 `LIMITS.totalBytes`，画布像素上限仍为 3686400 / 8294400。

下面的代码按 **N = 32** 书写。若 Task 1 选定了别的 N，把代码和测试里的 `32` 换成选定值，测试中的总额从下表取对应一行（已用 Node 算好）：

| N | 紧凑画布总额 | 紧凑余量 | 标准画布总额 | 标准余量 |
|---:|---:|---:|---:|---:|
| 8 | 102891520 | 98435072 | 139755520 | 61571072 |
| 16 | 119668736 | 81657856 | 156532736 | 44793856 |
| 24 | 136445952 | 64880640 | 173309952 | 28016640 |
| 32 | 153223168 | 48103424 | 190087168 | 11239424 |

算法：总额 = 2 × 图片池 + 2 × 画布 + 48 MiB + 6 MiB；总额上限为 201326592 B，即 192 MiB。

- [ ] **Step 1: 改写预算测试，先让它失败**

`test/wizard-residency-budget.test.js` 整份替换为：

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
let api = {};
try { api = require('../games/wizard/public/frame-residency'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const MiB = 1048576;
function measure(values = {}) {
  assert.equal(typeof api.measureResidencyBudget, 'function', 'budget implementation missing');
  return api.measureResidencyBudget({ imageBytes: api.LIMITS.imageBytes, variantBytes: 2 * MiB, canvasPixels: 3686400,
    metadataBytes: api.LIMITS.auxiliaryJsBytes, responseBytes: 2 * MiB, profile: 'compact', ...values });
}
test('desktop single-tier budget itemizes RGBA and separate extra graphics copies', () => {
  const a = measure(); assert.equal(a.totalBytes, 153223168); assert.equal(a.headroomBytes, 48103424);
  assert.equal(a.items.canvasBytes, 14745600); assert.equal(a.graphicsCopies.canvasBytes, 14745600);
  assert.equal(a.graphicsCopies.imageBytes, api.LIMITS.imageBytes); assert.equal(a.graphicsCopies.variantBytes, 2097152);
  assert.equal(a.items.metadataBytes, api.LIMITS.auxiliaryJsBytes); assert.equal(a.items.responseBytes, 2097152);
  assert.equal(a.profiles.compact.limitBytes, 201326592); assert.equal(a.profiles.standard.limitBytes, 201326592);
  assert.equal(a.pass, true); assert.equal(a.profiles.compact.pass, true); assert.equal(a.profiles.standard.pass, true);
  const b = measure({ canvasPixels: 8294400, profile: 'standard' });
  assert.equal(b.totalBytes, 190087168); assert.equal(b.headroomBytes, 11239424);
  assert.equal(b.profiles.compact.pass, false); assert.equal(b.profiles.standard.pass, true);
});
test('unknown, negative and oversized components cannot pass even with enough total headroom', () => {
  for (const values of [{ imageBytes: undefined }, { metadataBytes: null }, { responseBytes: NaN }, { variantBytes: -1 },
    { imageBytes: api.LIMITS.imageBytes + 1 }, { variantBytes: 2097153 }, { metadataBytes: api.LIMITS.auxiliaryJsBytes + 1 },
    { responseBytes: 2097153 }, { canvasPixels: 3686401 }, { profile: 'mystery' }]) {
    const result = measure(values); assert.equal(result.pass, false, JSON.stringify(values)); assert.ok(result.issues.length);
  }
  const unknown = measure({ imageBytes: undefined });
  assert.equal(unknown.items.imageBytes, null); assert.equal(unknown.totalBytes, null);
  assert.equal(unknown.profiles.standard.pass, false);
});
test('compressed bytes are solely input accounting and never substitute for decoded dimensions', () => {
  const result = measure({ imageBytes: 4 * MiB, responseBytes: 100 });
  assert.equal(result.items.imageBytes, 4194304); assert.equal(result.graphicsCopies.imageBytes, 4194304);
  assert.equal(result.items.responseBytes, 100);
});
test('empty variant cache still reserves its full two MiB plus a graphics copy', () => {
  const result = measure({ variantBytes: 0 });
  assert.equal(result.items.variantBytes, 0);
  assert.equal(result.reservations.variantBytes, 2097152);
  assert.equal(result.graphicsCopies.variantBytes, 2097152);
  assert.equal(result.totalBytes, 153223168);
});
```

- [ ] **Step 2: 图片池测试新增两项、改一处，先让它失败**

把 `test/wizard-frame-residency.test.js` 第 25 行：

```js
  await assert.rejects(p.prepare([spec('huge', 2048, 2048)]), /capacity/);
```

改为：

```js
  const side = Math.ceil(Math.sqrt(api.LIMITS.imageBytes / 4)) + 1; // 单帧解码后刚好比默认图片池大
  await assert.rejects(p.prepare([spec('huge', side, side)]), /capacity/);
```

在文件末尾追加：

```js
test('exports the desktop contract that pools and budgets share', () => {
  assert.deepEqual(api.LIMITS, { imageBytes: 32 * MiB, variantBytes: 2 * MiB, responseBytes: 2 * MiB,
    auxiliaryJsBytes: 48 * MiB, totalBytes: 192 * MiB });
  assert.ok(Object.isFrozen(api.LIMITS));
  const p = pool({ loadImage: async () => ({ width: 1, height: 1 }) });
  assert.equal(p.snapshot().maxBytes, api.LIMITS.imageBytes);
  assert.equal(p.snapshot().maxResponseBytes, api.LIMITS.responseBytes);
  p.destroy();
});

test('pool accepts the contract image ceiling and rejects one byte more', () => {
  const loadImage = async () => ({ width: 1, height: 1 });
  pool({ maxBytes: api.LIMITS.imageBytes, loadImage }).destroy();
  assert.throws(() => pool({ maxBytes: api.LIMITS.imageBytes + 1, loadImage }), /invalid pool limits/);
});
```

- [ ] **Step 3: 运行，确认失败**

运行：
```bash
node --test --test-concurrency=1 test/wizard-frame-residency.test.js test/wizard-residency-budget.test.js
```
预期结果：FAIL，报错为 `Cannot read properties of undefined (reading 'imageBytes')`，因为 `LIMITS` 还不存在。其余原有用例应当通过。

- [ ] **Step 4: 实现 `LIMITS`**

修改 `games/wizard/public/frame-residency.js`，共六处。

**①** 在 `  const MiB = 1048576;` 之后加：

```js
  // 2026-11-22 产品负责人决定：正式入口改用按需加载，只按桌面电脑验收（不考虑低配手机）。
  // 图片池由同日长回放上限实验选定（QA/巫师对决按需加载与上限调整_2026-11-22）；
  // 保守合计两种画布档共用一个总额。
  const LIMITS = Object.freeze({
    imageBytes: 32 * MiB,       // 图片池：场景＋当前帧＋冷缓存＋正在完成的解码
    variantBytes: 2 * MiB,      // 灰度/受击等帧变体
    responseBytes: 2 * MiB,     // 并行响应/解码输入
    auxiliaryJsBytes: 48 * MiB, // 所选元数据及辅助 JS（Chrome 自然堆峰值增量）
    totalBytes: 192 * MiB,      // 保守合计
  });
```

**②** 把：

```js
  function createPool({ maxBytes = 8 * MiB, maxConcurrent = 2, maxResponseBytes = 2 * MiB,
    timeoutMs = 15000, loadImage, onState } = {}) {
    if (!integer(maxBytes) || maxBytes <= 0 || maxBytes > 8 * MiB
      || !integer(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 2
      || !integer(maxResponseBytes) || maxResponseBytes <= 0 || maxResponseBytes > 2 * MiB
```

改为：

```js
  function createPool({ maxBytes = LIMITS.imageBytes, maxConcurrent = 2, maxResponseBytes = LIMITS.responseBytes,
    timeoutMs = 15000, loadImage, onState } = {}) {
    if (!integer(maxBytes) || maxBytes <= 0 || maxBytes > LIMITS.imageBytes
      || !integer(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 2
      || !integer(maxResponseBytes) || maxResponseBytes <= 0 || maxResponseBytes > LIMITS.responseBytes
```

**③** 把 `    const reservations = { variantBytes: 2 * MiB };` 改为 `    const reservations = { variantBytes: LIMITS.variantBytes };`

**④** 把：

```js
    for (const [name, limit] of Object.entries({ imageBytes: 8 * MiB, variantBytes: 2 * MiB, metadataBytes: 6 * MiB, responseBytes: 2 * MiB })) {
```

改为：

```js
    for (const [name, limit] of Object.entries({ imageBytes: LIMITS.imageBytes, variantBytes: LIMITS.variantBytes,
      metadataBytes: LIMITS.auxiliaryJsBytes, responseBytes: LIMITS.responseBytes })) {
```

**⑤** 把：

```js
    for (const [name, limits] of Object.entries({ compact: [64 * MiB, 3686400], standard: [96 * MiB, 8294400] })) {
```

改为：

```js
    for (const [name, limits] of Object.entries({ compact: [LIMITS.totalBytes, 3686400], standard: [LIMITS.totalBytes, 8294400] })) {
```

**⑥** 把 `  return { createPool, collectFrameImages, measureResidencyBudget };` 改为 `  return { createPool, collectFrameImages, measureResidencyBudget, LIMITS };`

`app.js` 用默认值建共享池，会自动跟随新值，不要改它。

- [ ] **Step 5: 运行，确认通过，并检查相邻测试**

运行：
```bash
node --test --test-concurrency=1 test/wizard-frame-residency.test.js test/wizard-residency-budget.test.js test/wizard-streamed-assets.test.js test/wizard-stage-player.test.js
```
预期结果：全部 PASS，0 失败。

- [ ] **Step 6: 阶段清单缓存上限（仅当 Task 1 选定 S = 2048 时做）**

先写失败测试，追加到 `test/wizard-stage-player.test.js` 末尾。注意要传 `fixture({ limit: null })`：这会让 `stageCacheBytes` 为 `null`，从而使用代码里的默认值。不能传 `undefined`，那会触发 fixture 自己的默认值 3000。

```js
test('stage cache defaults to the raised 2 MiB ceiling and rejects one byte more', async () => {
  const roomy = await fixture({ limit: null }).open();
  try { assert.equal(roomy.snapshot().metadata.stageCache.limitBytes, 2 * 1024 * 1024); }
  finally { roomy.destroy(); }
  await assert.rejects(fixture({ limit: 2 * 1024 * 1024 + 1 }).open(), /Invalid stage cache capacity/);
});
```

运行 `node --test --test-concurrency=1 test/wizard-stage-player.test.js`。预期：新用例 FAIL，`limitBytes` 显示为 524288。

然后修改 `games/wizard/public/streamed-assets.js`。在第 5 行 `const textBytes = …` 之后加：

```js
 // 阶段清单缓存上限：2026-11-22 上限实验后由 512 KiB 调为 2 MiB（QA/巫师对决按需加载与上限调整_2026-11-22）。
 const STAGE_CACHE_BYTES = 2 * 1024 * 1024;
```

把：

```js
  const stageLimit = options.stageCacheBytes ?? 512 * 1024;
  if (!boundValue(stageLimit) || stageLimit > 512 * 1024) throw Error('Invalid stage cache capacity');
```

改为：

```js
  const stageLimit = options.stageCacheBytes ?? STAGE_CACHE_BYTES;
  if (!boundValue(stageLimit) || stageLimit > STAGE_CACHE_BYTES) throw Error('Invalid stage cache capacity');
```

再跑一遍 Step 5 的命令。预期：全部 PASS。

- [ ] **Step 7: 提交**

```bash
git add games/wizard/public/frame-residency.js test/wizard-frame-residency.test.js test/wizard-residency-budget.test.js
git commit -F - <<'EOF'
feat(wizard): 按桌面单档预算调大图片池与辅助堆上限

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

如果做了 Step 6，同时 `git add games/wizard/public/streamed-assets.js test/wizard-stage-player.test.js`，并把提交说明的第一行改为"feat(wizard): 按桌面单档预算调大图片池、阶段缓存与辅助堆上限"。

- [ ] **Step 8: 向主人汇报**

用一两句话说明："新的内存上限已经写进代码（图片缓存 N MiB，其余见表），相关测试全部通过。正式页面还没切换，下一步就切。"

---

### Task 3: 正式页面改用按需加载（TDD）

预计 20 分钟。

**Files:**
- Modify: `games/wizard/index.js:39-54`
- Modify: `test/wizard-replay-ui.test.js:43-56`
- Create: `test/wizard-streamed-entry.test.js`

**Interfaces:**
- Consumes: Task 2 的新默认上限。`app.js` 建池时会自动使用。
- Produces: `client.scripts` 精确为下列 15 项，顺序就是加载顺序：
  1. `/wizard-engine.js`
  2. `visual`
  3. `resource-codec`
  4. `frame-residency`
  5. `bounded-transport`
  6. `resource-index`
  7. `stage-index`
  8. `streamed-assets`
  9. `assets`
  10. `snapshot-history`
  11. `presentation`
  12. `director`
  13. `render`
  14. `pixelate`
  15. `app`

  第 2–15 项的路径均为 `/games/wizard/<名>.js`。这个顺序与诊断脚本替换后的候选页一致，也就是 11-20 以来所有按需加载实测用的组合。

- [ ] **Step 1: 写失败测试，检查页面是否真的接上了按需加载**

新建 `test/wizard-streamed-entry.test.js`：

```js
'use strict';
// 正式页面 /g/wizard 的按需加载接线：起一个临时服务器，按页面实际输出的脚本顺序冷加载，
// 确认三份整套清单不再随页面加载，且资源准备交给按需模块。不启动浏览器。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { startApp } = require('./helpers/app');

test('正式页面按清单输出按需加载脚本，资源准备交给按需模块', async t => {
  const { base } = await startApp(t);
  const html = await (await fetch(base + '/g/wizard')).text();
  const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1])
    .filter(src => src === '/wizard-engine.js' || src.startsWith('/games/wizard/'));
  assert.deepEqual(srcs, require('../games/wizard').client.scripts);
  const assetsAt = srcs.indexOf('/games/wizard/assets.js');
  assert.ok(assetsAt > 0, '页面缺少 assets.js');
  const sandbox = {}; sandbox.window = sandbox; sandbox.self = sandbox;
  const context = vm.createContext(sandbox);
  for (const src of srcs.slice(0, assetsAt + 1)) {
    const res = await fetch(base + src);
    assert.equal(res.status, 200, src);
    vm.runInContext(await res.text(), context, { filename: src });
  }
  for (const name of ['WizardMotion', 'WizardSpellEffects', 'WizardHandPainted']) {
    assert.equal(sandbox[name], undefined, `${name} 不应再随正式页面加载`);
  }
  assert.equal(typeof sandbox.WizardResourceIndex, 'object');
  assert.equal(typeof sandbox.WizardStageIndex, 'object');
  sandbox.WizardStreamedAssets = {
    prepare: async request => ({ routed: 'streamed', hasIndex: request.resourceIndex === sandbox.WizardResourceIndex }),
  };
  const routed = await sandbox.WizardAssets.prepare({ artStyle: 'pixel', motionManifest: sandbox.WizardMotion }, {});
  assert.deepEqual(routed, { routed: 'streamed', hasIndex: true });
  for (const src of srcs.slice(assetsAt + 1)) assert.equal((await fetch(base + src)).status, 200, src);
});
```

调用时传入的 `motionManifest: sandbox.WizardMotion` 模仿的是 `render.js` 的真实调用。这个做法 2026-11-22 已用临时服务器验证：只要页面不加载 `motion.js`，请求就会交给按需模块。

- [ ] **Step 2: 运行，确认失败**

运行：`node --test --test-concurrency=1 test/wizard-streamed-entry.test.js`
预期结果：FAIL，提示信息为 `WizardMotion 不应再随正式页面加载`。

- [ ] **Step 3: 改静态清单测试**

把 `test/wizard-replay-ui.test.js` 第 44–56 行的期望数组和说明改为：

```js
  assert.deepEqual(require('../games/wizard').client.scripts, [
    '/wizard-engine.js',
    '/games/wizard/visual.js',
    '/games/wizard/resource-codec.js',
    '/games/wizard/frame-residency.js',
    '/games/wizard/bounded-transport.js',
    '/games/wizard/resource-index.js',
    '/games/wizard/stage-index.js',
    '/games/wizard/streamed-assets.js',
    '/games/wizard/assets.js',
    '/games/wizard/snapshot-history.js',
    '/games/wizard/presentation.js',
    '/games/wizard/director.js',
    '/games/wizard/render.js',
    '/games/wizard/pixelate.js',
    '/games/wizard/app.js',
  ], '按需加载模块须早于 assets.js；导演层必须排在渲染层之前，否则 createReplay/createLive 会抛错');
```

- [ ] **Step 4: 改正式页面脚本清单**

把 `games/wizard/index.js` 中 `client.scripts` 上方原有的两行注释（"加载顺序：……"和"director.js 必须早于 render.js：……"），连同 `scripts` 数组一起替换为：

```js
    // 加载顺序：引擎 → 外观数据 → 按需加载模块（须早于 assets.js）→ 导播层 → 渲染器 → 像素化编辑器 → 页面插件。
    // 2026-11-22 起正式页面改用按需加载：不再载入 motion/effects/handpainted 三份整套清单
    // （文件保留给测试与制作工具；只要页面没有 WizardMotion，assets.prepare 就交给 streamed-assets）。
    // director.js 必须早于 render.js：两个播放器创建时都会读全局 WizardDirector。
    scripts: [
      '/wizard-engine.js',
      '/games/wizard/visual.js',
      '/games/wizard/resource-codec.js',
      '/games/wizard/frame-residency.js',
      '/games/wizard/bounded-transport.js',
      '/games/wizard/resource-index.js',
      '/games/wizard/stage-index.js',
      '/games/wizard/streamed-assets.js',
      '/games/wizard/assets.js',
      '/games/wizard/snapshot-history.js',
      '/games/wizard/presentation.js',
      '/games/wizard/director.js',
      '/games/wizard/render.js',
      '/games/wizard/pixelate.js',
      '/games/wizard/app.js',
    ],
```

- [ ] **Step 5: 运行，确认通过**

先运行：
```bash
node --test --test-concurrency=1 test/wizard-streamed-entry.test.js test/wizard-replay-ui.test.js test/browser-bundles.test.js test/registry-contract.test.js
```
预期结果：全部 PASS。

再运行巫师专项：
```bash
node --test --test-concurrency=1 test/wizard*.test.js
```
预期结果：0 失败，跳过 1 项。总数 = 632 + 本计划新增项：Task 2 的 2 项，做了 Task 2 Step 6 再加 1 项，本任务 1 项。即 635 或 636 项。

- [ ] **Step 6: 提交**

```bash
git add games/wizard/index.js test/wizard-replay-ui.test.js test/wizard-streamed-entry.test.js
git commit -F - <<'EOF'
feat(wizard): 正式页面改用按需加载

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

回退方法：`git revert` 这一个提交，正式页面就回到旧的资源加载方式。

- [ ] **Step 7: 向主人汇报**

用一两句话说明："正式页面已切换成按需加载，测试全部通过。下一步在 Chrome 里完整看回放、打试玩，确认真的流畅。"

---

### Task 4: 整页验收（回放 + 整局试玩）

预计 1.5 小时，其中机器自动跑约 45 分钟。

**Files:**
- Modify: `QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs`：预算模型改读 `LIMITS`；新增 `--live-long`。
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/run-acceptance.cjs`
- Create: `QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs`
- Modify: `QA/巫师对决按需加载与上限调整_2026-11-22/README.md`

**Interfaces:**
- Consumes:
  - `LIMITS`（Task 2）；
  - 正式页面脚本清单（Task 3）；
  - `heapWindows`、`mib`、`MiB`、`runHarness`（Task 1）；
  - 页内的 `liveStarts`、`fetches`（Task 1）。
- Produces:
  - 诊断参数 `--live-long [--only=pixel|handpainted] [--layout=desktop|narrow]`。
  - 结果 `cases[]`，每一项为：
    `{ id: 'live-<style>-<layout>', style, games: [{ over, simulationTick, wallMs }], heap, idleHeap, jsPeakDeltaFromIdle, poolPeak, released, errors, consoleErrors, requestFailures }`。
  - 验收结论，写进 README 第 2 节。

- [ ] **Step 1: 诊断脚本的预算模型改读 `LIMITS`**

把：

```js
report.model = { extraImageCopyBytes:8*1024**2, extraCanvasCopyBytes:{compact:2560*1440*4, standard:3840*2160*4}, frameVariantsAndExtraCopy:[2*1024**2,2*1024**2],
  auxiliaryLimitBytes:6*1024**2, compactLimitBytes:64*1024**2, standardLimitBytes:96*1024**2 };
```

改为：

```js
// 预算模型取自当前工作区的 LIMITS（2026-11-22 桌面单档）；旧版本代码没有 LIMITS 时沿用原 64/96 MiB 模型。
const contractLimits = require('../../games/wizard/public/frame-residency').LIMITS;
report.model = contractLimits ? {
  contract: 'desktop-single-tier-2026-11-22', extraImageCopyBytes: contractLimits.imageBytes,
  extraCanvasCopyBytes: { compact: 2560 * 1440 * 4, standard: 3840 * 2160 * 4 },
  frameVariantsAndExtraCopy: [contractLimits.variantBytes, contractLimits.variantBytes],
  auxiliaryLimitBytes: contractLimits.auxiliaryJsBytes, totalLimitBytes: contractLimits.totalBytes,
} : { extraImageCopyBytes:8*1024**2, extraCanvasCopyBytes:{compact:2560*1440*4, standard:3840*2160*4}, frameVariantsAndExtraCopy:[2*1024**2,2*1024**2],
  auxiliaryLimitBytes:6*1024**2, compactLimitBytes:64*1024**2, standardLimitBytes:96*1024**2 };
```

- [ ] **Step 2: 诊断脚本加整局试玩**

在 `async function main() {` 之前插入：

```js
// 整局试玩：选定美术后连续开局；只用方向键走位，每走三步按一次技能键（1–6 轮流），
// 直到累计 900 个规则步或打满 4 局。整段持续每 100 ms 采一次 JS 堆。
async function runLiveLong(browser, service, layoutName, style) {
  assert.ok(['pixel', 'handpainted'].includes(style), `Unknown art style: ${style}`);
  const { viewport, deviceScaleFactor } = layouts[layoutName];
  const row = { id: `live-${style}-${layoutName}`, viewport, deviceScaleFactor, style, games: [],
    errors: [], consoleErrors: [], requestFailures: [] };
  report.cases.push(row);
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  try {
    await install(context, service);
    const page = await context.newPage();
    page.on('pageerror', error => row.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') row.consoleErrors.push(message.text()); });
    page.on('requestfailed', request => row.requestFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    await page.goto(`${service.base}/g/wizard`, { waitUntil: 'networkidle' });
    assert.ok(await page.evaluate(() => !window.WizardMotion && !window.WizardSpellEffects && !window.WizardHandPainted));
    await instrument(page);
    const cdp = await context.newCDPSession(page);
    await page.locator('#wzPlayArtStyle').selectOption(style);
    await page.locator('#wzOppSel option').first().waitFor({ state: 'attached' });
    await page.locator('#wzOppSel').selectOption({ index: 0 });
    row.idleHeap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    const dirs = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'];
    let ticks = 0;
    row.heap = await measure(cdp, async () => {
      while (ticks < 900 && row.games.length < 4) {
        const starts = await page.evaluate(() => window.__resourceQa.liveStarts || 0);
        await page.locator('#wzStartBtn').click();
        await page.evaluate(() => document.activeElement?.blur());
        await page.waitForFunction(n => ((window.__resourceQa.liveStarts || 0) > n && !!window.__resourceQa.liveFrame)
          || window.__resourceQa.errors.length > 0, starts, { timeout: 60_000 });
        assert.deepEqual(await page.evaluate(() => window.__resourceQa.errors.slice()), []);
        const begun = Date.now();
        for (let i = 0; Date.now() - begun < 150_000; i++) {
          if (await page.evaluate(() => !!window.__resourceQa.live.state().over || window.__resourceQa.errors.length > 0)) break;
          await page.keyboard.down(dirs[i % 4]);
          await delay(600);
          await page.keyboard.up(dirs[i % 4]);
          if (i % 3 === 2) await page.keyboard.press(String(1 + (Math.floor(i / 3) % 6)));
        }
        const game = await page.evaluate(() => {
          const live = window.__resourceQa.live;
          return { over: live.state().over, simulationTick: live._debug().simulationTick };
        });
        game.wallMs = Date.now() - begun;
        assert.ok(game.over, 'live trial did not finish within 150 s');
        row.games.push(game);
        ticks += game.simulationTick;
      }
    }, 100);
    row.jsPeakDeltaFromIdle = row.heap.peak.usedSize - row.idleHeap;
    row.poolPeak = await page.evaluate(() => window.__resourceQa.pool.snapshot().peakImageBytes);
    await page.locator('[data-navkey="wzguide"]').click();
    await page.waitForFunction(() => window.__resourceQa.pool.snapshot().imageBytes === 0);
    row.released = await page.evaluate(() => {
      const canvas = document.querySelector('#wzPlayCanvas');
      return { status: window.__resourceQa.live.status(), canvas: [canvas.width, canvas.height] };
    });
    assert.equal(row.released.status, 'destroyed');
    assert.deepEqual(row.released.canvas, [0, 0]);
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.consoleErrors, []);
    assert.deepEqual(row.requestFailures.filter(x => !/ERR_ABORTED/.test(x.error || '')), []);
  } finally { await context.close(); }
}
```

在 `main()` 里 `report.processes = { server: service.pid, chrome: chromeProcessIds };` 之后插入：

```js
    if (process.argv.includes('--live-long')) {
      for (const style of argument('only') ? [argument('only')] : ['pixel', 'handpainted']) {
        await runLiveLong(browser, service, layout || 'desktop', style);
      }
      report.completed = true;
      return;
    }
```

几处设计说明：
- 点击"开始"后先让按钮失去焦点。因为 `app.js` 在焦点停在按钮上时会忽略键盘事件。
- 新开一局时，试玩会清理冷缓存（`pool.trim()`），所以每局开头都要重新下载图片。这是真实使用的情形，不要绕开。

- [ ] **Step 3: 先单跑像素试玩，确认整局试玩能跑通**

运行以下命令，约 3–10 分钟：
```bash
node -e "require('./QA/巫师对决按需加载与上限调整_2026-11-22/harness-run.cjs').runHarness('smoke-live-pixel', ['--live-long','--only=pixel'], 'QA/巫师对决按需加载与上限调整_2026-11-22/raw/smoke')"
node -e "const z=require('zlib'),fs=require('fs');const r=JSON.parse(z.gunzipSync(fs.readFileSync('QA/巫师对决按需加载与上限调整_2026-11-22/raw/smoke/smoke-live-pixel.json.gz')));const c=r.cases[0];console.log(JSON.stringify({games:c.games.map(g=>[g.simulationTick,g.wallMs]),jsPeak:c.jsPeakDeltaFromIdle,poolPeak:c.poolPeak,released:c.released,model:r.model.contract}))"
```
预期结果：
- 第一条命令打印"完成 smoke-live-pixel"；
- `games` 至少有 1 局，累计步数大于 0；
- `released.status` 为 `destroyed`；
- `model` 为 `desktop-single-tier-2026-11-22`。

失败时，先看 `raw/smoke/smoke-live-pixel.FAILED.json.gz` 里的 `errors`。

- [ ] **Step 4: 新建验收运行器**

`QA/巫师对决按需加载与上限调整_2026-11-22/run-acceptance.cjs`：

```js
'use strict';
// 正式入口按需加载整页验收：五组隔离 Chrome 诊断，原始结果归档到 raw/acceptance/（已有的跳过）。
// 用法（仓库根目录）：node "QA/巫师对决按需加载与上限调整_2026-11-22/run-acceptance.cjs"
const path = require('node:path');
const { runHarness } = require('./harness-run.cjs');

const out = path.join(__dirname, 'raw', 'acceptance');
runHarness('replay-long', ['--matrix', '--long-only'], out);                  // 像素/手绘混合 × 桌面/窄屏，各完整播放 900 步
runHarness('live-long', ['--live-long'], out);                                // 像素/手绘混合整局试玩（桌面）
runHarness('event-frames', ['--event-frames', '--both-viewports'], out);      // 关键事件画面逐帧核对
runHarness('reopens', ['--matrix', '--extended', '--only=pixel', '--layout=desktop', '--reopens=20'], out); // 反复开关 20 次的释放
runHarness('historical', ['--matrix', '--only=historical', '--layout=desktop'], out); // 旧外观回放的兼容路径
console.log('全部完成。下一步：node "QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs"');
```

- [ ] **Step 5: 新建验收判定**

`QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs`：

```js
'use strict';
// 正式入口按需加载验收判定：只读 raw/acceptance/*.json.gz，按 LIMITS 与流畅度门槛逐项判定；
// 有任何一项未通过时退出码为 1。用法（仓库根目录）：
//   node "QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs"
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { MiB, heapWindows, mib } = require('./heap-windows.cjs');
const { LIMITS } = require('../../games/wizard/public/frame-residency');

if (!LIMITS) throw Error('frame-residency 没有 LIMITS：先完成 Task 2');
const RAW = path.join(__dirname, 'raw', 'acceptance');
const MEDIA_MS = 91_200;
const GATES = { speed: 0.95, paintGapP95Ms: 33.4, cpuP95Ms: 8.3, growthBytes: 2 * MiB };
const CANVAS_4K_BYTES = 3840 * 2160 * 4;
const load = name => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(RAW, name + '.json.gz'))).toString('utf8'));
const rows = [];
const check = (label, ok, detail) => rows.push({ label, ok: !!ok, detail });

const replay = load('replay-long');
check('回放：运行完成且无错误', replay.completed === true && replay.errors.length === 0, `completed=${replay.completed}`);
check('回放：正式页面自带按需加载模块（没有用诊断替换）', replay.localCandidateScriptOverride !== true,
  `override=${replay.localCandidateScriptOverride ?? false}`);
for (const c of replay.cases) {
  const long = c.longPlayback;
  const speed = MEDIA_MS / long.wallMs;
  const w = heapWindows(long.heap.timeline, c.openingHeap.initial.usedSize);
  const poolPeak = c.afterLong.sharedPool.peakImageBytes;
  const total = 2 * LIMITS.imageBytes + 2 * CANVAS_4K_BYTES + 2 * LIMITS.variantBytes + LIMITS.responseBytes + long.jsPeakDeltaFromIdle;
  check(`${c.id} 折合速度 ≥ ${GATES.speed}×`, speed >= GATES.speed, `${speed.toFixed(3)}×`);
  check(`${c.id} 可见帧间隔 P95 ≤ ${GATES.paintGapP95Ms} ms`, long.paintGapP95Ms <= GATES.paintGapP95Ms, `${long.paintGapP95Ms.toFixed(1)} ms`);
  check(`${c.id} 处理耗时 P95 ≤ ${GATES.cpuP95Ms} ms`, long.cpuP95Ms <= GATES.cpuP95Ms, `${long.cpuP95Ms.toFixed(1)} ms`);
  check(`${c.id} JS 峰值增量 ≤ ${mib(LIMITS.auxiliaryJsBytes, 0)} MiB`, long.jsPeakDeltaFromIdle <= LIMITS.auxiliaryJsBytes,
    `${mib(long.jsPeakDeltaFromIdle)} MiB`);
  check(`${c.id} 无持续增长（末窗−首窗低点 ≤ 2 MiB）`, w.growth <= GATES.growthBytes, `${mib(w.firstLow)} → ${mib(w.lastLow)} MiB`);
  check(`${c.id} 图片池峰值 ≤ ${mib(LIMITS.imageBytes, 0)} MiB`, poolPeak <= LIMITS.imageBytes, `${mib(poolPeak)} MiB`);
  check(`${c.id} 保守合计 ≤ ${mib(LIMITS.totalBytes, 0)} MiB`, total <= LIMITS.totalBytes, `${mib(total)} MiB`);
}

const live = load('live-long');
check('试玩：运行完成且无错误', live.completed === true && live.errors.length === 0, `completed=${live.completed}`);
for (const c of live.cases) {
  const ticks = c.games.reduce((sum, g) => sum + g.simulationTick, 0);
  const wallMs = c.games.reduce((sum, g) => sum + g.wallMs, 0);
  const speed = ticks * 100 / wallMs;
  const w = heapWindows(c.heap.timeline, c.idleHeap);
  check(`${c.id} 折合速度 ≥ ${GATES.speed}×（${c.games.length} 局，共 ${ticks} 步）`, speed >= GATES.speed, `${speed.toFixed(3)}×`);
  check(`${c.id} JS 峰值增量 ≤ ${mib(LIMITS.auxiliaryJsBytes, 0)} MiB`, c.jsPeakDeltaFromIdle <= LIMITS.auxiliaryJsBytes,
    `${mib(c.jsPeakDeltaFromIdle)} MiB`);
  check(`${c.id} 无持续增长（末窗−首窗低点 ≤ 2 MiB）`, w.growth <= GATES.growthBytes, `${mib(w.firstLow)} → ${mib(w.lastLow)} MiB`);
  check(`${c.id} 图片池峰值 ≤ ${mib(LIMITS.imageBytes, 0)} MiB`, c.poolPeak <= LIMITS.imageBytes, `${mib(c.poolPeak)} MiB`);
}
for (const name of ['event-frames', 'reopens', 'historical']) {
  const r = load(name);
  check(`${name}：运行完成且无错误`, r.completed === true && r.errors.length === 0, `completed=${r.completed}`);
}
console.log('| 结果 | 检查项 | 实测 |');
console.log('|---|---|---|');
for (const r of rows) console.log(`| ${r.ok ? '通过' : '**未通过**'} | ${r.label} | ${r.detail} |`);
const failed = rows.filter(r => !r.ok).length;
console.log(failed ? `\n结论：${failed} 项未通过` : `\n结论：全部 ${rows.length} 项通过`);
process.exitCode = failed ? 1 : 0;
```

- [ ] **Step 6: 后台跑完整页验收**

放到后台运行，约 45 分钟：
```bash
node "QA/巫师对决按需加载与上限调整_2026-11-22/run-acceptance.cjs"
```
预期结果：5 行"完成 …"，最后一行是"全部完成"。

- [ ] **Step 7: 判定**

运行：`node "QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs"`

预期结果：输出"结论：全部 … 项通过"，退出码为 0。

有未通过项时，**不要放宽门槛，也不要改数字凑过**。在 README 里如实记下是哪一项、实测多少，向主人汇报，然后停下等待决定。

- [ ] **Step 8: 给主人一张现场截图**

1. 用预览工具启动本机服务，即 `.claude/launch.json` 里的 `sixchess`。
2. 打开 `/g/wizard`，"美术"选"手绘样例"，点"开始"。未登录也能试玩，会用演示巫师。
3. 等 5 秒后截图，发给主人。
4. 截图后停止预览服务。

- [ ] **Step 9: 写验收记录**

在 README 追加：

```markdown
## 2. 整页验收（Task 4）

**怎么做**：正式页面切换后，不再做任何诊断替换，直接在本机 Chrome 里跑以下五项：
1. 像素、手绘混合两种美术，分别在桌面和窄屏下完整播放 900 步回放；
2. 两种美术各打整局试玩，累计 900 步、最多 4 局；
3. 逐帧核对关键事件画面；
4. 反复开关回放 20 次；
5. 旧外观回放兼容路径。

代码提交为 `（git rev-parse --short HEAD 的输出）`。

**结果**：（粘贴 acceptance-summary.cjs 输出的整张表）

**结论**：（用一两句大白话写：回放和试玩是否流畅、内存是否在新上限内、有没有持续增长。）

**复算**：`node "QA/巫师对决按需加载与上限调整_2026-11-22/acceptance-summary.cjs"`
```

然后补写 README 顶部的"结论先行"三句话。

- [ ] **Step 10: 提交**

```bash
git add "QA/巫师对决资源返修_2026-11-17/chrome-streamed-player.cjs" "QA/巫师对决按需加载与上限调整_2026-11-22"
git commit -F - <<'EOF'
qa(wizard): 正式入口按需加载整页验收

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

- [ ] **Step 11: 向主人汇报**

先说结论：流畅还是不流畅。再给两个数字：手绘回放的倍速、试玩的倍速。附上截图。

---

### Task 5: 文档、全量回归与收尾

> **2026-11-24 实际执行范围：** 按主人本轮确认，只做仓库内收尾；复用手绘试玩、回放及连续离场证据，只补当前版本普通像素试玩一场。桌面试玩采用最新批准的单局 ≤5 MiB、另看连续离场的口径，回放仍 ≤2 MiB。旧模板、回归预期数值保留作历史，实际结果包括像素试玩未通过项，见[任务 5 本地收尾](../../../QA/巫师对决试玩交帧复验_2026-11-24/任务5本地收尾.md)。不推送、不部署、不制作新美术。

预计 40 分钟。

**Files:**
- Modify: `docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md`：在 §5.2 之后追加 §5.3。
- Modify: `QA/巫师对决资源返修_2026-11-17/辅助堆峰值成因与预算口径分析_2026-11-22.md`：在第 6 节末尾追加。
- Modify: `AGENTS.md`：顶部新增状态块；更新"常用命令"里的全量测试数。
- Modify: `QA/README.md`：顶部新增状态块。
- Modify（仓库外）: `C:\Users\Patri\.claude\projects\E--github-clawclash\memory\wizard-duel-design-status.md`，以及 `MEMORY.md` 中对应的一行。

**Interfaces:**
- Consumes: Task 1 选定的 N、S；Task 4 的验收结论与数字；全量测试的实测数。
- Produces: 与实现一致的文档；本地提交。

- [ ] **Step 1: 全量回归**

放到后台运行，约 5 分钟：
```bash
node --test --test-concurrency=1
node test_rules.js
git diff --check
```
预期结果：
- 全量 0 失败，跳过 1 项。总数 = 974 + 本计划新增测试数：3 项；做了 Task 2 Step 6 则为 4 项。
- 规则 12/12。
- `git diff --check` 无输出。

- [ ] **Step 2: 规格追加 §5.3**

在 `docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md` 的"### 5.2 2026-11-20 资源验收停点"整节之后，追加以下内容。N、S 换成 Task 1 的选定值：

```markdown
### 5.3 2026-11-22 预算调整（产品负责人决定）

产品负责人决定：
- 正式入口 `/g/wizard` 改用按需加载；
- 不考虑低配手机，只按桌面电脑验收；
- 同时调大内存上限。

下表取代以下原规定：§4 第 3 条的 8 MiB 图片池；§5 表中的阶段清单缓存 512 KiB、辅助 JS 6 MiB、64/96 MiB 两档总额。画布后备上限、帧变体 2 MiB、输入 2 MiB 与并发 2 不变。

| 项目 | 新额度 | 原额度 |
|---|---:|---:|
| 图片池（场景＋当前帧＋冷缓存＋解码中） | N MiB | 8 MiB |
| 阶段清单缓存 | S KiB | 512 KiB |
| 辅助 JS（Chrome 自然堆峰值增量） | 48 MiB | 6 MiB |
| 保守合计（两种画布档共用） | 192 MiB | 64 / 96 MiB |

流畅度门槛新增两条：
- 900 步长回放与整局试玩，折合速度均 ≥ 0.95×；
- 长时间播放无持续增长：最后一个完整 10 秒窗口的堆低点，减去第一个完整窗口的低点，不超过 2 MiB。

原有的帧间隔 P95 ≤ 33.4 ms、处理耗时 P95 ≤ 8.3 ms 不变。

额度常量集中在 `games/wizard/public/frame-residency.js` 的 `LIMITS`；阶段缓存上限在 `streamed-assets.js`。选值依据与验收结果见[按需加载与上限调整记录](../../../QA/巫师对决按需加载与上限调整_2026-11-22/README.md)。
```

- [ ] **Step 3: 分析文档追加决定记录**

在 `辅助堆峰值成因与预算口径分析_2026-11-22.md` 第 6 节最后一条之后追加：

```markdown
**后续决定（2026-11-22）**：产品负责人选择"正式入口采用按需加载，并调大内存上限"，不考虑低配手机。新额度与验收结果见[按需加载与上限调整记录](../巫师对决按需加载与上限调整_2026-11-22/README.md)。因此，本节的 A/B 口径选择不再适用。
```

- [ ] **Step 4: AGENTS.md 与 QA/README.md**

在 `AGENTS.md` 最顶部、第一个"> **2026-11-22 巫师预算口径分析。**"之前，按下面的格式插入一块。数字照抄 Task 1、Task 4 和 Step 1 的输出：

```markdown
> **2026-11-22 巫师正式入口改用按需加载，内存上限已调大。** 产品负责人决定只按桌面电脑验收，不考虑低配手机。
>
> - 新上限：图片池 8 → N MiB；阶段清单缓存 512 → S KiB；辅助 JS 自然峰值 6 → 48 MiB；保守合计 64/96 → 192 MiB。
> - `/g/wizard` 不再加载 `motion`/`effects`/`handpainted` 三份整套清单。
> - 本机 Chrome 验收：900 步回放折合速度 X–Y×，整局试玩 Z×，各项结论（全部通过 / 哪项未通过）。
> - 测试：整仓 A 项（B 通过、1 跳过、0 失败），巫师 C 项，规则 12/12。
> - 仅本地，未推送、未部署。详见[按需加载与上限调整记录](QA/巫师对决按需加载与上限调整_2026-11-22/README.md)。
```

同时，把"常用命令"里"全量测试"那一条的日期和数字改成 Step 1 的实测值。只改数字，句式不变。

在 `QA/README.md` 第 3 行、第一个 `> **2026-11-22 巫师任务 3**` 之前，插入一句话版：

```markdown
> **2026-11-22 巫师正式入口按需加载**。桌面单档：图片池 N MiB、辅助 JS 48 MiB、合计 192 MiB。本机 Chrome 回放 X–Y×、试玩 Z×。整仓 A 项 0 失败，规则 12/12。未推送、未部署。见[记录](巫师对决按需加载与上限调整_2026-11-22/README.md)。
```

- [ ] **Step 5: 查过时文档，只列不改**

运行：
```bash
git grep -n -E "8 ?MiB|6 ?MiB|64/96|64 ?MiB|96 ?MiB" -- GameDesign docs/superpowers/specs ':!docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md'
```
把命中的文件名列给主人，说明这些文档还写着旧上限，问他要不要顺手更新。不要自行批量修改。

- [ ] **Step 6: 更新记忆**

更新 `wizard-duel-design-status.md` 的描述和正文，写明现状：
- 正式入口已切换为按需加载；
- 新的上限数值；
- 验收结论；
- 仍未推送、未部署。

同时同步 `MEMORY.md` 里对应的那一行。

- [ ] **Step 7: 提交**

```bash
git add docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md "QA/巫师对决资源返修_2026-11-17/辅助堆峰值成因与预算口径分析_2026-11-22.md" AGENTS.md QA/README.md
git commit -F - <<'EOF'
docs(wizard): 记录正式入口按需加载与新预算

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
git status --short
```
预期结果：`git status --short` 只剩原本就未跟踪的 `.superpowers/wizard-event-actor-Jp68Ho/`。

- [ ] **Step 8: 向主人汇报（收尾）**

用三句话说明：做完了什么；进展到哪一步（已在本地存档，未推送、未上线）；下一步建议（见下方"范围外"）。

---

## 范围外（上线前须另行授权或另立任务）

1. **部署上线**：须另获授权。上线前要核对 `deploy.js` 打包和预检对 `games/wizard/public/resources/` 的处理：仓库里有两版运行资源，共 15,471 个文件。还要决定是否只带当前版本 `runtime-v1-f73393…`。
2. **资源不缓存**：服务器对资源返回 `no-store`，浏览器下载也用 `cache:'no-store'`，所以每次看回放都会重新下载所需图片。上线前要评估轻量服务器的带宽。版本目录名带内容哈希，可以安全地改成长期缓存，这件事另立任务；现阶段不需要 CDN。
3. **显卡/合成器副本**：仍未实测，继续按模型预留。
4. **全量手绘**：仍然暂停。
5. **低配手机**：按产品决定，不在验收范围内。

## 回退方法

每个任务都是一个独立的本地提交，用 `git revert` 撤销对应提交即可：
- 撤销 Task 3：正式页面回到旧的资源加载方式；
- 撤销 Task 2：各项上限回到 8 / 6 / 64 / 96。
