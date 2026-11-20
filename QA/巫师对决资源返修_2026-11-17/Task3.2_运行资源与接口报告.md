# Task 3.2：运行元数据、按需资源与严格 HTTP

## 2026-11-20 首轮审阅返修

**修复已针对本机运行资源完成，6 MiB 辅助内存和 64/96 MiB 总预算待完整 Chrome 验证。** 最终索引选定 `runtime-v1-f73393aae6a11dfc1d6ea2ce0a015778c2483de085fa39685975861ca9aa1907`。下方 11 月 17 日记录保存初版数据，现行资源和估算以上述版本为准。

- 两份选择共用图片池时，每次准备使用全局唯一的池内标识。取消其中一份，不会取消另一份待处理的请求，也不会释放其待提交或已提交画面的图片占用。
- 同身份回退在原帧请求内暂存。取消、切换请求或销毁时会中止该次元数据加载，迟到结果无法改动人物、资源版本、故障记录或当前画面。有效回退返回 `resample`，调用方需要在同一媒体位置重新采样。
- 共用传输层为图片错误补齐资源地址，并保留中止和尺寸信息。已覆盖共用池的 404 同身份回退、历史 128×48 上传保留首格身份，以及摘要和 PNG 头部错误。
- 生成索引只替换经现有版本认证的常规文件。替换使用独立暂存文件和原子重命名，检查链接和目录边界。生成索引与版本化目录固定保留原始字节，防止 Git 在 Windows 上转换换行，导致实际文件与资源摘要不符。

元数据结构估算在构建时逐组预计算，浏览器只增减记录中的数字。`metadata.estimatedHeapBytes` 表示当前结构估算，`metadata.peakEstimatedHeapBytes` 额外涵盖构造和短暂并存。缺少对应估算时显示 `null`，观察过未知构造后，峰值继续显示未知。不同人物不再做跨组递归共享，保留组内引用和完整动作数据。对照测试中跨组复制从 1 次变为 0，两名人物的完整动作清单仍逐项一致。

|合法装备样例|组数|JSON 字节|驻留结构估算字节|构造峰值结构估算字节|首帧计划图片 RGBA 字节|
|---|---:|---:|---:|---:|---:|
|全像素|15|1,319,593|8,393,616|12,716,680|3,718,080|
|手绘样例混合像素|15|1,009,683|6,162,842|10,263,076|3,791,376|

两个样例都在元数据准备阶段创建 0 张图片。上表采用结构估算口径，整场 Chrome 测量还需覆盖轨迹、导播、播放器、变体和图形副本。两种风格的构造估算均超过 6 MiB，混合样例只有驻留单项估算低于 6 MiB。

最终版共 41 组、20,858 个逻辑帧和 7,649 张 PNG。所有 PNG 的文件名、长度、SHA-256 摘要与初版一致。统一版本地址和相应审计摘要后，41 组运行记录与 41 份完整审计的字节逐一一致。最终清单逐文件核验，所有逻辑帧用独立解码与原图逐行比对，包括透明颜色与半透明。实际临时站点成功读取登记的 JSON 和 PNG，并执行了白名单访问验证。

旧版对照复现 16 项失败，其中包括共享池串扰、取消后迟到回退、共享传输丢失资源地址、索引保护和元数据计量。跨人物复制另做一次先失败后通过的验证。最终 15 个测试文件共 158 项，157 项通过、0 项失败、1 项跳过。资源包单独运行 48 项，47 项通过、0 项失败、1 项跳过。两次均仅跳过 Windows 当前无权限创建的文件符号链接测试，硬链接、目录联接和认证版本父目录联接三项已通过。未触及线上环境。

## 2026-11-17 初版记录

日期：2026-11-17。分支 `codex/wizard-animation-upgrade`，基线 `c99d8cc`。本轮仅本地源代码、正式运行产物与测试；不推送、不部署、不生图、不调用收费服务。`render.js`、`app.js`、`index.js` 和生产脚本顺序未改，生产默认仍走原机制。

## 结论及未通过门槛

资源构建、无损还原、按组元数据、按帧图片所有权、统一传输及严格本地 HTTP 已实现。**这不是 8MiB / 64MiB / 96MiB 或整套美术验收通过。** 14 组未通过手绘草稿全部排除；第二批人物/第三批兽不在本轮。

**红色门槛：元数据与辅助 JS 尚未通过 6MiB。** 最终生成报告内，真实合法装备并集（每方每级恰好两咒）、1/2 号不同人物、鹿/狼：

