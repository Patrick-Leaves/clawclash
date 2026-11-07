# 巫师对决“我的巫师”界面改造实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将巫师对决的“我的巫师”改成“唯一巫师列表 → 巫师专属详情页”的两步流程，并保留现有外观、咒语、Agent 接入和对局能力。

**Architecture:** 继续使用现有 MPA 面板、原生 JavaScript 和共享平台组件。`wztab-wzmybot` 只负责列表态；新增隐藏的 `wztab-wzdetail` 负责详情态。详情页使用巫师专属 Hero、`wizardBattleSummaryHtml`、`accessCardHtml`、`bindAccessCard` 和 `renderVersionList`。

**Tech Stack:** Node.js CommonJS、原生 HTML/CSS/JavaScript、Node `node:test`，不引入第三方依赖。

**Spec:** `docs/superpowers/specs/2026-11-07-wizard-my-wizard-ui-design.md`

## Global Constraints

- 创建巫师成功后先回到“我的巫师”列表，不直接打开详情。
- 详情页必须保留 Agent Prompt 复制、密钥轮换、版本查看、对局记录和回放。
- 顶部 Hero 展示形象和本命六咒；脚本状态、段位、分数、排名放入下方“概览”，不得重复渲染外观卡或六咒卡。
- 不改数据库、服务端接口、巫师规则、外观锁定策略或导航入口名称。
- 桌面端详情至少有一个双栏区域；移动端不能横向滚动。
- 不使用第三方前端依赖；所有巫师 DOM 选择器继续使用 `wz` 命名空间。

## Review Focus

- 创建成功后的落点：必须显示列表卡而不是详情内容；由 Task 2 的流程测试覆盖。
- 未创建巫师和接口失败：继续显示中文引导或错误提示；由 Task 2 的分支测试覆盖。
- 天梯榜点击本人/他人：本人进入列表，其他人进入公开详情；由 Task 2 的静态行为测试覆盖。
- 详情数据并行加载失败：页面仍保留已加载的 Hero/管理区结构并给出可读提示；由 Task 2 的渲染测试覆盖。
- 375px 左右窄屏：Hero、资料区和操作按钮不撑出容器；由 Task 3 的 CSS 断言和全量静态检查覆盖。

## 文件结构

- Modify: `games/wizard/public/panel.html` — 增加隐藏的巫师详情面板容器。
- Modify: `games/wizard/public/app.js` — 拆分列表渲染与详情渲染，接入详情切换、返回和创建后落点。
- Modify: `public/style.css` — 增加巫师专属 Hero、资料区、列表立绘和窄屏布局样式。
- Modify: `test/wizard-ui-polish.test.js` — 固定列表→详情流程、关键 DOM 和响应式样式契约。
- Existing: `test/wizard-appearance-ui.test.js` — 验证外观创建、试玩和锁定行为不回归。

### Task 1: 先写失败的 UI 契约测试

**Files:**
- Modify: `test/wizard-ui-polish.test.js`

**Interfaces:**
- Consumes: 现有 `panel.html`、`app.js`、`style.css` 文本。
- Produces: 可检查的列表/详情面板、详情按钮、创建后落点和 Hero/资料区契约。

- [ ] **Step 1: 增加列表与详情面板断言**
  - 断言存在 `wztab-wzmybot`、`wzMyBody`、`wztab-wzdetail`、`wzDetailBody`。
  - 断言巫师列表渲染包含 `.bot-card`、`wzGoDetail` 或等价的巫师命名详情按钮。

- [ ] **Step 2: 增加流程断言**
  - 断言创建保存回调包含 `refreshMe()` 后切回 `wzmybot` 并渲染列表。
  - 断言排行榜命中本人走列表态，详情按钮再调用独立详情函数。
  - 断言详情函数包含 `wizardBattleSummaryHtml`、`accessCardHtml`、Hero 外观/咒语区域、版本/对局子标签；不再调用含重复身份信息的 `overviewCardHtml`。

- [ ] **Step 3: 运行巫师 UI 测试，确认新断言先失败**

  Run: `node --test --test-concurrency=1 test/wizard-ui-polish.test.js`

  Expected: FAIL，原因是当前没有 `wzdetail` 面板和列表/详情分流。

### Task 2: 实现列表→详情的数据与交互流程

**Files:**
- Modify: `games/wizard/public/panel.html`
- Modify: `games/wizard/public/app.js`

**Interfaces:**
- Consumes: `/api/games/wizard/me` 返回的 `wizard` 概要；现有 spells、appearance、matches、prompt、rotate-key 接口；平台共享 `makeTabs`、`accessCardHtml`、`bindAccessCard`、`renderVersionList`，巫师页自有 `wizardBattleSummaryHtml`。
- Produces: `renderWizardList()`、`showWizardDetail()`（或同等清晰命名）以及 `wztab-wzdetail` 面板；详情按钮和返回按钮可重复使用。

