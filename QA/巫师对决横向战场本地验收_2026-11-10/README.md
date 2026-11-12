# 巫师对决横向战场本地验收（2026-11-10）

## 结论

本轮正式精细像素美术已在本地服务和真实浏览器渲染中验收通过。试玩与正式回放都显示了横向长方形战场、两套正式巫师、正式炎弹飞行与命中特效；回放终局显示“✅ 与记录一致”。本轮只完成本地验证，未推送、未部署。

## 自动化证据

- 巫师专属回归：`node --test --test-isolation=none --test-concurrency=1 test/wizard*.test.js` → **247/248 通过**；唯一失败仍是既有的“20 局预扫描应快于 200ms”本机性能阈值，本次实测约 414ms，功能断言均通过。
- 全量回归：`node --test --test-concurrency=1` → **584/585 通过**；唯一失败同为上述预扫描性能阈值，本次实测约 288ms。
- 规则回归：`npm run test:rules` → **12/12 通过**。
- Task 5 修复提交：`5370711 fix(wizard): share locked visual preload`；独立复审结论为所有 Important finding 已处理，无新的 Critical/Important 问题。
- 序列帧修复后的图集专项检查：`node --test --test-concurrency=1 test/wizard-formal-art-contract.test.js` → **14/14 通过**。

## 临时服务与真实对局

服务使用隔离端口和临时数据库，不使用正式开发库：

```text
入口：http://127.0.0.1:3087/g/wizard
数据库：E:\github\clawclash\.tmp-wizard-preview\qa-session-1794252653503\wizard-qa.db
```

已创建两个测试账号和巫师：

- 星火巫师：正式外观 preset 01；脚本为“星火突进”。
- 月影巫师：正式外观 preset 02；脚本为“月影游走”。

正式挑战回放：

- 场次：`721375765ca9bafe`
- 逻辑帧：275
- 事件数：165
- 结果：月影巫师获胜
- 服务端公开回放 `integrityOk=true`
- 浏览器回放终局：`结果：月影巫师 获胜 · 回放校验：✅ 与记录一致`

## 浏览器实际观察

本轮使用本机 Microsoft Edge 无头浏览器访问临时服务并保存页面截图。截图来自真实页面 Canvas 渲染，不是离线拼图或测试夹具：

- [试玩：炎弹飞行与横向战场](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/browser-live-fireball.png>)
- [试玩：后续移动与光束表现](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/browser-live-later.png>)
- [回放：首帧暂停](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/browser-replay-paused.png>)
- [回放：时间轴中段](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/browser-replay-mid.png>)
- [回放：命中与终局校验](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/browser-replay-final.png>)
- [序列帧修复后：双方移动时各只显示一套完整立绘](<E:/github/clawclash/.tmp-wizard-preview/qa-session-1794252653503/sprite-fix-verified.png>)

已实际操作并观察：

- 回放播放后暂停，首帧保持固定横向镜头；
- 逐帧按钮推进 0.1 秒；
- 智能、0.25×、0.5×、1×、2× 五档速度按钮均可切换；
- 时间轴拖到中段后画面和时间显示同步；
- 事件记录、字幕、血条和画内 HUD 随回放推进；
- 终局回放完整性显示“✅ 与记录一致”；
- 试玩页面触发数字键 2 后看到正式炎弹飞行，随后看到对手施法/光束表现与横向战场层次。

## 序列帧夹帧修复

首轮目视后确认：两个正式巫师在移动时会出现“同一帧从左到右重复”的残影。根因是 gpt-image 生成的 8 帧图集把下一帧的披风/火光绘入了当前 `64×96` 宫格；渲染代码的裁帧坐标本身正确。

修复内容：

