# 巫师对决正式精细像素美术接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变巫师对决规则、回放数据和上传协议的前提下，把图1的现代精细像素风落地为可独立播放的横向战场四层、两套巫师图集和炎弹飞行/命中图集，并接入试玩与回放。

**Architecture:** 保持现有 `640×360` 逻辑画布、固定横向投影和八层绘制顺序。新增正式资源清单与纯函数帧契约；场景四层作为一个资源组预加载，首帧前统一决定正式/回退模式；角色和炎弹可以独立回退。`render.js` 继续作为试玩和回放共用的唯一画面入口，`visual.js` 只负责清单、锚点、帧选择和确定性状态。

**Tech Stack:** 原生 Node.js、浏览器 Canvas 2D、PNG 解析/校验、Node 内置 `node:test`；Wokey `gpt-image-2.6` 仅用于本批本地美术母图，不引入第三方运行时依赖。

**Spec:** `docs/superpowers/specs/2026-11-09-wizard-formal-pixel-art-integration-design.md`

## Global Constraints

- 运行时逻辑画布保持 `640×360`，显示放大使用整数倍并关闭平滑插值。
- 固定镜头保持 yaw=0、roll=0；战场长轴从左到右水平展开，不出现菱形或斜向长边。
- 逻辑范围仍是 18×6；视觉砖缝、战台比例和背景构图不由格数决定。
- 试玩和回放必须共用同一套投影、图集帧选择和事件到特效映射。
- 正式场景四层必须整组预加载；任一层失败，首帧前整组回退到现有横向资源。
- 首批角色帧固定为 8 帧：站立 0–3 每帧 125ms 循环，施法 4→5 在 250ms 内一次性播放，受击 6 固定 120ms，倒地 7 立即显示并保持。
- 首批角色继续使用水平镜像；用户上传的旧 32×48 PNG 继续走旧兼容通道。
- 正式资源失败不得白屏、卡死或改变规则裁定；回放 `endHash`、数据库结构、上传协议和平台安全边界保持不变。
- Wokey 请求只允许发往 `https://api.wokey.ai`，模型固定为 `gpt-image-2.6`，禁止切换到 OpenAI 官方生图端点。
- 2026-11-08 的 `$0.05` 样图预算已经使用完；执行生图前必须得到新的预算上限确认，密钥不得写入仓库、文档或聊天记录。
- 不推送远程仓库、不部署生产服务器、不修改其他三款游戏。

## Review Focus

- **首帧异步加载**：正式资源部分加载后是否会出现旧图与正式图闪切；由 Task 3 的预加载/整组回退测试固定。
- **透明前景安全区**：前景是否遮住角色脚底、中央飞弹或交战区；由 Task 2 的 PNG 安全区测试固定。
- **8 帧角色时间映射**：施法、受击、倒地在实时和回放中是否取到同一帧；由 Task 4 的帧选择测试固定。
- **旧上传外观兼容**：用户上传的 32×48 单帧是否仍走旧通道且不被 8 帧高清契约误判；由 Task 4 的兼容测试固定。
- **资源缺失后的回退粒度**：场景按资源组原子回退，角色和炎弹独立回退，且回退不改变回放结果；由 Task 3 与 Task 5 的组合测试固定。

---

### Task 1: 冻结正式资产清单、帧契约与预算闸门

**Files:**
- Modify: `games/wizard/public/visual.js`（新增正式资产清单、8 帧角色契约、场景资源组状态纯函数）
- Create: `test/wizard-formal-art-contract.test.js`
- Create: `tools/wizard-art/formal-assets.js`（资产元数据和 PNG 检查入口，先支持无文件的契约测试）
- Modify: `docs/superpowers/specs/2026-11-09-wizard-formal-pixel-art-integration-design.md`（补充执行记录链接，保留原始决策）

**Interfaces:**
- Produces `WizardVisual.formalManifest()`：返回冻结对象，包含 `scene.back/arena/environment/front`、`wizard[1..12]`、`fireball.flight/impact` 的 URL、尺寸、帧数、锚点和回退 URL。
- Produces `WizardVisual.formalWizardFrame(state, timeMs, channel = 'formal')`：返回 `{ index, width, height, anchor, holdMs }`；`channel='legacy'` 继续返回现有 32×48 契约。
- Produces `WizardVisual.formalFireballFrame(stage, progress)`：返回正式图集 URL、帧号和 pivot；非法 stage 继续抛错。
- Produces `WizardVisual.sceneAssetGroup()`：返回正式四层资源组的稳定键名，供预加载和测试使用。
- Produces `formal-assets.checkAsset(file, kind)`：返回 `{ width, height, frames, alpha, colors, errors }`，不修改文件。

