# 巫师对决全量手绘扩展实施计划

> **2026-11-17进度：Task0已完成；Task1检查点`6a2faa7`未验收，预算门槛已触发。** 仅返修具体兼容错误并保存独立复核，不启动Task2/3，不继续缩小源图。下一步先按[规格停止记录](../../../QA/巫师对决全量手绘扩展_2026-11-15/复核_2026-11-17/README.md)补齐共享部件/按需阶段方案与完整预算，新的合格素材通过本批全部门槛后才能标完成。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变规则和回放数据的前提下，把当前手绘样例扩展为按对局按需加载的 14 个技能、12 套人物和 6 种守护兽手绘资源，并用真实 Chrome 与完整回归证据逐批本地交付。

**Architecture:** 沿用 `assets.prepare → presentation → director → render` 数据流，新增或扩展版本化 hand-painted manifest、图集构建报告和按批次的资源目录。运行时只准备当前对局需要的两套外观、双方装备咒语、守护兽和场景；手绘缺失、失败、取消或历史记录仍回退到正式像素/HD/legacy/程序绘制。

**Tech Stack:** Node 原生脚本、原生 Canvas、项目现有 PNG/图集工具、Node `node:test`、本机 Chrome；新增源图按项目允许的透明 PNG 生成流程保存来源与校准数据，不引入第三方运行时依赖。

**Spec:** `docs/superpowers/specs/2026-11-15-wizard-hand-painted-full-expansion-design.md`

## Global Constraints

- 只在 `codex/wizard-animation-upgrade` 本地开发、测试和提交；不推送、不部署、不修改服务器。
- 规则状态、事件、随机日志、回放结果、终局哈希、a/b 座位和 `leftSeat` 映射不可改变。
- 所有正式源图为透明 RGBA PNG；manifest 使用 `schemaVersion:1`、`pixelsPerUnit=2`、`rootAnchor`、`trim`、`sockets`、`fitRect` 和版本化 `assetRevision`。
- 每局只按需加载双方外观、双方装备技能、守护兽和场景；共享引用按组释放，64 MiB 紧凑档和 96 MiB 标准档均包含现有 2 MiB 帧变体预留。
- 任何批次超预算、透明边缘、身份连续性、事件时序或生命周期不通过，停在该批次并记录取舍，不直接降画质。
- 新增源图只走仓库可复现的离线绘制/组装流程或项目已接入的透明图生成能力；不擅自开通收费外部 API，源图不足或质量不达标时停在素材阶段。
- 运行质量仍只有 `high/low`；`compact/standard` 只用于预算报告。`low` 只降画布后备像素、粒子和非关键环境层，不下采样主体 PNG、不静默回退像素。
- 试玩、公开回放、历史回放、上传单帧、像素/手绘混合和旧资源回退必须继续可用。
- `.tmp-wizard-preview`、数据库、浏览器缓存、历史临时验收目录和失败实验目录不加入提交；每个批次只暂存本批文件。
- 批次提交前必须运行 `git diff --check`；最终回归必须运行 `node --test --test-concurrency=1`、巫师专项和 `npm run test:rules`。

## Review Focus

- **技能计数边界：** `guardian` 的技能语义由鹿守护兽管线覆盖，第一批必须正好是 14 个清单技能；测试 `wizard-handpainted-catalog.test.js` 固定来源和清单。
- **守护兽重复验收：** 第三批是注册表 6 种全量合同，鹿复用首套图集但必须跑同一生命周期和不重叠检查；测试 `wizard-handpainted-guardian.test.js` 覆盖 6 种及两种 `leftSeat`。
- **按需预算：** 不允许因全库图集总量过大而一次性解码；测试 `wizard-handpainted-budget.test.js` 固定最坏混合组合、PNG/解码/画布/堆/图形资源字段和 64/96 MiB 停止门槛。
- **失败与异步竞态：** 单组图片失败、快速风格切换、页面离开、后台恢复和旧 Promise 完成后，身份仍显示、旧回调无效、引用全部释放；测试 `wizard-handpainted-lifecycle.test.js` 与 Chrome 故障脚本固定结果。
- **守护兽阶段派生：** `hit` 由 guardian `blocked` 派生，`exhaust` 由扣减后 `remainingCharges=0` 的同一 blocked 派生，`end` 由 `entityEnd` 的 `expired/exhausted` 派生；不得改规则事件；测试固定旧历史缺字段时的未知阶段回退。
- **媒体与规则分离：** 反射四阶段、连续击退、再次命中、区域/持续伤害和终局尾段只能改变媒体安排，不能改变事件/结果；测试 `wizard-timeline.test.js` 与 `wizard-handpainted-render.test.js` 固定场景时间和座位映射。

