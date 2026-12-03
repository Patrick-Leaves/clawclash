# 本次免备份部署实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为用户这次上线提供显式免备份命令，并让大素材包通过预检。
**Architecture:** 沿用 `deploy.js` 主流程和 Gitee 固定脚本，只增加单次环境开关与独立失败状态，修复子进程输出上限。
**Tech Stack:** Node 内置模块、现有 Bash/Git/unzip/tar，零新增依赖。
**Spec:** `docs/superpowers/specs/2026-12-03-deploy-without-backup-design.md`

## Global Constraints

- `CC_SKIP_BACKUP=1` 只影响本次命令；默认流程继续备份和自动回退。
- 不删除历史备份，不覆盖数据库、密钥或头像，不直接在生产目录拉 Git。
- 免备份时不创建数据库/密钥/代码副本，不永久归档发布 ZIP；失败返回 4 并明确没有自动回退。
- 保留预检、权限归一化、HTTP 和低权限执行池体检；输出缓冲上限为 16 MiB。

## Review Focus

1. 开关未提供时，真实 tar 自动回退必须保持。
2. 免备份失败不得声称已恢复，不得输出空回退路径的可执行命令。
3. 免备份成功和失败均不得改动历史备份、数据库、密钥和头像。
4. 大于 1 MiB 的合法清单通过；大清单末尾的禁止文件仍必须拒绝。
5. Gitee 包装脚本必须传播免备份环境和独立退出码，仍清理自己的临时包和锁。

## Task 1: 部署工具与故障演练

**Files:** `deploy.js`、`scripts/deploy-from-gitee.sh`、`test/deploy-retirement.test.js`、`test/deploy-from-gitee.test.js`

- [x] 写真实大清单 ZIP、免备份成功、HTTP/runner 失败与 CLI 环境变量测试，运行并确认因旧实现失败。
- [x] 增加 `createDeployment({skipBackup:true})` 与 `CC_SKIP_BACKUP=1` 路径；返回 `failed-without-backup` 并映射退出码 4；默认仍保持 `applied`/`rolled-back`/`rollback-failed`。
- [x] 将 `run()` 的 `maxBuffer` 设为 `16 * 1024 * 1024`；保留完整 ZIP 清单和路径核验。
- [x] Gitee 脚本说明免备份开关并正确解释退出码 4。
- [x] 运行 `node --test --test-concurrency=1 test/deploy-retirement.test.js test/deploy-from-gitee.test.js test/deploy-permissions.test.js`；实际 35/35 通过。

## Task 2: 文档、复核与交付

**Files:** `AGENTS.md`、`GameDesign/部署运维/更新部署上线指南_v1.0.md`、`QA/免备份部署工具_2026-12-03.md`

- [x] 写明单次开关、不能自动回退、旧备份不删除、成功/中止/免备份失败的识别方法。
- [x] 独立审查完整差异；运行全量回归与独立规则，记录实际结果。
- [ ] 本地保存后交付明确版本与可直接粘贴的宝塔部署命令；推送和生产部署按用户当前授权边界执行。

## 执行记录

- 2026-12-03：基线 `49bb175f`，复用当前工作区，独立本地分支 `codex/deploy-without-backup`；不新增工作树。
- 任务 1 本地验证完成：先红后绿；最终部署定向 35/35，独立规则 12/12。审查发现 PM2 环境泄漏和末尾条目测试不足，均已按复现证据修正并复核；全量回归待完成。
- 最终全量回归：1,067 项中 1,066 通过、1 项 Windows 文件符号链接权限跳过、0 失败。服务器可用空间已由所有者只读核验为 38 GiB；正式部署尚未执行。