- [ ] **Step 1: 写失败测试**

  在 `test/wizard-formal-art-contract.test.js` 写下以下断言：正式场景四层文件名稳定；场景层尺寸为 `640×360`；巫师图集契约为 `512×96 / 8 帧 / 64×96 / anchorY=92`；炎弹契约为 `512×64 / 8 帧 / pivot=[32,32]`；命中契约为 `576×96 / 6 帧 / pivot=[48,64]`；资源组键名和回退 URL 稳定；时间映射断言覆盖 0ms、124ms、125ms、249ms、250ms、受击 120ms 和倒地锁定。

- [ ] **Step 2: 运行测试确认失败**

  Run: `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`

  Expected: FAIL，提示正式资产清单或 8 帧契约尚不存在。

- [ ] **Step 3: 实现最小契约**

  在 `visual.js` 增加正式文件名常量、清单和纯函数；在 `formal-assets.js` 复用 `pixel_validate.parsePng`，只实现尺寸、帧数、透明区、颜色数量、角色脚底和特效 pivot 检查，不接浏览器、不读系统时间、不调用随机数。

- [ ] **Step 4: 运行测试确认通过**

  Run: `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`

  Expected: PASS，所有正式清单、帧时间和回退契约通过。

- [ ] **Step 5: Commit**

  ```bash
  git add games/wizard/public/visual.js tools/wizard-art/formal-assets.js test/wizard-formal-art-contract.test.js docs/superpowers/specs/2026-11-09-wizard-formal-pixel-art-integration-design.md
  git commit -m "feat(wizard): freeze formal pixel art contracts"
  ```

### Task 2: 生成并规范化首批正式美术资产

**Files:**
- Create: `output/imagegen/wizard-formal-v1/prompts/*.txt`（本地提示词和生成记录，不写密钥）
- Create: `games/wizard/public/sprites/hall-formal-back.png`
- Create: `games/wizard/public/sprites/hall-formal-arena.png`
- Create: `games/wizard/public/sprites/hall-formal-environment.png`
- Create: `games/wizard/public/sprites/hall-formal-front.png`
- Create: `games/wizard/public/sprites/wizard-formal-01.png`
- Create: `games/wizard/public/sprites/wizard-formal-02.png`
- Create: `games/wizard/public/sprites/spell-fireball-formal.png`
- Create: `games/wizard/public/sprites/impact-fireball-formal.png`
- Modify: `tools/wizard-art/formal-assets.js`（加入母图规范化、透明边缘和图集检查命令）
- Modify: `test/wizard-formal-art-contract.test.js`（真实文件存在后启用尺寸、透明区、锚点和颜色上限断言）

**Interfaces:**
- Consumes `WizardVisual.formalManifest()` 与 Task 1 的 `formal-assets.checkAsset()`。
- Produces 8 张运行时 PNG，全部在 `games/wizard/public/sprites/` 根目录，浏览器无需新增路由。
- Produces本地生成账单记录：只保留请求时间、数量、单价、合计和成功/失败，不保留密钥或完整账号响应。

**Budget gate before execution:**

- 初始请求 8 张：四层场景、两套角色、炎弹飞行、炎弹命中，按上一轮已核对的约 `$0.01/张` 估算为 `$0.08`。
- 预留最多 4 张定向重做，建议本批硬上限 `$0.12`；达到上限、连续两张输出无法清理成透明分层、或角色锚点无法稳定对齐时立即停止。
- 在实际调用 Wokey 前，向主人报告 `$0.12` 上限、8 张用途和停止条件，得到明确同意后才执行；未获同意时只完成本地契约和接入代码，不发起付费请求。

- [ ] **Step 1: 写资产生成提示词与本地规范化入口**

  为四层场景写四份“无角色、无飞弹、无文字、横向长方形、45°高机位”的提示词；为两名角色写透明背景角色动作参考提示词；为炎弹写飞行和命中动作序列提示词。`formal-assets.js` 增加 `normalizeSceneLayer(input, output, kind)`、`normalizeAtlas(input, output, kind)` 和 `checkBatch(paths)` 的命名接口，输出仍由本地确定性处理完成。