---

### Task 0: 固定全量目录、manifest 合同和预算测量接口

**Files:**
- Create: `tools/wizard-art/handpainted-full-catalog.js`
- Create: `test/wizard-handpainted-catalog.test.js`
- Create: `test/wizard-handpainted-budget.test.js`
- Modify: `tools/wizard-art/build-handpainted-motion.js`
- Modify: `games/wizard/public/assets.js`
- Modify: `games/wizard/public/app.js`
- Modify: `games/wizard/public/handpainted.js` (only generated output when the builder is run)

**Interfaces:**
- Consumes: `spellbook.book(2)`, `pixelate.NAMES`, `games/wizard/server.js` guardian registry, current `WizardHandPainted` manifest.
- Produces: `FULL_HANDPAINTED_CATALOG` with `{ spells, appearances, guardians, completedBySample }`; `buildHandPaintedBatch({ batch, sourceRoot, outRoot }) -> { manifest, report, files }`; `measureHandPaintedBudget(selection) -> { compressedPngBytes, decodedRgbaBytes, atlasPages, canvasBytes, jsHeapBytes, gpuBytes, frameVariantReserveBytes, compactBytes, standardBytes, withinCompact, withinStandard }`.

- [ ] **Step 1: Write the failing catalog test**

  Assert the exact 18 V2 spell IDs, the 14 first-batch IDs, the 12 appearance IDs/names, the 11 second-batch IDs, the 6 guardian IDs, and the rule that `guardian` is counted as an already-covered skill semantic while `deer` remains in the third-batch six-species acceptance set.

- [ ] **Step 2: Run the catalog test and confirm it fails**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-catalog.test.js`
  Expected: FAIL because the catalog module and exact assertions do not exist.

- [ ] **Step 3: Implement the catalog and generator batch interface**

  Read IDs from the live registries at module load, reject stale hard-coded lists, preserve existing `WizardHandPainted` sample entries, and make the builder write provenance/summary/calibration metadata beside each generated PNG. Use the repository’s deterministic offline drawing/assembly path or the already-connected transparent generator; refuse a paid external API path. Do not change runtime rules or delete existing assets.

- [ ] **Step 4: Add budget measurement and failure assertions**

  Measure compressed PNG bytes from the batch output, decoded RGBA from page dimensions, current canvas fallback bytes, JS auxiliary data and browser resource fields. Include the 2 MiB frame-variant reserve and expose compact/standard booleans. Keep runtime `quality` as `high/low` and assert that `low` changes only canvas/particles/environment. Add a fixture that intentionally exceeds 64 MiB and asserts a stop result rather than silent quality reduction.

- [ ] **Step 5: Run the focused tests**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-catalog.test.js test/wizard-handpainted-budget.test.js`
  Expected: PASS, with current sample counts and the intentional over-budget fixture reported as stopped.

- [ ] **Step 6: Commit the contract only**

  ```powershell
  git add tools/wizard-art/handpainted-full-catalog.js tools/wizard-art/build-handpainted-motion.js games/wizard/public/assets.js test/wizard-handpainted-catalog.test.js test/wizard-handpainted-budget.test.js
  git diff --cached --check
  git commit -m "docs(wizard): define full hand-painted asset catalog"
  ```

### Task 1: 第一批 14 个技能的独立手绘资源与播放器接入

