# 六种守护兽原画与动作校准

五种新守护兽共用同一套场景时间，但各自有两张独立透明原画，每张 1,254 × 1,254 像素。每种共 18 段独立绘制的关键姿态，按成形、护卫、拦截、冲撞、受击、耗尽和消散编排。短停留允许重复引用同一原画。运行裁片从原图裁切，保留裁区内的颜色和透明度。鹿的两段补充动作引用已经验收的图页和姿态。

| 守护兽 | 原画和校准 | 动作联系表 |
| --- | --- | --- |
| 鹿 | [保留图页和新增两段引用](deer-calibration.json) | [原有鹿姿态](../../../../tools/wizard-art/handpainted-sample/animation-source/guardian-deer-poses-v2.png) |
| 狼 | [原画、完整提示词、根点与挂点](../../../../tools/wizard-art/handpainted-completion/guardians/wolf/) | [狼](wolf-contact-sheet.png) |
| 狐 | [原画、完整提示词、根点与挂点](../../../../tools/wizard-art/handpainted-completion/guardians/fox/) | [狐](fox-contact-sheet.png) |
| 猫头鹰 | [原画、完整提示词、根点与挂点](../../../../tools/wizard-art/handpainted-completion/guardians/owl/) | [猫头鹰](owl-contact-sheet.png) |
| 野兔 | [原画、完整提示词、根点与挂点](../../../../tools/wizard-art/handpainted-completion/guardians/hare/) | [野兔](hare-contact-sheet.png) |
| 水獭 | [原画、完整提示词、根点与挂点](../../../../tools/wizard-art/handpainted-completion/guardians/otter/) | [水獭](otter-contact-sheet.png) |

联系表按原画与格序横向排列。前 9 张是第一张原画，后 9 张是第二张原画。联系表缩略图仅用于阅片，运行资源保留原始裁片尺寸。猫头鹰用爪点记录悬停，其他兽用前后脚位记录着地。自然到期后仍有护卫次数时，守护兽按规则发起冲撞。末次拦截扣至零时，在表现层播放受击、耗尽和消散。

复制到 Windows PowerShell 可复建并检查。构建命令输出 42 个阶段的资源包版本。测试逐像素复算新原画的 90 张运行裁片，并核对鹿的旧图页与两版规则的拦截记录。

```powershell
Set-Location 'E:\github\clawclash'
node tools/wizard-art/build-handpainted-guardians.js
node --test test/wizard-handpainted-guardian-phases.test.js
```

[完整构建报告](build-report.json)
