# 巫师对决背景音乐 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为巫师对决增加独立开关的低音量循环背景音乐。

**Architecture:** 现有 `WizardAudio` 增加音乐声部、调度器和独立偏好，页面沿用统一音频实例控制进入、离场和按钮状态。

**Tech Stack:** 原生 JavaScript、Web Audio API、Node.js、Playwright、Windows Chrome。

**Spec:** `docs/superpowers/specs/2026-11-29-wizard-bgm-design.md`

## Global Constraints

- 零第三方运行时依赖，不引用外部音乐文件。
- BGM 和战斗音效分开开关、分开记忆。
- 用户点击后才创建或恢复音频上下文。
- 页面隐藏、切页、离场和销毁时停止 BGM。

## Review Focus

- 进入试玩或回放后 BGM 没有启动。
- 关闭一个开关同时影响另一个声音系统。
- 暂停回放时 BGM 被误停，或在页面隐藏后仍发声。
- 重复进入导致多个循环叠加。
- 停止后定时器和 Web Audio 节点未释放。

---

### Task 1: 音乐引擎

**Files:**
- Modify: `games/wizard/public/audio.js`
- Test: `test/wizard-audio.test.js`

**Interfaces:**
- Produces: `startMusic(): Promise<boolean>`
- Produces: `stopMusic(): void`
- Produces: `musicEnabled(): boolean`
- Produces: `setMusicEnabled(value): void`

- [x] **Step 1: Add a failing test for user-gesture startup, one-at-a-time looping, independent mute and node cleanup.**
- [x] **Step 2: Run it and confirm missing music methods fail.**
- [x] **Step 3: Implement strings, choir, horns, harp, celesta, percussion, spatial delay, loop timer and music bus.**
- [x] **Step 4: Run the audio tests and commit.**

### Task 2: Page controls and lifecycle

**Files:**
- Modify: `games/wizard/public/app.js`
- Modify: `games/wizard/public/panel.html`
- Test: `test/wizard-animation-page.test.js`
- Test: `test/wizard-replay-ui.test.js`

**Interfaces:**
- Consumes: music methods from Task 1.
- Produces: `[data-wz-music]` BGM controls in both stages.

- [x] **Step 1: Add failing tests for BGM control visibility, independent state, entry startup and teardown.**
- [x] **Step 2: Add the controls and wire battle entry, tab exit, hidden-page pause and page close.**
- [x] **Step 3: Run focused page tests.**

### Task 3: Browser acceptance and docs

**Files:**
- Modify: `QA/巫师对决音效_2026-11-29/audio-lab.html`
- Modify: `QA/巫师对决音效_2026-11-29/check-audio-lab.cjs`
- Modify: `QA/巫师对决音效_2026-11-29/browser-audio.cjs`
- Modify: `QA/巫师对决音效_2026-11-29/README.md`

- [x] **Step 1: Add BGM audition and Chrome source checks.**
- [x] **Step 2: Verify loop plus live-page entry and mute behavior in Chrome 158.**
- [x] **Step 3: Run full tests and rules, document results and commit.**
