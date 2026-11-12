# 巫师对决界面与视觉升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变巫师规则和引擎契约的前提下，让巫师对决具备与其他游戏一致的公开浏览、创建、指南和外观体验，并升级试玩/回放画面。

**Architecture:** 复用平台已有公开榜单、公开详情、公开回放和指南数据接口；巫师专属前端负责单弹窗创建、外观选择和详情分区。Canvas 继续使用 480×300 原生绘制、现有回放数据和 32×48/128×48 PNG 协议。为满足“昵称+外观一次创建”的原子契约，只在 `server.js` 调整巫师专属路由注册优先级，平台路由工厂和 `platform/` 保持不变。

**Tech Stack:** Node.js 内置 HTTP/SQLite、原生 DOM/CSS、原生 Canvas、零新增依赖、Node 自带 zlib PNG 资源。

**Spec:** `docs/superpowers/specs/2026-11-05-wizard-ui-polish-design.md`

## Global Constraints

- 不部署、不推送 Gitee、不改服务器。
- 不修改本命六咒、咒语参数、平衡门槛、回放裁定或 Agent 脚本契约。
- 不引入游戏引擎或第三方依赖。
- 不提交 `sixchess.db`。
- 用户上传图片只做静态 PNG 解析和落盘，不在主进程执行。
- 预设保持 32×48 单帧协议、128×48 四帧图；上传保持 32×48；平台方头像保持 48×48。
- 平台层 `platform/` 不改；`server.js` 只做巫师专属路由优先注册和已有游戏资产静态路由需要的最小变更。
- 每个任务先写失败测试、确认失败、再实现、再验证并提交。

## Review Focus

- 直接调用巫师创建接口缺少外观时必须被拒绝；合法预设/上传要一次创建并写入外观与头像。
- 创建后重复修改外观必须返回中文 409；旧巫师无记录时只能一次性补选。
- 未登录、登录本人、登录他人点击天梯详情必须分别走公开详情/我的巫师。
- 图片加载失败时 Canvas 仍须画出角色、战场和 HUD；粒子不能无限增长。
- 指南、favicon、静态资源和回放公开接口必须在游客状态可用。

### Task 1: 公共页面骨架、favicon、试玩咒语映射与指南

**Files:**
- Create: `public/favicon.svg`
- Modify: `public/index.html`, `public/game.html`, `public/platform.js`
- Modify: `games/wizard/public/panel.html`, `games/wizard/public/app.js`
- Modify: `public/style.css`
- Test: `test/wizard-ui-static.test.js`, `test/wizard-appearance-ui.test.js`

**Interfaces:**
- 复用 `Platform.renderLeaderboardRows`、`apiFetch`、`showWzTab`。
- 试玩静态说明使用 `SPELL_NAME`/当前本命咒映射，创建未开始时显示演示六咒名。
- 指南页面同时展示 `game.guideMarkdown` 的可信 HTML 文本和 Markdown 链接。

- [ ] 写失败测试：favicon 路由/模板链接、巫师首页海报标识、指南内嵌内容、试玩未开始显示 1–6 咒名、未创建空状态使用 `.empty-hero`。
- [ ] 运行 `node --test --test-concurrency=1 test/wizard-ui-static.test.js test/wizard-appearance-ui.test.js`，确认失败原因是缺少新 DOM/行为。
- [ ] 实现 SVG favicon、首页巫师专属海报、模板 head 链接、指南内嵌内容和 1–6 咒名静态映射。
- [ ] 实现巫师空状态和基础 `wz*` 分区样式，保持其他游戏页面不变。
- [ ] 重跑上述测试并确认通过。
- [ ] 提交：`git add public games/wizard/public test/wizard-ui-static.test.js test/wizard-appearance-ui.test.js && git commit -m "feat(wizard): add public page polish and guide"`

### Task 2: 创建巫师时一次完成外观、锁定外观与旧数据兼容

**Files:**
- Modify: `server.js`（巫师专属 extraRoutes 在通用路由前注册）
- Modify: `games/wizard/server.js`
- Modify: `games/wizard/public/panel.html`, `games/wizard/public/app.js`, `games/wizard/public/pixelate.js`
- Modify: `public/style.css`
- Test: `test/wizard-appearance.test.js`, `test/wizard-appearance-ui.test.js`

**Interfaces:**
- `POST /api/games/wizard/create`
  - 预设：`{name, appearance:{kind:'preset', preset:1..12}}`
  - 上传：`{name, appearance:{kind:'upload', spriteDataUrl, avatarDataUrl}}`
  - 成功：`{ok:true, wizardId}`
- 之后 `POST /api/games/wizard/me/appearance/preset|upload` 返回 409 与“巫师创建后外观不能更换”。
- 旧巫师没有 `wizard_appearance` 时，公开读取默认 1 号；我的巫师显示一次性补选卡片，补选成功后锁定。

