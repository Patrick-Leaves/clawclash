# 囚徒困境移除实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **历史计划状态（2026-10-24 补记）**：本计划的代码/服务 A 阶段与真实在线数据/头像 B 阶段均已完成并复核；Gitee 现为主远程 `origin`，GitHub 仅为历史备份。生产 PM2 另已从 `cluster_mode` 修正为 `fork` 单进程。历史备份仍按范围保留，完整 P0 尚未整体关闭；当前部署命令以[更新部署上线指南](../../../GameDesign/部署运维/更新部署上线指南_v1.0.md)和[执行记录](../../../QA/囚徒移除本地执行记录_2026-10-19.md)为准。

**Goal:** 从在线产品、运行代码、接口、共享资产和在线业务数据中移除囚徒困境，同时保全账号、钳王争霸与象棋暗战。

**Architecture:** 分两阶段：A 先移除游戏服务和代码，保留历史数据并验证发布；B 再经具体影响确认，离线清理数据库和头像。启动迁移只保留保留游戏所需的兼容逻辑，不自动清理数据。部署脚本负责精确清理旧代码文件；独立中文工具负责数据盘点、备份核对、清理与中断恢复，两者不能混用回退资产。

**Tech Stack:** Node.js ≥22、CommonJS、内置 `node:sqlite` / `node:test` / `fs` / `crypto`；不新增第三方依赖。开发与本地演练在 Windows，正式部署在既有 Linux/宝塔/PM2 单主进程环境。

**Spec:** [囚徒困境移除说明](../../../GameDesign/平台工程/囚徒困境移除说明_2026-10-15.md)，特别是本次复查补充的第九节；部署继续遵循[更新部署上线指南](../../../GameDesign/部署运维/更新部署上线指南_v1.0.md)。

## Global Constraints

- 规划时基线：`655a25b`；当时本地 `main` 比本地记录的 `origin/main` 多一个文档提交，最近有记录的生产版本为 `b78b9f1`。这些是历史快照，不是当前值；当前远程与生产状态见上述补记。
- 授权更新：用户随后明确要求“按计划执行”。本地 Tasks 1–4 的实现、验证与计划内检查点提交在授权范围内；推送、生产部署及真实数据清理仍须分别说明后果并确认。
- 目标注册表和 `/api/games` 顺序精确为 `['clawclash', 'darkchess']`；`/api/me.players` 仅这两键。每账号每游戏仍各一名选手，不重排 ID、不重置 RP。
- 旧游戏 GET/POST 页面、接口、指南及源站专属资产为 404，不跳去其他游戏；OPTIONS 沿用平台全局 204。旧密钥调用保留游戏的 Agent 接口为 401。
- 保留单 Web/DB 主进程；保留结算锁与锁内重读、哈希对前 10 场计分、runner 权限与隔离、现有两棋类规则/时限。通用 `ext/blob` 不随游戏删除。
- A 阶段不删除数据库记录/旧表/用户头像；B 阶段不在 `db.js` 启动路径中自动执行。实际数据数量、备份和确认记录齐全后才允许 B 阶段。
- 生产一致备份仍用 `node /root/backup.js`；`/root/backup/`、密钥、网络/防火墙和 PM2 实例数不在删除范围。生产代码从 Gitee 镜像读取指定提交并生成 ZIP，再交给 `deploy.js` 更新。
- 本地全部操作使用临时库/假应用目录；不通过 `require('./db')` 读取真实开发库做盘点。生产盘点仅输出计数与摘要，不输出邮箱、密码、令牌、代码正文。

## Review Focus

