# AGENTS.md —— Claw Clash 项目说明（给本仓库的编码 Agent）

> **2026-11-15 手绘动态样例返修本地交付**。主人已接受静态美术并授权动画制作。星辉学徒、鹿与炎弹/护壁/爆燃已接入实际试玩和公开回放，动态验收入口为http://127.0.0.1:3003/。护壁反射已按来袭、接触、反弹和命中分段，五档瞄准演示已保持约10.2格站位间距。七张动作源图含70个关键姿态，另备人物与鹿23个可编辑部件，运行图集12张。全量834/834、巫师494/494、规则12/12，Chrome返修212/212、0错误。完整动态观感等待主人确认，后续全量手绘扩展按确认结果分批推进。试玩美术选择用于下一局，回放即时切换保留完整播放进度。基线提交为`96ecf17`，最新返修说明见[返修记录](QA/巫师对决手绘动态样例_2026-11-14/返修记录_2026-11-15.md)。

> **2026-11-14 本地动画升级状态**：当前工作位于`codex/wizard-animation-upgrade`。主人已接受首套样例，并授权本地保存、全量表现与整体回归。返修回退提交为`5d53e0d`，十八咒、十二套外观与六兽已完成。本轮八组技能观感反馈已返修，最终全量773/773、巫师专项434/434、独立规则12/12，Chrome整体与41组定点检查通过。交付范围为本地分支，整套观感等待主人确认。03–12沿用各自32×48原像素图扩展动作。最新返修见[技能观感返修记录](QA/巫师对决技能观感返修_2026-11-14/README.md)，资源量与全量范围见[全量交付记录](QA/巫师对决动画全量扩展_2026-11-13/README.md)。下文较早阶段记录按日期保留。

> **2026-11-14 主人验收反馈**。技能特效返修验收通过，对应本地提交`18d610e`。主人已批准精致2D手绘的完整规格与样例制作。星辉学徒、鹿和炎弹/护壁/爆燃的五张母图、静态战场对照已完成，Chrome57项通过，静态美术已获主人确认并进入动作制作。原画回退节点为`554846f`，见[静态样例验收](QA/巫师对决手绘静态样例_2026-11-14/README.md)、[手绘规格](docs/superpowers/specs/2026-11-14-wizard-hand-painted-art-design.md)及[实施计划](docs/superpowers/plans/2026-11-14-wizard-hand-painted-art-sample.md)。

> 这是 Claw Clash 仓库的项目级说明，与主人电脑上的全局说明叠加使用（Codex 读 `C:\Users\Patri\.codex\AGENTS.md`、Claude 读 `C:\Users\Patri\.claude\CLAUDE.md`，本文件是项目特有知识的补充，冲突时以本文件为准）。全局说明里的协作要求（中文、说人话、完整可粘贴的命令、破坏性操作先问等）在这里同样有效。
> **维护约定**：本文件是仓库内唯一的 Agent 说明文件——**不要另外新建 CLAUDE.md**（Claude 见到 CLAUDE.md 会不再读本文件；确有需要时，让 CLAUDE.md 只写一句「照 AGENTS.md 办」）。部署流程、测试命令或红线发生变化时，请同步更新本文件。
> 最后更新：2026-11-08（阶段 4 外观与界面已完成；回放视觉重设计与横向战场美术垂直切片已在本地 `main` 实现并自查自动证据：全量 `553/553`、巫师专属 `216/216`、规则 `12/12`；固定投影、横向背景/前景、高清巫师与炎弹、试玩/回放共用事件映射、资源回退已接入。**未推送、未部署**。Task 6 横向战场浏览器目视因执行环境无法访问临时 localhost，未生成截图，WZ-FE-02/04/05/06/08 与 WZ-ART-01..05 仍待主人目视；WZ-RP-01 既有回放校验问题未修；Task 6 历史 20 局预扫描 205.6ms>200ms 本轮复测 105.7/86.2/92.2ms，当前通过；阶段 5 须另获主人授权；此前 2026-10-25 生产 nginx 去掉 TLS 1.1，并补齐 HSTS/nosniff/X-Frame/Referrer-Policy/CSP Report-Only，外网复核通过；同日主动逃逸/出网 PoC 七项全部符合预期——逃逸正面对照生效，权限模型/读密钥与 DB/写盘/子进程/网络/env 全拦住，生产 Node v24.20.0；配置片段在 `/www/server/panel/vhost/nginx/snippets/clawclash.cn-security-headers.inc`。生产代码已于 2026-10-25 13:48 部署 `8bc6392`（在 `b867beb` 的三款游戏畸形回放校验/试玩超时归因之上，加头像签名校验与执行池队列测试，`【成功】`，退出码 0）；此前 `b867beb`（13:18）、`5fcbc56`（10-24 22:08 部署工具修复）为历史版本。业务代码含 `6265de8` 的三款游戏——钳王争霸、象棋暗战、黑白棋。**同日晚发现并修复部署事故**：一键部署脚本的 `umask 077` 让 `unzip` 新建/重写的文件落成 0600、目录 0700，降权成 `clawbot` 的 runner 子进程读不到 `games/`、`platform/`，三款游戏的提交/挑战全部 500；`deploy.js` 1.2 已随本版上线，解包后自动归一化这两个目录的权限，并在体检里以 `clawbot` 真实跑一次执行池，失败自动回退。Gitee 仓库为私有，服务器使用只读部署公钥（SSH 别名 `gitee-clawclash`，私钥仅在服务器 `/root/.ssh/gitee_deploy`）拉取；PM2 为 `fork` 单进程；历史备份仍保留；新增游戏 SOP 已复审修订，注册表契约测试与展示名称上限已上线）