- [ ] 写失败测试：缺外观 400、合法预设 12 原子创建、合法上传原子创建、创建后重复修改 409、Agent Bearer 401、头像文件为 `public/avatars/w<id>.png`、旧巫师补选一次。
- [ ] 运行巫师外观测试确认失败。
- [ ] 调整路由注册顺序，仅让 wizard extraRoutes 优先于通用 create；不修改 `platform/`。
- [ ] 实现原子创建事务、外观锁定、旧数据一次性补选和上传 PNG/头像复核。
- [ ] 将创建弹窗改为昵称+12 预设/上传编辑器同一弹窗；没有外观时按钮禁用，取消只关闭不创建；创建后移除“更换外观”。
- [ ] 重跑 `node --test --test-concurrency=1 test/wizard-appearance.test.js test/wizard-appearance-ui.test.js`。
- [ ] 提交：`git add server.js games/wizard public/style.css test/wizard-appearance.test.js test/wizard-appearance-ui.test.js && git commit -m "feat(wizard): create with locked appearance"`

### Task 3: 公开巫师详情、本人/他人分流和最近对局回放

**Files:**
- Modify: `games/wizard/public/panel.html`, `games/wizard/public/app.js`, `public/style.css`
- Modify: `games/wizard/server.js`（仅补充公开外观/本命咒视图字段）
- Test: `test/wizard-public.test.js`, `test/wizard-appearance-ui.test.js`

**Interfaces:**
- 读取 `GET /api/games/wizard/players/:id/public`、`/matches/public`、`/match/:urlId`、`/players/:id/appearance`、`/players/:id/spells`。
- `loadLeaderboard().onDetail(id)`: 登录且 `myPlayer('wizard').id===id` → `#mybot`；其他情况 → 公开详情面板。
- 公开详情显示头像/立绘、巫师名、主人昵称、RP/段位、胜负平、脚本状态、本命六咒、最近对局和“观看回放”。

- [ ] 写失败测试：游客点击榜单进入公开详情；登录点击他人不进入我的巫师；公开详情渲染对局并能调用公开回放。
- [ ] 运行测试确认失败。
- [ ] 实现公开详情 DOM、数据加载、回放按钮和错误提示。
- [ ] 重跑专属测试。
- [ ] 提交：`git add games/wizard/public games/wizard/server.js public/style.css test/wizard-public.test.js test/wizard-appearance-ui.test.js && git commit -m "feat(wizard): add public wizard details and replays"`

### Task 4: Canvas 战斗视觉与粒子回收

**Files:**
- Modify: `games/wizard/public/render.js`
- Modify: `games/wizard/public/panel.html`, `public/style.css`
- Modify: `test/wizard-render.test.js`
- Optional generated assets: `games/wizard/public/sprites/*.png`（继续使用 Node/zlib，无第三方）

**Interfaces:**
- 保持 `WizardRender.createLive`、`createReplay`、`drawScene`、480×300 Canvas 和现有 replay payload。
- 精灵帧映射：站立/吟唱=施法/受击/倒地；左右座位镜像。
- 粒子最多 96 个，过期立即移除；图片失败回退程序化角色。

- [ ] 写失败测试：粒子上限、过期回收、图片加载失败仍调用战场/角色/HUD 绘制、四帧状态映射和镜像保持。
- [ ] 运行 `node --test --test-concurrency=1 test/wizard-render.test.js` 确认失败。
- [ ] 实现夜蓝战场分层、砖块高光/符文/中线能量、光束/飞弹/区域咒分层效果、受击闪白/轻震、守护兽/护壁/角力表现，并限制粒子数量。
- [ ] 如需更新预设占位图，使用仓库现有 Node/zlib 生成脚本，保持 12 张四帧资源尺寸。
- [ ] 重跑渲染测试和巫师专属测试。
- [ ] 提交：`git add games/wizard/public test/wizard-render.test.js && git commit -m "feat(wizard): upgrade duel visuals"`

### Task 5: 全量验证、文档和收尾

**Files:**
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md`, `GameDesign/游戏设计/巫师对决/巫师对决技术评估_v1.0.md`, `GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md`, `GameDesign/README.md`, `AGENTS.md`, `QA/README.md`
- Test: all existing tests

- [ ] 运行 `node --test --test-concurrency=1`。
- [ ] 运行 `npm run test:rules`。
- [ ] 运行 `node --test --test-concurrency=1 test/wizard*.test.js`。
- [ ] 更新文档状态、QA WZ-LOOK-01..05 证据、阶段 5 下一步和未部署说明。
- [ ] 检查 `git status --short --branch`，确认只剩预期文档变更后提交。
- [ ] 若浏览器工具仍不可用，不声称已完成浏览器人工点检；把可复制的人工点检步骤写入 QA/交接文档。
