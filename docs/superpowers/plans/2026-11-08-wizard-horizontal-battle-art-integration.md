# 巫师对决横向战场精细像素美术接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans。步骤使用 checkbox（`- [ ]`）跟踪。

**目标：** 在不改巫师对决规则、回放数据、用户上传协议和平台层的前提下，把试玩与回放的战斗画面改为横向长方形、约 45° 俯视的精细像素战场，并先完成“两个巫师 + 炎弹咒”的可验收垂直切片。

**架构：** 保留现有确定性引擎和 18×6 逻辑坐标，只新增独立的视觉投影与资产契约层。Canvas 继续使用 640×360 原生 2D；背景、角色、飞弹和命中特效按统一投影绘制，试玩和回放共用同一套纯函数。高清资源加载失败时回退到现有背景、32×48 巫师精灵、守护兽图集和程序化咒语。

**技术栈：** 浏览器原生 Canvas 2D、原生 JavaScript、Node `node:test`、Node `vm` 测试 harness、仓库现有 PNG 解析/生成工具；不引入第三方依赖。

**Spec：** `docs/superpowers/specs/2026-11-08-wizard-horizontal-battle-art-integration.md`

> **2026-11-08 Task 7 收尾状态**：Task 3–5 的本地代码与离线工程素材已完成；本轮巫师专属测试 **216/216**、全量测试 **553/553**、规则测试 **12/12** 通过。Task 6 浏览器无法访问临时 localhost，横向战场试玩/回放截图未取得；相关人工验收仍保持未勾选。Task 6 历史性能阈值失败（约 205.6ms > 200ms）本轮同基准复测为 105.7ms、86.2ms、92.2ms；Spec、Plan 与收尾文档只做本地提交，未推送、未部署。

## Global Constraints

- 逻辑引擎、规则参数、决策日志、随机日志、`endHash`、回放载荷和 Agent 契约保持不变。
- 旧用户上传协议保持为 PNG 32×48、最多 16 色，服务端校验不改。
- 逻辑画布保持 640×360；显示关闭平滑插值并保持像素清晰。
- 新视觉投影使用 `ARENA_LEFT=48`、`ARENA_RIGHT=592`、`ARENA_BACK=120`、`ARENA_FRONT=276`。
- `screenX = 48 + clamp(x,0,18)/18*544`；`screenY = 276 - clamp(y,0,6)/6*156`。
- 战场长轴必须水平；禁止菱形战台、对角线长边、端视角、镜头滚转和随时间整体运镜。
- 试玩和回放必须使用同一投影、帧选择和资产回退逻辑。
- 绘制函数禁止调用 `Date.now()`、`Math.random()` 或不可复现的随机源。
- 不引入 PixiJS、Phaser、Three.js 或任何新 npm 依赖。
- 不修改 `games/wizard/engine/**`、`server.js`、`platform/**`、`db.js`、`deploy.js` 或其他三款游戏。
- 本计划只涉及本地代码和素材，不包含提交、推送、部署或生产服务器操作。
- Wokey 之前批准的 0.05 美元样图预算已用完；正式资产若需继续生图，必须先单独估算并取得新的费用授权。没有新授权时，先用已有样图、离线绘制或明确标注的临时素材完成工程验证。

## Review Focus