**Files:**
- Create: `tools/wizard-art/handpainted-full/skills/<spell-id>/source/*.png`
- Create: `tools/wizard-art/handpainted-full/skills/<spell-id>/provenance.md`
- Create: `tools/wizard-art/handpainted-full/skills/<spell-id>/calibration.json`
- Modify: `tools/wizard-art/build-handpainted-motion.js`
- Modify: `games/wizard/public/handpainted.js` (generated)
- Modify: `games/wizard/public/assets.js`
- Modify: `games/wizard/public/presentation.js`
- Modify: `games/wizard/public/director.js`
- Modify: `games/wizard/public/render.js`
- Create: `test/wizard-handpainted-spells.test.js`
- Create: `test/wizard-handpainted-spell-render.test.js`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第一批技能构建报告.json`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第一批技能浏览器结果.json`

**Interfaces:**
- Consumes: `FULL_HANDPAINTED_CATALOG.spells`, current `assets.prepare`, `Presentation.createTrack`, `Director.createPlayback`, and `Render.createLive/createReplay`.
- Produces: `WizardHandPainted.spells[spellId]` for all 14 IDs; each manifest exposes the seven logical stage clips and calibrated contact/fit data; `assetSelection.spells[spellId]` reports loaded or fallback state without changing event payloads.

- [ ] **Step 1: Add failing per-spell manifest assertions**

  For every listed spell, assert transparent PNG signature, page bounds, `rootAnchor`, socket bounds, unique stage identity, 8–12 frames per stage, and no generic fallback painter selected when the hand-painted group loads.

- [ ] **Step 2: Run the spell tests and confirm the missing manifests fail**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-spells.test.js test/wizard-handpainted-spell-render.test.js`
  Expected: FAIL naming the first missing spell manifest or source asset.

- [ ] **Step 3: Create the 14 transparent source sets**

  Use the project-approved image generation/drawing flow. For each spell, save source PNGs, generation source/prompt summary, alpha and crop statistics, root/contact calibration and an action contact sheet. Keep the distinct semantics from the spec; do not clone one effect and recolor it.

- [ ] **Step 4: Build and validate the skill manifests**

  Extend the existing builder to emit versioned pages, `trim`, `sockets`, `fitRect` and seven stage clips. Reject a batch on invalid PNG, lost contact pixels, out-of-bounds sockets, duplicate stage identity or budget overflow.

- [ ] **Step 5: Connect assets, presentation, director and render**

  Make `assets.prepare` discover all listed skills from the live spell IDs, preserve image sharing and fallback order, and release only the current batch groups. Make `presentation` attach scene-time contact positions and status/area/bleed transitions; make `director` schedule reflection/slow/hold segments without editing rule events; make `render` draw the manifest and retain pixel/HD/legacy/procedural fallback; make `app.js` pass the selected art style, appearance snapshot, spell list, AbortController and restored playback state through both live play and public replay.

- [ ] **Step 6: Run focused tests and fix until green**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-spells.test.js test/wizard-handpainted-spell-render.test.js test/wizard-timeline.test.js`
  Expected: PASS for all 14 skills, both `leftSeat` values, repeated knockback and next-hit continuity, moving casts, projectile direction/contact, reflection order, pause/step/seek/speed and tail.

- [ ] **Step 7: Run real Chrome batch acceptance**

  Start the local services used by the existing QA scripts. Verify all 14 skills in live play and public replay, slow load, one failed image, fast style switch, historical replay, upload single-frame, narrow screen, fullscreen, background recovery and >250ms stall. Save JSON and key screenshots; if a video is saved, play and seek it in Chrome before recording it as evidence.

