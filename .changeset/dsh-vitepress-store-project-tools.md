---
'@zhidal/dsh-vitepress': minor
---

卡 2：**按工作区隔离的配置持久化 + 3 个项目工具**。

**多工作区模型**：插件装到多个工作区都生效，各工作区文档站互不相干，故配置
落成 `<DSH_HOME>/plugins/dsh-vitepress/workspaces/<sha256(workspaceId)>.json`
——一工作区一文件，单文件写坏只影响该工作区。文件名取 sha256 十六进制（定长、
仅 `[0-9a-f]`），任何 workspaceId 都得到合法且不超长的文件名；原始 id 存在单元
内的 `workspaceId` 字段供聚合反解。共享继承层 `defaults.json` 与单元同形，
合并优先级 **工作区单元 > defaults > 代码缺省**，且只在读取时合并——写回只
持久化调用方实际给出的字段，继承来的缺省不会被一次写操作冻结。

**四个开关族互不覆盖**：`enabled`（卡 3 监听总闸）、`autoUpdate.enabled`（扩 1）、
`knowledge.enabled` / `knowledge.exportEnabled`（扩 3）全部默认关闭，
`knowledge.tokenBudget` 缺省 1200。另有 `probed` / `askedCreate` 供卡 4 记录首检
状态，避免每会话重复检测与追问。

**工具（累计 3 个）**：`vitepress_project_add`（同 root 覆盖更新、`replaced=true`、
`customContext` 缺省保留原值）、`vitepress_project_remove`（未登记返回
`removed=false` + `notFound`）、`vitepress_project_list`（当前工作区；`allWorkspaces=true`
返回跨工作区聚合，残留单元标注 `orphan` 但不自动删除）。

**工作区归属自动判定**：`exec.agent.session.header.cwd` →
`ctx.workspaceRegistry.resolveByPath`；任一步失败返回明确错误，绝不静默写入全局
桶。`workspaceRegistry` 软取而非 `inject`——硬注入会让插件在无该服务的宿主形态
下整个停摆，连检测纯函数都不可用。

**容错与写入**：单单元损坏只跳过该工作区并告警；`defaults.json` 缺失或损坏降级
为空继承层；写入走 `@deepseek-ai/dsh-atomic-write`（随机后缀兄弟 + rename）。
不做跨进程文件锁（单实例假设）。