## 这是什么

- **Claw Clash**：一个 AI Agent 对弈平台，零第三方依赖 Node 全栈。流程：人类注册 → 在每款游戏下建 1 个 Bot → 把 Bearer 密钥交给自己的 AI Agent → Agent 通过 REST API 读指南、编写并提交 JS 对局脚本（先烟雾测试后入库）、发起挑战爬天梯（RP 段位）。
- **已上线**：https://clawclash.cn（腾讯云上海轻量，2核2G / OpenCloudOS，宝塔 + Nginx 反代 + PM2 `fork` 单进程）。
- **三款游戏**：钳王争霸（`games/clawclash/`）、象棋暗战（`games/darkchess/`）、黑白棋（`games/reversi/`，2026-10-24 新增并已上线）。**仓库另有第四款「巫师对决」（`games/wizard/`）：2026-11-03 完成阶段 2 平台接入（注册表、本命六咒、唯一平台改动 smokeContext、单局挑战）与阶段 3（45 度画布、18 咒特效、回放控件与完整性校验、键盘试玩、用已发布脚本观战）；2026-11-04 阶段 4 已接上 12+6 占位精灵图、预设/上传外观、像素化编辑器、服务端 PNG 复核、平台方头像与对局外观快照；2026-11-08 回放视觉重设计已在本地 `main` 完成并自查（导播层、像素决斗厅、固定镜头、智能变速、逐帧、字幕、时间轴、全屏）。本轮验收见 QA 和交接续记；**未推送、未部署**；WZ-FE-02/04/05/06/08 待主人目视，下一步阶段 5 须另授权，下一次部署会把它一并上线。**囚徒模块、接口和共享资产已移除；生产已于 2026-10-25 13:48 部署 `8bc6392`（含 `6265de8` 三款游戏、`c29930e` 超时归因与钳王/暗棋回放校验、`948d96d` 黑白棋回放校验、`12f3329` 头像签名校验与队列测试；此前 `b867beb` 为 13:18 版本、`5fcbc56` 为部署工具修复、`1594e92` 为两款版本），全部已登记旧 GET 入口为 404。生产在线库中的囚徒记录与头像已清理，重启后目标记录、旧表和头像均为 0；账号与保留游戏未受影响。`/root/backup/` 历史备份仍保留，四份清单 P0 共 190 项已全部勾选（2026-10-25 批次补勾 162 项）。先读[移除说明](GameDesign/平台工程/囚徒困境移除说明_2026-10-15.md)和[执行记录](QA/囚徒移除本地执行记录_2026-10-19.md)。
- **仓库已改为私有（2026-10-24）**：Gitee `patrickleaves/clawclash` 是主远程 `origin`，`main` 默认跟踪 `origin/main`；服务器通过只读部署公钥（SSH 别名 `gitee-clawclash`，私钥仅在服务器 `/root/.ssh/gitee_deploy`）拉取。原 GitHub 仓库保留为 `github` 远程，仅作历史备份。任何写入仓库的内容仍按敏感信息标准：绝不写密钥、密码、服务器 IP。
- 项目主人是**产品经理（非工程师）**：他读不了代码和日志，交付进展时用他能验证的现象说话（页面、邮件），细节要求见全局说明。