1. 删除目录后仍被共享 bundle 读取，导致冷启动失败：Task 1 测真实服务和两个浏览器包，不只测注册表。
2. 老版本/半迁移数据库启动后丢失保留资产或复活囚徒：Task 1 覆盖旧库、统一库、重启；Task 2 覆盖清理后再次启动。
3. 过期盘点、同 ID 跨游戏资产、被共享的头像和中断：Task 2 在事务内重检目标摘要，核对保留资产摘要与文件引用，测试事务失败/进程中断恢复。
4. 路径越界、符号链接、解压残留及回退只恢复代码：Task 3 只删除十个确切旧文件，拒绝异常路径并演练失败还原；数据/头像另由 Task 6 处理。
5. 老页面/书签/密钥或缓存仍能使用游戏：Task 1 覆盖旧请求、旧 hash 和旧密钥；Tasks 5–6 从源站及浏览器复验，承认已下载缓存不能收回。

## 复查结论与方案选择

原说明方向完整，但缺少可直接实施的旧库处理、中断恢复与部署回退细节，且“仅删注册表会启动失败”因果不准确；已在说明中纠正。核对依据：`server.js:38–45` 显式读囚徒文件；`db.js:139–218` 重命名/导入旧囚徒表；`deploy.js:169–203` 排除数据库和头像，`rollback()` / `main()` 的演练分支跳过回退和健康检查。

选择两阶段方案。只隐藏入口会保留 API/代码/数据，达不到移除目标；把删除数据塞进第一次启动会在普通启动时造成不可逆损失。两阶段可以先交付一个独立可用、可回退的两游戏版本，再完成经确认的数据清理。它们存在先后依赖，用同一份计划跟踪，不作为两个互不相关的项目。

## 文件结构与责任

| 位置 | 责任与变更 |
|---|---|
| `games/registry.js`、`server.js`、`public/platform.js`、`public/style.css` | 移除登记、共享打包段、海报/样式及过期文案；核对模板，无引用就不改模板 |
| `games/prisoner/` | 删除下面列出的十个已跟踪文件 |
| `db.js` | 删除囚徒迁移导入与重命名条目，保留其他迁移，不添加自动数据删除 |
| `games/clawclash/engine/engine_quota.js` | 仅移除指向囚徒实现的注释，算法不动 |
| `test/api.e2e.test.js`、`test/migration.e2e.test.js`、`test/browser-bundles.test.js`、`test/registration-ui.test.js`、`test/execpool.test.js` | 两游戏回归、退出行为和兼容证据；替换第二游戏覆盖，不能只删测试 |
| Create `test/fixtures/prisoner-retired-routes.json` | 保存退出前方法/具体路径清单，避免源目录删除后漏测别名 |
| Create `scripts/lib/prisoner-retirement.js` | 数据/文件盘点、事务清理、恢复记录；禁止导入 Web/DB 主模块 |
| Create `scripts/retire-prisoner.js` | 中文命令行入口，默认只读，明确展示损失并要求输入确认；输出私有报告 |
| Create `test/prisoner-retirement.test.js` | 在临时库与临时头像目录验证数据安全、幂等和恢复 |
| Modify `deploy.js`; Create `deploy-retired-prisoner.json`, `test/deploy-retirement.test.js` | 版本专属精确旧文件清单、部署清理、健康判定与可验证回退 |
| README、AGENTS、GameDesign 总索引/移除说明、QA 和部署运维文档 | 随真实阶段更新状态与运行方式，历史记录不改写为新通过结果 |

十个删除目标：`games/prisoner/index.js`、`server.js`、`guide.js`、`engine/engine.js`、`engine/rules.js`、`engine/sandbox.js`、`engine/smoke.js`、`engine/training_bots.js`、`public/app.js`、`public/panel.html`；后九项路径均相对 `games/prisoner/`。执行时用 `git ls-files games/prisoner` 复核；有增量先更新清单，不能递归猜删。

## Task 1：交付本地可运行的两游戏版本

**Files:** 上表现有运行代码、五份既有测试，以及 `test/fixtures/prisoner-retired-routes.json`。
**Interfaces:** 保留现有路由/manifest/gameStore 接口；暗棋策略脚本用 `onTurn(me, opponent, game)` 返回 `game.legalActions[0]`。执行池对 `run('prisoner', 'smoke', {}, owner)` 按既有“未注册的执行任务”错误拒绝。

