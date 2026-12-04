# dsh-vitepress bundle 架构与接线面

本文记录 `@zhidal/dsh-vitepress` 在 dsh bundle 里的接线方式、配置单元布局与
**工具数登记口径**。工具数是本系列的硬门禁：三处代码/文档登记必须与契约测试
断言一致，改数字时同步全部位置。

## 工具数登记（当前 = 7）

| 登记位置                                             | 载体                                     | 补A 状态 |
| ---------------------------------------------------- | ---------------------------------------- | -------- |
| 代码头注释                                           | `src/index.ts` 文件头「工具数口径」段    | ✅       |
| README                                               | `README.md`「状态与工具数口径」表        | ✅       |
| 本文件                                               | `docs/bundle-architecture.md`（本表）    | ✅       |
| 契约测试                                             | `src/index.test.ts` 的 `TOOL_COUNT` 断言 | ✅       |
| 仓库级用户文档 `docs/plugins/dsh-vitepress/index.md` | 卡 5 收口时补入（避免与 e2e 卡重复建设） | ⏳ 卡 5  |

演进路径：卡 1 = 0 → 卡 2 = 3 → 卡 3 = 4 → 卡 4 = 6 → **补A = 7** →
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
（检测纯函数、store）仍可用。**卡 4 定了面板数据通道后结论不变**：面板路由走**惰性注入**
（`ctx.inject(['webServer'], …)`）——子 fiber 在 webServer 就绪时才触发并注册
路由，缺席时保持 PENDING，工具面照常可用，因此仍然**不**追加
`inject: [webServer]`。

入口导出三符号：`name`（= 行 id）、`apply(ctx)`、以及检测/store 纯函数与
`TOOL_COUNT`。副作用一律经 `ctx.effect(fn)`，其返回的清理函数逐个 dispose
已注册工具。

**插件级 inject ≠ 行级 inject**：插件入口的 `export const inject = ['tools',
'systemPrompt']` 是插件自身的依赖声明（`systemPrompt` 用于注册引导 section）；
cordis.patch.yml 的行级 inject 是 bundle 补丁行的依赖声明。两者互不替代——行级
不写 `inject: [webServer]` 的理由如上，插件级写 `systemPrompt` 则不增加不可用
风险（宿主 `tools` 服务自身就 `inject: ['systemPrompt']`）。

## client 半区与面板数据通道（卡 4）

本包是**双半区**插件：host 半区（`src/`，工具 + 路由）与 client 半区
（`client/`，侧栏面板 React 组件）。

| 半区   | 载体                                                     | 何时装载       |
| ------ | -------------------------------------------------------- | -------------- |
| host   | `src/index.ts`（`main`）                                 | 始终           |
| client | `client/index.js`（esbuild 产物，`exports["./client"]`） | 仅 web profile |

client 半区产物由 `scripts/build-client.ts` 构建（`prepare` 钩子），**不入库**
（`.gitignore` 忽略 `client/index.js` + `.map`），与
`plugins/dsh-open-design`、`plugins/dsh-anytype` 的做法一致。构建用 esbuild
`--format=cjs` + banner/footer 包进 `globalThis.__ModuleLoader__.load({id,
factory})` 闭包；react 家族全部 external；手写 CSS 经 `__PANEL_CSS__` 注入产物，
运行时由 `client/src/theme.ts` 同步挂 `<style data-plugin-css>`。

面板样式只用 `--dsw-alias-*` token（不写死颜色、不引 Tailwind——preflight 会
全局 reset 宿主 DOM），不用 iframe（浏览链接走宿主浏览器）。

面板数据通道（host 半区 `src/host/panel-routes.ts`）：

| 路由                        | 方法 | 作用                                           |
| --------------------------- | ---- | ---------------------------------------------- |
| `/dsh-vitepress/workspaces` | GET  | 可选工作区列表（id / path / title）            |
| `/dsh-vitepress/state`      | GET  | 所选工作区的面板状态                           |
| `/dsh-vitepress/settings`   | POST | 写设置面（enabled / theme / i18n / knowledge） |
| `/dsh-vitepress/serve`      | POST | 起停 / 查询该工作区已登记项目的进程            |

用 `webServer.register`（同源 HTTP）而非 `remote.commands` 桥接：零新概念、
同源免鉴权、可读可调试。代价是**路由没有会话上下文** ⇒ `workspaceId` 由
客户端显式带在 query 上；宿主会话快照不带工作区 id，客户端也无从推断，故面板
顶部提供**工作区选择器**（选择记 localStorage）。**跨工作区隔离由 host 侧按
`workspaceId` 过滤强制保证**。

面板只写 `enabled` / `defaultTheme` / `i18n.enabled` / `knowledge.*`，不碰
`probed` / `askedCreate` / `projects`；`knowledge.*` 的唯一写入口是面板，
扩 3 只读。

## 构建闸门（补A）

第 7 个工具 `vitepress_build` 与 `vitepress_serve` **共用同一个「进程归插件管」
原则，但生命周期完全不同**：

| 维度     | `vitepress_serve`（卡 3） | `vitepress_build`（补A）                   |
| -------- | ------------------------- | ------------------------------------------ |
| 进程形态 | 常驻 dev / preview server | 一次性构建子进程                           |
| 启动参数 | `dev` / `build --watch`   | `build`（**绝不 `--watch`**）              |
| 管理器   | `ServeManager`            | `BuildManager`                             |
| 清理时机 | 停止 / 卸载               | 退出 / 超时 / 取消 / 卸载                  |
| 结果形态 | 端口 + 进程句柄           | `ok` / `warnings` / `deadLinks` / `errors` |