|选择|组数|选中 JSON 文件字节|保守驻留结构估计|元数据构造瞬态估计峰值|初始两人物+正式四层场景 RGBA 描述合计|
|---|---:|---:|---:|---:|---:|
|全像素|15|1,319,593|7,708,256|10,145,902|3,718,080|
|手绘样例混合像素|15|1,009,683|6,123,414|7,692,310|3,791,376|

手绘混合的单项驻留估计略低于 6MiB，但没有加入 track、Director、模块/池/播放器及候选帧等辅助 JS，瞬态估计也已超 6MiB，因此不能据此放行。估计保守地重复计算字符串引用和对象开销，不等于 V8 实际堆；早期 Node 单次 GC 增量约 2.55MB/1.92MB，仅为诊断，既非上界、也不是最终 Chrome 证据。Task 3.3 必须在真实 Chrome 核算整体与构造瞬态；若仍超限，继续收紧内部组织或停门槛，不能缩图或提高额度。

前后一次对照：早期仅 manifest/角色结构口径为像素 7,886,778B、混合 5,856,870B；最终投影和精确共享后，同时补齐 resources/groups 等辅助索引计量，得到上表 7,708,256B / 6,123,414B。两者统计口径不同，不能把差额当作纯优化节省或预算通过；最终以上表及后续完整Chrome测量为准。

## 正式产物与审计

选定版本：`runtime-v1-760cffb09cbf492382569165cc4ae17966a60830197bfdb9f0b71d30a6dbe090`。

路径：`games/wizard/public/resources/<选定版本>/`。只提交该版本及小索引，不提交此前实验版本。实验版本保留在本地，不删除未知文件。

- 41 组：12 像素人物、6 像素兽、18 像素技能；已通过手绘 1 号人物、鹿、炎弹、护壁、爆燃共 5 组。
- 20,858 个逻辑帧，7,649 张按裁边 RGBA/尺寸内容去重 PNG。
- PNG 实际文件总量 23,894,475 字节；全库全部 PNG 离线解码量 172,528,260 字节。这两者均不代表运行驻留量。
- 全部按组 runtime JSON 合计 7,274,661 字节，仅是离线总量；完整独立审计 JSON 合计 19,270,707 字节，浏览器不下载这些审计文件。
- `resource-index.js` 20,175 字节，只含版本、组入口/摘要/输入界及固定静态图描述，不展开全库帧。
- 该版本共有 7,735 个文件。`artifact-inventory.json` 对其余 7,734 个文件逐一记录名称、实际长度和 SHA256；inventory 自己不自哈希，避免循环。`http-whitelist.json` 只登记可通过 HTTP 的 41 组 runtime JSON 和 7,649 张 PNG，审计/报告/清单不公开。
- `build-report.json` 保留 sourceAudit（原 manifest 摘要、每张原 PNG 摘要、RGBA 摘要及来源页）和两组真实选择示例、元数据估计、初始帧实际描述集合。
- 版本摘要纳入完整输入 manifest、runtime codec 源码/格式修订、构建器源码、选择器源码及输入界合同；源码按 LF 归一化再求摘要。新格式/投影不会误复用旧版本目录。

`tools/wizard-art/build-runtime-resources.js` 导出 `approvedGroups()` 与 `build({outputRoot,groups=approvedGroups()}) -> Promise<{index,report,files}>`。必须显式 outputRoot；测试使用独立临时目录。生成过程先验证全部目标，再 create-or-verify；拒绝目录联接、符号链接、重名组、冲突文件。CLI 仅可替换已证实与其旧生成版本 index.json 完全对应的小索引，不覆盖未知自定义文件。

## Runtime 编码与格式

浏览器全局：`WizardResourceIndex`、`WizardResourceCodec`、`WizardBoundedTransport`、`WizardFrameResidency`、`WizardStreamedAssets`、`WizardAssets`。对应文件均有 CommonJS 入口。

索引：`{schemaVersion:2,storage:'frame-dictionary-v1',version,runtimeEncoding:'immutable-dag-v2',runtimeProjection:'runtime-fields-v1',groups:{[groupId]:{url,sha256,fileBytes,inputBound,compressedBytes}},staticImages:{[oldURL]:descriptor}}`。组 ID 示例 `pixel-wizard-12`、`handpainted-spell-shield`。

组文件采用显式 `encoding:'immutable-dag-v2'` 的后序引用字典：`{encoding,root,nodes}`。节点为 `['v',scalar]`、`['a',refs]`、`['o',[keyRef,valueRef,...]]`。键也走字典，完全相同的结构共享一个不可变节点。解码器拒绝非法/缺失引用、循环、重复/危险键、错误节点、非有限数、超深和过大结构；不重新 stringify 全组大对象检查长度。