- [x] **Step 1：先增加/改写失败测试。** 在现有临时服务器测试内断言以下结果，并保存旧路由清单。增加旧密钥夹具但不打印密钥；保留钳王并发/计分/回滚用例，用暗棋代替囚徒承担第二游戏建号、提交、挑战、战报及跨游戏隔离覆盖。

```js
assert.deepEqual(games.map(g => g.id), ['clawclash', 'darkchess']);
assert.deepEqual(Object.keys(me.players), ['clawclash', 'darkchess']);
assert.equal(me.players.darkchess, null); // 只创建了钳王选手的账号
assert.equal(oldRoute.status, 404);       // 清单逐项，无重定向
assert.equal(oldKeyOnClaw.status, 401);
assert.equal(oldKeyOnDark.status, 401);
```

  旧路由固定方法及具体路径见文末表；匿名、已有 Cookie、旧囚徒 Key 均验。GET 加查询串、POST 正常 JSON 仍须 404；另断言 OPTIONS 204。直接 `/g/prisoner`、带尾斜线页面、旧 panel/app 地址为 404；`/#/g/prisoner/mybot` 首页启动后不调用 `location.replace` 跳旧游戏。

  浏览器测试用真实服务返回的 `/game-rules.js`、`/builtin-bots.js`、`/darkchess-bots.js` 在全新 VM 上下文执行，保留 `ClawTraining.getTrainingBot` / `ClawBuiltins.findBuiltin` / `DarkchessTraining.getTrainingBot` 可用，`PdRules` / `PdTraining` 不存在；不要继续手拼与服务端可能分叉的测试包。注册 UI 夹具改为钳王/暗棋，覆盖两款“我的”页与原有异步注册用例。

  迁移测试保留钳王旧库的 ID/密钥/版本/RP/哈希窗口/战报与 `matches.battle_id` 链接证据；增加统一库夹具含两款保留游戏的选手/代码/战报/暗棋私有表。旧 `prisoner_*` 不自动导入/删除；已有 `legacy_prisoner_*` 和统一表囚徒行不自动删除。重启后保留资产逐字段一致。
- [x] **Step 2：观察目标失败。** 运行 `node --test --test-concurrency=1 test/api.e2e.test.js test/migration.e2e.test.js test/browser-bundles.test.js test/registration-ui.test.js test/execpool.test.js`。应因仍有三游戏/旧路径成功/旧包含 Pd/旧迁移导入而失败；导入错误或环境失败不算有效反例。
- [x] **Step 3：最小实现。** 原子处理注册表与共享包读取，再删除十个源文件；清除囚徒海报、`.pd-*` 专属样式和字段示例，保留通用组件。`db.js` 移除五组囚徒重命名条目及导入分支，保留账号/P3 钳王迁移；无 SQL DELETE/DROP 囚徒数据。指南引用检查若仍无命中，就只删除囚徒指南，不改两款指南/公共指南。删注释引用但不改钳王随机算法。
- [x] **Step 4：同组测试全部通过，再跑 `node --test --test-concurrency=1` 与 `npm.cmd run test:rules`。** 验证冷启动、两款资源实际加载、真实暗棋烟雾/挑战。对源代码剩余 `prisoner` 命中逐项解释，只允许退出工具/测试夹具/删除清单或明确历史兼容说明，不残留可工作的游戏模块。
- [x] **Step 5：检查 diff 后提交一个本地代码检查点。** 建议提交信息：`feat: 移除囚徒服务并保留两游戏兼容与回归覆盖`。执行阶段的提交需在用户授权范围内；未获授权只保留工作区供审阅，不推送、不部署。

## Task 2：制作独立、默认只读的数据退场工具

**Files:** Create `scripts/lib/prisoner-retirement.js`, `scripts/retire-prisoner.js`, `test/prisoner-retirement.test.js`；补 `test/migration.e2e.test.js` 的清理后重启反例。
**Interfaces:** 核心导出以下同步操作；输入路径全为绝对路径，测试通过参数注入临时目录。

