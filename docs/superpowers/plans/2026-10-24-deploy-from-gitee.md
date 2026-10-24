# Gitee 一键部署脚本 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **计划执行状态（2026-10-24 补记）**：本计划 8 个步骤均已完成并逐项核对（其中“确认 RED”一步当时未留存失败记录，为事后复核），证据见文末「执行核对」。脚本、测试和文档已随 `28d66db`、`95e90c1`、`a0fc224` 等提交推送到 Gitee `origin/main`。**脚本尚未执行过一次完整的生产部署**：上海服务器目前只实机验证过 `--help`，线上业务版本仍为 `1594e92`（见[更新部署上线指南](../../../GameDesign/部署运维/更新部署上线指南_v1.0.md)顶部说明）。因此全部勾选只代表本地实现、测试和文档接入完成，不代表已在生产跑通。

**Goal:** 新增一个经测试的固定脚本，从 Gitee 拉取代码并调用现有安全部署脚本。

**Architecture:** Bash 包装器负责镜像校验、提交锁定、临时 ZIP 和并发锁；`deploy.js` 继续负责全部生产数据保护、停服、覆盖、健康检查和回退。

**Tech Stack:** Bash、Git、ZIP、Node.js 内置 `node:test`。

**Spec:** `docs/superpowers/specs/2026-10-24-deploy-from-gitee-design.md`

## Global Constraints

- 默认仓库：`https://gitee.com/patrickleaves/clawclash.git`
- 默认分支：`origin/main`
- 生产目录：`/www/wwwroot/clawclash`
- 代码镜像：`/root/clawclash-gitee-source`
- 备份目录：`/root/backup`
- 不直接在生产目录执行 `git pull`
- 不修改或删除 `sixchess.db*`、`ecosystem.config.js`、`public/avatars/`、`/root/backup/`
- 零第三方运行依赖

## Review Focus

- Git 拉取后远程分支变化：必须锁定完整 SHA。
- 两个部署同时启动：必须由原子锁拒绝第二个进程。
- 镜像目录存在但不是仓库：必须在停服前中止。
- 指定不存在或非法提交：必须非零退出且不调用部署脚本。
- 路径含空格或自定义测试目录：必须保持参数完整。

---

### Task 1: 一键部署脚本行为测试

**Files:**
- Create: `test/deploy-from-gitee.test.js`

**Interfaces:**
- Consumes: `scripts/deploy-from-gitee.sh`, `CC_GITEE_REPO_URL`, `CC_GITEE_SOURCE_DIR`, `CC_APP_DIR`, `CC_BACKUP_DIR`
- Produces: 自动化证明默认最新提交、指定提交、错误输入、并发锁和干净目录行为

- [x] **Step 1: 写失败测试**

测试在临时目录建立真实 Git 仓库和远程镜像，使用最小假 `deploy.js` 记录参数，覆盖：

- 默认部署 `origin/main`，生成 `clawclash-deploy-<7位SHA>.zip`；
- `--commit <旧SHA>` 部署指定提交；
- 非法参数、损坏镜像、未知提交在调用 `deploy.js` 前非零退出；
- 锁存在时拒绝并发部署；
- 重复运行仍成功且不遗留锁；
- `--help` 不运行部署。

- [x] **Step 2: 运行测试确认 RED**（2026-10-24 事后复核，见文末「执行核对」）

Run: `node --test test/deploy-from-gitee.test.js`

Expected: FAIL，因为 `scripts/deploy-from-gitee.sh` 尚不存在。

### Task 2: 实现 Bash 包装器

**Files:**
- Create: `scripts/deploy-from-gitee.sh`

**Interfaces:**
- Consumes: Git 镜像、环境变量覆盖、`deploy.js <zip>`
- Produces: 固定调用入口、提交锁定、临时 ZIP、原子锁和原样退出码

- [x] **Step 1: 实现最小脚本**

脚本提供默认路径和 Gitee URL、`--help`、`--commit`、镜像初始化与校验、`git fetch`、`rev-parse`、ZIP 生成、临时 `deploy.js` 提取、`CC_APP_DIR`/`CC_BACKUP_DIR` 传递和退出清理。

- [x] **Step 2: 运行定向测试确认 GREEN**

Run: `node --test test/deploy-from-gitee.test.js`

Expected: 全部通过。

### Task 3: 文档接入与完整验证