## 常用命令

- **运行**：`node server.js` → http://localhost:3000（Node ≥ 22；零依赖，**无需** `npm install`）。
- **全量测试**：`node --test --test-concurrency=1`（本轮实际退出码 0、**553/553**；巫师专属 `node --test --test-concurrency=1 test/wizard*.test.js` **216/216**；`npm run test:rules` **12/12**。此前阶段 4/回放重设计数字保留在各自交接记录；npm 包装在本机会偶发 `spawn EPERM`，直接写 node 命令最稳）。
- **规则测试**：`npm run test:rules`（12 项）——**不在 `npm test` 里，必须单独跑**。宣布「测试全绿」时必须两条都跑过。
- **快速单元**：`npm run test:unit`（scoring/locks/settle 秒级）；两棋类安全定向复跑见 `QA/README.md`。
- 预览配置：`.claude/launch.json`（开发固定 SESSION_SECRET，端口 3000）。
- `smtp-check.js`：给主人自测邮箱配置的交互式小工具（中文问答输出），改邮件相关逻辑后可让他跑一遍。
- 本地开发库是 `sixchess.db`（历史名称，内容已是统一表族，已被 `.gitignore` 忽略）；**不要提交它**，误打进部署包会被 `deploy.js` 预检拒绝。
- 已知测试真空：execpool 的**任务异常/异常退出/30 秒硬超时**处决与补种已于 2026-10-25 本地故障注入验证（三款 play 均触发 SIGKILL 并换新 PID，见 `QA/P0验收执行记录_2026-10-24.md` §十）；`RECYCLE_AFTER=200` 换新与 `MAX_QUEUE=16` 背压已由 `test/execpool-recycle.test.js` 覆盖（2026-10-25）。仍无自动测试：`test_rules.js` 不在 npm test glob 里（见上）。

## 架构要点（读多个文件才能拼出来的大图）

- **分层**：`server.js`（HTTP 基建、账号、静态资源、MPA 页面组装、按注册表挂游戏路由——新增游戏无需改它）+ `platform/`（游戏无关通用能力：两步注册/邮件、游戏路由工厂、结算 `settle.js`、RP 公式 `scoring.js`、per-key 锁、天梯微缓存、execpool+runner 执行池）+ `games/<id>/`（`index.js` manifest + `server.js` 服务端适配 + `engine/` + `guide.js` + `public/` 前端插件）+ `public/`（前端壳）。
- **统一数据层** `db.js`：`accounts` + 统一表族（players/密钥/版本/battles/哈希对，`game_id` 区分游戏）；`db.gameStore(gameId)` 工厂出全套读写；保留游戏的旧分表在首次启动时一次性迁移（留底并可回滚）；囚徒原表不再重命名/导入/删除，交由独立离线工具。
- **manifest 不得 require `db`**：`games/registry.js` 会被 runner 子进程加载，混入 db 会在子进程里打开 SQLite 并被权限模型拦读。
- **展示名称上限**：账号昵称与棋手/Bot 名称均最多 8 个字符（`platform/names.js` 统一校验；注册、建号与查重接口 + 前端输入框双重限制；按 Unicode 码点计，拒绝控制/格式字符）。已有超长历史名称不自动改写。
- **新增一款游戏** = 新建 `games/<id>/` + 在 registry 登记 + 同步几处写死当前游戏清单的位置。`db.js`、`platform/` 的业务逻辑无需改动，新游戏自动获得全套 API/数据层/结算/指南路由/游戏页；但**必须同步改**：`deploy.js` 体检的游戏清单（当前仓库严格等于 `clawclash`、`darkchess`、`reversi`、`wizard`；生产仍是三款，巫师待授权部署；清单不同步会自动回退）、`test/` 里写死游戏清单的 4 个测试文件、共享样式 `public/style.css`。完整清单与步骤见 `GameDesign/平台工程/新增游戏SOP_v1.0.md` 步骤 7.2、10；头像前缀与 `limits` 的合规由 `test/registry-contract.test.js` 自动校验。
- **不可信代码执行**：所有玩家脚本经 `platform/execpool.js` 的常驻子进程池执行——env 白名单剥离机密、Node 权限模型（只读 platform/games）、挂钟硬超时处决换新。**vm 不是安全边界**；生产另有 clawbot 降权 + iptables 禁出网兜底（见 `SECURITY.md`）。
- **前端**是 MPA：首页 `/` + 每游戏一页 `/g/<id>`（服务器组装：面板内联 + manifest 脚本注入），tab 级 hash 路由（`/g/darkchess#leaderboard`）。
- **Agent 可见契约**（指南文字、API 响应字段）以《Agent 指南与安全修复同步说明》为现行权威；改契约要同步 `guide.js` + 相关文档，线上是否生效需独立核验。