`codec.project(manifest)` 仅保留实际消费字段。完整几何、timing、clip、镜像、identity、spell、sourceSize/root/density/fit/contact/artStyle/sampling 均保留。`sourcePose/lowerBodyPose`、animationLayers/capabilities 等制作说明只保存在完整审计中，不在浏览器重复展开。所有逻辑 frame ID 原样保留；`manifest.audit={group,url,sha256,sourceManifestSha256,sourcePageCount,originalFrameCount,frameIndex:'audit.frames[logicalFrameId]'}` 明确定位原帧。此投影经根层确认。

`codec.decode(packed)` 返回正常冻结的 schema2 视图。`codec.shareExact(previous,next)` 仅复用完全相同且已冻结的子结构，包括键顺序；跨人物可共享时长/片段等相同值，不保留长期 JSON 字符串去重表。每个选中组只解码一次，销毁时清空所有组/元数据索引。

schema2 页的 `compressedBytes` 保留 PNG 实际文件字节；`fileBytes` 为明确别名，`inputBound=3*fileBytes+65536` 是传输和复制输入预留。送入 Task 2 池的描述器中，`compressedBytes` 按其旧合同等于 `inputBound`，并同时保留 `fileBytes/inputBound`。绝不以 PNG 文件量替代整张 `size[0]*size[1]*4` 的 RGBA。schema1 整 atlas 与 schema2 每帧 PNG 不混算。

## Task 3.3 精确接线 API

`WizardAssets.prepare(request={},options={}) -> Promise<selection>`：显式 `request.resourceIndex` 优先；否则浏览器小索引存在且没有显式旧 motion/effects/handpainted manifest 时才选新路径。显式 schema1 请求和原资源测试仍走旧入口，未让新索引偷偷影响旧测试。

新 `WizardStreamedAssets.prepare` request 使用原形状：`appearances:{a,b}`、`spells:{a,b}`（字符串或 `{id}`）、`artStyle`、`quality`、`budgetTier`、`resourceIndex`。只读两身份、装备技能并集、实际选择的兽；历史 guardian 缺身份默认鹿。准备仅获取 metadata，`images.size===0`，不创建全部组图片。

options：`signal,timeoutMs`；Node 测试可注入 `loadJson(spec,{signal})`、`loadImage(spec,{signal,inputLimitBytes})`；真实浏览器默认使用有界 fetch/createImageBitmap。可传 `transport` 和 **同一个** `pool` 共用全局所有权，详见下一节。

selection 保留 `actors/spells/guardians/motionManifest/artStyle/assetMode/handpainted/images/frameVariants/variantMemoryBytes/variantBudgetBytes/memoryBytes/revision/runtimeQuality/budgetTier`。

- `selection.collectFrameImages(SceneFrame) -> Descriptor[]`：当前 motion 加所选场景、上传、非 motion 人物、非 motion 兽/召唤飞弹，以及像素炎弹 formal/hd 飞行和命中整 atlas；同 URL 去重。每项含真实整图 size、decodedBytes、fileBytes/inputBound/池输入别名。缺图描述立即报错。
- `selection.acquireReady(frame,{generation,signal}={}) -> Prepared|null`：先取消过期准备、清当前 images，再释放旧 lease；全体热命中才同步返回 Prepared；不下载/不创建图片。null 后可进入异步路径。
- `selection.prepareFrame(frame,{generation,signal,cleanupTimeoutMs=15000}={}) -> Promise<Prepared|Resample>`：同样先释放旧帧，等待旧 abandoned 图真实清理后才申请新集合。旧主 Canvas 像素由播放器保留。整幅到齐才返回，不提前填 selection.images。
- `Prepared={status:'ready',frame,generation,revision,images:Map,lease,...}`：暂存完整候选图片并持有 lease；只有本 selection 的当前记录可提交。候选/已提交期间，传入 signal 后续 abort 仍会清除图片引用并释放 lease。
- `selection.commitFrame(prepared) -> boolean`：同步验证候选身份/版本/signal；有效时将图片移交 selection.images、清空候选 Map、保留当前 lease；过期返回 false。**成功后 Task 3.3 才可在同一同步提交中 resize+draw+事件/HUD 游标提交。** draw 不得出现新的 Image/fetch 入口。
- `Resample={status:'resample',revision,generation,reason}`：单图/元数据故障已改变同身份 fallback 元数据；没有候选图片和 lease可画。**在完全相同的媒体位置重新调用 track.sample(position,selection,timeline) 得到新 SceneFrame，再 acquireReady/prepareFrame。不得拿旧 SceneFrame 绘制新 identity。** 旧 motion URL 在新组里缺失会被拒绝。
- `selection.releaseFrame()`：清当前 images Map **先于** releaseLease；只释放当前整帧。冷图继续在共享池中计费。
- `selection.cancel(generation?)`：取消指定代次，省略则取消全部 pending/candidate/current；先清候选/当前 Map 再释放 lease。不合作的底层仍计费，迟到只 close。
- `selection.waitForIdle({signal,timeoutMs=15000}={}) -> Promise<{pool,transport}>`：可在 destroy 后调用，等待实际 active/request/transport queue 均为 0；释放失败或清理超时明确拒绝，不伪报 0。
- `selection.destroy()` / `selection.release()`：幂等，abort 元数据及帧准备、清所有图片持有/元数据索引/变体 Map/监听器；自建池和 transport 一并销毁。外部共享池/transport 由外部拥有者销毁。
- `selection.snapshot()`：`{destroyed,revision,pool,transport,metadata,variantBytes,faults}`；pool 含 cold/ready/pending/leased 及峰值；transport 含 active/queued/inputBytes/peakInputBytes/receivedBytes/overruns；metadata 含所选组、当前所选文件长度、保守驻留与构造瞬态估计和 `retainedOnlyWithin6MiB`。这是资源诊断，**不是整个播放器的堆上界**。

