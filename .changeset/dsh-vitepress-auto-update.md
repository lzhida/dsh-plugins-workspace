---
'@zhidal/dsh-vitepress': minor
---

扩 1：会话结束自动更新文档。

工作区单元新增 `autoUpdate { enabled, confirmed?, pending? }`（默认关闭，面板可开关）。
打开后监听宿主 `session/disposed`，在「开关开 + 有登记项目 + 本轮确有 git 改动」
三条同时满足时触发：首次执行前弹一次确认卡并把答复持久化到 `confirmed`，取消与
「宿主无问答服务」都不算同意。执行体是降级链——有活体父 agent 时起子代理，否则
落 `autoUpdate.pending` 待办标记，由新增的 `/vitepress-update-docs` 手动命令接手
（该命令不受 `enabled` 限制，成功后清 `pending`）。

命令数 2 → 3，工具数不变（仍为 6）。