- `inspectRetirement({dbPath, avatarDir}) -> Report`：`Report` 含 `format:1`、`target:'prisoner'`、各表计数、确切旧表列表、头像相对路径/文件哈希、`targetDigest`、`keptDigest`、`reportId` 和阻止清理的 `unknowns[]`，不含用户字段值。
- `applyRetirement({dbPath, avatarDir, backupDir, report, backupProof, confirmedReportId}) -> {status:'applied'|'unchanged', journalPath}`：只接受目标报告及可校验的一致备份证明；不在报告内的对象不处理。
- `recoverRetirement({dbPath, avatarDir, backupDir, journalPath}) -> {status}`：根据日志与数据库事务凭据恢复未提交操作，或确认已提交结果；不能只凭日志最后一行猜测数据库是否提交。

`Report.counts` 的五个键与统一表名一致，只计囚徒；`files[]` 每项为 `{relativePath, sha256, approved}`。`backupProof` 为 `{dbBackupPath, dbSha256, integrity:'ok', targetDigest, keptDigest}`；apply 重新打开备份只读核验内容与文件哈希，必须匹配停服后的当前库，不能只信传入的 `ok`。`reportId` 为报告规范序列化后计算的 SHA-256，包含目标、路径、目标/保留摘要和批准文件清单；确认 ID 不匹配即中止。

- [x] **Step 1：添加失败测试。** 固定构造三个游戏共用数字 ID=1、共享账号、两种旧表命名、囚徒专属头像与被保留选手引用的文件。断言 inspect 不改变行/表/文件且不输出敏感值；默认 CLI 只报告。apply 后五张统一表的囚徒行数全为 0、被批准的旧囚徒表不再存在，账号/两保留游戏/私有棋谱的完整摘要一致；再次 apply 为 `unchanged`。

```js
assert.equal(after.counts.players, 0); // Report.counts 只统计 prisoner
assert.equal(after.keptDigest, before.keptDigest);
assert.equal(second.status, 'unchanged');
assert.throws(() => applyRetirement(staleReportArgs), /盘点已变化/);
```

  另测目标数据变更、错误数据库/备份、未知 schema、清理中 SQL 错误、头像转移失败、路径越界/符号链接、孤立 `p123.jpg`、被保留游戏共用的头像、DB 提交前/后各一次模拟中断；危险或不明资产必须阻止执行，不能用文件名前缀直接删除。模拟中断后实际重启恢复流程，而非只断言抛错。
- [x] **Step 2：运行 `node --test --test-concurrency=1 test/prisoner-retirement.test.js`，确认新接口缺失/目标行为未实现导致失败。**
- [x] **Step 3：实现三个核心接口与中文 CLI。** inspect 使用 `new DatabaseSync(dbPath, {readOnly:true})` 且先确认文件存在；禁止加载 `db.js` 或自动建库/迁移。apply 仅接受已升级的统一 schema，旧格式可盘点但须先在副本用 Task 1 版本演练迁移。

  五个统一表固定为 `players`、`player_api_keys`、`player_code_versions`、`battles`、`hash_pairs`；DELETE 全带 `game_id='prisoner'`。旧表仅允许 `prisoner_` / `legacy_prisoner_` 加 `bots/api_keys/code_versions/battles/hash_pair_scores` 这十个确切名字；遇保留表引用它们的外键即中止。按依赖子表→父表处理，保留 FK 检查，禁止禁用约束以绕过错误。通用表/列和 `sqlite_sequence` 不重置。

  实际 avatar 引用先盘点，孤立但符合 `^p[0-9]+\.(png|jpg)$` 的文件列为待核对象，未纳入人工批准清单不清理。任何保留游戏引用、非普通文件、越界路径或未知囚徒表进入 `unknowns[]` 并阻止 apply。

  正式 apply 要求停服后的一致备份；`BEGIN IMMEDIATE` 后重新核对目标摘要，在锁内记录保留资产摘要。按稳定主键排序计算摘要，Buffer 内容也纳入；摘要过程不向报告写出账号/代码/密钥值。经批准的头像先复制到站外可访问范围之外的本次备份子目录，验证哈希后移除原件；每个动作之前写可恢复日志。DB 删除与 `schema_migrations` 的 `retire_prisoner_v1:<reportId>` 凭据同一事务提交；失败回滚并恢复头像，重复/中断时依据凭据恢复，不生成“假成功”。同一报告重放时，若凭据已存在且目标/原头像均已清空，返回 `unchanged`；不把它误判为过期报告。不触碰历史备份。

  CLI 默认 inspect，apply 展示具体计数、头像数、备份位置及恢复边界，要求输入“删除囚徒历史数据”；不提供静默跳过确认选项。报告/日志放私有备份目录，不写入仓库或公开文档。函数测试可注入故障点；runner 不引用这些脚本。
