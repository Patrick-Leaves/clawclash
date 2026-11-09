# Task 2 报告：正式像素美术资产生成与规范化

日期：2026-11-09

## 结论

本任务在第 1 次 Wokey 请求失败后按停止条件中止，未生成运行时正式 PNG，也未改动规则引擎、平台层或其他游戏。已完成本地提示词、确定性规范化入口、规范化尺寸测试和不含密钥的失败账单。

## 已完成

- 写入 `output/imagegen/wizard-formal-v1/prompts/` 下 8 份提示词：四层场景、两套巫师、炎弹飞行、炎弹命中。
- `tools/wizard-art/formal-assets.js` 增加 `normalizeSceneLayer(input, output, kind)` 和 `normalizeAtlas(input, output, kind)`：使用本地 PNG 解析、最近邻缩放、固定量化、透明背景裁切、场景安全区遮罩和图集铺帧。
- `test/wizard-formal-art-contract.test.js` 增加规范化入口尺寸测试。
- 定向测试：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`，7/7 通过。

## Wokey 调用记录

- 端点：`https://api.wokey.ai/v1/images/generations`
- 模型：`gpt-image-2.6`
- 请求策略：串行、单次失败即停止。
- 初始计划：8 张，预计每张 `$0.01`；硬上限 `$0.12`。
- 实际第 1 项：`hall-formal-back`，请求发出后返回 `fetch failed`，未收到可保存的图片母图。
- 失败后立即停止，未重试、未切换端点、未切换模型；因此没有成功图片和可确认扣费，账单只保留失败记录与 `$0.01` 估算值。
- 账单文件：`output/imagegen/wizard-formal-v1/billing.json`。不含密钥、Authorization 或完整 API 响应。

## 未完成

以下 8 张运行时资产因停止条件未生成：

- `hall-formal-back.png`
- `hall-formal-arena.png`
- `hall-formal-environment.png`
- `hall-formal-front.png`
- `wizard-formal-01.png`
- `wizard-formal-02.png`
- `spell-fireball-formal.png`
- `impact-fireball-formal.png`

本地规范化入口已准备好，但没有母图可供处理；因此没有绕过检查器生成替代图，也没有修改真实资产尺寸契约。

## 停止原因

单次收费请求失败，符合任务要求的立即停止条件。继续请求会违反“失败不重试”的约束；改用其他端点或模型也被明确禁止。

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

- `node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js`：8/8 通过。
- `node --check games/wizard/public/visual.js`：通过。
- `node --check tools/wizard-art/formal-assets.js`：通过。
- `git diff --check`：通过（仅有 Git 的换行格式提示）。