- [ ] **Step 8: Record measured budget and commit only batch 1**

  Stop if either the sample-mixed or worst-mixed combination exceeds the spec gates. Otherwise write the build report with PNG/decoded/page/canvas/heap/GPU/compact/standard fields, run `git diff --check`, stage only batch-1 files and commit:

  ```powershell
  git add tools/wizard-art/handpainted-full/skills games/wizard/public/handpainted.js games/wizard/public/assets.js games/wizard/public/presentation.js games/wizard/public/director.js games/wizard/public/render.js tools/wizard-art/build-handpainted-motion.js test/wizard-handpainted-spells.test.js test/wizard-handpainted-spell-render.test.js QA/巫师对决全量手绘扩展_2026-11-15/第一批技能构建报告.json QA/巫师对决全量手绘扩展_2026-11-15/第一批技能浏览器结果.json
  git diff --cached --check
  git commit -m "feat(wizard): add first batch hand-painted spells"
  ```

### Task 2: 第二批 11 套巫师外观的身份与动作连续性

**Files:**
- Create: `tools/wizard-art/handpainted-full/appearances/02..12/source/*.png`
- Create: `tools/wizard-art/handpainted-full/appearances/02..12/provenance.md`
- Create: `tools/wizard-art/handpainted-full/appearances/02..12/calibration.json`
- Modify: `tools/wizard-art/build-handpainted-motion.js`
- Modify: `games/wizard/public/handpainted.js` (generated)
- Modify: `games/wizard/public/assets.js`
- Modify: `games/wizard/public/app.js`
- Modify: `games/wizard/public/presentation.js`
- Modify: `games/wizard/public/render.js`
- Create: `test/wizard-handpainted-appearances.test.js`
- Create: `test/wizard-handpainted-appearance-render.test.js`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第二批外观构建报告.json`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第二批外观浏览器结果.json`

**Interfaces:**
- Consumes: `FULL_HANDPAINTED_CATALOG.appearances`, existing 1 号 manifest as geometry baseline, `Visual.validateMotionManifest`, `Presentation` actor sampling and current appearance snapshots.
- Produces: `WizardHandPainted.presets[2..12]`; each preset uses the same logical motion matrix, its own body envelope/attachments, and the same runtime mirror/seat mapping.

- [ ] **Step 1: Add failing identity and motion tests**

  For each preset 2–12, assert name/ID, transparent source, own material/face/wardrobe/wand markers, root/foot/hand/wand sockets, 5-direction aim, movement-cast combination, reaction/control/defeat clips and mirror stability. Assert two appearances can render in one scene without shared mutable frame data.

- [ ] **Step 2: Run the appearance tests and confirm they fail**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-appearances.test.js test/wizard-handpainted-appearance-render.test.js`
  Expected: FAIL for the first preset without a hand-painted manifest.

- [ ] **Step 3: Create and calibrate 11 appearance source sets**

  Produce transparent source PNGs and provenance for 2–12. Preserve each identity’s head/face, material, clothing, staff and accessory. Calibrate a shared root contract, per-preset body envelope, feet, hand and wand tip; store the editable parts and action contact sheet.

- [ ] **Step 4: Build the common motion matrix without flattening identities**

  Emit the minimum matrix from the spec: idle, four locomotion distances/directions, five aim directions, four cast phases per aim, six-step moving cast, light/heavy hurt, interrupt, guard, stun/petrify/hang/dance/disarm, kneel/fall/down. Mirror at sampling time and share only byte-identical frames.

- [ ] **Step 5: Connect appearance selection and fallback**

  Make `assets.prepare` load only the two selected presets and keep existing upload/legacy fallback. Ensure `app.js` passes appearance snapshots and restores the full playback snapshot; historical records without snapshots use the existing default; switching style or replay does not reset names, HP, captions, result or playback position.

- [ ] **Step 6: Run focused tests and browser acceptance**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-appearances.test.js test/wizard-handpainted-appearance-render.test.js test/wizard-ui-polish.test.js test/wizard-timeline.test.js`
  Then verify all 11 presets in real play and public replay, both seats, five aim directions, moving cast, controls, defeat tail, narrow/fullscreen, slow load, upload fallback, historical replay and 20 open/close cycles. Save JSON, screenshots and any checked video.

