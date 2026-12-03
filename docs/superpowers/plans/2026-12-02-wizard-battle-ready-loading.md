# 巫师对决整局准备与无损素材减重实施计划

> 实施时使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans`，按任务完成测试和复核。清单记录未来实施进度。

> 2026-12-03 实施与本地验收完成。连续播放以是否因素材漏刷新或停表判定，同一刷新周期内完成的本地读取仍在原档单独记账。加载失败、会话并行与窗口取消由自动回归补足，实机的运行口径见 [验收记录](../../../QA/巫师对决整局就绪_2026-12-02/README.md)。

**目标**　普通试玩、公开回放和训练观战在点击时显示舞台中央进度，等本局素材齐备、开场画面可绘制后才开始。运行时保持完整手绘画面，整局零素材等待停表。

**架构**　按对局生成素材清单，将已校验的压缩文件存入浏览器本局存储。开场前绘出完整第一帧，提前备好关键动作及播放窗口。开局后从本地库有界解码，用现有画布和时钟播放。

**技术**　Node.js ≥ 22、原生网页 JavaScript、浏览器本地缓存接口 Cache Storage、现有手绘画布、PNG、无损 WebP。正式服务继续零第三方运行依赖。

**依据**　[线上复现、产品优先级及无损对照](../../../QA/巫师对决线上开场加载排查_2026-12-02.md) · [PC 单一高清手绘设计](../specs/2026-11-28-wizard-pc-handpainted-only-design.md) · [原性能门槛与测量方法](../../../QA/巫师对决手绘试玩分步提速_2026-11-28/900步手绘正式复验.md)

## 范围与门槛

- 点击「开始对局」「观看回放」或脚本观战入口立即显示中央进度。首次真正可操作或可播放时，进度达到 100% 并显示「这局已准备好」。沿用自动开始行为。
- 试玩按本局可能出现的完整素材范围准备。回放按已有时间轴确认本局涉及的素材，某一动作变体难以证明可达范围时纳入该动作的全部相关姿态。继续支持规则 3 的三咒及历史规则 1、2 的六咒回放。
- 四张大厅以原尺寸 640×360 生成无损 WebP。人物、咒效、守护兽保持 PNG，逐像素验证颜色、透明度和尺寸，核对裁剪矩形、锚点、帧时长、最终画面位置及事件时点。
- 播放期间本局素材网络请求尝试为 **0**，因素材等待导致的暂停和时钟停滞为 **0**。用于测量开局就绪的等待、用户主动暂停和跳转分别记账。整局帧间隔第 95 百分位 ≤33.4 毫秒，单帧处理第 95 百分位 ≤8.3 毫秒，900 步试玩和固定 1 倍回放折合速度 ≥0.95 倍。智能档对照其应有的播放时长、关键事件与实际停顿。
- 保持桌面现行额度。解码图池 ≤24 MiB，阶段清单和变体缓存各 ≤2 MiB，传输输入 ≤2 MiB，同时读图 ≤2 项，脚本内存自然峰值增量 ≤48 MiB，应用保守总量 ≤192 MiB。单局脚本内存低点增长门槛试玩 ≤5 MiB、回放 ≤2 MiB。同页三局逐一离场释放受管资源，低点无逐局累积。新版准备期与本地读取的工作缓冲并入同一口径。
- 待测量的体验指标为冷缓存开场时长。记录中位数、最慢样本、请求数、压缩字节和缓存命中。准备量大的阵容单列，按实测评估等待是否仍能接受。生产推送与部署另行授权。

## 文件分工

| 文件 | 职责 |
| --- | --- |
| `tools/wizard-art/frame-dictionary.js`、`build-runtime-resources.js`、`build-stage-resources.js` 及五套扩展构建入口 | 出版用 PNG 压缩、隔离生成候选、版本指纹与阶段包一致性 |
| `tools/wizard-art/build-handpainted-hall.py`（新增）、`games/wizard/resource-routes.js`、`public/visual.js`（巫师目录内） | 四块大厅无损编码、受控发布、有序位置描述 |
| `games/wizard/public/battle-store.js`（新增）、`bounded-transport.js`、`streamed-assets.js`、`games/wizard/index.js` | 本局压缩文件、校验后读写、素材准备接口、页面接线 |
| `games/wizard/public/render.js`、`presentation.js`、`director.js` | 就绪条件、回放准备窗口和局内绘制。时间轴及规则计算复用现有实现 |
| `games/wizard/public/app.js`、`panel.html`、`public/style.css`（平台共享） | 点击即显示进度、就绪放行、失败重试、退出回收和键盘焦点 |
| `test/wizard-*.test.js`、`QA/巫师对决线上开场加载排查_2026-12-02.md` | 自动回归、实机记录和最终结论 |

## 复核重点

1. 加载时按住键直到开局，必须松开并重新按下才触发。快速重开、离开或切入口后，迟到结果不能开启旧局。任务 4、5 覆盖。
2. 某个咒或守护兽在后半局才第一次出现，反弹、受击、消散和结局仍有素材可绘制。任务 2、3、5、6 覆盖。
3. 下载中断、文件损坏、浏览器存储不足、离场取消及同站两标签页准备时，各自会话无串扰，给出可恢复状态。任务 1、3、4、6 覆盖。
4. 历史六咒、默认智能、2 倍、向后跳转及逐帧仍依原时间轴运作，音效和结局不会重复发出。任务 5、6 覆盖。
5. 新旧页面先后打开和回退能取得各自登记的素材。压缩帧的像素、透明边缘与原版一致。任务 1、6 覆盖。

## 任务 1　生成并验证无损资源候选

**文件**　`tools/wizard-art/frame-dictionary.js`、`tools/wizard-art/build-runtime-resources.js`、`tools/wizard-art/build-stage-resources.js`、`tools/wizard-art/build-repair-samples.js`、`tools/wizard-art/build-handpainted-guardians.js`、`tools/wizard-art/build-handpainted-presets.js`、新增 `tools/wizard-art/build-handpainted-hall.py`、`games/wizard/resource-routes.js`、`games/wizard/public/{visual,streamed-assets,bounded-transport,render}.js`。

**接口**　发布清单用有序四项大厅描述，保留 `{url, size, fileBytes, sha256, compressedBytes, decodedBytes}`，增加 `format: 'webp'`。运行资源加载和画布绘制消费同一顺序。帧图继续使用内容版本下的 `f-宽x高-像素摘要.png`，实际文件长度和内容摘要独立更新。

- [x] 在 `test/wizard-frame-dictionary.test.js`、`test/wizard-resource-routes.test.js`、`test/wizard-hall-art.test.js` 增加失败样例。覆盖同像素 PNG 体积择小、透明 RGBA 逐值、四块 WebP 版本及顺序一致、错误头部或尺寸、长度或内容摘要不符、非登记网址和旧版已登记网址。
- [x] 运行本任务的定向测试，确认新断言覆盖当前缺口。
- [x] 发布帧编码用可复现的 PNG 自适应行预测，与现有原始编码择小；公开 `encodeRgba` 函数继续服务原图集和离线预览生成。把四张厅图以无损 WebP 写入候选目录，保留原色彩呈现，并在 Chrome 逐图和合成画布逐像素比较。记录两张大厅图能否在 2 MiB 输入预留内并发。
- [x] 依已登记的路径、格式、尺寸、内容长度和摘要验证 WebP，响应使用 `image/webp`。大厅仅放行版本清单的四个固定网址，PNG 保留验证。按内容版号注册新旧精确清单，使旧页面可取得仍登记的旧版资源。给生成入口添加明确的隔离输出目录，先生成全部六套候选、运行和阶段索引、阶段包、审计清单和白名单，再一起更新引用。构建输入包含加载器，任务 6 在最终代码上重建一次。
- [x] 运行专项，归档每族原新字节、像素核对及全部指纹，比对相同输入的两次构建。以本地提交记录独立素材候选。

```powershell
node --test --test-concurrency=1 test/wizard-frame-dictionary.test.js test/wizard-runtime-build.test.js test/wizard-stage-resources.test.js test/wizard-resource-routes.test.js test/wizard-streamed-assets.test.js test/wizard-hall-art.test.js test/wizard-pc-art.test.js
```

## 任务 2　枚举整局可用素材

**文件**　`games/wizard/public/{streamed-assets,presentation,render}.js`、`test/wizard-streamed-assets.test.js`、`test/wizard-streamed-player.test.js`。

**接口**　同一素材选择对象提供 `selection.describeBattle({mode, track, signal}) → Promise<BattlePlan>`。其中 `mode` 是 `live` 或 `replay`，后者传已经构建的时间轴。返回 `{descriptors, firstDrawDescriptors}`。每项沿用注册素材描述，使用 URL 和内容摘要去重。

- [x] 先写失败测试 `live battle plan covers every reachable rendered resource` 和 `replay battle plan covers seeks and first late spell`。从真实画面采集每帧所需项，断言它们都属于清单，包含大厅、双方全姿态、首次晚出咒、守护兽、反射与结束阶段。加一个剔除资源的反例，证明测试会检出漏项。
- [x] 单独运行素材、播放器测试，确认新接口与用例覆盖当前缺口。
- [x] 试玩从已冻结的外观、双方本命咒及装备守护兽出发，按现有注册组解释完整阶段和派生姿态。回放复用已有分批重算的时间轴，从角色姿态、事件和持续状态选取资源；相邻姿态、短瞬间、不同速度和跳转仍可取得需要的资源。
- [x] 分批读取阶段清单并提取页描述，按现有阶段缓存额度释放解码数据。清单同时登记角色、阶段 JSON 和图片，使后续从本地重读清单也无须联网。记录试玩固定种子和一场历史回放的文件数、大小、首批可绘制工作量。用真实需求比对覆盖后本地保存检查点。

## 任务 3　下载、校验并锁定本局本地素材

**文件**　新增 `games/wizard/public/battle-store.js`、`test/wizard-battle-store.test.js`，修改 `games/wizard/public/{bounded-transport,streamed-assets}.js`、`games/wizard/index.js`。

**接口**　`WizardBattleStore.open({sessionId, signal, cacheStorage}) → Promise<BattleStore>`。存放通过长度、内容摘要与类型检查的压缩字节。`putVerified(descriptor, response)`、`seal(descriptors)`、`close()` 以 `Promise<void>` 汇报结果，`read(descriptor)` 返回 `Promise<Response>`。素材选择对象提供 `selection.prepareBattle({mode, track, store, signal, onProgress}) → Promise<BattlePlan>`，完成时本局资源已写入并切换为仅本地读取。

- [x] 测试未完成不能封存，坏摘要不计入完成，读缺失时报错，封存后网络提供者零调用。另测容量拒绝、慢传输取消、两个会话独立、过期异步任务忽略及多次 `close()`。
- [x] 运行 `node --test test/wizard-battle-store.test.js`，用红测确认当前缺口。
- [x] 给每个准备会话创建独立本地存储。使用注册资源地址及摘要作为身份，按清单限定总压缩字节。校验后逐项写入，直到全量写完才封存。复用现有小读缓冲和并发额度，计算数据时把实际读出的工作缓冲计入准备期和局内内存。浏览器存储配额失败进入准备错误。退出、取消、重开回收本会话命名空间，页签崩溃留下的空间只在能确认该会话已无所有者时回收。
- [x] 让原有传输接口从当前会话读图片和 JSON。准备期可命中已登记指纹的浏览器下载缓存；就绪后包括缺项处理都走明确的本地读路径。不同会话的传输和共享图片池有明确所有权，撤销或置换旧会话完成后再套用新来源。
- [x] 复跑本任务及素材、播放器专项。测合规 URL 写入与读回计数对齐，取消后资源归零，以本地提交记录独立存储阶段。

## 任务 4　试玩开场进度和正式就绪

**文件**　`games/wizard/public/{app.js,panel.html,render.js}`、共享 `public/style.css`、`test/wizard-animation-app.test.js`、`test/wizard-streamed-player.test.js`。

**接口**　`onPrepareProgress({phase, completed, total})` 汇报阶段。阶段键为 `details`、`plan`、`download`、`prime`、`ready`、`error`。既有 `onReady` 继续是成功首帧回调，页面用活动会话、素材封存、开场关键动作就绪和首帧实际绘制共同判断能否开始。

- [x] 测试点击当次即出现中央进度，游客及已有巫师分别进入。延迟资料、最后一项图片、关键动作解码和首帧绘制时各验证仍未开局。测试加载中按住方向键、数字键，松开后重新按才能走和施法。覆盖切页、重开、旧结果迟到、首次失败重试、全屏和输入焦点。
- [x] 运行 `node --test --test-concurrency=1 test/wizard-animation-app.test.js test/wizard-streamed-player.test.js`，验证新断言能观测出当前行为。
- [x] 点击直接在舞台正中显示进度。资料阶段显示「正在读取巫师资料」，准备阶段显示「正在整理本局素材」「正在下载本局画面」「正在准备开场画面」。下载阶段的已完成项以校验并写入本地的素材计数为准，用「已备 N 项／共 M 项」汇报。总量未知时用活动进度和无百分比读屏状态。总进度只在就绪条件全部满足时显示 100%。出现可恢复错误时在同一位置提供「重试」。
- [x] 已有巫师的独立资料并行读取，按一次种子冻结双方阵容。素材失败的重试使用同一局设置。关闭或重开撤销旧输入和准备。加载前音频解锁由用户点击触发，背景音乐、对局计时和键盘接收在正式就绪后开始。
- [x] 提前绘制开场 0 步，将双方站立、走路及合法状态切换时必须立刻出现的姿态、施法起手和预警图片保持就绪。其余从本地分批解码，在同一动作的前段就安排后续图片，在吟唱时安排释放所需图，覆盖后半场首次施法及双方同一时刻出手。整局未使用的压缩素材留在本地，解码后的图按既有额度周转。下载完成和第一帧完成分别记录。两者与关键动作同时就绪时中央显示「这局已准备好」，随后自动收起，状态区报告就绪，用户仍在舞台才接回焦点。
- [x] 复跑同一测试并用任务 6 的断网短测实打方向键与数字键。记录从按下到可见移动、吟唱的时间和后半局首次出现动作的帧等待。通过后形成试玩检查点。

## 任务 5　回放、脚本观战与本地解码窗口

**文件**　`games/wizard/public/{app,render,presentation,director}.js`、`test/wizard-streamed-player.test.js`、`test/wizard-replay-ui.test.js`、`test/wizard-replay.test.js`。

**接口**　沿用任务 2 的回放时间轴清单、任务 3 的本局存储和任务 4 的准备回调。回放渲染在当前媒体位置及速度下安排本地解码窗口，由新跳转或变速请求替换旧窗口。

- [x] 测试点击后的「正在读取对局」在接口完成前可见，响应之后按「正在整理回放」开始分批建时间轴，最后素材就绪才显示 100%。覆盖公开回放、我的对局和脚本观战。回放数据已返回后，素材重试复用同一记录，验证观战脚本接口只调用一次。
- [x] 为默认智能及 0.25、0.5、1、2 倍加入窗口回归。断网后首次晚出咒效、后退再前进、逐帧、快速跳两次和临近结局时变速，核对最后请求胜出、播放位置、历史事件无补播及结局一次。先验证新增测试在当前代码下能检出缺口。
- [x] 点击先切回放面板再创建请求世代。离开后隔离迟到响应，素材请求随会话取消。复用已有整局预扫、规则校验及兼容逻辑，按 30 步分批让出浏览器。若终局重算造成明显主线程停顿，在准备期完成相同校验并复用结果。
- [x] 用既有媒体时间轴计算各速度的有限解码窗口。处理跳转、暂停、回放重开和切速，取消失效窗口。变速后的首段画面准备好再应用新速度。主动跳转从本地准备目标后按原播放操作恢复，跳转耗时独立记录。持续记录素材等待耗时，播放按原时钟、事件和音效顺序推进。
- [x] 跑定向回归并完成旧规则六咒和新规则三咒的短回放比对，形成回放本地检查点。

```powershell
node --test --test-concurrency=1 test/wizard-streamed-player.test.js test/wizard-replay-ui.test.js test/wizard-replay.test.js test/wizard-audio.test.js
```

## 任务 6　端到端验收与交付检查

**文件**　新增 `QA/巫师对决整局就绪_2026-12-02/browser.cjs` 与同目录中文 `README.md`，复用 `QA/巫师对决PC单一手绘_2026-11-28/browser.cjs` 及其普通页面测试服务。记录原始指标与版本摘要。

- [x] 先将新实机脚本对旧版执行。确认能区分首帧、真正可玩、局内等素材、帧间隔和玩家主动跳转。保留旧版断网会等图或失败的一次对照。
- [x] 使用最终加载器重建全部发布资源，检查六套索引、阶段包、四张大厅、新旧登记资源和预览图。以相同关键帧做 Chrome 画布逐像素对照，透明动作、同屏技能、守护兽、大厅、全屏和两方站位均在内。正式回退候选从当前生产提交恢复代码和资源索引。验证候选部署包实际包含四张大厅、全部登记资源和阶段包。
- [x] 从真实普通入口在桌面 Chrome 测首次空缓存、同页重开、普通与受限网络。记录点击到进度、首帧、100% 和首次响应。游客与有巫师的试玩、公开回放、脚本观战均覆盖。重点看加载失败时重试、切到其他面板、快速重开和两标签页并行。
- [x] 一显示「这局已准备好」就在测试浏览器断网，完成 900 步试玩、默认智能回放、固定 1 倍回放，再验证 2 倍、跳转和逐帧。覆盖规则 3 与历史规则 1、2，含守护兽和晚出咒。对照原对局结果和事件，核对零素材网络请求、零播放期素材等待和既有帧时间门槛。
- [x] 做同页三局离场和内存复验。受控丢失本地资源时验证报错与清理，重试恢复同一局。开场等待偏长时先核对请求次数和压缩字节；若往返占主导，候选可把同一动作的相邻帧按白名单和摘要包成不超现有单件额度的小块，再跑全套。任何整局流畅或资源额度不达标，留本地证据并继续定位。
- [x] 完成整仓、独立规则和差异检查，把通过值、失败项或跳过原因、退出回收结果和冷缓存等待记录到中文 QA。实际修改后另做完整代码复核及本地提交记录。

```powershell
node --test --test-concurrency=1
node test_rules.js
git diff --check
```

## 实施顺序

先做可单独核验的素材候选。随后打通素材枚举和本地存储，再依次接试玩、回放和观战。最后跑同一版代码和资源的整局断网及内存验收。开场等待以真实冷缓存测量为准，整局有素材停顿的候选不通过。