- [ ] **Step 1: 在 `panel.html` 增加独立详情面板**
  - 在 `wztab-wzmybot` 后新增 `wztab-wzdetail`，内部使用 `wzDetailBody`。
  - 不修改 manifest 导航项；详情面板由巫师插件内部切换。

- [ ] **Step 2: 将当前 `renderMy()` 拆成列表渲染与详情渲染**
  - 列表渲染：未登录/未创建分支保持现有中文引导；已创建时只请求 `/api/games/wizard/me` 并渲染唯一 `.bot-card`，包含巫师立绘/头像、名称、状态、版本、段位、RP、排名和“详情”按钮。
  - 详情渲染：把当前外观、本命六咒、Agent 接入和最近对局内容迁移到 `wzDetailBody`；并行请求现有四个接口，失败时保留可读的局部提示。
  - 详情头部加入返回“我的巫师”按钮；详情页按 Hero、概览/Agent 管理双栏、版本/对局子标签组织 DOM。

- [ ] **Step 3: 接入 tab 和创建/排行榜路径**
  - `makeTabs` 的 `onTab` 为 `wzmybot` 调用列表渲染，为 `wzdetail` 调用详情渲染。
  - 创建成功后 `await refreshMe()`，调用 `showWzTab('wzmybot')` 并渲染列表，不直接打开详情。
  - 排行榜点击本人进入 `wzmybot` 列表；点击他人保持现有公开详情。
  - `showMine()` 只负责显示列表 tab，避免导航入口直接显示详情。

- [ ] **Step 4: 运行巫师 UI 与外观测试**

  Run: `node --test --test-concurrency=1 test/wizard-ui-polish.test.js test/wizard-appearance-ui.test.js`

  Expected: PASS，列表/详情契约和原有外观/试玩行为均通过。

### Task 3: 实现巫师专属 Hero 与响应式布局

**Files:**
- Modify: `public/style.css`

**Interfaces:**
- Consumes: Task 2 产生的 `wz-wizard-hero`、`wz-wizard-portrait`、`wz-wizard-summary`、`wz-profile-grid` 等稳定类名（实现时可保持同语义命名）。
- Produces: 桌面端沉浸式 Hero 与管理双栏、移动端单列折叠、可见焦点和触控尺寸。

- [ ] **Step 1: 增加列表态巫师立绘样式**
  - 让 `.bot-card` 中的巫师立绘保持像素化、固定容器尺寸和等比显示，不撑高列表行。

- [ ] **Step 2: 增加详情 Hero/资料区样式**
  - Hero 使用现有巫师深色视觉语言，明确名称和咒语摘要层级；只有抽中 `guardian` 咒语时才显示守护兽名称与图片。
  - 资料区使用两列或分区布局，避免所有内容连续单列卡片。
  - 操作按钮至少 44px 触控高度，焦点状态可见，减少动画遵守 `prefers-reduced-motion`。

- [ ] **Step 3: 增加窄屏断点**
  - 在 620px/760px 现有断点体系内让 Hero、管理区、资料区自然变为单列，避免横向滚动。

- [ ] **Step 4: 运行静态 UI 契约与全量测试**

  Run: `node --test --test-concurrency=1 test/wizard-ui-polish.test.js test/wizard-appearance-ui.test.js`

  Expected: PASS，且样式文件包含响应式与 reduced-motion 规则。

### Task 4: 完成回归验证并保存本地提交

**Files:**
- Modify: `docs/superpowers/specs/2026-11-07-wizard-my-wizard-ui-design.md`（仅在实现与设计有必要偏差时补充记录）
- All changed files from Tasks 1–3

- [ ] **Step 1: 运行巫师专属测试**

  Run: `node --test --test-concurrency=1 test/wizard*.test.js`

  Expected: 所有巫师测试通过。

- [ ] **Step 2: 运行全量测试与规则测试**

  Run: `node --test --test-concurrency=1`

  Expected: 退出码 0，无失败。

  Run: `npm run test:rules`

  Expected: 12/12 规则测试通过。

- [ ] **Step 3: 检查工作区和差异**

  Run: `git diff --check; git status --short --branch`

  Expected: 无空白错误；仅包含本次设计说明、计划和巫师 UI 改动。

- [ ] **Step 4: 创建本地可回退提交**

  Run: `git add docs/superpowers/specs/2026-11-07-wizard-my-wizard-ui-design.md docs/superpowers/plans/2026-11-07-wizard-my-wizard-ui.md games/wizard/public/panel.html games/wizard/public/app.js public/style.css test/wizard-ui-polish.test.js && git commit -m "feat: 优化巫师我的巫师界面"`

  Expected: 本地提交成功；不执行远程 push 或生产部署。