- [ ] **Step 2: 获得预算批准后调用 Wokey**

  Run: 项目已有 Wokey 配置入口；使用当前本机安全配置调用 `https://api.wokey.ai/v1/images/generations`，模型 `gpt-image-2.6`，串行请求，单次失败即停止，不改用其他端点。

  Expected: 请求记录只显示成功/失败、图片尺寸和费用汇总；绝不输出密钥。

- [ ] **Step 3: 本地清理、像素化和图集化**

  把母图裁切、去除残留角色/飞弹、统一像素网格和调色板，输出四层 640×360 PNG、两套 512×96 角色图集、512×64 炎弹图集和 576×96 命中图集。透明安全区、角色底部 y=92 和特效 pivot 必须由检查器验证，不能靠目视猜测。

- [ ] **Step 4: 运行资产检查**

  Run: `node -e "const A=require('./tools/wizard-art/formal-assets'); console.log(A.checkBatch(A.runtimeFiles()))"`

  Expected: 所有文件 `errors` 为空；场景四层透明规则、图集尺寸、帧数、颜色数和锚点全部通过。

- [ ] **Step 5: 运行正式资产测试**

  Run: `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`

  Expected: PASS，并确认没有覆盖现有 `hall-*.png`、`wizard-hd-*.png` 或旧上传资源。

- [ ] **Step 6: Commit**

  ```bash
  git add games/wizard/public/sprites/hall-formal-*.png games/wizard/public/sprites/wizard-formal-*.png games/wizard/public/sprites/spell-fireball-formal.png games/wizard/public/sprites/impact-fireball-formal.png tools/wizard-art/formal-assets.js test/wizard-formal-art-contract.test.js
  git commit -m "feat(wizard): add formal pixel art vertical slice assets"
  ```

### Task 3: 接入场景四层预加载与整组回退

**Files:**
- Modify: `games/wizard/public/render.js`（正式场景加载、首帧预加载、drawHall/drawHallFront 与 `drawScene` 合成）
- Modify: `games/wizard/public/visual.js`（如需增加加载状态的纯函数，不改清单含义）
- Modify: `test/wizard-render.test.js`
- Modify: `test/wizard-formal-art-contract.test.js`

**Interfaces:**
- Produces `WizardRender.preloadVisualAssets({ ImageCtor, timeoutMs = 2500 } = {}) -> Promise<{ scene: 'formal'|'horizontal'|'legacy', wizard: { left: 'formal'|'hd'|'legacy', right: 'formal'|'hd'|'legacy' }, fireball: 'formal'|'hd'|'legacy' }>`。
- `drawScene(ctx, opts)` 接收 `opts.assetMode`；同一播放实例内 `assetMode` 首帧确定后不可改变。
- 场景合成顺序保持 `background → arena → ground-effects → shadows → actors → impacts → foreground → hud`。

- [ ] **Step 1: 写失败测试**

  在 `wizard-render.test.js` 增加：四层全部成功才返回 `scene='formal'`；任一正式场景层失败或超时都返回 `scene='horizontal'`；角色失败不影响正式场景；炎弹失败不影响角色；播放过程中不发生 assetMode 切换；正式前景安全区仍可见。

- [ ] **Step 2: 运行测试确认失败**

  Run: `node --test --test-concurrency=1 test/wizard-render.test.js --test-name-pattern="formal|assetMode|preload"`

  Expected: FAIL，当前没有正式资源预加载接口。

- [ ] **Step 3: 实现预加载和合成**

  复用现有图片缓存，增加带超时的 Promise 聚合；预加载结果按场景组原子确定；`drawHallBackdrop`、战台层、环境层和 `drawHallFront` 在 formal 模式只画正式 PNG，不再叠加旧几何主体；回退模式保留现有横向和旧大厅路径。

- [ ] **Step 4: 运行定向渲染测试**

  Run: `node --test --test-concurrency=1 test/wizard-render.test.js --test-name-pattern="formal|assetMode|preload"`

  Expected: PASS，所有加载成功/失败/超时分支稳定。

- [ ] **Step 5: Commit**

  ```bash
  git add games/wizard/public/render.js games/wizard/public/visual.js test/wizard-render.test.js test/wizard-formal-art-contract.test.js
  git commit -m "feat(wizard): preload formal scene layers atomically"
  ```

### Task 4: 接入正式巫师与炎弹动画帧

**Files:**
- Modify: `games/wizard/public/visual.js`（启用 8 帧角色和正式炎弹帧映射）
- Modify: `games/wizard/public/render.js`（角色 atlas 绘制、施法一次性播放、正式炎弹/命中绘制）
- Modify: `test/wizard-visual-contract.test.js`
- Modify: `test/wizard-render.test.js`