同身份故障路径：已通过手绘组 → 同身份像素字典 → 同身份既有小 atlas（人物/兽）→ 程序形状；技能字典失败则删除该技能 motion 元数据，保留程序轮廓。故障记入 faults，已通过手绘故障记 handpainted.fallback，不冒充正常手绘。场景整组 formal→horizontal→legacy→程序，炎弹兼容 formal→hd→程序。容量失败直接拒绝，不以降画质掩饰预算超标。

## 两播放器、画布和变体所有权

Task 3.3 应由页面/播放器拥有者创建一个 `WizardBoundedTransport.createTransport()` 和一个 `WizardFrameResidency.createPool({loadImage:transport.loadImage,...})`，所有实际 selection 都传 `options:{pool,transport}`。旧播放器 destroy/取消必须先于新 selection 的帧请求；如存在不合作的旧 decode，沿用同池计费并等待真实清理，不能另建第二个 8MiB 池叠加。共享池 loader 可在错误上附 `resourceUrl=spec.url`；尺寸/timeout 的池标准错误也按当前请求 URL 精确定位。

共享池只维护一份含冷缓存的 8MiB 帐；transport 对所有组 JSON/PNG/上传/fallback 共享 2 并发和 2MiB。页面最终离开时由拥有者销毁池/transport，并通过 waitForIdle/快照确认清理。冷缓存不在 selection.images 额外持有。

Task 3.3 仍需把主画布提交上限设为 2560×1440 / 3840×2160，冻结媒体/试玩 elapsedMs 与新规则步，原画面等待时不 resize；变体包括上传/小 atlas 灰度白色图必须统一计入现有 2MiB，并禁止渲染器 WeakMap/全局 Image 旁路。预算函数应取共享 pool 的全部 imageBytes、transport 的全部 inputBytes、实际变体、当前仍占用的 Canvas 后备和 **整个**元数据/track/helper 实测或保守值；额外一份图片/画布/变体图形副本另列。不得只填 selection.metadata 后声称全局 JS 已计完。

## 浏览器 transport 与 HTTP

`createTransport({fetch?,createImageBitmap?,timeoutMs?}) -> {loadImage,loadJson,snapshot,destroy}`。一个调度队列统一所有类型，总并行≤2，保留输入预留合计≤2MiB。新任务超过帽在 fetch 前拒绝；队列不提前取响应。流式逐块读取到预分配有界数组，检查声明长度/实际总长；SHA256 校验后 PNG 头部尺寸在位图解码之前验证。普通 PNG 不能回退到无界 HTMLImage，缺 createImageBitmap 明确失败。

默认 budgetTier 继续为 standard；显式 compact 与 quality 独立，不暗中切到紧凑档。

输入预留 `3*fileBytes+65536` 包含流式 chunk+目标数组、SHA 输入可能副本、Blob 构造副本或 UTF8→UTF16 JSON 文本；逐阶段释放引用，不同时保留所有副本。allowShort 上传仍按 100KiB 最大文件与头部验证后的整图尺寸计量；现行 32×48 单帧和历史 128×48 sheet 首格身份都支持。历史 sheet 头部发现尺寸后，解码前返回 resample 并更新同 URL 整页描述，不更换上传身份。位图用 `createImageBitmap(Blob)`，失败/abort/超时后的迟到位图必须 close；Promise 直到实际输入清理完成才 settle，接到 abort 本身不清帐。浏览器实现内不可观察的网络/GPU/内部缓冲不能假定为 0，仍由 3.3 实测辅助观察。