- [x] **Step 4：同组通过后运行 `node --test --test-concurrency=1 test/prisoner-retirement.test.js test/migration.e2e.test.js`。** 验证旧库迁移→清理→启动/重启，囚徒不会重新导入；备份副本能够恢复被清理的 DB 和头像。恢复测试只用临时库。
- [x] **Step 5：本地检查点。** 建议提交信息：`feat: 增加囚徒历史数据盘点与离线清理工具`；授权与发布边界同 Task 1。

## Task 3：让标准部署支持精确删除旧代码并可回退

**Files:** Modify `deploy.js`; Create `deploy-retired-prisoner.json`, `test/deploy-retirement.test.js`；同步 AGENTS 与部署指南中工具流程变化。
**Interfaces:** manifest 为 `{format:1, gameId:'prisoner', files:string[]}`，仅含上列十个仓库相对文件路径。`validateRetiredFiles(appDir, files) -> absolutePaths` 验证范围；`removeRetiredFiles(appDir, files)` 删除已有普通文件，缺失为幂等跳过。部署模块导入无副作用，CLI 由 `require.main === module` 启动。

- [x] **Step 1：添加失败测试。** 临时旧应用目录含囚徒十文件、两保留游戏、密钥/库和头像；新包不含十文件但含删除 manifest。断言预检只读；停服/备份后只删十文件；缺失文件可重复执行；`../`、绝对路径、数据库/头像/保留代码、父目录符号链接、非普通文件均拒绝。注入第三个文件删除失败与新版健康检查失败，两次均必须从真实回退 tar 还原旧十文件，密钥/库/头像字节不变。
- [x] **Step 2：运行 `node --test --test-concurrency=1 test/deploy-retirement.test.js`，观察旧脚本不清残留/不支持测试接口等目标失败。**
- [x] **Step 3：实现最小部署变更。** 因启动前只解压了 `deploy.js`，预检须从 zip 用 `unzip -p` 读取并验证 manifest，不能依赖尚未覆盖进应用目录的新 helper。核对 manifest 与新包、版本差异清单一致，新包若仍含待删文件就拒绝。绝对目标及所有父级经 `realpath/lstat` 验证在应用目录内；仅逐文件删除，不递归删目录、不用 wildcard。

  流程固定为：预检→既有 DB/密钥/代码备份→停服→覆盖→精确清理→启动→健康检查。文件清理后只对已确认为空的 `games/prisoner/public`、`engine`、根目录逐级 `rmdir`；额外未知文件须中止并回退，不递归删除。回退 tar 已含旧代码，清理或健康失败恢复旧文件后再启旧服务。A 阶段从不调用数据清理工具。

  新版体检除原指南检查外，解析 `/api/games` 并断言精确两项及顺序，至少检查 `/g/prisoner`、`/api/leaderboard/prisoner`、`/agent-guide-prisoner` 为 404。回退体检允许旧版三游戏，不能用新目标误判回退失败。原指南标记只作既有行为检查，不能单独宣告移除成功。

  `CC_DRY_RUN=1` 只在假目录实际执行覆盖/文件清理与 tar 还原；跳过 PM2/外网。给健康检查和故障注入最小测试接口，使 Task 3 测试能真正走到失败还原；不得把“跳过回退”当成演练成功。