- **逻辑坐标边界与视觉边界不一致：** x/y 越界、击退后夹回、前后边缘的角色脚底必须仍在可玩区域内；由 Task 2 的边界与单调性测试覆盖。
- **高机位横向构图被旧菱形绘制重新覆盖：** 新投影、地面纹理、背景和前景必须按固定层顺序绘制；由 Task 3 的层序和截图检查覆盖。
- **高清图集脚底漂移或左右镜像锚点错误：** 四帧角色和守护兽的锚点必须固定；由 Task 4 的帧裁切、镜像和锚点测试覆盖。
- **试玩与回放出现不同帧或不同命中位置：** 视觉函数只能消费引擎视图和传入时间；由 Task 5 的 live/replay 同事件快照测试覆盖。
- **资源加载失败导致空白或遮挡：** 每一类高清资源都必须有旧资源/程序绘制回退；由 Task 3、Task 4、Task 5 的故障测试覆盖。

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `docs/superpowers/specs/2026-11-08-wizard-horizontal-battle-art-integration.md` | 冻结镜头、投影、资产、动画和验收契约 | 已创建 |
| `docs/superpowers/plans/2026-11-08-wizard-horizontal-battle-art-integration.md` | 本实施任务分解 | 新建 |
| `games/wizard/public/visual.js` | 纯视觉常量、投影、帧选择、资产 URL 与回退 | 新建 |
| `games/wizard/public/render.js` | Canvas 分层绘制、角色/特效接入、播放器调用 | 修改 |
| `games/wizard/index.js` | 登记 `visual.js`（如采用独立脚本） | 修改 |
| `games/wizard/public/sprites/hall-horizontal-back.png` | 横向战场远景与台面底图 | 新建/由授权素材或离线工具生成 |
| `games/wizard/public/sprites/hall-horizontal-front.png` | 横向战场前檐与承接物 | 新建/由授权素材或离线工具生成 |
| `games/wizard/public/sprites/wizard-hd-01.png`、`wizard-hd-02.png` | 垂直切片先用两套高清巫师 | 新建 |
| `games/wizard/public/sprites/spell-fireball-hd.png` | 炎弹飞行图集 | 新建 |
| `games/wizard/public/sprites/impact-fireball-hd.png` | 炎弹命中图集 | 新建 |
| `tools/wizard-art/horizontal-battle.js` | 背景/前景尺寸、透明安全区和像素色板检查 | 新建 |
| `tools/wizard-art/asset-check.js` | 高清图集尺寸、帧数、锚点和颜色检查 | 新建 |
| `test/wizard-visual-contract.test.js` | 投影、帧选择和资产契约单测 | 新建 |
| `test/wizard-render.test.js` | Canvas 绘制与资源回退测试 | 修改 |
| `test/wizard-replay.test.js` 或现有巫师回放测试 | live/replay 同事件视觉一致性 | 修改或扩展 |
| `QA/巫师对决回归测试清单_v1.0.md` | 增加新构图与垂直切片证据 | 最后修改 |
| `GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md` | 标注旧等距视觉契约已由本 Spec 替代 | 最后修改 |
| `GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md` | 记录阶段 5 美术接入状态 | 最后修改 |

## 依赖关系

Task 1 → Task 2 → Task 3 → Task 4 → Task 5 → Task 6 → Task 7。
Task 3 的背景资产制作和 Task 4 的角色/特效资产制作可在 Task 2 通过后并行，但必须在 Task 5 合并前都完成。

---

### Task 1: 把新 Spec 登记为现行视觉契约

- [x] Task 1 已完成：Spec 登记、交接记录、QA 条目与 diff 检查完成。

**Files:**
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md`
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md`
- Modify: `QA/巫师对决回归测试清单_v1.0.md`
- Test: `git diff --check`

**Interfaces:**
- Consumes: 新 Spec 的镜头、投影、资产和验收条款。
- Produces: 文档明确说明旧的“45°等距菱形、长边左上→右下”只代表历史实现；新视觉以本 Spec 为准，18×6 仅为逻辑坐标。

- [x] **Step 1: 在旧美术规格顶部增加替代声明**
  - 明确本 Spec 替代 §2 的视觉投影定义。
  - 保留旧色板、18 咒形状表、用户上传协议和角色命名，避免误读为规则废止。
- [x] **Step 2: 在阶段交接文档增加“阶段 5 美术接入待实施”记录**
  - 记录第 5 张样图路径、未接入、未推送、未部署和费用预算边界。
- [x] **Step 3: 在 QA 清单新增 WZ-ART-01 至 WZ-ART-05**
  - 条目分别覆盖横向几何、分层、锚点、炎弹事件链和试玩/回放一致性。
- [x] **Step 4: 运行 `git diff --check`**
  - 预期无空白错误。

---

### Task 2: 建立纯视觉契约模块和测试

- [x] Task 2 已完成：视觉纯函数模块、浏览器登记、契约测试与本地提交完成。

**Files:**
- Create: `games/wizard/public/visual.js`
- Create: `test/wizard-visual-contract.test.js`
- Modify: `games/wizard/index.js`（仅登记新脚本时修改）

**Interfaces:**
- Consumes: 引擎视图中的逻辑坐标、角色状态、`casting`、飞弹和事件数据。
- Produces:
  - `WizardVisual.ARENA`：`{left:48,right:592,back:120,front:276}`。
  - `WizardVisual.project([x,y]) -> [screenX,screenY]`，输入越界先夹到逻辑范围。
  - `WizardVisual.clampLogical([x,y]) -> [x,y]`。
  - `WizardVisual.asset(kind, id) -> { hd:string, legacy:string }`。
  - `WizardVisual.frame(kind, state, timeMs) -> { index:int, width:int, height:int, anchor:[x,y] }`。
  - `WizardVisual.layerOrder() -> string[]`，返回固定八层顺序。
  - `WizardVisual.fireballFrame(stage, progress) -> { atlas:string, index:int, pivot:[x,y] }`。
  - Node 环境使用 `module.exports`，浏览器环境挂 `root.WizardVisual`。