**Interfaces:**
- `WizardVisual.formalWizardFrame(state, timeMs, channel)` 的返回值直接决定 `drawSprite` 的 `sx/sy/sw/sh/dx/dy`。
- `WizardVisual.formalFireballFrame(stage, progress)` 的返回值直接决定正式图集和 pivot。
- `drawSprite` 对 `kind='upload'` 继续固定使用 32×48 单帧，不读取正式 8 帧图集。

- [ ] **Step 1: 写失败测试**

  覆盖站立 0/125/250ms 循环、施法 0/124/125/249/250ms、受击 0/119/120ms、倒地立即锁定；覆盖左右镜像仍使用同一脚底锚点；覆盖正式炎弹 8 帧和命中 6 帧的边界；覆盖用户上传单帧仍为 32×48。

- [ ] **Step 2: 运行测试确认失败**

  Run: `node --test --test-concurrency=1 test/wizard-visual-contract.test.js test/wizard-render.test.js --test-name-pattern="formal|frame|upload|fireball"`

  Expected: FAIL，当前 `visual.frame()` 只有 4 帧映射。

- [ ] **Step 3: 实现最小帧选择和绘制**

  保持 `visual.frame()` 的旧调用兼容；新增正式路径并按 Task 1 的固定时间映射选帧。正式角色用 512×96 图集，正式炎弹用 512×64/576×96 图集；资源状态为 fallback 时继续走旧图集或程序化绘制。

- [ ] **Step 4: 运行定向测试**

  Run: `node --test --test-concurrency=1 test/wizard-visual-contract.test.js test/wizard-render.test.js --test-name-pattern="formal|frame|upload|fireball"`

  Expected: PASS，正式和旧兼容通道同时通过。

- [ ] **Step 5: Commit**

  ```bash
  git add games/wizard/public/visual.js games/wizard/public/render.js test/wizard-visual-contract.test.js test/wizard-render.test.js
  git commit -m "feat(wizard): play formal wizard and fireball atlases"
  ```

### Task 5: 锁定试玩/回放一致性与回退不改裁定

**Files:**
- Modify: `games/wizard/public/director.js`（如需把预加载结果传给 live/replay；不改事件含义）
- Modify: `games/wizard/public/render.js`（保持同一事件 feed 和 assetMode）
- Create: `test/wizard-formal-replay-visual.test.js`
- Modify: `test/wizard-replay.test.js`（仅增加视觉投影/资源模式旁路断言，不改规则数据）

**Interfaces:**
- Produces `WizardRender.resolveAssetMode(preloadResult)`：把同一份预加载结果传给 live 和 replay。
- Produces `WizardRender.visualEventSignature(event, timeMs, assetMode)`：测试用纯函数，返回事件的投影点、图集帧和资源模式，不写入规则结果。

- [ ] **Step 1: 写失败测试**

  使用同一份真实引擎记录，分别建立 live/replay 事件 feed；在相同 tick/time 下断言角色脚底、炎弹起点、命中点、图集帧和 assetMode 相同；断言替换正式 PNG 为缺失文件后 `endHash`、winner、ticks 和 hp 不变。

- [ ] **Step 2: 运行测试确认失败**

  Run: `node --test --test-concurrency=1 test/wizard-formal-replay-visual.test.js test/wizard-replay.test.js --test-name-pattern="visual|assetMode|fallback|hash"`

  Expected: FAIL，当前没有正式资源模式的共享签名。

- [ ] **Step 3: 实现共享旁路**

  让 live 和 replay 在创建播放器时各自等待同一预加载协议；事件 feed 仍只消费引擎事件，assetMode 只影响图片选择，不参与规则计算、结算、`endHash` 或回放校验。

- [ ] **Step 4: 运行定向测试**

  Run: `node --test --test-concurrency=1 test/wizard-formal-replay-visual.test.js test/wizard-replay.test.js --test-name-pattern="visual|assetMode|fallback|hash"`

  Expected: PASS，视觉模式可变但裁定结果不变，live/replay 事件签名一致。

- [ ] **Step 5: Commit**

  ```bash
  git add games/wizard/public/director.js games/wizard/public/render.js test/wizard-formal-replay-visual.test.js test/wizard-replay.test.js
  git commit -m "test(wizard): lock live replay visual determinism"
  ```

### Task 6: 本地真实对战、浏览器验收和文档收尾

