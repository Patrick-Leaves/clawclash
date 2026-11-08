# 巫师对决横向战场本地验收（2026-11-08）

## 结论

本次验收**未取得真实浏览器页面截图**，因此不对桌面宽屏、全屏和窄屏的画布布局作通过性结论，也不把自动测试替代目视验收。

## 环境与尝试

- 代码基线：`411016f test(wizard): 覆盖跳过后回跳命中路径`
- 本地服务命令（临时库）：
  ```powershell
  $env:PORT='3087'
  $env:DB_PATH='E:\github\clawclash\.tmp-wz-qa\wizard-qa.db'
  $env:NODE_ENV='test'
  $env:SESSION_SECRET='wizard-qa-session'
  node server.js
  ```
- 服务日志曾显示：`Agent 对战平台已启动: http://localhost:3087`、已挂载四款游戏。
- 浏览器：Microsoft Edge（Codex Browser Use Edge 扩展/IAB）。
- 目标页面：`http://localhost:3087/g/wizard`。
- 临时服务和临时数据库已在本次任务结束时关闭并删除。

## 浏览器实际现象

1. Edge 扩展访问 `http://localhost:3087/g/wizard`：`ERR_CONNECTION_TIMED_OUT`；访问 `http://127.0.0.1:3087/g/wizard`：同样超时。
2. Codex 内置浏览器访问 `http://127.0.0.1:3087/g/wizard`：`ERR_CONNECTION_TIMED_OUT`；访问 `http://localhost:3087/g/wizard`：`ERR_CONNECTION_REFUSED`。
3. 尝试 `host.docker.internal:3087` 后浏览器显示“无法加载 host.docker.internal”，说明当前浏览器与本地服务不在可互通的网络命名空间。
4. 原生 Edge 窗口读取/启动在 Computer Use 侧两次审批超时；随后 Computer Use 因无法可靠判定 Windows 浏览器当前 URL 而停止。未绕过浏览器安全策略。

## 目标矩阵

| 项目 | 1366px | 1920px | 375px |
| --- | --- | --- | --- |
| 试玩开局截图 | 未覆盖 | 未覆盖 | 未覆盖 |
| 角色移动截图 | 未覆盖 | 未覆盖 | 未覆盖 |
| 炎弹施法/命中截图 | 未覆盖 | 未覆盖 | 未覆盖 |
| 回放播放/暂停/拖动/逐帧/智能变速 | 未覆盖 | 未覆盖 | 未覆盖 |
| 终局校验截图 | 未覆盖 | 未覆盖 | 未覆盖 |
| 固定镜头、长边水平、前景分层 | 未覆盖 | 未覆盖 | 未覆盖 |
| 页面级横向滚动 | 未覆盖 | 未覆盖 | 未覆盖 |

截图目录：本次未生成截图文件，避免以非真实浏览器内容伪造证据。

## 资源失败与粒子边界

- 高清资源断开后的试玩/回放继续运行：未覆盖。
- 60 秒粒子数量是否不单调增长：未覆盖。
- 无可提交的浏览器 DevTools 断网截图或计数证据。

## 后续建议

在能让真实浏览器访问同一临时服务的环境中重新执行本任务；至少重新采集上表 1366px、1920px、375px 三档截图，并补齐回放控件、资源失败回退和 60 秒粒子观察。此次未发现可据此修改 `public/style.css`、`panel.html` 或 `app.js` 的已验证适配问题。
