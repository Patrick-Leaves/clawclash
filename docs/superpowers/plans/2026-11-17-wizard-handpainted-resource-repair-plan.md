# 巫师对决第一批资源与手绘小样返修实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 先让实际试玩/回放按硬上限驻留真实原图，再重做昏雷/霜冻/魔焰高质量小样，通过预算与视觉门槛后扩展第一批14咒。

**Architecture:** 旧schema1保留，新增schema2完整裁边PNG字典与按组元数据；按当前SceneFrame异步准备图片。8MiB图片池、2MiB变体池及保守GPU副本/画布/辅助堆统一报告，最后有效代次才能提交整帧。引擎、表现采集和媒体事件不变。

**Tech Stack:** 原生Node、项目PNG工具、原生Canvas与Image/AbortController、内置imagegen、本机Chrome、node:test。运行时零第三方依赖。

**Spec:** [资源与小样规格](../specs/2026-11-17-wizard-handpainted-resource-repair-design.md)。本轮授权来自主人2026-11-17“继续返修第一批，先完善资源方案……再重做少量高质量技能样例，验证可行后扩展到全部14个技能”。

## Global Constraints

- 仅当前`codex/wizard-animation-upgrade`本地开发/测试/提交；不推送、部署、修改服务器、购买服务或调用新收费API。
- 规则、事件、随机/决定日志、表现采集、终局摘要、a/b和leftSeat不改。
- 原图物理尺寸、RGBA、透明细节及真实关键姿态保留；不128→64降采样、不以单图平移凑动画。
- schema1/旧像素/历史/上传/失败同身份回退继续支持；新格式明确schemaVersion2，不伪装旧图集。
- 图片池最多8MiB，变体池最多2MiB，响应并行最多2且输入暂存最多2MiB；元数据/辅助JS额度6MiB，未知不作零值放行。
- 紧凑档64MiB，主画布后备最多2560×1440；标准档96MiB，最多3840×2160；另列一份图片/画布/变体图形副本模型。
- 新目标请求先释放旧帧图片lease，旧整帧保留在主Canvas；等待期间媒体/试玩新规则步和elapsedMs都不前进，resize与整帧一起提交。
- 用户已授权按本轮顺序执行，例行技术选型由实施者决定；若画质/预算仍冲突则停在真实门槛并记录，不降低源图或扩大范围。
- 不删除/覆盖未知文件；产物用版本化新目录、构建测试独立outputRoot；只暂存各任务明确文件，临时DB/cache/scratch不提交。

## Review Focus

- 两幅画面单独可装、并集超池时不死锁：Task2/3测试旧lease提前释放但主Canvas像素保留。
- 加载中连续seek/step/切速/离开，旧请求不能夺回画面或占用：Task2代次与Task3真实播放器联测。
- 加载中resize不清空旧画面，试玩不累积挂钟或补规则步：Task3延迟提交尺寸及无追赶测试。
- fallback/上传/灰度/白色不能绕8/2MiB：Task2/3分别检查所有入口和destroy后的0持有。
- 真手绘不是文件/哈希不同即算动作：Task4逐格与实际Chrome检查三咒关键形变；Task5逐技能独立验收。

### Task 1: 无损帧字典编译与schema2合同

**Files:** Create `tools/wizard-art/frame-dictionary.js`、`tools/wizard-art/build-frame-dictionary.js`、`test/wizard-frame-dictionary.test.js`；生成的新版本输出只在指定`outputRoot`。

**Interfaces:** `compileFrameDictionary(manifest, {readPage, writeFile, rootUrl}) -> {manifest, files, stats}`；输入旧schema1及真实PNG RGBA，输出schema2/storage frame-dictionary-v1、原trim/socket/clip与共享裁边PNG；`compileCatalog({outputRoot, groups}) -> {index, report}`按组JSON、小索引与版本目录输出。

- [ ] 先写真实PNG还原失败测试：裁边后RGBA逐字节相同、各帧/socket/clip/时长/镜像不丢；不同片段同内容只写一个PNG，半透明像素保持；尺寸/边界/来源不符失败，不修改原文件。
- [ ] 跑`node --test --test-concurrency=1 test/wizard-frame-dictionary.test.js`确认缺失接口失败。
- [ ] 实现编译器，保留源图尺寸密度，不生成伪动作；单帧decoded与compressed分别≤1MiB，最长边≤1024；manifest/索引记录尺寸、摘要、字节与出处，写新目录时已有同名文件内容不符即拒绝。
- [ ] 真实旧像素、手绘1/三咒/鹿的帧逐字节还原；对独立outputRoot运行小型构建，输出资源统计。首轮不导出未验收14咒为合格美术。
- [ ] 聚焦通过后独立复核、本地提交，仅编译器/测试/小型构建证据。

### Task 2: 有界图片驻留池与预算模型

**Files:** Create `games/wizard/public/frame-residency.js`、`test/wizard-frame-residency.test.js`、`test/wizard-residency-budget.test.js`。