**Files:**
- Modify: `QA/巫师对决回归测试清单_v1.0.md`
- Modify: `QA/README.md`
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md`
- Modify: `AGENTS.md`（仅同步本阶段真实测试数字和本地未推送/未部署状态）
- Modify: `GameDesign/README.md`（同步正式美术阶段状态）
- Create: `QA/巫师对决正式精细像素美术垂直切片验收记录_2026-11-09.md`

**Interfaces:**
- Consumes：Task 1–5 的正式资产、预加载结果、试玩/回放入口和自动测试。
- Produces：一场真实本地巫师对战及其回放验收记录，包含浏览器可观察现象和未完成项。

- [ ] **Step 1: 跑巫师专属自动测试**

  Run: `node --test --test-concurrency=1 test/wizard*.test.js`

  Expected: 全部 PASS；记录实际数量，不沿用旧的 `216/216` 或 `218/218` 估计值。

- [ ] **Step 2: 跑全量和规则测试**

  Run: `node --test --test-concurrency=1`
  Run: `npm run test:rules`
  Run: `git diff --check`

  Expected: 三条命令均成功；全量测试和规则测试数字写入验收记录。

- [ ] **Step 3: 用现有本地临时服务创建真实对战**

  使用现有 `.tmp-wizard-preview` 本地验收库，创建/复用两名验收账号和两个巫师 Bot，使用两份不同脚本完成一场真实对战，保留回放编号和终局校验码；不触碰生产环境。

- [ ] **Step 4: 浏览器目视验收**

  在本地 `/g/wizard` 分别检查 1366px、1920px 和 375px；试玩覆盖炎弹释放/命中，回放覆盖播放、暂停、拖动、逐帧、智能变速和重复播放。记录“图1风格是否落地、战场是否水平、脚底是否稳定、前景是否遮挡、首帧是否闪切”。

- [ ] **Step 5: 更新中文状态文档**

  只记录已经取得的证据，分别写明：本地代码是否完成、是否提交、是否推送、是否部署、浏览器是否实际目视、哪些项目仍待主人验收。

- [ ] **Step 6: Commit**

  ```bash
  git add QA/巫师对决回归测试清单_v1.0.md QA/README.md QA/巫师对决正式精细像素美术垂直切片验收记录_2026-11-09.md GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md AGENTS.md GameDesign/README.md
  git commit -m "docs(wizard): record formal pixel art vertical slice QA"
  ```

## Execution Order

1. Task 1：先冻结接口和资产检查器。
2. **预算闸门**：在 Task 2 的 Wokey 调用前，提交 `$0.12` 上限和 8 张初始用途，等待明确授权。
3. Task 2：生成并规范化资产；如果预算未批准，则先完成本地契约和无图回退路径，暂停付费部分。
4. Task 3：先接入场景组预加载和整组回退。
5. Task 4：接入角色和炎弹图集。
6. Task 5：锁定试玩/回放视觉一致性与裁定不变。
7. Task 6：真实本地对战、浏览器验收、文档记录。

## Verification Matrix

| 目标 | 证明方式 |
|---|---|
| 图1风格落到可运行画面 | 浏览器人工验收 + 四层 PNG 资产记录 |
| 横向高机位保持稳定 | `wizard-visual-contract.test.js` + 浏览器桌面/窄屏检查 |
| 正式场景不会和占位层混搭 | `wizard-render.test.js` 的整组预加载/回退测试 |
| 角色和炎弹帧不跳动 | `wizard-formal-art-contract.test.js` + `wizard-render.test.js` |
| 试玩与回放一致 | `wizard-formal-replay-visual.test.js` |
| 资源失败不影响规则 | `wizard-formal-replay-visual.test.js` + `wizard-replay.test.js` |
| 旧上传外观仍可用 | `wizard-visual-contract.test.js` + `wizard-render.test.js` |
| 全局回归未受影响 | 巫师专属、全量、规则三套命令 |

## Self-Review

- Spec 的目标、反目标、路线 B、四层场景、两套角色、炎弹图集、预加载、整组回退、固定帧时间、回放一致性、费用闸门和文档收尾均有对应任务。
- 每个任务以失败测试开始，再实现最小代码，再运行定向测试并提交；没有把规则引擎、平台层或生产部署混入本阶段。
- `formalManifest`、`formalWizardFrame`、`formalFireballFrame`、`preloadVisualAssets` 和 `resolveAssetMode` 在相邻任务之间定义了稳定接口。
- Review Focus 的五类风险各自有明确测试归属。
- 生图预算被隔离在 Task 2 的显式闸门之后；没有预算批准时仍可继续完成契约、回退和测试代码。
