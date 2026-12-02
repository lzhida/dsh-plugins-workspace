# dsh-vitepress bundle 架构与接线面

本文记录 `@zhidal/dsh-vitepress` 在 dsh bundle 里的接线方式、配置单元布局与
**工具数登记口径**。工具数是本系列的硬门禁：三处代码/文档登记必须与契约测试
断言一致，改数字时同步全部位置。

## 工具数登记（当前 = 3）

| 登记位置                                             | 载体                                     | 卡 2 状态 |
| ---------------------------------------------------- | ---------------------------------------- | --------- |
| 代码头注释                                           | `src/index.ts` 文件头「工具数口径」段    | ✅        |
| README                                               | `README.md`「状态与工具数口径」表        | ✅        |
| 本文件                                               | `docs/bundle-architecture.md`（本表）    | ✅        |
| 契约测试                                             | `src/index.test.ts` 的 `TOOL_COUNT` 断言 | ✅        |
| 仓库级用户文档 `docs/plugins/dsh-vitepress/index.md` | 卡 5 收口时补入（避免与 e2e 卡重复建设） | ⏳ 卡 5   |

演进路径：卡 1 = 0 → **卡 2 = 3** → 卡 3 = 4 → 卡 4 = 6 → 补A = 7 →
扩3 = **9（终态）**。单一事实来源是 `src/index.ts` 的 `TOOL_COUNT` 常量。

## bundle 接线

`cordis.patch.yml` 只有一条 insert 行：

```yaml
- insert:
    id: dsh-vitepress
    name: './src/index.ts'
```

**不声明行级 `inject`**：cordis 的 inject 是硬依赖，服务缺失时 fiber 停在
INACTIVE、`apply` 根本不执行。本插件没有必须依赖的 web 面，声明 `webServer`
会让它在 headless / CLI profile 下完全不装载。`workspaceRegistry` 走
`ctx.get('workspaceRegistry')` 软取——取不到时工具返回明确错误，插件其余能力
（检测纯函数、store）仍可用。卡 4 真正注册侧栏面板数据路由时再评估是否追加。

入口导出三符号：`name`（= 行 id）、`apply(ctx)`、以及检测/store 纯函数与
`TOOL_COUNT`。副作用一律经 `ctx.effect(fn)`，其返回的清理函数逐个 dispose
已注册工具。

## 配置单元布局

```
<DSH_HOME>/plugins/dsh-vitepress/          # DSH_HOME 缺省 ~/.dsh
├── defaults.json                          # 共享继承层（可缺省/可损坏）
└── workspaces/<sha256(workspaceId)>.json  # 每工作区一个独立单元
```

- **一工作区一文件**：插件装到多个工作区都生效，各工作区文档站互不相干；
  单文件写坏只影响该工作区（损坏隔离），跨工作区数据互不可见。
- **文件名安全化**：`sha256(workspaceId)` 十六进制（定长 64 字符、仅 `[0-9a-f]`）。
  任何 id——含 `/`、`:`、空格、超长 UTF-8——都得到合法且不超长的文件名；原始
  id 存在单元内 `workspaceId` 字段供聚合反解，不需要可逆编码。
- **三层合并**：工作区单元 > `defaults.json` > 代码缺省，且只在读取时合并。
  写回只持久化调用方实际给出的字段，继承来的缺省不会被一次写操作冻结。
- **原子写**：`@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic`（随机后缀
  兄弟文件 + rename；Windows 重试 EACCES/EBUSY/EPERM），不做临时文件直写。
- **不加文件锁**：单实例假设下的读-改-写串行语义（明确的设计取舍）。

### 开关族（互不覆盖，不得共用字段）

| 字段                      | 默认 | 消费方 | 含义                  |
| ------------------------- | ---- | ------ | --------------------- |
| `enabled`                 | 关   | 卡 3   | 配置面监听总闸        |
| `autoUpdate.enabled`      | 关   | 扩 1   | 会话结束后自动更新    |
| `knowledge.enabled`       | 关   | 扩 3   | 知识桥接总闸          |
| `knowledge.exportEnabled` | 关   | 扩 3   | `llms.txt` 导出子开关 |

`knowledge.tokenBudget` 缺省 1200。另有 `probed` / `askedCreate`（卡 4 首检
状态）、`defaultTheme` / `i18n`（卡 4 设置页与 init）、`projects[]` 与
`customContext`（卡 3/4 服务与写作约束注入）。

## 工作区归属判定

工具不需要 `workspaceId` 入参，自动归属：

```
exec.agent.session.header.cwd        # 会话创建时固定，不随 worktree 漂移
  → ctx.workspaceRegistry.resolveByPath(cwd)   # 每次调用时重读
  → { id, path }
```

`workspaceRegistry` **调用时软取**（`ctx.get('workspaceRegistry')`），既不进
`inject` 也不在 `apply` 期捕获：该服务的提供方初始化是 async，`ctx.get` 只返回
提供方 fiber 已 ACTIVE 的服务；若本插件先于注册表就绪装载，`apply` 期捕获的
undefined 会被闭包永久留住，注册表随后就绪也不自愈（HMR 重载后同样会持旧实例）。

任一步失败都抛 `ProjectToolError`（码 `workspaceUnavailable` /
`workspaceUnresolved`）并给出可读原因，**绝不静默写进全局桶**——配置按工作区
隔离，写错工作区等于数据落进别人的工作区。

错误码**写进 message**（`Error: <code>: <detail>`）：宿主 `dsh-tools` 的
`errorInfo()` 只认 `HarnessError` 实例，其余抛错只保留 message，码若只放字段
就到不了模型。对齐本仓 `BoardError` 先例
（`plugins/dsh-kanban/src/local/board-errors.ts`）。

## 项目字段校验

| 字段       | 规则                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| `root`     | **必须是绝对路径**（Windows 与 POSIX 语义都接受）；相对路径语义取决于进程 cwd，与按会话工作区归属的模型冲突 |
| `docsRoot` | 相对 root，**不得 `..` 逃逸**；卡 3 会用它拼真实路径去 spawn                                                |
| `mode`     | 只接受 `dev` / `preview`，非法值报错而非静默取默认                                                          |
| `port`     | 1..65535 的整数                                                                                             |

校验在**工具层与读取侧共用同一份实现**（`isAbsoluteRoot` /
`isEscapingDocsRoot` 在 store 层）：工具拦住新写入，读取侧拦住手工编辑的坏值，
坏数据不会悄悄进入运行期。`normalizeRoot` 保留 `C:\` / `C:/` / `/` 的根形态——
无条件剥尾分隔符会把 `C:\` 削成 `C:`，而 `C:` 在 Windows 下是「C 盘当前目录」。

## 容错边界

| 故障                      | 行为                                           |
| ------------------------- | ---------------------------------------------- |
| 单个工作区单元 JSON 损坏  | 该工作区按空配置处理 + 告警，其他不受影响      |
| 单元 `schemaVersion` 超前 | 按损坏处理（不猜测未来格式）                   |
| `defaults.json` 缺失/损坏 | 降级为空继承层（继承层坏不该让插件瘫痪）       |
| 项目条目单条非法          | 丢弃该条，保留其余（不丢整个列表）             |
| 工作区已不存在的残留单元  | 聚合视图标注 `orphan`，**绝不自动删除**        |
| `remove` 未命中           | 返回 `notFound` 且**不落盘**（不凭空造空单元） |