- [x] **Step 4：测试通过后，用临时旧应用、临时备份目录和新 zip 完整演练成功及失败回退。** `node --test --test-concurrency=1 test/deploy-retirement.test.js` 全过，留存覆盖/清理/还原证据；假目录必须与真实工作区、生产目录不同。两系统路径约束都测；Linux 的实际 PM2/反代状态仍待 Task 5 验收。
- [x] **Step 5：本地检查点。** 建议提交信息：`feat: 部署时精确清理囚徒旧文件并验证回退`；不推送/上线。

## Task 4：发布前回归与说明收口

**Files:** 相关测试、README、AGENTS、QA/README、移除说明、部署/运维指南、本计划执行记录。
**Interfaces:** Tasks 1–3 的已验证版本与私有演练记录；不把工具单元测试冒充生产数据已清理。

- [x] 运行 `node --test --test-concurrency=1`、`npm.cmd run test:rules`、`git diff --check`，记录真实测试数量/失败项，旧 218 项不得照抄成新通过数。
- [ ] 用临时库和实际浏览器完成平台/钳王/暗棋三份现行 QA 的全部 P0；覆盖桌面/窄屏的首页、侧栏、注册守卫、试玩、挑战和回放。不会执行的项保持未勾选，不能以源码搜索替代浏览器行为。
- [x] 复核所有非历史 `prisoner` 引用、markdown 本地链接及 `RM-PD` 对照；只读原始报告保留原文。把“未改代码”改成实际本地状态，保留“未上线/数据未清理”，更新工具用法和默认只读说明。
- [x] 审查整个分支：是否误删通用能力、降级隔离、弱化原测试、自动删数据；由未参与实现的复核者再看一遍。发现问题按所属任务修复后只重跑受影响检查及最终必要全量。
- [ ] 准备可供用户审阅的版本差异、精确删除清单、回退演练结果；推送和部署仍需该次授权。具体包名由最终提交号生成，不在计划里虚构。

## Task 5：A 阶段上线——游戏服务退出，数据仍保留

**Files:** 经确认的发布包、`deploy-retired-prisoner.json`、部署记录/QA 状态；不手改服务器源码。
**Interfaces:** Task 4 通过的代码与演练证据；用户该次推送/部署及十个代码文件删除的明确授权。若未授权，停在准备完成状态。

- [x] 先只读确认线上版本、PM2 单实例、运行环境与访问基线；不操作网络/防火墙/系统服务。与用户说明本次会短暂停服，实际窗口以演练为依据，不能沿用旧部署的“约 5 秒”保证。后续发现并修正了 PM2 原为 `cluster_mode` 的问题。
- [x] 按标准流程打包、检查 zip 完整性和禁入项，确认待删文件不在新包、manifest 精确；用户通过宝塔上传并执行为本次包生成的完整部署命令。
- [x] 核对脚本体检与服务器旧文件清理结果；从外网独立确认两游戏清单、旧路径 404、两游戏资源/指南正常。登录态与完整业务 P0 使用用户授权的测试账号；无授权则记录待验收。
- [x] 检查真实浏览器的两张游戏卡、侧栏、旧书签与关键功能；强制刷新排除缓存。阶段 A 不核销数据/头像项，即使旧头像仍能从历史地址访问，也如实登记。
- [x] 补部署版本/时间/备份位置/验证证据，状态写“囚徒服务已移除，历史数据待清理”；`RM-PD-04` 保持未关闭。失败按已演练代码回退，用户数据原样保留；不得临时改走启动清库。后续 B 阶段已补记关闭 `RM-PD-04`。

## Task 6：B 阶段确认并清理历史数据/头像

**Files:** 线上业务库、经批准的囚徒头像、私有备份/报告；公开文档只记摘要与结果，不记用户字段值。
**Interfaces:** Task 2 工具、Task 5 已稳定的两游戏服务；用户对盘点具体损失与停机窗口的另一次明确同意。仅“同意计划”不算这一项同意。

