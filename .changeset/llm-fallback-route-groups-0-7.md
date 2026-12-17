---
'@zhidal/dsh-llm-fallback': minor
---

0.7.0（破坏性）：模型路由组成为唯一回退机制，旧回退链整体移除。

- **移除旧机制**：`fallbackChains` / `roleChains` / `perTurn` / `maxRetries` / `baseDelayMs` / `maxDelayMs` / `timeWindow*` 配置与对应运行时（`agent/request` / `agent/request-error` 监听器、装配守卫、时间窗预填、旧轨迹事件、旧协议文本）全部删除。残留旧字段被宽松忽略、无需迁移；`enabled` / `retryableCodes` / 冷却 / 配额 / `groups` 保留。
- **模型路由组（`groups`）**：每个组注册为独立 dsh 提供商（provider id 与唯一模型 id 均为组名），单次请求内按成员顺序透明切换（首个内容块产出前遇可重试失败自动切下一成员，产出后失败原样上抛），组成员支持 `reasoningEffort` / `maxTokens` 成员级覆盖（只影响命中该成员的那次尝试）；组成员共享冷却/熔断/配额表（跨组按 provider/model 键共享）。
- **冷却策略保留并归位到成员级**：熔断升级 + 稳定观察期、配额档（`quotaCooldownMs`）、`providerRetryAfterMs` 限流对齐、固定档兜底，默认值与配置项不变。
- **组内切换可观测性**：`GET /dsh-llm-fallback/status` 提供 `groups` / `switches` / `recent`（最近 20 条切换，含 from/to/at/reason）/ `cooldowns`（含来源 `default` / `quota-window` / `reported-reset` / `retry-after` / `breaker` 与重置时间）/ `groupRoutes`（会话路由表，最多 200 条）；统计落盘 `DSH_HOME/dsh-llm-fallback-usage.json` 按天×组聚合，保留 14 天。
- **会话路由粘性**：同一会话优先上次成功的成员（LRU 最多 200 条，进程内存、重启清零）。
- **动态成员 badge**：组模型目录条目显示最近实际服务的成员（`→ <provider>/<model>`），实际成员变化时广播 `llm/models-updated` 刷新。
- **设置面板**：移除旧链编辑器（队列 / 角色 / 时间窗 / 装配事故），保留路由组编辑器与状态面板；状态面板展示组计数、最近切换与冷却来源；README 按路由组口径重写。