**Interfaces:** `createPool({maxBytes:8388608,maxConcurrent:2,loadImage,onState}) -> {prepare(specs,{signal,generation}),releaseLease(lease),cancel(generation),snapshot(),destroy()}`；准备返回本幅完整images/lease，当前/pending/cold都计量；`measureResidencyBudget({imageBytes,variantBytes,canvasPixels,metadataBytes,responseBytes,profile})`输出每项/额外图形模型/64与96结果，未知不作通过。`collectFrameImages(SceneFrame)`收集实际motion/scene/upload/fallback URL，不遍历全库。

- [ ] 先测实际大小的Image替身和异步可控加载：容量拒绝在创建新Image前发生，重复URL并发合并，尺寸不符/失败/超时释放，无活跃lease时可LRU淘汰。
- [ ] 测两幅各合法而并集超限、取消旧代次后迟到完成、重复destroy、并行输入上界、被持有图片不被回收、冷缓存不超限。
- [ ] 测8MiB/2MiB/两档画布公式；额外图形副本、6MiB堆/2MiB暂存分别可见，缺数据/超标标未通过，不能从PNG传输量推断常驻内存。
- [ ] 按失败→实现→通过循环，运行`node --test --test-concurrency=1 test/wizard-frame-residency.test.js test/wizard-residency-budget.test.js`。
- [ ] 独立复核、本地提交，仅本任务文件。此时不改变实际播放器默认路径。

### Task 3: 真实资产与播放器有界链路

> 2026-11-22 续记。同一步历史角色几何复用的隔离原型已完成单场对照。桌面纯像素 `77c3422f` 的 900 步自然堆峰值增量从 32.232 MiB 降到 31.851 MiB，差值小于同场原版历史波动。6 MiB 辅助堆与 64／96 MiB 总预算维持未通过。仅保留补丁与实测，按停点结束本轮，暂停全量手绘，Task 4 保持未开工。见[历史角色复用对照](../../../QA/巫师对决资源返修_2026-11-17/任务3长回放历史角色复用对照_2026-11-22.md)。

> 2026-11-22 续记。两项播放热点优化分别存于本地 `33e3e13` 和 `ca8692a`。本机 Chrome 补齐桌面与窄屏的两种最高负载长回放，且短验收复跑慢加载、单图失败、连续跳转、画风切换和第 1、10、20 次关闭。实测辅助堆仍超上限，Task 3 预算未通过，Task 4 未开工。完整数据见[长回放资源验收](../../../QA/巫师对决资源返修_2026-11-17/长回放资源验收_2026-11-22.md)。

> 2026-11-21 续记。阶段清单、整幅准备和紧凑轨迹候选已保存于本地 `ba2d772`。同场合法 900 步桌面长回放的堆增量为 35,390,244 B（像素）和 34,281,464 B（手绘混合），辅助内存门槛均未通过，Task 3 整体验收保持未通过，Task 4 三个小样尚未开工。窄屏长局堆峰值、浏览器 GPU 副本和重建时所有临时对象的物理内存仍未知。详细 Chrome 矩阵与保守预算见[预算对照](../../../QA/巫师对决资源返修_2026-11-17/资源预算对照_2026-11-21.md)及[本轮实测与回退检查点](../../../QA/巫师对决资源返修_2026-11-17/阶段清单与紧凑历史_2026-11-21.md)。

> 2026-11-20 本地状态：3.1 的私有轨迹索引完成，3.2 的资源归属、回退与文件保护已复审。3.3 的按需播放器候选已在真实试玩和回放入口诊断。6 MiB 辅助内存峰值仍超线，普通页面脚本未切换，Task 3 整体未验收，Task 4 未开工。参见[资源停点与 Chrome 证据](../../../QA/巫师对决资源返修_2026-11-17/README.md)。后续先按规格 §5.2 对照按阶段装载的峰值及冷启动，达标后补齐窗口、全屏和图形释放验收。

**Files:** Modify `visual.js`、`assets.js`、`render.js`、`app.js`、`presentation.js`、`games/wizard/index.js`、`games/wizard/server.js`；Create运行元数据构建/读取模块、`resource-index.js`及按组JSON/字典资源、`test/wizard-streamed-player.test.js`、`test/wizard-streamed-assets.test.js`、派生轨迹隔离/等价测试、游戏专属资源HTTP测试、本轮QA脚本/JSON。

**Interfaces:** `visual.validateMotionManifest/sampleMotionFrame`兼容1/2；`assets.prepare`选择本局分组JSON、返回`prepareFrame(frame,{generation})`与共享池；两播放器首屏/seek/live调用，在池完成后才draw/onFrame；新增`hooks.onResourceState`中文准备状态。`fitCanvas/watchCanvas`按profile限制后备像素，等待时只记pending尺寸。