- 从高清母图识别 8 个主要人物连通体，再把同帧中分离的手杖、手臂、披风和法术碎片按最近主体归档。
- 每个完整人物组统一缩放进 `64×96` 宫格，水平居中并按 `y=92` 脚底锚点重排。
- 重新生成 `wizard-formal-01.png` 与 `wizard-formal-02.png`；不会夹入相邻帧，也不会丢失同帧的独立部件。
- 离线资产检查器新增“夹带相邻帧碎片”错误，后续生图可直接拦截同类问题。
- 正式巫师 URL 增加 `?v=pixel-repack-2`，避免浏览器继续使用同名旧 PNG 缓存。
- 回放和试玩共用原有裁帧/预加载路径，没有改动规则、回放数据或 `endHash`。
- [完整部件修复后的 GPU 全屏画面](<E:/github/clawclash/.tmp-wizard-preview/complete-gpu-full-80.png>)

## GPU 全屏石化矩形修复

后续录屏与截图确认：石化巫师在 Edge 全屏、GPU 加速 Canvas 下会出现覆盖整个 `64×96` 立绘格的半透明深色矩形。根因是主画布实时使用 `ctx.filter = 'grayscale(1) brightness(0.85)'`，透明精灵在 GPU 缩放合成时会错误地把整块透明区域染暗。

修复内容：

- 不再对主画布设置 `ctx.filter`；
- 首次石化时把完整巫师图集离屏转换为灰度图并缓存，之后仍按原帧号和透明通道正常绘制；
- 左右镜像、移动、施法、受击和脚底锚点路径不变。

浏览器复现与修复截图：

- [修复前：GPU 全屏石化出现深色矩形](<E:/github/clawclash/.tmp-wizard-preview/replay-gpu-fullscreen-240.png>)
- [修复后：石化仍保留，但矩形消失](<E:/github/clawclash/.tmp-wizard-preview/replay-gpu-fullscreen-240-fixed.png>)

## 施法帧矮化修复

真实回放中确认：正式外观 preset 02 的右侧火焰巫师在施法第 5 帧会突然缩小。根因是原始施法姿势的可见包围盒约为 `441×435`；旧图集把完整动作塞进 `64×96` 宫格时按宽度优先缩放，导致角色高度只剩约 `55px`，而正常站立帧约为 `88px`。渲染代码的选帧与坐标没有错误。

修复内容：

- 正式巫师宫格由 `64×96` 扩为 `96×96`，完整图集由 `512×96` 扩为 `768×96`；
- 水平中心与脚底锚点改为 `[48,92]`，站立、施法、受击与倒地共用同一尺寸；
- 重新生成两套正式巫师 PNG，施法第 5 帧可见高度恢复到约 `87px`，与正常帧一致；
- 正式图集 URL 增加 `?v=pixel-repack-3`，避免浏览器继续命中旧 PNG；
- 新增“施法和受击帧不会因横向动作被压缩成矮化角色”回归测试；
- 目标测试 `test/wizard-formal-art-contract.test.js`、`test/wizard-render.test.js`、`test/wizard-visual-contract.test.js` 合计 **82/82 通过**；
- 使用场次 `721375765ca9bafe` 的真实回放复核，施法时右侧巫师保持完整人物高度；
- [施法帧修复后的真实回放截图](<C:/Users/Patri/.codex/visualizations/2026/11/10/01a1c610-827f-74e1-9a09-a202b46ef282/wizard-replay-cast-fixed.png>)。

## 未覆盖项

以下内容仍需主人在自己的可视浏览器中补充体验，不能由本次自动化截图推定完成：

- 375px 手机窄屏和真实触控布局；
- 1366px/1920px 两档人工缩放下的长期观察；
- 18 种咒语逐一目视、60 秒粒子上限和资源断网回退；
- 全屏按钮在真实桌面窗口中的交互；
- 生产域名和线上部署后的效果。

本地服务会继续保持运行，主人可打开入口后登录测试账号，在“我的巫师 → 详情 → 对战记录 → 观看回放”进入场次 `721375765ca9bafe`。测试账号密码为本地验收脚本固定的 `password123`；Bearer 密钥未写入文档或聊天。