- [x] **Step 1: 写失败测试**
  - `project([0,0]) === [48,276]`、`project([18,6]) === [592,120]`。
  - x 递增时 screenX 严格递增；y 递增时 screenY 严格递减。
  - 越界坐标被夹回，不产生 NaN 或画布外异常。
  - HD 巫师帧宽高为 64×96，锚点为 [32,92]；旧上传帧宽高为 32×48。
  - 炎弹图集返回 8 帧，命中特效返回 6 帧；stage 不合法时抛出可读错误。
  - layerOrder 返回八层且顺序与 Spec 一致。
- [x] **Step 2: 运行测试确认失败**
  - Run: `node --test --test-concurrency=1 test/wizard-visual-contract.test.js`
  - Expected: FAIL，提示 `WizardVisual` 尚未定义。
- [x] **Step 3: 实现纯函数模块**
  - 只放常量、夹值、投影、资源路径和帧选择；不访问 DOM、不读取系统时间、不加载图片。
- [x] **Step 4: 登记浏览器脚本并运行测试**
  - 在 `games/wizard/index.js` 的 `client.scripts` 中让 `visual.js` 先于 `render.js` 加载。
  - Run: 同 Step 1。
  - Expected: 全部 PASS。
- [x] **Step 5: 提交本地小步**
  - `git add games/wizard/public/visual.js games/wizard/index.js test/wizard-visual-contract.test.js`
  - `git commit -m "feat(wizard): 冻结横向战场视觉投影契约"`
  - 仅本地提交，不推送。

---

### Task 3: 制作横向战场背景、前景并接入分层绘制

- [x] Task 3 已完成：背景/前景工程素材、分层绘制、回退与测试完成。

**Files:**
- Create: `tools/wizard-art/horizontal-battle.js`
- Create: `tools/wizard-art/asset-check.js`
- Create: `games/wizard/public/sprites/hall-horizontal-back.png`
- Create: `games/wizard/public/sprites/hall-horizontal-front.png`
- Modify: `games/wizard/public/render.js`
- Modify: `test/wizard-render.test.js`
- Test: `test/wizard-visual-contract.test.js`

**Interfaces:**
- Consumes: `WizardVisual.project`、第 5 张样图构图、现有 `hall-back/front.png` 作为回退。
- Produces:
  - `horizontal-battle.js`：确定性生成/校验 640×360 PNG；前景透明安全区不遮挡舞台活动区。
  - `asset-check.js`：输出人类可读的尺寸、帧数、颜色和锚点错误。
  - `render.js`：按八层顺序绘制新背景；图片失败时回退旧背景和程序化大厅。
- [x] **Step 1: 写失败测试**
  - 背景/前景尺寸必须为 640×360。
  - 背景 alpha 全为 255；前景允许透明但舞台活动区的安全采样点 alpha 必须为 0。
  - 长边采样点的 y 值一致；前后边缘与栏杆不出现斜向漂移。
  - 资源加载失败时仍出现程序化地面和角色，不抛异常。
  - drawScene 的层顺序必须是 back → floor → shadow → actors/projectiles → effects → front → HUD。
- [x] **Step 2: 运行确认失败**
  - Run: `node --test --test-concurrency=1 test/wizard-render.test.js`
  - Expected: 新增用例失败，因为新资源和分层绘制尚未存在。
- [x] **Step 3: 实现确定性背景工具**
  - 先用现有第 5 张样图作为构图参考，制作可复现的像素背景；若需要继续调用 Wokey，先暂停并取得新费用授权。
  - 不把整张概念图直接塞进游戏；必须输出远景/台面与前景透明层。
  - 通过 `asset-check.js` 验证 PNG 尺寸、alpha 和色板。
- [x] **Step 4: 改造 render.js 的大厅和地面层**
  - 新投影只由 `WizardVisual.project` 提供。
  - 旧菱形地砖只作为显式 legacy fallback，不在新背景成功时覆盖横向战台。
  - 前景绘制最后执行且只遮挡底部安全区。
- [x] **Step 5: 运行测试并提交**
  - Run: `node --test --test-concurrency=1 test/wizard-render.test.js test/wizard-visual-contract.test.js`
  - Expected: 全部 PASS。
  - Commit: `git add tools/wizard-art/horizontal-battle.js tools/wizard-art/asset-check.js games/wizard/public/sprites/hall-horizontal-back.png games/wizard/public/sprites/hall-horizontal-front.png games/wizard/public/render.js test/wizard-render.test.js && git commit -m "feat(wizard): 接入横向像素战场分层"`