执行时拆成三个可独立复核的本地检查点，Task3全部门槛仍须最后合并验收：3.1先改私有派生轨迹及隔离/等价测试；3.2完成紧凑运行元数据、无损字典、按需assets及专属HTTP资源路由（暂不切换生产播放器）；3.3最后接入真正播放器、页面生命周期、生产脚本顺序、画布与Chrome完整资源验收。3.1/3.2提交仅表示相应代码检查点，不能称整套资源预算通过。

- [ ] 先写真正createReplay/createLive失败测试，不能仅测Director时间增加：慢加载整帧屏障、旧canvas保留、重复seek最后生效、左右姓名/血量/字幕/胜者、暂停逐帧/事件/切速/尾段和反射顺序。
- [ ] 测试玩等待期间不step、不累加elapsedMs，恢复不追赶；键盘只保留现有待处理输入语义。测等待时resize不清空，销毁或页面离开后旧Promise不能绘制。
- [ ] 接入资源池、schema2、按组元数据及像素/手绘选择；回退/上传/gray/white也须走统一计量；渲染器不能自行绕池创建Image。
- [ ] 按规格5.1建立私有派生轨迹索引，只保留重建必需的movement位置/finalSnapshot/事件/步号并精确共享不可变子树；不改外部采集。保存原版/新索引在逐步追加、事件媒体边界、密集900步的值等价及输入/输出隔离证据。
- [ ] 完整审计来源继续保存，生成精简且可共享的运行元数据，明确组摘要/帧索引与审计交叉引用；如用引用字典，显式encoding且拒绝非法引用/循环，decode后schema2几何合同不变。元数据/临时解析必须实测，不据源码字节放行6MiB。
- [ ] 生成实际资源索引：手绘仅先复用已通过1号/鹿/炎弹护壁爆燃，其他身份/技能以原像素源生成无损字典。首帧与跳转等待状态清楚；旧schema1/历史数据保留可见回退。
- [ ] 生产脚本以小索引及按组JSON代替全量motion/effects/handpainted元数据预展开；旧文件保留给历史页面和兼容测试。游戏专属精确格式路由提供版本目录中的JSON/PNG，验证路径和内容类型，不扩大根服务器静态白名单；真实HTTP确认返回资源且拒绝目录穿越。
- [ ] 运行真实Chrome本地隔离服务：合法混合、密集900步、DPR1/2、窄屏/全屏、失败/超时/取消/resize、20次开关；记录当前/峰值池、画布、副本模型、实际堆辅助和各等待时间。首帧≤3秒、CPU95≤8.3ms、帧间隔95≤33.4ms。
- [ ] 必须证明资源门槛通过后，本地提交资源机制；不把借用旧像素技能的压力测试写成新手绘验收。

### Task 4: 三个高质量手绘小样

**Files:** Create `tools/wizard-art/handpainted-repair/skills/{stun,frost,hellfire}/`的透明源图、generation.json、layout.json、校准、联系表；新增独立构建器或扩展受控入口，生成三咒schema2；Modify真正需要的`presentation/render`区域/附着采样；Create真实测试与QA。

- [ ] 仅在Task3资源门槛通过后，用内置imagegen按每技能独立提示词生成，默认至少stun24/frost26/hellfire22独立姿态；保存透明PNG原件、来源/摘要/尺寸/alpha和逐格标定，不复用旧64草稿。
- [ ] 逐格目视动作与材质，构建真阶段并明确魔焰不可达flight/blocked入口。源图、校准和七阶段引用用实际PNG/像素变化测试，不能以frameCount或stage哈希代替质量。
- [ ] 魔焰按实际完整区域/中心移动/真实跳伤绘制，去掉新手绘路径的通用椭圆先画及复制五个同簇行为；旧像素路径保留。
- [ ] 接入实际试玩/公开回放，重跑两档预算、逐技能控制/镜像/接触/反射/连续击退/历史上传、生命周期和性能；保存JSON、关键截图及必要已播放核查的录像。
- [ ] 独立复核后本地提交小样。若形变/预算/浏览器未过则保持未验收，按证据返修，不扩展数量。

### Task 5: 验证后扩展剩余11咒与第一批交付

**Files:** 三咒以外本批技能目录、资源索引、精确需要的玩家采样、真实测试、逐技能QA。

- [ ] 读取实时FIRST_BATCH减去stun/frost/hellfire＝11，保持每个原技能语义与实际事件可达性。
- [ ] 按相同真原画/校准/驻留机制逐技能生成、接入、自动测试和Chrome验收；每组保存本地提交，不整批凑图数冒充完成。
- [ ] 完整第一批重新运行`node --test --test-concurrency=1`、`node --test --test-concurrency=1 test/wizard*.test.js`、`npm run test:rules`、`git diff --check`；记录实际数字和未验收项。
- [ ] 依据本轮结果更新中文QA/规格状态和项目AGENTS，本地提交；不开始外观/守护兽美术，不推送/部署。