- [ ] **Step 7: Record budget and commit only batch 2**

  Write the per-two-preset worst-case report and cumulative report. Stop on either budget gate. Run `git diff --check`, stage only batch-2 files and commit:

  ```powershell
  git add tools/wizard-art/handpainted-full/appearances games/wizard/public/handpainted.js games/wizard/public/assets.js games/wizard/public/presentation.js games/wizard/public/render.js tools/wizard-art/build-handpainted-motion.js test/wizard-handpainted-appearances.test.js test/wizard-handpainted-appearance-render.test.js QA/巫师对决全量手绘扩展_2026-11-15/第二批外观构建报告.json QA/巫师对决全量手绘扩展_2026-11-15/第二批外观浏览器结果.json
  git diff --cached --check
  git commit -m "feat(wizard): add second batch hand-painted appearances"
  ```

### Task 3: 第三批 6 种守护兽全量生命周期

**Files:**
- Create: `tools/wizard-art/handpainted-full/guardians/deer..otter/source/*.png`
- Create: `tools/wizard-art/handpainted-full/guardians/deer..otter/provenance.md`
- Create: `tools/wizard-art/handpainted-full/guardians/deer..otter/calibration.json`
- Modify: `tools/wizard-art/build-handpainted-motion.js`
- Modify: `games/wizard/public/handpainted.js` (generated)
- Modify: `games/wizard/public/assets.js`
- Modify: `games/wizard/public/app.js`
- Modify: `games/wizard/public/presentation.js`
- Modify: `games/wizard/public/render.js`
- Create: `test/wizard-handpainted-guardians.test.js`
- Create: `test/wizard-handpainted-guardian-render.test.js`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第三批守护兽构建报告.json`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/第三批守护兽浏览器结果.json`

**Interfaces:**
- Consumes: six guardian IDs from the live registry, current `presentation.guardiansAt`, independent guardian entity events and existing deer manifest.
- Produces: `WizardHandPainted.guardians[deer|wolf|fox|owl|hare|otter]`; each manifest supplies form/guard/intercept/charge/hit/exhaust/end phases and calibrated `bodyBounds`, contact and direction data.

- [ ] **Step 1: Add failing lifecycle and separation tests**

  Assert all six IDs, seven semantic phases, species-specific silhouette markers, independent guardian entity state, non-overlap with owner at spawn, intercept contact, charge direction, hit, exhaustion and dissolve. Run for `leftSeat=a` and `leftSeat=b`.

- [ ] **Step 2: Run the guardian tests and confirm missing phases/assets fail**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-guardians.test.js test/wizard-handpainted-guardian-render.test.js`
  Expected: FAIL on the first missing phase or guardian manifest.

- [ ] **Step 3: Create and calibrate six species source sets**

  Reuse the accepted deer source only where the manifest is byte-identical; add missing hit/exhaust calibration without changing its accepted form/guard/intercept/charge/end appearance. Generate independent wolf, fox, owl, hare and otter source PNGs with species provenance, alpha/crop reports, root/contact points and action contact sheets.

- [ ] **Step 4: Build and connect guardian manifests**

  Extend the builder and `assets.prepare` to load only the two possible guardian IDs for the current match. Make `app.js` pass the guardian IDs from the recorded appearance snapshot into both live play and replay. In `presentation.js`, derive `hit` from guardian `blocked` events and derive `exhaust` when the same event reduces computed `remainingCharges` to zero; derive `end` from `entityEnd` `expired/exhausted`. Do not add fields to the engine rule event or mutate the replay payload. If an old record lacks the events needed to derive a phase, mark the presentation phase unknown and retain the existing fallback. Preserve entity IDs, owner seats, cast IDs, charges, age, screen position and angle. Keep the old six guardian pixel assets as fallback.

- [ ] **Step 5: Run focused tests and browser acceptance**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-guardians.test.js test/wizard-handpainted-guardian-render.test.js test/wizard-timeline.test.js`
  Verify all six species in summon, guard, intercept, charge, hit, exhaustion and dissolve scenes, both seat orientations, pause/step/seek/speed, historical replay, upload fallback, narrow/fullscreen and 20 open/close cycles. Save JSON, screenshots and checked video if used.