---

### Task 4: 接入高清巫师与炎弹垂直切片资产

- [x] Task 4 已完成：高清巫师、炎弹图集、锚点、回退与测试完成。

**Files:**
- Create: `games/wizard/public/sprites/wizard-hd-01.png`
- Create: `games/wizard/public/sprites/wizard-hd-02.png`
- Create: `games/wizard/public/sprites/spell-fireball-hd.png`
- Create: `games/wizard/public/sprites/impact-fireball-hd.png`
- Modify: `games/wizard/public/visual.js`
- Modify: `games/wizard/public/render.js`
- Modify: `test/wizard-visual-contract.test.js`
- Modify: `test/wizard-render.test.js`

**Interfaces:**
- Consumes: 64×96 HD 巫师图集、64×64 炎弹图集、96×96 命中特效图集。
- Produces:
  - 角色按站立/施法/受击/倒地选择 4 帧；左右镜像不改变脚底屏幕锚点。
  - 炎弹按 release 到 hit 的逻辑进度选择 8 帧；命中后按 6 帧播放并清理。
  - 资源加载失败自动回退旧精灵和程序特效。
- [x] **Step 1: 写失败测试**
  - 2 个 HD 巫师图集必须为 256×96，4 帧切片均为 64×96。
  - 角色脚底在状态切换和左右镜像后仍映射到同一 `WizardVisual.project` 结果。
  - 施法、受击、倒地状态分别取到预期帧；上传外观仍走旧单帧通道。
  - 炎弹飞行帧索引单调、命中特效 6 帧按进度播放，超出寿命后回退程序效果。
  - 资源 URL 不存在时渲染器继续画出可见角色和飞弹。
- [x] **Step 2: 运行确认失败**
  - Run: `node --test --test-concurrency=1 test/wizard-visual-contract.test.js test/wizard-render.test.js`
  - Expected: 新增图集契约和帧选择测试失败。
- [x] **Step 3: 制作并校验资产**
  - 资产来源优先使用授权后的正式像素素材；没有新预算时先用离线工具制作工程占位，不把未授权生图结果当正式交付。
  - 运行 `node tools/wizard-art/asset-check.js`，确认尺寸、帧数、锚点和透明背景。
- [x] **Step 4: 改造角色和炎弹绘制**
  - 角色图像基准点改为脚底锚点，不再按旧 32×48 图像尺寸硬编码。
  - 炎弹从施法者杖尖生成，飞行位置由引擎视图和逻辑时间决定。
  - 命中特效先绘制亮核，再播放爆发帧、受击闪白和余烬。
- [x] **Step 5: 运行测试并提交**
  - Run: `node --test --test-concurrency=1 test/wizard-visual-contract.test.js test/wizard-render.test.js`
  - Expected: 全部 PASS。
  - Commit: `git add games/wizard/public/sprites/wizard-hd-01.png games/wizard/public/sprites/wizard-hd-02.png games/wizard/public/sprites/spell-fireball-hd.png games/wizard/public/sprites/impact-fireball-hd.png games/wizard/public/visual.js games/wizard/public/render.js test/wizard-visual-contract.test.js test/wizard-render.test.js && git commit -m "feat(wizard): 接入高清巫师与炎弹垂直切片"`

---

### Task 5: 统一试玩与回放的动画事件映射

- [x] Task 5 已完成：live/replay 共用事件映射、seek 去重、节奏一致性与测试完成。

**Files:**
- Modify: `games/wizard/public/render.js`
- Modify: `games/wizard/public/director.js`
- Modify: 现有巫师回放测试文件
- Test: `test/wizard-render.test.js`、巫师专属回放测试

**Interfaces:**
- Consumes: 既有 `createLive`、`createReplay`、`WizardDirector` 事件表和 `WizardVisual.fireballFrame`。
- Produces:
  - live/replay 使用相同的 `project`、角色帧、飞弹帧、命中帧和余烬生命周期。
  - 回放智能变速只改变真实播放时间，不改变逻辑 tick、事件顺序或 `endHash`。
  - 重复播放同一回放得到相同的事件快照。
- [x] **Step 1: 写失败测试**
  - 构造一个包含炎弹吟唱、放出和命中的最小记录。
  - 在同一逻辑 tick 分别调用 live/replay 的视觉快照函数，断言角色锚点、炎弹位置、帧索引和命中特效阶段相同。
  - 让回放跳转到命中前后，断言不会重复生成同一命中爆发。
  - 让资源加载失败，断言仍能完成回放并显示终局校验一致。