所有 fetch 显式 `cache:'no-store'`；新组 JSON/PNG 响应也 `Cache-Control:no-store`，避免内容寻址 URL 形成未计费压缩响应缓存。URL 的内容摘要只用于身份/校验。旧平面 PNG/JS 路由和其他游戏保持不变；新机制请求旧 fallback/上传仍经 no-store fetch 和同 transport。

`games/wizard/resource-routes.js` 由游戏 extraRoutes 挂载，仅精确版本及生成白名单的 `groups/<id>.json`、`frames/f-<w>x<h>-<64摘要>.png` 可读。最终绝对路径、realpath、非符号链接常规文件、长度与摘要均校验；未知版本/未登记文件/额外层级/编码穿越/反斜杠/POST 不提供资源。MIME 和 nosniff 正确。根 server.js 通用白名单未扩大。审计数据不在运行 HTTP 白名单。

## 验证证据与范围

使用 test-driven-development、verification-before-completion。初始 5 项明确红灯（实现/索引不存在）后实现；另补未知冲突、超时、取消、池接线与非法格式反例。先暴露默认沙箱 localhost 不可互访，再通过获准的 require_escalated 运行独立 startApp HTTP；未触碰用户数据库。目录联接测试同样在新建临时目录执行并自行清理。

机器证据：

1. 新 codec 对全部 41 组、20,858 帧逐字段对照源 manifest 和完整 audit；全部 clip 在两种 mirror 方向比较 draw/trim/root/socket/fit/density/timing，逻辑帧和审计帧交叉索引一一对应。
2. 新构建测试用独立 PNG 解码器验证每张正式 PNG，并对全部逻辑帧逐行比较原页裁边 RGBA，包括透明 RGB、alpha=1 和半透明；尺寸不变。所有 inventory 文件逐一实际长度/SHA 校验，完整覆盖选定目录；sourceAudit 原 PNG 摘要均与当前源匹配。
3. 新选择器/传输测试 20 项：仅选中元数据、不提前解码、真实小索引无三份全库 globals、合法装备、不同身份、全帧交接、冷缓存共享计量、候选/当前 abort、迟到 close、超时保留计费及清理屏障、同身份重sample、小 atlas/程序回退、场景及炎弹回退、上传/兽/formal/hd 计入、统一并发/输入帽、头部先验、摘要/长度/UTF8 拒绝、queued destroy、旧 schema1 路径保持。
4. 实际 startApp HTTP 验证新组/PNG 返回正确类型与 no-store；原 JS/PNG 仍可访问；原始未正规化编码/路径穿越、未知文件/版本、额外路径和 POST 拒绝，其他游戏不扩开放目录。
5. 聚焦回归还包含 Task 1 字典、Task 2 驻留与预算，以及原 motion/handpainted assets/art/full-motion/formal/beam/spell-repair 测试；九个改动 JS 语法检查通过。

本轮15个测试文件聚焦回归：140/140，失败0、跳过0、退出码0，49,353.0499ms。随后发现并红灯复现历史128×48上传与默认预算档兼容边界，已作最小修复；最终四个新测试文件补测：30/30，失败0、跳过0、退出码0，13,956.3744ms；包括最终版本全部生成物与HTTP再次核验。全仓和 rules 按 brief 未运行，由根层后续统一执行。真实 Chrome 逐帧体验、内存、慢网、Canvas/变体和两播放器接线待 Task 3.3；当前不能宣称生产新机制已启用。

提交范围：本报告随实现保存为本地提交，提交说明为 `feat(wizard): stream lossless frame resources through bounded ownership`，实际 SHA 在编排报告提交后补记。显式白名单来自已逐文件核验的 artifact-inventory，加九份源码、四份测试和本任务QA报告；共 7,749 个文件，包含全部 7,649 张正式 PNG。只提交本 Task 源码/四份测试/选定版本/本报告；根层维护的 QA README 和未知文件不纳入。

差异检查收尾：全暂存集检查定位 codec/构建测试末尾空行与构建器一处空白行尾；仅清理这三处格式，再定向检查变更文件。未重新生成原样PNG；选定版本仍是上述已完整验摘要/逐像素核验的构建快照。构建摘要包括源码文本，因此未来重新构建可能因本次无语义空白清理生成新版本；像素和运行元数据格式无变化。