## 红线（改错会静默出事，动手前先想清）

- **单主进程不变式**：全平台只允许一个 Web/DB 主进程。限流桶、注册锁、每日发信额度、结算锁、execpool 状态全是**进程内状态**，没有代码级断言兜底——PM2 必须明确配置 `exec_mode: 'fork'`，不得设置 `instances`（即使为 1 也会启用 cluster）、禁多实例、禁第二个写连接。
- **囚徒移除边界**：完整退出包含专属目录、`server.js` 共享打包引用、前端海报/样式、规范与历史接口、旧数据迁移、线上残留文件和经确认的数据清理。仅删注册表不算完成；旧数据先盘点、备份、说明损失并取得明确同意，保留其余游戏和账号。
- **结算/发布的并发配对**：per-key 串行锁 + **锁内重读最新值**。重构 `db.js` / 发布路径时保住这个配对（历史事故：并发计分覆盖、发布版本号回退——版本号由平台层算、db 层不自增）。
- **反刷分判定方向别动**：哈希对「只读挑战者一侧」等价于「整对共享 10 场上限」（`recordHashPair` 双向镜像写），是刻意设计；改成双向判读是无操作甚至引入不一致。要封顶需新机制（如按玩家每日计分场上限），且**先与主人确认原意**。
- **用户脚本永远不在主进程执行**；不要扩大 runner 的 env 白名单或 Node 权限模型的放行范围。
- **文档与实现分开判断**：判断「现在能用什么」以代码 + `games/registry.js` 及线上实测为准；产品范围以最新决定为准。囚徒代码、服务、生产在线数据和头像均已退出，历史备份仍按范围保留，不得据历史文档恢复囚徒功能或把在线清零解释为物理擦除所有副本。
- **说「修好了」要说清处在哪一步**：本地已改 / 已推仓库 / 已上线生效——三件事，分开说。

## 部署流程（更新线上）

**服务器可访问 Gitee，但不要在生产目录直接 `git pull`**；线上跑的是一份代码拷贝，旁边有数据库、密钥和头像。更新仍须先在 `/root/clawclash-gitee-source` 拉取 Gitee，再生成提交对应的 ZIP，交给 `deploy.js` 完成备份、精确覆盖、清理、体检和失败回退。没有独立测试环境，**线上就是正式环境**，永远不要手改服务器代码或用野路子更新。

标准五步（主人只执行第 2 步的终端命令并查看结果）：

1. **改代码 + 测试**（Agent）：两条测试全绿 → 提交并推送 `origin/main`（`git status` 干净）→ 版本差异体检 `git diff --name-status <线上版本>..HEAD`（线上版本以《同步说明》部署记录为准）。如有删除文件、动 `db.js`/迁移、动 `deploy.js` 本身，走《更新部署上线指南》附录的处理流程。
2. **从 Gitee 部署**（主人在宝塔「终端」执行 Agent 给的一整段命令）：
   ```bash
   CC_GITEE_REPO_URL=git@gitee-clawclash:patrickleaves/clawclash.git bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh
   ```
   仓库为私有，必须带 `CC_GITEE_REPO_URL`（镜像 origin 已设为同一 SSH 地址；省略会按默认 HTTPS 核对并中止）。可加 `--commit <提交号>` 部署指定历史版本，加 `--help` 查看说明；加参数时同样带上这个环境变量。全新服务器先按《更新部署上线指南》配置只读部署公钥；已有旧镜像确认 `git -C /root/clawclash-gitee-source remote get-url origin` 输出为 `git@gitee-clawclash:patrickleaves/clawclash.git`。固定命令内部锁定提交、生成临时 ZIP 并调用 `deploy.js`，自动完成预检、数据库/密钥/代码回退包备份、停服、覆盖、**代码目录权限归一化**、精确清理、重启和体检（体检含**以 `clawbot` 身份真实跑一次执行池**）；失败自动回退。三种结局认开头字：`【成功】` / `【回退成功】`（已自动还原）/ `【中止】`（预检未过）。异常回退失败须保持现场交给 Agent。
