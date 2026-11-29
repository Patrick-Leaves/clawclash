# 巫师技能音效 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将巫师的通用提示音重做为符合技能属性和守护兽物种的原创合成音效。

**Architecture:** `audio.js` 负责声纹表和 Web Audio 合成，播放器继续只把已经显示的稳定事件交给它。页面把双方外观中的守护兽身份随事件播放。QA 页面集中试听，不改变正式对局规则。

**Tech Stack:** 原生 JavaScript、Web Audio API、Node.js 测试、Playwright、Windows Chrome。

**Spec:** `docs/superpowers/specs/2026-11-29-wizard-skill-sound-design.md`

## Global Constraints

- 零第三方运行时依赖，不下载外部音频。
- 声音只跟随已经显示的事件，暂停、拖动和逐帧不得补播。
- 旧回放没有守护兽身份时使用鹿。
- 只本地修改，不推送、不部署。

## Review Focus

- 某个咒语误用通用声纹，听起来仍像普通提示音。
- 事件座位和物理 `a`/`b` 映射错误，导致守护兽叫声属于对手。
- 同帧多层声音过密或超过并发上限，影响帧耗时。
- 音效创建失败时中断画面或对局。
- 静音、离场或拖动后仍有声音继续播放。

---

### Task 1: 技能与守护兽声纹

**Files:**
- Modify: `games/wizard/public/audio.js`
- Modify: `games/wizard/public/app.js`
- Test: `test/wizard-audio.test.js`
- Test: `test/wizard-animation-page.test.js`
- Test: `test/wizard-animation-player.test.js`

**Interfaces:**
- Produces: `audio.playEvents(events, { guardians: { a, b } })`
- Produces: `audioHooksFor({ guardians }) -> { onPlaybackEvents, onPlaybackStop }`

- [x] **Step 1: Add failing tests for elemental spell families, ten chant cues, skill-specific hits, six guardian identities, seat fallback and bounded voices.**
- [x] **Step 2: Run the three test files and confirm the new semantic assertions fail.**
- [x] **Step 3: Implement layered tone/noise/filter synthesis and map every spell and guardian identity.**
- [x] **Step 4: Pass guardian identities from live and replay appearances into audio events.**
- [x] **Step 5: Run focused tests and commit.**

### Task 2: 本地音效试听与浏览器验证

**Files:**
- Create: `QA/巫师对决音效_2026-11-29/audio-lab.html`
- Create: `QA/巫师对决音效_2026-11-29/audio-lab.cjs`
- Modify: `QA/巫师对决音效_2026-11-29/browser-audio.cjs`

**Interfaces:**
- Consumes: browser-global `WizardAudio.create()`
- Produces: clickable audition controls for 18 spells and six guardian identities.

- [x] **Step 1: Add an audition page that plays each release, chant, hit and guardian cue.**
- [x] **Step 2: Start it locally and verify all buttons create real Chrome audio sources.**
- [x] **Step 3: Verify the normal wizard page still plays a live cast and keeps mute behavior.**
- [x] **Step 4: Commit the QA tool and evidence.**

### Task 3: 中文记录与整体回归

**Files:**
- Modify: `QA/巫师对决音效_2026-11-29/README.md`
- Modify: `QA/README.md`
- Modify: `GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md`

- [x] **Step 1: Record the per-skill and per-guardian sound map and Chrome result.**
- [x] **Step 2: Run `node --test --test-concurrency=1`, `node test_rules.js` and `git diff --check`.**
- [x] **Step 3: Commit the complete local change and leave the local service running for product listening.**