- [x] 用 inspect 只读盘点，向用户说明会删除多少选手、密钥、脚本版本、战报/哈希记录、旧表和头像，哪些无法自动归属；先解决 `unknowns[]`。证明所有账号和两款游戏被排除，说明历史备份保留与缓存/物理擦除边界，再等明确同意。
- [x] 在低峰且双方在线时维护停服，确认主进程不再写库；再用 `node /root/backup.js` 生成最终一致备份，验证 integrity 和恢复可用。核对目标摘要与获批报告一致；变动则中止并重新盘点确认。保留游戏的停服前最后状态也必须被备份覆盖。
- [x] 运行中文 apply，核对本次备份证明与报告，输入具体确认语。数据库与头像分别按 Task 2 协议处理；任何未知对象/中断先 recover，不手写 DELETE 或手删文件绕过工具。
- [x] 停服状态下核对五表目标计数为 0、批准的旧表不存在、批准的原头像地址源文件不存在，账号/两保留游戏摘要一致、`PRAGMA integrity_check` 为 `ok` 且 `foreign_key_check` 无新增异常；二次检查为无事可做。重新启动确认不复活囚徒数据，两款保留游戏可用。
- [x] 停服核验失败时，保持停服，按本次已演练备份恢复 DB/头像，再启动 Task 5 的两游戏代码；此时无维护窗口内的新业务写入。恢复会带回历史囚徒数据，应记“数据清理未完成”，不能用代码回退包声称恢复成功。停服核验通过后才重启接流量；**重启后若发现问题，先只读排查并盘点新增写入，不自动拿旧备份覆盖整库，确需恢复须另评估数据损失并取得授权。** 本次生产执行未触发失败恢复，恢复路径由既有临时库测试覆盖。
- [x] 记录真实清理范围、事务结果、恢复点及外网/浏览器复验。只在全部 `RM-PD-01`～`08` 都有证据时写“彻底移除完成”；保留 `/root/backup/` 中的后悔药。

## 旧路由测试清单的构成

以下 22 项均有规范和 legacy 两条，版本号/选手 ID 取 1，match URL 取 `aabbccdd11223344`，构成 44 个请求。由 `platform/routes_game.js` 与旧 `games/prisoner/server.js` 对照得出；写入测试 fixture 时每条保留方法和完整路径。

| 方法 | 规范路径 | legacy 路径 |
|---|---|---|
| POST | `/api/games/prisoner/create` | `/api/prisoner/create` |
| GET | `/api/games/prisoner/name-check` | `/api/prisoner/name-check` |
| POST | `/api/games/prisoner/me/avatar` | `/api/prisoner/me/avatar` |
| POST | `/api/games/prisoner/me/avatar/preset` | `/api/prisoner/me/avatar/preset` |
| GET | `/api/games/prisoner/me` | `/api/prisoner/me` |
| GET | `/api/games/prisoner/me/prompt` | `/api/prisoner/me/prompt` |
| POST | `/api/games/prisoner/me/rotate-key` | `/api/prisoner/me/rotate-key` |
| GET | `/api/games/prisoner/me/versions` | `/api/prisoner/me/versions` |
| GET | `/api/games/prisoner/me/version/1` | `/api/prisoner/me/version/1` |
| GET | `/api/games/prisoner/me/matches` | `/api/prisoner/me/matches` |
| GET | `/api/games/prisoner/agent/info` | `/api/agent/prisoner/info` |
| POST | `/api/games/prisoner/agent/code/submit` | `/api/agent/prisoner/code/submit` |
| POST | `/api/games/prisoner/agent/code/revert` | `/api/agent/prisoner/code/revert` |
| GET | `/api/games/prisoner/agent/code/versions` | `/api/agent/prisoner/code/versions` |
| POST | `/api/games/prisoner/agent/challenge` | `/api/agent/prisoner/challenge` |
| GET | `/api/games/prisoner/agent/matches` | `/api/agent/prisoner/matches` |
| GET | `/api/games/prisoner/agent/opponents/1/matches` | `/api/agent/prisoner-opponents/1/matches` |
| GET | `/api/games/prisoner/leaderboard` | `/api/leaderboard/prisoner` |
| GET | `/api/games/prisoner/players/1/public` | `/api/prisoners/1/public` |
| GET | `/api/games/prisoner/players/1/matches/public` | `/api/prisoners/1/matches/public` |
| GET | `/api/games/prisoner/match/aabbccdd11223344` | `/api/match/prisoner/aabbccdd11223344` |
| GET | `/games/prisoner/agent-guide` | `/agent-guide-prisoner` |