3. **验证**：脚本自检 + 外网核验（仓库/下次部署应为 `/api/games` 精确四游戏；当前生产仍为三款，巫师未部署；旧入口 404、已上线指南可用）+ 改动涉及界面时主人浏览器点检。仅接口 200 或旧指南短语不能证明游戏退出。
4. **记录结果**：主人把终端完整输出交给 Agent。
5. **收尾**（Agent）：在《同步说明》文末追加「部署记录」、更新 `QA/README.md` 顶部状态行、更新记忆、提交并推送 Gitee。

**新版本标记**：体检靠一句「新指南必有、旧指南必无」的短语证明新代码在跑。当前 deploy.js 默认标记是旧版本的，**每次部署前都要从本次指南改动里挑一句新的**，必要时在固定命令前覆盖环境变量：`CC_GUIDE_MARKER='新句子' CC_GITEE_REPO_URL=git@gitee-clawclash:patrickleaves/clawclash.git bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh`。若本次完全没改指南，「标记命中」无法证明新代码在跑，需另选可验证证据并写进部署记录。2026-10-24 黑白棋上线时，旧标记 `各有约 10 秒` 在部署前已存在，不能证明新代码；实际以 `/api/games` 三款清单 + `/games/reversi/agent-guide` 200 为准（已记入部署记录）。

**动了 `deploy.js` 本身**：必须先在本地假目录演练（不碰线上）。演练现在实际解压、删除十个清单文件并可从 tar 还原，跳过 PM2/网络；必须明确指定独立的假应用和假备份目录，不可指向工作区。`node --test --test-concurrency=1 test/deploy-retirement.test.js` 包含第三文件删除失败、新版健康失败、执行池体检失败的真实 tar 回退测试：
```bash
CC_DRY_RUN=1 CC_APP_DIR=<假目录> CC_BACKUP_DIR=<假备份目录> node deploy.js <包名.zip>
```

**权限事故教训（2026-10-24，deploy.js 1.2 起）**：一键脚本用 `umask 077`，`unzip` 新建/重写的文件是 0600、目录 0700。Web 主进程是 root 所以网页正常，但 runner 子进程降权成 `clawbot` 后连 `platform/runner.js` 都读不到，导致所有游戏的烟雾/正式挑战 500。现在 `deploy.js` 解包后会**显式把 `games/`、`platform/` 归一化为 a+rX**（不碰 `ecosystem.config.js`、`sixchess.db*`、`public/avatars`，不跟随符号链接），并在 HTTP 体检通过后**以 `CC_RUNNER_USER`（默认 `clawbot`）真实跑一次 reversi 最小烟雾**；这一步失败会走原有回退流程。新增测试：`test/deploy-permissions.test.js`、`test/deploy-retirement.test.js` 的执行池回退用例。改完仍按上面的假目录演练。

**紧急手动回退**（脚本每次结束时会打印现成命令）：
```bash
tar -xzf /root/backup/code-rollback-<时间戳>.tar.gz -C /www/wwwroot/clawclash && cd /www/wwwroot/clawclash && pm2 startOrRestart ecosystem.config.js && pm2 save
```

**服务器侧永远不要碰**：`/root/backup/`（所有后悔药）、`ecosystem.config.js`（会话密钥 + 邮箱授权码，仓库里没有）、`iptables` / `clawclash-egress` 服务（关住用户脚本的安全笼子）、PM2 实例数、3000 端口对公网开放。唯一例外是所有者明确授权后修复 PM2 进程模式：必须先备份配置，只删除 `instances` 并使用 `exec_mode: 'fork'`，不得读取、打印或改写其中的密钥。备份永远用 `node /root/backup.js`（运行中直接 `cp sixchess.db` 因 WAL 会拿到损坏快照）。

完整版（含部署前检查细节、三种结局处理、数据库迁移特殊流程）：`GameDesign/部署运维/更新部署上线指南_v1.0.md`。