**Files:**
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `GameDesign/部署运维/更新部署上线指南_v1.0.md`
- Modify: `GameDesign/部署运维/运维速查_非技术版_v1.0.md`
- Modify: `GameDesign/部署运维/上线操作手册_网易邮箱_v1.0.md`

- [x] **Step 1: 把固定命令写入现行部署文档**

固定命令统一为：

```bash
bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh
```

文档说明默认部署最新 `main`、`--commit`、`--help`、三种结果和回退边界。

- [x] **Step 2: 运行脚本语法与帮助**

Run:

```bash
bash -n scripts/deploy-from-gitee.sh
bash scripts/deploy-from-gitee.sh --help
```

Expected: 语法退出码 0；帮助说明默认命令和可选参数。

- [x] **Step 3: 运行全量测试**

Run:

```bash
node --test --test-concurrency=1
node test_rules.js
```

Expected: 全量 0 失败；规则 12/12。

- [x] **Step 4: 检查 Markdown 链接和 Git 差异**

Run:

```bash
git diff --check
```

Expected: 无空白错误；相对链接检查 0 缺失。

## 执行核对（2026-10-24 补记）

逐项对照实际结果核对后勾选；除标注“事后复核”外，均为 2026-10-24 在本机重新运行或重新检查的结果。

| 步骤 | 结论 | 核对依据 |
|---|---|---|
| Task 1 · Step 1 写失败测试 | 已完成 | `test/deploy-from-gitee.test.js` 共 12 项，覆盖本步列出的 6 类场景；另有工作区不干净、Gitee 拉取失败、保留 `deploy.js` 退出码、`origin` 地址不符、真实 `deploy.js` 假目录演练 5 项。夹具目录名含空格，对应“路径含空格”审查点 |
| Task 1 · Step 2 确认 RED | 事后复核 | 测试与脚本同在提交 `28d66db`，当时的失败输出没有留存，无法证明当时亲眼见过失败。2026-10-24 在仓库之外的临时副本中去掉脚本、重跑同一份测试：12 项全部失败 |
| Task 2 · Step 1 实现最小脚本 | 已完成 | `scripts/deploy-from-gitee.sh` 含本步列出的全部能力：默认路径与 Gitee 地址、`--help` / `--commit`、镜像初始化与校验、`git fetch`、`rev-parse`、`git archive` 生成 ZIP、临时提取 `deploy.js`、传递 `CC_APP_DIR` / `CC_BACKUP_DIR`、退出清理 |
| Task 2 · Step 2 确认 GREEN | 通过 | `node --test test/deploy-from-gitee.test.js`：12 项通过，0 失败 |
| Task 3 · Step 1 固定命令写入文档 | 已完成 | 本步列出的 5 份文档都含固定命令 `bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh`；`--commit` 在 5 份中都有说明，`--help` 见 AGENTS.md 与上线操作手册，三种结局与回退边界见 AGENTS.md 与更新部署上线指南 |
| Task 3 · Step 2 语法与帮助 | 通过 | `bash -n` 退出码 0；`bash scripts/deploy-from-gitee.sh --help` 退出码 0，输出用法、`--commit` 与环境变量说明 |
| Task 3 · Step 3 全量测试 | 通过 | `node --test --test-concurrency=1`：259 项通过，0 失败，约 60 秒；`node test_rules.js`：12 通过，0 失败；跑完后 `git status` 干净 |
| Task 3 · Step 4 链接与 Git 差异 | 通过 | 全仓 Markdown 相对链接 0 失效（只核对目标文件是否存在，未校验 `#锚点`）；`git diff --check 1594e92..HEAD` 与工作区 `git diff --check` 均退出码 0 |

### 边界

- 本计划只覆盖本地实现、测试和文档接入，不含服务器侧步骤。服务器镜像更新与 `--help` 实机通过的记录见[更新部署上线指南](../../../GameDesign/部署运维/更新部署上线指南_v1.0.md)顶部和[执行记录](../../../QA/囚徒移除本地执行记录_2026-10-19.md)；完整生产部署尚未发生。
- “拉取后远程分支变化需锁定完整 SHA”由脚本实现（`rev-parse` 之后全程使用完整 SHA）；测试只验证传给 `deploy.js` 的是完整 SHA，没有构造“拉取与打包之间分支被改”的竞态用例。
- 测试在 Windows 上写死了 Git 路径 `D:\Git\bin\bash.exe`（及 `D:\Git\usr\bin`）；换一台 Git 装在别处的电脑，这 12 项需要先改路径才能运行。