两个管理器在插件入口**各自注册一条 `ctx.effect` 清理**——卸载时先杀常驻服务，
再 `stopAll()` 掉所有在跑的构建进程树（Windows `taskkill /T /F`、POSIX 进程组），
保证不留孤儿进程。构建子进程在 `spawn` 后**立即**挂 `error` 监听，避免 ENOENT
变成未捕获异常把宿主带走。

**边界**：`root` 必须是调用会话所属工作区里**已登记**的项目，跨工作区返回
`notInWorkspace`；显式构建不受 `enabled`（配置面监听开关）限制；`clean` 只删
`<docsRoot>/.vitepress/dist` 与 `<docsRoot>/.vitepress/cache`，绝对路径、`..`
越界与其他目标一律拒绝。

**预检只告警**：源码级预检（base 斜杠、favicon/head、lang、首页 hero、多页
sidebar、部署配置）只产出 `warnings`，**不阻断构建**——VitePress 各版本配置字段
差异大，源码正则无权替用户判定「不能构建」。

## 命令面登记（卡 4 + 扩 1）

三条斜杠命令经 `@deepseek-ai/dsh-commands` 的 `ctx.commands.register` 注册：
`vitepress-theme`（改主题风格）、`vitepress-i18n`（切多语言）、
`vitepress-update-docs`（基于本轮改动手动更新文档）。

宿主命令语义是「对接收方 agent 执行，**不把命令送进模型**」，返回值直接进 UI——
模型看不到命令结果，因此「问用户」不能指望 agent 接手：插件直接调
`ctx.userQuestions.ask()`（宿主 `@deepseek-ai/dsh-user-questions` 的同一服务，
出厂 `ask_user_question` 工具只是它的 model-facing 包装）弹确认卡，拿到选择后
在命令内完成确定性改造：`vitepress-theme` 写 `.vitepress/theme/index.ts` 入口
（VitePress v1 的 `UserConfig` **没有** `theme` 键，写进去会被静默忽略），
`vitepress-i18n` 建次语言目录 + 写 `locales`（主语言文件留根——`locales.root`
就是默认语言）。**取消与「无交互面」都不算同意**，一律中止且不写任何文件。

**插件不注册同名 `ask_user_question` 工具**（出厂
`@deepseek-ai/dsh-tool-ask-user` 已提供）；直接用 `userQuestions` 服务不违反
这条约束。

**命令数 = 3**，独立登记、不计入 `TOOL_COUNT`：`TOOL_COUNT` 只数 `vitepress_*`
工具（当前 7，终态 9），命令是另一类注册面。

`vitepress-update-docs` 与自动钩子（下节）共用同一条投递管线，但语义不同：
它**不需要确认**（只改文档、不改代码），也**不受 `autoUpdate.enabled` 限制**
（手动是用户的显式意愿），且拿得到活体 `invocation.agent`，因此正常路径是直接
起子代理，而不是像自动路径那样常常只能落 `pending`。

## 会话结束自动更新（扩 1）

`ctx.on('session/disposed', …)` → 过滤三连（`autoUpdate.enabled === true` +
`projects.length > 0` + `git status --porcelain=v1 -uall` 非空）→ 首次确认 →
投递。三个约束值得单独记：

1. **`workspaces` 是取值函数而非对象**。`workspaceRegistry` 是 async provider，
   `apply` 期捕获会永久留住 `undefined`（`ctx.get` 是 strict 的，provider fiber
   未 ACTIVE 时看不见），所以 `AutoUpdateHookDeps.workspaces: () => WorkspaceFace | undefined`
   每次调用现取。
2. **执行体是降级链**。`ctx.subagents.start` 的 `parent: Agent` 在宿主里**必填**
   （用于推子会话工作区与委派深度），而 `session/disposed` 时刻 agent 已死，
   自动路径拿不到父 agent → 降级为 `autoUpdate.pending` 待办标记，由手动命令接手。
   顺带确认：`ctx.schedule` 服务**不存在**（`@deepseek-ai/dsh-schedule` 是会话内
   `'session-local'` 提醒，`new_once` 在全仓 `packages/**` 零命中），不能拿它当执行体。
   子代理面同样是**取值函数**（`() => SubagentFace | undefined`）：`subagents` 也是
   async provider，早捕获会让手动命令永远假性降级。
3. **重试由 `deliverWithRetry` 统一负责，`createUpdateDelivery` 不吞异常**。
   执行体只把「压根没法执行」（无活体父 agent / 宿主无子代理服务）折成 `pending`，
   `subagents.start` 真抛错则原样上抛；`deliverWithRetry` 重试一次，仍失败则告警并
   转 `pending`——自动钩子与手动命令共用这一条，避免「重试」只存在于假 deliver 的
   单测里。`confirmed` 只在「用户明确选了允许」时写——`declined` / `unavailable`
   （宿主没有问答服务）都不写，下次仍会再问。
   `AUTO_UPDATE_MIN_INTERVAL_MS = 60_000` 按工作区节流，**且节流记账在「有实质变更」
   之后**（先记账会让先结束的子代理会话白烧窗口、静默吞掉主会话的更新），
   `seenSessions` 防单会话重入。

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