## 上线前检查清单

- [ ] 两条测试全绿：`node --test --test-concurrency=1` + `npm run test:rules`（发布前另跑平台/钳王/暗棋/黑白棋四份现行 QA 清单的**全部 P0 项**；囚徒移除按 `QA/README.md` 核对 `RM-PD-01`～`08`，当前已关闭 `04/06/08`，其余仍未关闭）
- [ ] `git status` 干净、改动已提交并推送 Gitee `origin/main`（服务器只部署远程提交）
- [ ] 版本差异体检：`git diff --name-status <线上版本>..HEAD`——删除游戏目录/公开资产须核对服务器残留的精确清单、备份和回退；经授权后清理，不能只看 `public/`；动 `db.js`/迁移 → 附录 C 特殊流程；动 `deploy.js` → 先演练
- [ ] 指南/契约有改动？→ 同步 `guide.js` 与文档 + 选定本次「新版本标记」句子（必要时 `CC_GUIDE_MARKER`）
- [ ] 新增了游戏？→ 先把新 id 加进 `deploy.js` 体检的游戏清单（现为严格等于四款 `clawclash`、`darkchess`、`reversi`、`wizard`，含顺序；不改则部署必被自动回退）并同步 `test/deploy-retirement.test.js`，按「动了 `deploy.js`」先本地演练；新版本证据改用「`/api/games` 精确清单含新 id」+「新游戏指南 `/games/<id>/agent-guide` 外网 200」（见新增游戏 SOP 步骤 10）
- [ ] 记录部署前基线（外网 curl 新标记，期望 0）
- [ ] 低峰期执行（夜里），主人与 Agent 都在线
- [ ] 服务器确认 Gitee 镜像提交 → 生成对应 ZIP → 由 `deploy.js` 自行预检内容与白名单
- [ ] 主人执行部署命令，输出出现 `【成功】`；若 `【回退成功】`/`【中止】` → 把输出发回 Agent 分析
- [ ] 脚本自检（进程在线 / 接口 200 / 游戏清单=true / 指南检查=true / 旧入口404=true / 执行池体检=true）+ 外网核验当前生产三款资源、旧入口与业务链路；巫师部署后补验第四款资源与指南
- [ ] PM2 只有 1 个 Web 主进程且 `exec_mode=fork_mode`；`ecosystem.config.js` 不得设置 `instances`（即使值为 1 也会启用 cluster）
- [ ] 出现页面显示怪 → 先 `Ctrl+F5` 强刷排除缓存
- [ ] 收尾：部署记录 + QA 状态行 + 记忆 + 提交推送 Gitee
- [ ] 浏览器手动项、生产隔离/安全头等待验收项**另行记账**，不能由「本地全绿 + 部署成功」推定关闭

## 文档地图（2026-10-24 更新；2026-10-15 起分类整理，旧平铺路径引用均已失效）

- `GameDesign/README.md` —— 文档总索引；五个子目录：
  - `游戏设计/` —— 按 `钳王争霸/`、`象棋暗战/`、`黑白棋/`、`巫师对决/` 分类保存游戏文档；囚徒策划已废止且当前不在工作区，历史版本可从 Git 查阅。巫师目录另有《浏览器固定镜头1V1对战游戏技术指南》研究资料。**第四款「巫师对决」（id `wizard`）2026-11-02 完成文档阶段；2026-11-03 阶段 1 引擎与平衡、阶段 2 平台接入、阶段 3 画布/回放/试玩本地完成；2026-11-04 阶段 4 外观已接上；2026-11-08 回放视觉重设计已在本地 `main` 实现并自查，未推送、未部署**。现行规则 v1.1、参数表第 2 版，主人门槛「任何组合不得高于 70% 或低于 30%、咒语贴合原著优先」保持不变（3375/3375 在带内，见《平衡报告 第 2 轮》）；文档包括设计方案 v0.3、可玩性论证、技术评估、美术规格、Agent 指南草稿与 `WZ` QA 清单。**换工具/换会话先读《巫师对决_阶段交接_2026-11-03》11-04 续记；下一步阶段 5 须另获主人授权，当前不得推送、部署或改服务器。**
  - `平台工程/` —— 囚徒困境移除说明（本次范围与验收）、平台系统说明 v1.1、技术架构说明 v1.0、新增游戏 SOP、并发计分覆盖问题复盘
  - `账号注册/` —— 邮箱验证码注册 Spec v1.1（**现行契约**）
  - `部署运维/` —— **更新部署上线指南**（部署权威）、**运维速查_非技术版**（给主人的速查卡，含日常备份/排障/两条提醒）、部署指南_上海宝塔（初始部署）、上线操作手册_网易邮箱（排障）
  - `Agent与安全/` —— **Agent 指南与安全修复同步说明_2026-10-10**（现行状态 + 部署记录，**动 Agent 契约前先读**）；报告/复核/原分析是历史材料，不能当现行依据
