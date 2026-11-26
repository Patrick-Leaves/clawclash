# 巫师对决第二组三咒手绘实机预览 · 2026-11-26

裂风咒、石缚咒和止咒令已接入本机普通巫师对决页面的键盘试玩和公开回放。桌面 Chrome 实机短测 106 项通过，保存了 25 张画布截图。产品负责人已确认动作。手绘 900 步试玩 0.976 倍、回放 0.977 倍，两场均通过性能验收。[900 步验收与原始数据](900步手绘性能验收.md)

## 实机入口

[打开第二组三咒预览](http://127.0.0.1:3004/qa/wizard-expansion)

| 场景 | 重点 | 动作联系表与实机画布 |
| --- | --- | --- |
| 裂风咒 · 18 张 | 约 3.4 秒从杖尖向扇面展开。对照左右两个方向，再看背向对手的空放。 | [联系表](art/cleave-contact-sheet.png) · [向右](raw/chrome-Di7LP6/cleaveright-widen.png) · [向左](raw/chrome-Di7LP6/cleaveleft-widen.png) · [空放](raw/chrome-Di7LP6/cleavemiss-widen.png) |
| 石缚咒 · 26 张 | 约 3.7 秒打中，岩层从脚边长向身体两侧。约 5.1 秒石化结束，外壳开裂并落到脚下。 | [联系表](art/petrify-contact-sheet.png) · [命中](raw/chrome-Di7LP6/petrify-contact.png) · [石化](raw/chrome-Di7LP6/petrify-hold.png) · [碎落](raw/chrome-Di7LP6/petrify-crumble.png) |
| 止咒令 · 18 张 | 解噤声回放约 3.4 秒由施法者升起金幕。清飞弹回放约 4.3 秒炎弹消失。 | [联系表](art/dispel-contact-sheet.png) · [解噤声](raw/chrome-Di7LP6/dispelstatus-curtain.png) · [炎弹接近](raw/chrome-Di7LP6/dispelclear-before.png) · [金幕清除](raw/chrome-Di7LP6/dispelclear-curtain.png) |

回放可用 1 倍、0.25 倍、暂停和逐帧，也可把时间轴拉到要看的时刻。键盘试玩进入「键盘试玩」，选「手绘样例」并点击「开始对局」。按 **1** 放裂风、**3** 放石缚、**4** 放止咒令。裂风可用方向键走近后施放。石缚可开局先施放，比较容易看清完整吟唱。

若链接打不开，在 Windows PowerShell 粘贴下面两行。看到「打开第二组三咒手绘预览」后，保持窗口打开再点击链接。若提示端口占用，可先刷新链接确认是否已有预览在运行。

```powershell
Set-Location 'E:\github\clawclash'
node 'QA/巫师对决第二组三咒手绘_2026-11-25/preview.cjs'
```

## 原画与构建

用内置图片生成制作 7 张 1,254 × 1,254 透明原画，每格 418 × 418。构建从原格按透明边界裁取运行图片，保留裁切范围内的逐像素内容。裂风的挂点连接杖尖和扇缘。石缚的持续形态按角色身体定位，成熟石层循环，解除时碎落。止咒令的金幕贴着真实施法者身体，只在规则释放时出现。

- [七张原画总览](source-overview.png) · [构建记录](art/build-report.json)
- 裂风。[生成提示词与原图摘要](../../tools/wizard-art/handpainted-repair/skills/cleave/generation.json) · [挂点和裁切校准](../../tools/wizard-art/handpainted-repair/skills/cleave/calibration.json)
- 石缚。[生成提示词与原图摘要](../../tools/wizard-art/handpainted-repair/skills/petrify/generation.json) · [挂点和裁切校准](../../tools/wizard-art/handpainted-repair/skills/petrify/calibration.json)
- 止咒令。[生成提示词与原图摘要](../../tools/wizard-art/handpainted-repair/skills/dispel/generation.json) · [挂点和裁切校准](../../tools/wizard-art/handpainted-repair/skills/dispel/calibration.json)

从相同原画复建资源。在预览进程运行时，另开一个 PowerShell 窗口可采集新的实机短测。每次短测另存记录。

```powershell
Set-Location 'E:\github\clawclash'
node tools/wizard-art/build-repair-samples.js --expansion
node 'QA/巫师对决第二组三咒手绘_2026-11-25/chrome.cjs'
```

## 本机验证

- Chrome 158.0.8127.38，桌面 1,280 × 1,000，像素比例 1 倍。六段回放均播放到终局并与规则记录一致。对照 1 倍、0.25 倍、暂停和逐帧。核对三次真实数字键施放、画布绘制和离场释放。抽查到的 19 张实际绘制图片均与登记摘要一致。[原始短测记录](raw/chrome-Di7LP6/browser.json)
- [键盘裂风](raw/chrome-Di7LP6/live-cleave.png) · [键盘石缚](raw/chrome-Di7LP6/live-petrify.png) · [键盘止咒令](raw/chrome-Di7LP6/live-dispel.png)
- 专项 103 项和独立规则 12 项通过。62 张运行裁片逐字节匹配原画裁区，21 个阶段通过本机资源请求校验。已归档的第一组长局仍可复算。
- 第一次浏览器短测的自动化探针误把上一局画面当成本次启动后的画面。等待新播放器实例后完成重测。[首次短测记录](raw/chrome-Ej7eyT/browser.json)

## 本地留档

检查旧版构建入口时额外生成了以下两项旧样例重复输出。自动审批拒绝删除，要求先由产品负责人明确同意。两个路径均为未登记的本机文件，提交只包含本次使用的资源版本。

- `games/wizard/public/resources/runtime-v1-5e833bf2efaac0e8fdc0ac2e7d4ba27f0ed5a89c578403c65cee0dccfdb404a7/`
- `games/wizard/public/resources/stages-v1-35a85c81865c0daa60897a67a2a7273e2ed43cab9ca1a0251cf53e6398d7ed70.pack`