- [ ] **Step 6: Record budget and commit only batch 3**

  Write the six-species report and cumulative report; stop on budget overflow. Run `git diff --check`, stage only batch-3 files and commit:

  ```powershell
  git add tools/wizard-art/handpainted-full/guardians games/wizard/public/handpainted.js games/wizard/public/assets.js games/wizard/public/presentation.js games/wizard/public/render.js tools/wizard-art/build-handpainted-motion.js test/wizard-handpainted-guardians.test.js test/wizard-handpainted-guardian-render.test.js QA/巫师对决全量手绘扩展_2026-11-15/第三批守护兽构建报告.json QA/巫师对决全量手绘扩展_2026-11-15/第三批守护兽浏览器结果.json
  git diff --cached --check
  git commit -m "feat(wizard): add full hand-painted guardians"
  ```

### Task 4: 整体回归、生命周期证据和中文交付记录

**Files:**
- Create: `test/wizard-handpainted-lifecycle.test.js`
- Create: `test/wizard-handpainted-full-regression.test.js`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/README.md`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/整体回归结果.json`
- Create: `QA/巫师对决全量手绘扩展_2026-11-15/整体预算报告.json`
- Modify: `QA/README.md` only if the project QA index requires the new record
- Modify: `AGENTS.md` only if the local hand-painted status or test counts changed

**Interfaces:**
- Consumes: all three batch manifests and reports, existing local services, browser acceptance scripts, full test commands.
- Produces: one reproducible regression record that distinguishes local code committed from remote/deployed status and lists any remaining owner visual review.

- [ ] **Step 1: Add failing lifecycle/regression assertions**

  Cover long match, slow load, first-screen wait, one failed image, cancellation, page leave, repeated replay opens, narrow screen, fullscreen, background recovery, >250ms stall, resource usage, historical replay, upload single-frame, pixel/hand-painted mix, final tail, reflection and repeated knockback continuity.

- [ ] **Step 2: Run the focused regression and confirm missing evidence fails**

  Run: `node --test --test-concurrency=1 test/wizard-handpainted-lifecycle.test.js test/wizard-handpainted-full-regression.test.js`
  Expected: FAIL until the three batch manifests and browser evidence are present.

- [ ] **Step 3: Run the real local browser acceptance**

  Use the existing local service and Chrome scripts. Check normal play at `http://localhost:3000/g/wizard#play` and the dynamic acceptance page at `http://127.0.0.1:3003/`. Record page/player/console errors, resource URLs, first visible frame wait, pause/step/seek/speed, identity mapping, reflection stage order, background recovery, 20 open/close releases and measured budgets.

- [ ] **Step 4: Run the complete command set**

  ```powershell
  node --test --test-concurrency=1
  node --test --test-concurrency=1 test/wizard*.test.js
  npm run test:rules
  git diff --check
  ```

  Expected: all commands exit 0; record actual counts, not historical counts. If a performance threshold fails, investigate the measured path and fix or document the stop; do not hide it by changing the threshold.

- [ ] **Step 5: Write the Chinese QA record and update project status**

  Summarize the three local commits, exact resource counts, budgets, browser JSON/screenshots, remaining visual review and explicit “未推送、未部署、未修改服务器”。Do not include temporary database/cache paths as committed artifacts.

- [ ] **Step 6: Commit the regression record separately**

  ```powershell
  git add test/wizard-handpainted-lifecycle.test.js test/wizard-handpainted-full-regression.test.js QA/巫师对决全量手绘扩展_2026-11-15/README.md QA/巫师对决全量手绘扩展_2026-11-15/整体回归结果.json QA/巫师对决全量手绘扩展_2026-11-15/整体预算报告.json QA/README.md AGENTS.md
  git diff --cached --check
  git commit -m "qa(wizard): record full hand-painted expansion regression"
  ```

## Execution order

Do not start Task 1 until Task 0’s catalog/manifest/预算 contract is green. Complete and commit Task 1, then Task 2, then Task 3, then Task 4. A failed budget or browser gate stops the current task and produces a Chinese record before any next batch begins. Remote branches, production and server files remain untouched throughout.