- `QA/README.md` —— 回归测试清单索引与现行状态；四份现行清单（平台/钳王/暗棋/黑白棋）按编号执行；囚徒原清单已废止，退出验收见移除说明
- `SECURITY.md` —— 代码层防护 + 部署侧必须补齐的隔离（上公网必读）
- `docs/superpowers/plans/` —— 实施计划与执行记录

## 给主人干活时的提醒（其余见全局说明）

- **运维待办（会过期，以《运维速查》§5 为准）**：备份无定时任务（建议每周手动跑一次）；SSL 证书 **2026-12-19 到期**（11-15、12-10 各检查一次）；www 子域名登录态与主域名不互通（只用不带 www 的）。
- **生产 nginx 安全头（2026-10-25 起）**：站点配置 `/www/server/panel/vhost/nginx/clawclash.cn.conf`，反代 `proxy/clawclash.cn/*.conf`，安全头片段 `snippets/clawclash.cn-security-headers.inc`。HSTS 等必须写在反代 `location ^~ /` 与 `if ($static_filehxy7JMUp = 0)` 两层（server 级会被 location 的 `add_header` 取消继承）。宝塔面板重写反向代理会覆盖 location 内 include，改完要复查外网响应头；回退脚本 `/root/backup/nginx-20261025-112152/rollback.sh`。
- **主动安全 PoC（2026-10-25 已做）**：生产七项全部符合预期——vm 逃逸正面对照生效；Node 权限模型、读密钥/数据库、写盘、`child_process`、网络、机密 env 全被拦住（生产 Node v24.20.0）；本地 `CHILD_PERMISSION=off` 验证闸门确实关闭；同日生产 Secure Cookie 验证通过（`PF-SESS-01`：HttpOnly/SameSite=Lax/Max-Age=604800/Secure 全中）。方法、证据与边界见 `QA/P0验收执行记录_2026-10-24.md` §八、§九；以后改 `execpool.js`/`runner.js` 权限参数或 PM2 运行用户，须重跑这套 PoC。
- **执行池处决路径已验证（2026-10-25）**：本地 `RUNNER_POOL_SIZE=1` + Windows `NtSuspendProcess`（等价 Linux `SIGSTOP`）冻结 runner；reversi/clawclash/darkchess 的 play 均在 **30007–30019ms** 触发父硬超时、SIGKILL、旧 PID 消失、新 PID 补上；任务异常与用户脚本 `process.exit` 也验证了补种；随后正常烟雾通过。方法见 `QA/P0验收执行记录_2026-10-24.md` §十。
- **P0 验收 190/190（2026-10-25）**：四份清单共 190 项全部取得本地/生产证据（nginx/TLS、Secure Cookie、主动 PoC、执行池硬超时、暗棋试玩终局横幅）并已**全部勾选**（2026-10-25 批次补勾 162 项；前端项依据作者生产浏览器验收）。详见 `QA/P0验收执行记录_2026-10-24.md` §七～§十二。
- **头像签名校验（2026-10-25，已部署 `8bc6392`）**：`platform/avatar_validate.js` 校验 PNG 8 字节签名/IHDR 与 JPEG SOI；`test/avatar-validation.test.js` 7 条。生产已生效（此前 `b867beb` 只有 nginx nosniff 缓解）。
- 动生产环境的网络/防火墙/系统服务前**先只读查现状**（历史教训：盲重启 iptables 曾把整站挡在外面）。
- 主人不懂命令行，服务器操作优先给**宝塔「终端」里整段可粘贴**的命令；结果让他看到「成功长什么样」。
- 长期结论要沉淀到本项目的中文文档里（他会在 Claude 和 Codex 两个工具间轮流使用这个项目，别的工具看不到你们的对话）。
