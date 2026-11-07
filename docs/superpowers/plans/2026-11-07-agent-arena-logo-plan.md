# Agent竞技场统一 Logo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用同一套“对弈徽章”SVG 视觉统一网页左上角品牌图标与浏览器标签页 favicon。

**Architecture:** 保持现有 MPA 模板、favicon 路径和内联品牌注入机制不变。更新 `public/favicon.svg` 作为 64×64 源图形，并让 `public/platform.js` 的 `brandMarkSvg()` 返回同构 SVG；通过静态测试和全量测试确认首页、游戏页与静态资源行为未受影响。

**Tech Stack:** 原生 HTML、CSS、内联 SVG、Node.js `node:test`；零新增依赖。

**Spec:** `docs/superpowers/specs/2026-11-07-agent-arena-logo-design.md`

## Global Constraints

- 顶栏显示尺寸保持现有 34×34。
- SVG 视图框统一为 64×64。
- 不修改 favicon 路径、页面模板结构、服务器路由或业务逻辑。
- 不引入外部素材、emoji、字体依赖或构建步骤。
- 顶部徽标保留 `aria-hidden="true"`；favicon 不包含可读文字。

## Review Focus

- 16×16 favicon 缩放：深蓝底、对向几何体和中心星核仍可辨识；由 favicon 内容测试与手工渲染检查覆盖。
- 顶栏 34×34 缩放：SVG 不裁切、不变形；由模板/品牌函数检查覆盖。
- 两份 SVG 是否真正同构：由品牌源片段一致性测试覆盖。
- 首页与游戏页是否都继续挂载同一 favicon：由现有模板测试覆盖。
- SVG 是否仍通过无依赖静态路由返回：由现有 favicon 路由测试覆盖。

### Task 1: 统一 Logo SVG 资产与品牌注入

**Files:**
- Modify: `public/favicon.svg`
- Modify: `public/platform.js:296-306`
- Test: `test/wizard-ui-polish.test.js`（追加品牌一致性断言）

**Interfaces:**
- Consumes: 现有 `/favicon.svg` 静态资源路由、`brandMarkSvg()` 注入点、`brandMark` 容器。
- Produces: 64×64 深蓝圆角底“对弈徽章” favicon；返回相同视觉构图的 `brandMarkSvg()`。

- [ ] **Step 1: 写失败测试**

  在 `test/wizard-ui-polish.test.js` 增加静态断言：`public/favicon.svg` 使用统一徽章的关键颜色/几何标记；`public/platform.js` 的 `brandMarkSvg()` 包含相同的 viewBox、底色、对向几何体和中心星核标记；旧的“薄荷/珊瑚对望三角”注释或旧路径不再出现。

- [ ] **Step 2: 运行目标测试确认失败**

  Run: `node --test --test-concurrency=1 test/wizard-ui-polish.test.js`

  Expected: FAIL，因为当前 favicon 与 `brandMarkSvg()` 的构图和颜色不一致。

- [ ] **Step 3: 实现统一 SVG**

  在 `public/favicon.svg` 写入 64×64 的新徽章：深夜蓝圆角方底、薄荷与珊瑚两枚相向几何体、金色中心星核和少量高光描边；保持图形留白与小尺寸可读性。

  在 `public/platform.js` 更新 `brandMarkSvg()`，使用相同 viewBox、底色、几何体、星核和配色；保留 `class="brand-svg"` 与 `aria-hidden="true"`。不改函数名、调用位置和页面结构。

- [ ] **Step 4: 运行目标测试确认通过**

  Run: `node --test --test-concurrency=1 test/wizard-ui-polish.test.js`

  Expected: PASS。

- [ ] **Step 5: 运行相关静态资源和全量验证**

  Run: `node --test --test-concurrency=1 test/wizard-appearance.test.js test/wizard-ui-polish.test.js`

  Expected: favicon 路由、模板引用、品牌一致性相关测试全部通过。

  Run: `node --test --test-concurrency=1`

  Expected: 退出码 0、无失败。

  Run: `npm run test:rules`

  Expected: 12/12 规则测试通过。

- [ ] **Step 6: 检查差异并提交**

  Run: `git diff --check; git status --short; git diff --stat`

  Expected: 只有 Logo 资产、品牌函数、品牌测试、设计/计划文档的预期改动；无空白错误。

  Commit: `git add public/favicon.svg public/platform.js test/wizard-ui-polish.test.js docs/superpowers/specs/2026-11-07-agent-arena-logo-design.md docs/superpowers/plans/2026-11-07-agent-arena-logo-plan.md && git commit -m "feat: unify agent arena logo icons"`