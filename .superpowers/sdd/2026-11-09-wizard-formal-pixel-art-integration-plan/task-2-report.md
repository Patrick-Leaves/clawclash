# Task 2 报告：正式像素美术资产生成与规范化

日期：2026-11-10（含 2026-11-09 首次请求历史）

## 结论

本任务已完成：8 张正式母图已按恢复裁定串行生成，8 张运行时正式 PNG 已规范化并通过资产检查；已改动范围仅限正式资产、离线检查器、契约测试和本报告。累计成功估算 `$0.08`，未推送、未部署。

## 已完成

- 写入 `output/imagegen/wizard-formal-v1/prompts/` 下 8 份提示词：四层场景、两套巫师、炎弹飞行、炎弹命中。
- `tools/wizard-art/formal-assets.js` 增加 `normalizeSceneLayer(input, output, kind)` 和 `normalizeAtlas(input, output, kind)`：使用本地 PNG 解析、最近邻缩放、固定量化、透明背景裁切、场景安全区遮罩和图集铺帧。
- `test/wizard-formal-art-contract.test.js` 增加规范化入口尺寸测试。
- 定向测试：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`，当前 11/11 通过。

## Wokey 调用记录（含首次失败历史）

- 端点：`https://api.wokey.ai/v1/images/generations`
- 模型：`gpt-image-2.6`
- 请求策略：串行、单次失败即停止。
- 初始计划：8 张，预计每张 `$0.01`；硬上限 `$0.12`。
- 实际第 1 项：`hall-formal-back`，请求发出后返回 `fetch failed`，未收到可保存的图片母图。
- 首次失败后按当时停止条件暂停；依据后续恢复裁定，只对同一 `hall-formal-back` 发起 1 次恢复请求，再继续原定 8 张批次。没有切换端点或模型，也没有自动重试。
- 账单文件：`output/imagegen/wizard-formal-v1/billing.json`，现在包含 1 条首次失败记录和 8 条成功记录（恢复的 `hall-formal-back` + 其余 7 张）。不含密钥、Authorization 或完整 API 响应。

## 未完成

本任务范围内没有未完成项：8 张母图、8 张运行时 PNG、检查器、测试和本地 commit 均已完成。浏览器试玩/回放的人工目视验收属于后续接入验收，不由本任务的静态资产检查代替。

## 停止原因

本批 8 张成功后按 `$0.12` 硬上限和“最多 4 张定向重做”规则停止生图；未发生定向重做，也未继续发出请求。首次 `fetch failed` 已作为历史记录保留，恢复请求只执行过一次。

## 2026-11-10 恢复执行记录

经已记录的恢复裁定，本次只对原失败的 `hall-formal-back` 发起 1 次恢复请求，随后继续原定首批 8 张串行批次；没有开启第二轮重试，也没有并发请求。

- 端点固定为 `https://api.wokey.ai/v1/images/generations`，模型固定为 `gpt-image-2.6`；每张只请求一次。
- `hall-formal-back` 恢复请求 HTTP 200，原图已立即保存到 `output/imagegen/wizard-formal-v1/raw/hall-formal-back.png`。
- 其余 7 张依次返回 HTTP 200，原图已保存到同一 `raw/` 目录；账单保留此前失败记录、恢复成功记录和 7 张后续成功记录，不含密钥、Authorization 或完整响应。
- 成功资产数量 8 张，按 `$0.01/张` 估算累计 `$0.08`；硬上限 `$0.12`，达到上限前未发生定向重做，因此按停止条件结束生图请求。
- 原图由 API 返回的实际像素尺寸不固定，未覆盖 raw；使用确定性最近邻中间缩放后，再由 `normalizeSceneLayer` / `normalizeAtlas` 输出运行时尺寸。运行时没有覆盖旧 `hall-*`、`wizard-hd-*` 或上传外观资源。

## 本次运行时交付

已生成 `games/wizard/public/sprites/` 下 8 张正式 PNG：

- 四层场景：`hall-formal-back.png`、`hall-formal-arena.png`、`hall-formal-environment.png`、`hall-formal-front.png`
- 巫师图集：`wizard-formal-01.png`、`wizard-formal-02.png`
- 炎弹图集：`spell-fireball-formal.png`、`impact-fireball-formal.png`

离线检查器结果：8/8 `errors=[]`；四层尺寸均为 `640×360`，角色图集均为 `512×96`/8 帧，飞行图集为 `512×64`/8 帧，命中图集为 `576×96`/6 帧；远景全幅不透明，战台外/环境交战区/前景安全区透明，角色脚底 `y=92`，炎弹 pivot 行可见，颜色数均不超过 4096。

## 本次验证输出

- `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`：11/11 通过。
- `node --check games/wizard/public/visual.js`：通过。
- `node --check tools/wizard-art/formal-assets.js`：通过。
- `git diff --check`：通过（仅有 Git 的换行格式提示）。

## 修复轮次 1/5（审阅意见）

- 修复量化溢出：`quantize` 对每个颜色通道执行 `0..255` 钳制，`255` 不再写成溢出后的 `0`；新增回归测试覆盖直接量化和 1×1 PNG 规范化结果。
- 保持上传安全边界：`pixel_validate.parsePng(buffer)` 默认仍限制 `1024×1024`；新增显式 `maxPixels` 选项，正式资产读取仅使用受控 `FORMAL_SOURCE_MAX_PIXELS = 4×1024×1024`，不改变上传校验路径。
- 新增可重跑入口：
  `node tools/wizard-art/normalize-formal-assets.js`
  会从 `output/imagegen/wizard-formal-v1/raw/` 的 8 个母图逐一重建 `games/wizard/public/sprites/` 的 8 个运行时 PNG，并输出逐文件映射与检查结果；本次实际运行 8/8 `errors=[]`。
- 交接文件已纳入本地修复提交：`output/imagegen/wizard-formal-v1/prompts/*.txt`、`billing.json` 和 8 张 raw 母图；未纳入既有 `wizard-art-v2` 样图。
- scene-back 现在同时拒绝透明与半透明像素；量化/透明、显式 raw 上限和 CLI 重跑均有定向测试或命令证据。

本轮验证命令与结果：

- `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`：11/11 通过。
- `node tools/wizard-art/normalize-formal-assets.js`：8 个 raw → 8 个 runtime，全部 `errors=[]`。
- `node --check tools/wizard-art/formal-assets.js`：通过。
- `node --check tools/wizard-art/normalize-formal-assets.js`：通过。
- `node --check games/wizard/pixel_validate.js`：通过。
- `git diff --check`：通过（仅有换行格式提示）。

## 修复轮次 2/5（报告数字校正）

- 将本节早期验证记录中的正式资产测试总数从过时的 `8/8` 校正为当前实际的 `11/11`；其他 `8/8` 仍表示资产数量和 raw→runtime 重跑数量，保持不变。
- 复跑命令：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`。
- 实际输出：11 个测试全部通过，`pass 11`、`fail 0`，退出码 0。
