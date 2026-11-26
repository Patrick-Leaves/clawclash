# 剩余八咒手绘原画与构建记录

八咒共使用 24 张内置图片生成的透明原画，入包 212 个独立姿态和 56 个阶段入口。每咒的联系表从上到下按蓄力、释放或飞行、接触、被挡、结束、持续、状态解除排列。碎裂咒只有前五行，规则中没有持续状态，两个兼容入口共用结束片段。

| 咒语 | 独立姿态 | 动作重点 | 原画记录 |
| --- | ---: | --- | --- |
| 缴杖咒 | 27 | 橙红束线从杖尖发出，收紧到受术者手部。护壁外缘先接住来束，返程命中后才出现缴杖。 | [联系表](disarm-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/disarm/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/disarm/calibration.json) |
| 痒笑咒 | 25 | 粉羽成串前进，接触时舒开，短暂反应在头部出现。 | [联系表](tickle-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/tickle/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/tickle/calibration.json) |
| 阻滞咒 | 27 | 紫晶波环向前推进，击退后脚下保留减速波纹，时限到达再开裂散去。 | [联系表](impede-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/impede/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/impede/calibration.json) |
| 噤声咒 | 27 | 墨蓝细线在受术者面部收为束结，维持并从原处松开。 | [联系表](silence-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/silence/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/silence/calibration.json) |
| 乱舞咒 | 25 | 粉色节拍线和音符随真实位置改变，配合人物受控舞步。 | [联系表](dance-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/dance/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/dance/calibration.json) |
| 碎裂咒 | 27 | 旋转碎片围绕蓝色球芯，接触时球壳开裂、蓝白碎片向外分开。 | [联系表](shatter-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/shatter/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/shatter/calibration.json) |
| 无影刃 | 27 | 灰白刃影跟随已结算的束线，在接触点交叉展开。短斩痕只随真实跳伤事件出现，止咒后停止。 | [联系表](shadowblade-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/shadowblade/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/shadowblade/calibration.json) |
| 倒悬咒 | 27 | 拉索挂在实际脚点上，角色倒悬时继续随脚，解除时从脚点打开。 | [联系表](hang-contact-sheet.png) · [提示词与原图](../../../../tools/wizard-art/handpainted-repair/skills/hang/generation.json) · [校准](../../../../tools/wizard-art/handpainted-repair/skills/hang/calibration.json) |

制作时剔除了痒笑、乱舞各 2 个越过原格边界的姿态，完整原图仍保留。痒笑接触的两个相邻格按实际透明间隙重新定边。四张带整格半透明底色的候选已重生复核，入包原画使用新生成的独立姿态。每个运行裁区保留源矩形内全部像素，尺寸、透明边界、根点、挂点和像素摘要见各咒校准。

对撞的公开回放保留既有通用对撞光线。对应咒语正常释放、挡下、持续与结束的手绘证据另看[实机覆盖表](../../实机覆盖表.md)。

在 Windows PowerShell 运行以下命令，可从归档原画和挂点重建八咒，并验证运行裁片与原画裁区逐像素一致。构建报告中的 66,919,780 字节为全部裁片解码相加的离线库存，不是对局的图片池峰值。[构建报告](build-report.json)

```powershell
Set-Location 'E:\github\clawclash'
node tools/wizard-art/build-repair-samples.js --completion
node --test test/wizard-handpainted-completion-spells.test.js test/wizard-handpainted-beam-compat.test.js test/wizard-handpainted-sample-geometry.test.js test/wizard-spell-art-repair.test.js
```
