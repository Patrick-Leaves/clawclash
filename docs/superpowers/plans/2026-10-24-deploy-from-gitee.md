# Gitee 一键部署脚本 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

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

- [ ] **Step 1: 写失败测试**

测试在临时目录建立真实 Git 仓库和远程镜像，使用最小假 `deploy.js` 记录参数，覆盖：

- 默认部署 `origin/main`，生成 `clawclash-deploy-<7位SHA>.zip`；
- `--commit <旧SHA>` 部署指定提交；
- 非法参数、损坏镜像、未知提交在调用 `deploy.js` 前非零退出；
- 锁存在时拒绝并发部署；
- 重复运行仍成功且不遗留锁；
- `--help` 不运行部署。

- [ ] **Step 2: 运行测试确认 RED**

Run: `node --test test/deploy-from-gitee.test.js`

Expected: FAIL，因为 `scripts/deploy-from-gitee.sh` 尚不存在。

### Task 2: 实现 Bash 包装器

**Files:**
- Create: `scripts/deploy-from-gitee.sh`

**Interfaces:**
- Consumes: Git 镜像、环境变量覆盖、`deploy.js <zip>`
- Produces: 固定调用入口、提交锁定、临时 ZIP、原子锁和原样退出码

- [ ] **Step 1: 实现最小脚本**

脚本提供默认路径和 Gitee URL、`--help`、`--commit`、镜像初始化与校验、`git fetch`、`rev-parse`、ZIP 生成、临时 `deploy.js` 提取、`CC_APP_DIR`/`CC_BACKUP_DIR` 传递和退出清理。

- [ ] **Step 2: 运行定向测试确认 GREEN**

Run: `node --test test/deploy-from-gitee.test.js`

Expected: 全部通过。

### Task 3: 文档接入与完整验证

**Files:**
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `GameDesign/部署运维/更新部署上线指南_v1.0.md`
- Modify: `GameDesign/部署运维/运维速查_非技术版_v1.0.md`
- Modify: `GameDesign/部署运维/上线操作手册_网易邮箱_v1.0.md`

- [ ] **Step 1: 把固定命令写入现行部署文档**

固定命令统一为：

```bash
bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh
```

文档说明默认部署最新 `main`、`--commit`、`--help`、三种结果和回退边界。

- [ ] **Step 2: 运行脚本语法与帮助**

Run:

```bash
bash -n scripts/deploy-from-gitee.sh
bash scripts/deploy-from-gitee.sh --help
```

Expected: 语法退出码 0；帮助说明默认命令和可选参数。

- [ ] **Step 3: 运行全量测试**

Run:

```bash
node --test --test-concurrency=1
node test_rules.js
```

Expected: 全量 0 失败；规则 12/12。

- [ ] **Step 4: 检查 Markdown 链接和 Git 差异**

Run:

```bash
git diff --check
```

Expected: 无空白错误；相对链接检查 0 缺失。
