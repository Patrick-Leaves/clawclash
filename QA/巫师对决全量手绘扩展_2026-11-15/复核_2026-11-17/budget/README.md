# 可重复的预算证据

当前使用[根层复算结果](budget-report-verified.json)，方法及完整数字见[原始预算复核](原始预算复核.md)。原始报告中 scratch 路径仅是首次审计位置；本目录已保存独立报告和生成器证据快照，复算不依赖 `.tmp-wizard-preview`。

在 `E:\github\clawclash` 运行：

```powershell
node 'QA/巫师对决全量手绘扩展_2026-11-15/复核_2026-11-17/budget/audit-budget.cjs'
```

每次只创建新的唯一 scratch；不运行总构建器，不写正式源图、manifest、运行图集或旧QA。成功时输出新报告路径，98/98降采样对照及5,697,000个合法无序双方六咒组合的穷举完成；错误会以非零退出。scratch为本地审计产物，不整体提交。

`source-draft-generator.snapshot.cjs`是被否决草稿的证据，不是正式美术工具；直接运行会中止。审计器仅在改写其输出目标到新scratch后加载它。`budget-report-before.json`保留独立代理首次成功输出，`budget-report-verified.json`是根层使用本目录脚本再次运行得到的结果。

紧凑档被触发的直接证据是当前RGBA＋实际960CSS/DPR2主画布＋2MiB预留＝70,299,648字节，已超过67,108,864字节。此结论无需假定压缩PNG全部常驻或GPU必然复制；JS/GPU仍待测，不能以零代替。它是项目资源预算模型，不能冒称操作系统实测Chrome总内存。
