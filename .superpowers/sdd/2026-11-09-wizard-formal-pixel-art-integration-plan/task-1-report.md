# Task 1 报告：正式像素美术契约与预算闸门

日期：2026-11-09  
状态：DONE

## 结论

已在本地冻结正式美术资产清单、8 帧巫师图集契约、炎弹飞行/命中帧契约、场景四层资源组键名和回退 URL，并新增只读 PNG 离线检查器入口。没有生成图片、没有调用 Wokey、没有修改规则引擎、没有推送或部署。

## 变更

- `games/wizard/public/visual.js`
  - 新增 `formalManifest()`：四层场景、12 套巫师、炎弹飞行/命中图集的 URL、尺寸、帧数、锚点或 pivot、回退 URL。
  - 新增 `sceneAssetGroup()`：稳定的四层正式资源键名与整组回退 URL。
  - 新增 `formalWizardFrame()`：正式 8 帧时间映射；保留 legacy 32×48 通道。
  - 新增 `formalFireballFrame()`：正式炎弹图集帧号与 pivot；非法 stage 继续抛错。
- `tools/wizard-art/formal-assets.js`
  - 新增 `checkAsset(file, kind)`、`checkBatch(files)`、`runtimeFiles()`。
  - 复用 `pixel_validate.parsePng`，检查 PNG 可读性、尺寸、帧数、Alpha、颜色数量、场景透明规则、角色脚底和特效 pivot。
  - 缺少文件时返回可读错误，不修改文件。
- `test/wizard-formal-art-contract.test.js`
  - 先写断言并确认 RED，再实现最小契约后通过。
- Spec 增加执行记录链接。

## 验证

- RED：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js` 初次运行 5/5 失败，提示正式导出和检查器不存在。
- PASS：正式契约测试 5/5。
- PASS：现有视觉契约测试 9/9。
- PASS：巫师专属测试 `node --test --test-concurrency=1 test/wizard*.test.js`，223/223。
- PASS：`node --check games/wizard/public/visual.js`、`node --check tools/wizard-art/formal-assets.js`、`git diff --check`。

## 预算闸门

Task 1 只冻结接口和离线检查，不发起任何付费生图请求。Task 2 仍须在主人明确同意新增预算后才可调用 Wokey。

## Concern

正式 PNG 尚未生成，因此 `checkBatch(runtimeFiles())` 当前会报告缺少文件；这是 Task 2 的预期前置状态，不影响本任务的无文件契约测试。

## Fix loop round 1（审阅修复）

- `formalManifest()` 现返回递归深冻结对象，顶层、场景/炎弹包装对象、巫师数组及其嵌套项均不可变；测试增加 `Object.isFrozen` 断言。
- 离线检查器补齐 `scene-arena` 战台外透明检查，以及 `scene-environment` 交战安全区透明检查；测试使用确定性 PNG 覆盖两种失败情形。
- 颜色数量目前只统计并返回 `colors`，本轮不把颜色上限判错；正式颜色上限和母图规范化属于 Task 2，避免提前改变 brief 约定的分批边界。

## Fix loop round 2（深冻结修复）

- 修正递归深冻结顺序：即使场景、炎弹和巫师外层对象此前已冻结，也会继续递归冻结条目及其 `anchor`/`pivot` 数组。
- 新增场景条目、炎弹条目与 pivot、巫师条目与 anchor 的 `Object.isFrozen` 断言。
- 覆盖命令：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`、`node --test --test-concurrency=1 test/wizard*.test.js`、两条 `node --check`、`git diff --check`；结果均通过。
