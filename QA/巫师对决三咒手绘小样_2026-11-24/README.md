# 巫师对决三咒手绘小样 · 动作预览

**2026-11-25，第一步已完成本机短测，等待产品负责人确认动作。** 普通试玩和公开回放已使用新画。桌面 Chrome 短测 92 项通过、0 错误，保存了 25 张实际游戏画布截图。900 步速度和内存仍待第二步验收。

## 怎么看

打开[本机三咒预览](http://127.0.0.1:3003/qa/wizard-samples)。导览只提供场景入口。游戏画布、键盘、时间轴、回放接口及规则都来自普通巫师页面。回放可以切换常速或四分之一速度，暂停后可逐帧或点击时间轴。键盘试玩选「手绘样例」及「莽撞决斗者」，点「开始对局」，用键盘上方的 **1 昏雷、2 霜冻、5 魔焰**。咒语自动朝对手当前位置释放。

| 样例 | 重点 | 实际画布 |
| --- | --- | --- |
| 昏雷 · 24 个原画姿态 | 先看杖尖聚能和分支，再对照两方向。反射回放约 3.4 秒开始，3.52 秒触护壁，3.58 秒从接触处返程，3.7 秒命中。两侧都在返程结束后才显示掉血和昏迷。 | [来袭](raw/chrome-KFaVXa/reflectleft-incoming.png) · [护壁](raw/chrome-KFaVXa/reflectleft-shield.png) · [返程](raw/chrome-KFaVXa/reflectleft-return.png) · [命中](raw/chrome-KFaVXa/reflectleft-hit.png) · [反向护壁](raw/chrome-KFaVXa/reflectright-shield.png) |
| 霜冻 · 26 个原画姿态 | 杖尖的冰晶聚成尖锥，飞行时改变尖锥轮廓，约 4.2 秒碎冰，冰晶持续贴着受击角色的肩侧、袍边和脚边，约 6.1 秒开始散去。 | [聚冰](raw/chrome-KFaVXa/frost-charge.png) · [冰锥](raw/chrome-KFaVXa/frost-flight.png) · [碎冰](raw/chrome-KFaVXa/frost-shatter.png) · [结霜](raw/chrome-KFaVXa/frost-coat.png) · [退霜](raw/chrome-KFaVXa/frost-thaw.png) |
| 魔焰 · 22 个原画姿态 | 约 4.3 秒在规则落点成形，火舌沿同一片火床翻动。跳伤在角色身上闪现，火床跟着同一区域的真实中心移动，约 8.3 秒开始塌熄。 | [贴地成形](raw/chrome-KFaVXa/hellfire-form.png) · [跳伤](raw/chrome-KFaVXa/hellfire-burn.png) · [火区移位](raw/chrome-KFaVXa/hellfire-move.png) · [塌熄](raw/chrome-KFaVXa/hellfire-collapse.png) |

[昏雷动作联系表](art/stun-contact-sheet.png) · [霜冻动作联系表](art/frost-contact-sheet.png) · [魔焰动作联系表](art/hellfire-contact-sheet.png)。每行左右是该阶段的独立姿态，按蓄力、飞行、命中、阻挡、残迹、持续、消退顺序排列。魔焰只展示它实际需要的阶段，兼容索引的飞行和阻挡入口共用已有姿态。

## 素材与证据

- 内置图片工具制作 9 张采用的透明原画，实际画布均为 1,254 × 1,254，原画每格 418 × 418。运行版保留原像素裁切，共 72 张互异的透明图片、21 个加载阶段。逐格记录包括原矩形、裁切、拟合框、根点、挂点、透明像素统计及摘要。[昏雷标定](../../tools/wizard-art/handpainted-repair/skills/stun/calibration.json) · [霜冻标定](../../tools/wizard-art/handpainted-repair/skills/frost/calibration.json) · [魔焰标定](../../tools/wizard-art/handpainted-repair/skills/hellfire/calibration.json) · [构建原始数据](art/build-report.json)
- 完整生成提示词与原图摘要随素材保存。魔焰第一版消散原画格间残留连续薄雾，因此重绘并采用第二版。两张原图都归档。已通过的旧原画和资源文件保持原样。[昏雷来源](../../tools/wizard-art/handpainted-repair/skills/stun/generation.json) · [霜冻来源](../../tools/wizard-art/handpainted-repair/skills/frost/generation.json) · [魔焰来源](../../tools/wizard-art/handpainted-repair/skills/hellfire/generation.json)
- Chrome 158.0.8127.38，桌面视口 1,280 × 1,000，像素比例 1 倍。六段真规则短回放和一次键盘试玩均实际绘制新资源。采集点共抽查到 29 个实际绘制文件，文件摘要与构建记录一致。复验确认回放常速、慢放、暂停和逐帧，首幅提交最慢约 239 毫秒。普通试玩离场后画布尺寸归零。旧版手绘试玩 0.972 倍、回放 0.968 倍仅用于下一步对照。[最终浏览器原始数据](raw/chrome-KFaVXa/browser.json) · [第一次短测](raw/chrome-Mdb7V7/browser.json) · [旧基线](../巫师对决试玩交帧复验_2026-11-24/任务5本地收尾.md)
- 画面和按需加载短测 167/167 通过，独立规则检查 12/12 通过。另用真实昏雷打断魔焰的对局验证，当魔焰未能释放时，只显示打断反馈。此次没有运行 900 步试玩或回放。

## 本机复查

如果预览入口打不开，把以下两行粘贴到 Windows PowerShell（终端）。看到「打开三咒手绘预览」后，保持窗口打开并点上方链接。如果提示端口已占用，先直接打开原链接确认预览是否已经在运行。

```powershell
Set-Location 'E:\github\clawclash'
node 'QA/巫师对决三咒手绘小样_2026-11-24/preview.cjs'
```

另开窗口，以下命令重新核对构建、运行同样的 Chrome 短测，再从现有原始数据复算其检查项。短测另建文件夹，不覆盖之前的记录。

```powershell
Set-Location 'E:\github\clawclash'
$qa = 'QA/巫师对决三咒手绘小样_2026-11-24'
node tools/wizard-art/build-repair-samples.js
node tools/wizard-art/build-stage-resources.js --check
node "$qa/chrome.cjs"
$raw = Get-Content -Raw -Encoding utf8 "$qa/raw/chrome-KFaVXa/browser.json" | ConvertFrom-Json -Depth 100
$raw.tests | Group-Object passed | Select-Object Name,Count
$raw.replays | Select-Object id,endHash,firstPaintMs
$raw.errors.Count
```

## 等动作确认后再测

按[现行桌面合同 §5.3](../../docs/superpowers/specs/2026-11-17-wizard-handpainted-resource-repair-design.md#53-当前桌面合同2026-11-22-调整2026-11-24-确认)，同一版本、同一台桌面 Chrome 串行测三咒都实际出现的 900 步试玩和 900 步回放。速度至少 0.95 倍，帧间隔 P95 最高 33.4 毫秒，单帧处理 P95 最高 8.3 毫秒。图片池、阶段清单、传输输入、帧变体分别受 24、2、2、2 MiB 限制，最多同时请求两份资源。脚本内存自然峰值增量最高 48 MiB，保守总量最高 192 MiB。单局内存低点增长上限试玩 5 MiB、回放 2 MiB，再复查同页重复试玩离场后的资源与低点。采样期间不截图，不主动回收。两项验收结束后继续停在这三个小样。