另有 GET `/api/prisoner/meta`、GET `/api/prisoner/opponents`、POST `/api/prisoner/play`，合计 47 个业务/指南请求；再加两个页面和两个前端资产请求为 51 项。GET/POST 方法反查、查询串、Cookie/旧 Key、OPTIONS 和书签测试是额外组合，不混用这个基数。

## Spec 覆盖与执行交接

| 验收编号 | 所属任务 | 不能省略的现场证据 |
|---|---|---|
| RM-PD-01 | 1、4、5 | 实际页面/游戏清单/登录摘要两款 |
| RM-PD-02 | 1、5 | 47 个旧请求及旧 Key/书签/源站状态 |
| RM-PD-03 | 1、3、5 | 无源目录时冷启动、实际包、旧文件清单 |
| RM-PD-04 | 2、6 | 具体授权、备份恢复、目标归零与保留摘要 |
| RM-PD-05 | 1–4、5 | 新测试数量、独立规则测试、三份现行 QA 的 P0 |
| RM-PD-06 | 3、5、6 | 服务器代码残留清理与头像另行处理 |
| RM-PD-07 | 4–6 | 浏览器及经授权账号的两游戏完整链路 |
| RM-PD-08 | 4–6 | 每阶段版本/数据/回退/未关闭项分别记账 |

自查要求：接口名与 Task 2/3 一致；五个 Review Focus 均已分配测试；不得把计划中尚未创建的测试/工具写成现有能力。计划内生产命令需等实际代码包/报告确定后生成，此处不提供可误执行的占位删除命令。

推荐后续由本会话顺序执行 Tasks 1–4，再做独立复核；文件删除、迁移测试与部署回退互相依赖，顺序集成更便于保住完整状态。也可选择逐任务由子代理实现并分别复核，独立检查更多、上下文成本更高。**用户已选择按计划执行，采用本会话顺序实施。前三任务已本地完成；Task 4 完整 P0 未全部关闭。上句“Tasks 5–6 未执行”是计划交接时的历史状态，后续两项均已执行，见文末执行状态。**


## 执行状态（2026-10-19）

- Task 1：本地完成，检查点 `f571174`。
- Task 2：本地完成，检查点 `d138342`；后续复核补充备份文件身份核对、提交前目标归零、旧表逐表计数。
- Task 3：本地完成，检查点 `8cabff5`；后续复核修正真实游戏清单响应格式，新增真实临时服务集成检查；修正检查点 `48c0134`。
- Task 4：自动回归、主要桌面/窄屏链路与独立复核已进行；文档更新，完整 P0 未关闭，保持进行中。
- 2026-10-24（部署前准备快照）：基于 `353f6ca` 生成发布包并在独立假目录完成预检/解压/精确清理演练；该条只记录当时的部署准备阶段。
- 2026-10-24（后续完成）：`1594e92` 已推送到 Gitee 主远程并部署到生产；脚本自检、外网真实浏览器和代表性旧入口 404 核验通过。
- Tasks 5–6：均已完成。Task 5 于 2026-10-24 完成生产部署；Task 6 于同日完成停服备份、在线数据/头像清理、重启复核和外网旧入口核验。

详细证据和未关闭项见[执行记录](../../../QA/囚徒移除本地执行记录_2026-10-19.md)，不能把本地通过写成整体移除完成。