- [x] **Step 2: 运行确认失败**
  - Run: `node --test --test-concurrency=1 test/wizard-render.test.js test/wizard-director.test.js`
  - Expected: 新增一致性测试失败。
- [x] **Step 3: 实现共享事件映射**
  - 任何视觉阶段都由事件 tick、当前演出时间和固定资产契约计算。
  - 不在 live/replay 分支里复制两套炎弹逻辑。
- [x] **Step 4: 运行测试并提交**
  - Run: `node --test --test-concurrency=1 test/wizard-render.test.js test/wizard-director.test.js`
  - Expected: 全部 PASS。
  - Commit: `git add games/wizard/public/render.js games/wizard/public/director.js test/wizard-render.test.js test/wizard-director.test.js && git commit -m "feat(wizard): 统一试玩与回放的视觉事件帧"`

---

### Task 6: 浏览器验收与性能边界

- [ ] Task 6 部分完成：临时服务启动与证据记录完成；浏览器无法访问 localhost，截图与目视项保留未完成。

**Files:**
- Modify: `public/style.css`（只改巫师战斗画布相关 wz 规则）
- Modify: `games/wizard/public/panel.html` / `app.js`（只在画布尺寸适配确有需要时修改）
- Create or update: `QA/巫师对决横向战场本地验收_2026-11-08/`
- Test: 浏览器截图和现有 UI/回放测试

**Interfaces:**
- Consumes: Task 5 的稳定播放器和垂直切片。
- Produces: 桌面宽屏、全屏、窄屏试玩和回放的可观察证据；不引入页面级横向滚动。
- [x] **Step 1: 启动本地临时服务器和临时数据库**
  - 不使用生产数据，不修改线上环境。
- [ ] **Step 2: 采集 1366px、1920px、375px 截图**
  - 试玩：角色移动、炎弹施法和命中。
  - 回放：播放、暂停、拖动、逐帧、智能变速和终局校验。
- [ ] **Step 3: 检查固定镜头与分层**
  - 开局、命中、终局截图中的战场长边都水平，前景不遮挡角色和中央区域。
- [ ] **Step 4: 检查 60 秒粒子和资源失败**
  - 粒子数不单调增长；断开高清资源后仍能完成试玩和回放。
- [x] **Step 5: 记录证据**
  - 将实际截图、浏览器尺寸、测试账号/对局来源和未覆盖项写入 QA 文档；不能用自动测试代替目视结论。

---

### Task 7: 全量回归与文档收尾

- [x] Task 7 已完成：测试、文档状态更新、边界自查与本地提交完成。

**Files:**
- Modify: `QA/巫师对决回归测试清单_v1.0.md`
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md`
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md`
- Modify: `AGENTS.md`（只在状态、测试或交接边界确有变化时）
- Test: 全量 Node 测试、规则测试、巫师专属测试、`git diff --check`

- [x] **Step 1: 跑巫师专属测试**
  - Run: `node --test --test-concurrency=1 test/wizard*.test.js`
  - Expected: 0 failures。
- [x] **Step 2: 跑全量测试**
  - Run: `node --test --test-concurrency=1`
  - Expected: 0 failures。
- [x] **Step 3: 跑规则测试**
  - Run: `npm run test:rules`
  - Expected: 12/12。
- [x] **Step 4: 检查改动边界**
  - Run: `git diff --check`、`git status --short --branch`。
  - Expected: 仅出现本任务文件；不包含 `sixchess.db`、密钥、临时文件或生产配置。
- [x] **Step 5: 更新文档状态**
  - 记录“本地已实现 / 已验证 / 未推送 / 未部署”三种状态，不把本地视觉通过写成线上生效。
- [x] **Step 6: 只做本地提交**
  - 按任务小步提交；不推送、不部署。阶段 5 上线仍需主人另行授权。

## 交付顺序

1. 先审阅并确认本 Spec 与计划的镜头、兼容边界和垂直切片范围。
2. 获得实施授权后，从 Task 1 开始，先完成纯视觉契约测试，再接入背景。
3. 先展示“横向战场 + 两名巫师 + 炎弹”的本地试玩和回放效果。
4. 这套切片通过后，再决定是否为 12 个巫师、6 个守护兽和其余 17 个咒语追加正式资产预算。
5. 全部实现通过后，再另行讨论本地提交、推送和部署；本计划本身不包含上线。
