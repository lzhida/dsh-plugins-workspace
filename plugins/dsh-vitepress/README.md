# @zhidal/dsh-vitepress

dsh（DeepSeek Harness）的 VitePress 文档站插件：**检测项目是否为 VitePress 项目**、
按工作区持久化文档配置、按需在线验证（默认关闭）、会话内引导创建与侧栏配置面板。

> 本包当前处于系列开发中（补A 完成 / 共 10 卡）。卡 1 落包骨架与检测纯函数，
> 卡 2 落按工作区隔离的配置持久化与 3 个项目工具，卡 3 落配置面监听与
> vitepress 进程管理，卡 4 落检测/建站工具、system-prompt 引导、命令面与
> 侧栏配置面板，扩 1 落会话结束自动更新文档（含手动命令），补A 落一次性构建
> 闸门 `vitepress_build`，补B 落多页骨架与 sidebar/nav 推断，扩 3 落知识桥接
> （`vitepress_wiki_search` / `vitepress_wiki_read`），**工具数 = 9（终态）**。

## 状态与工具数口径

工具数在四处保持一致：`src/index.ts` 头注释（单一事实来源 `TOOL_COUNT`）、
本 README、`docs/bundle-architecture.md` 与契约测试 `src/index.test.ts` 的
断言（卡 5 再补第五处仓库级用户文档 `docs/plugins/dsh-vitepress/index.md`）。

| 阶段                   | 新增工具                                                                        | 累计          |
| ---------------------- | ------------------------------------------------------------------------------- | ------------- |
| 卡 1 骨架 + 检测纯函数 | —                                                                               | **0**         |
| 卡 2 store + 项目工具  | `vitepress_project_add` / `vitepress_project_remove` / `vitepress_project_list` | 3             |
| 卡 3 监听 + 进程       | `vitepress_serve`                                                               | 4             |
| 卡 4 引导 + 面板       | `vitepress_detect` / `vitepress_init`                                           | 6             |
| 扩1 自动更新文档       | —（只加命令，不加工具）                                                         | 6             |
| 补A 构建闸门           | `vitepress_build`                                                               | 7             |
| 扩3 知识桥接           | `vitepress_wiki_search` / `vitepress_wiki_read`                                 | **9（终态）** |

## 安装（开发期）

本包是 **TS 源码入口**（`main: "src/index.ts"`），只支持 `link:` 安装——
Node 原生 type-stripping 仅在 link 形态下可用，实体安装（git/npm/tarball）会被
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 拒绝。

```sh
dsh plugin --profile test add link:<仓库绝对路径>/plugins/dsh-vitepress
```

⚠️ **侧栏面板（client 半区）需要先构建**：`client/index.js` 是 `scripts/build-client.ts`
的 esbuild 产物，按仓库纪律**不入库**（与 `dsh-open-design` / `dsh-anytype` 一致），
而 `package.json` 的 `exports["./client"]` 指向它。所以 link 安装后必须跑一次：

```sh
pnpm --filter @zhidal/dsh-vitepress run build:client
```

否则宿主找不到 client 产物，**面板静默缺失**（工具面与引导链路不受影响）。
`prepare` 脚本已挂 `build:client`，`pnpm install` 时会自动执行一次。

`cordis.patch.yml` 提供单条 insert 插件行，行 id 与入口导出的 `name`
（`dsh-vitepress`）一致。**不**声明行级 `inject`：cordis 的 inject 是硬依赖，
服务缺失时整个 fiber 停在 INACTIVE、`apply` 根本不执行，而本插件没有任何必须
依赖的 web 面——声明 `webServer` 会让它在 headless / CLI profile 下完全不装载。
卡 4 定了面板数据通道后结论不变：**不**声明行级 `inject`。面板路由改走**惰性注入**
（`ctx.inject(['webServer'], …)`）——子 fiber 在 webServer 就绪时才触发回调，
缺席时保持 PENDING，九个工具与引导链路照常可用；这也是本仓既有做法
（`plugins/dsh-llm-fallback/src/index.ts:414`、`plugins/dsh-kanban/src/index.ts:365`）。

## 检测纯函数（卡 1）

`src/detect.ts` 导出 `detectVitePressProject(root, fs, hints?)`：三路信号 +
一路语境信号，文件系统访问经注入的 `DetectFs` 读接口（便于单测，不需要真磁盘）。

| 信号         | 依据                                                                                                          | 是否影响判定 |
| ------------ | ------------------------------------------------------------------------------------------------------------- | ------------ |
| `dependency` | 根（或 hints 子包）`package.json` 的 `dependencies` / `devDependencies` / `peerDependencies` 声明 `vitepress` | 是           |
| `structure`  | `.vitepress/config.{mts,ts,js,mjs}` 存在                                                                      | 是           |
| `script`     | `docs:dev` / `docs:build` / `docs:preview` 值形如 `vitepress dev <dir>`，反解出 `docsRoot`                    | 是           |
| `context`    | `vue` / `@vitejs/plugin-vue` 依赖，或根目录浅层 `.vue` 文件 → `projectKind: 'vue'`                            | 否（仅展示） |

返回体 `DetectResult` 是本系列的数据契约（卡 4 的 `vitepress_detect` 工具与
引导链路消费），字段：`hasVitepress` / `confidence`（`high`/`medium`/`low`/`none`）/
`projectRoot` / `docsRoot` / `configPath` / `projectKind` / `signals[]` /
`hintsUsed[]` / `probed[]`。**`docsRoot` 的语义是「相对 `projectRoot`」**，两者
始终成对回填——monorepo 子包命中时都指向该子包，下游不会按根目录错解路径。

### hints：适应不同项目架构

检测不能只看「有没有 vitepress 依赖」——monorepo 子包、非标准文档目录都很常见，
故 `hints` 允许调用方（agent）补足：

```ts
await detectVitePressProject(root, fs, {
  docsRoot: 'website', // 非标准文档目录，追加探测点
  packageDirs: ['packages/site'], // monorepo 子包，每个按独立项目根探测（上限 10）
});
```

探测范围有硬边界：只探根、`docs/`、`hints.docsRoot` 与 `hints.packageDirs`
（每个子包探 `<pkg>/docs` 与 `<pkg>` 两处），**绝不做全树递归**。

## 配置持久化（卡 2）

插件装到多个工作区都生效，而各工作区的文档站互不相干——因此配置**按工作区
隔离**，一个工作区一个独立文件：

```
<DSH_HOME>/plugins/dsh-vitepress/        # DSH_HOME 缺省 ~/.dsh
├── defaults.json                         # 共享继承层（可缺省）
└── workspaces/<sha256(workspaceId)>.json # 每工作区一个单元
```

文件名取 `sha256(workspaceId)` 的十六进制（定长 64 字符、仅 `[0-9a-f]`）：任何
id——含 `/`、`:`、空格、超长 UTF-8——都得到合法且不超长的文件名；原始 id 存在
单元内的 `workspaceId` 字段里供聚合反解，不需要可逆编码。

**合并优先级：工作区单元 > `defaults.json` > 代码缺省**，且只在读取时合并——
写回只持久化调用方实际给出的字段，所以「继承来的缺省」不会被一次写操作冻结。

**四个开关族互不覆盖**（用户 2026-12-01 裁定）：

| 字段                      | 默认 | 消费方 | 含义                  |
| ------------------------- | ---- | ------ | --------------------- |
| `enabled`                 | 关   | 卡 3   | 配置面监听总闸        |
| `autoUpdate.enabled`      | 关   | 扩 1   | 会话结束后自动更新    |
| `knowledge.enabled`       | 关   | 扩 3   | 知识桥接总闸          |
| `knowledge.exportEnabled` | 关   | 扩 3   | `llms.txt` 导出子开关 |

`knowledge.tokenBudget` 缺省 1200。卡 4 另有 `probed`（首检状态）与
`askedCreate`（是否已问过创建）避免每会话重复检测与追问。

**容错边界**：单个单元文件损坏只跳过该工作区并告警，其他工作区不受影响；
`defaults.json` 缺失或损坏降级为空继承层（继承层坏掉不该让插件瘫痪）。写入
走 `@deepseek-ai/dsh-atomic-write`（随机后缀兄弟 + rename），读者只会看到旧的
完整内容或新的完整内容。不做跨进程文件锁（单实例假设）。

## 工具（卡 2 + 卡 3 + 卡 4 + 补A）

| 工具                       | 作用                                                      |
| -------------------------- | --------------------------------------------------------- |
| `vitepress_project_add`    | 登记/更新当前工作区的一个文档站项目（同 root 覆盖）       |
| `vitepress_project_remove` | 按 root 移除项目；未登记返回 `removed=false` + `notFound` |
| `vitepress_project_list`   | 列当前工作区项目；`allWorkspaces=true` 返回跨工作区聚合   |
| `vitepress_serve`          | 手动启停 vitepress 进程（`action=start\|stop\|status`）   |
| `vitepress_detect`         | 检测当前工作区是否为 VitePress 项目（幂等，首检状态落盘） |
| `vitepress_init`           | 按项目上下文初始化文档站骨架（幂等，不装依赖）            |
| `vitepress_build`          | 一次性构建（`action=build`）/ 受控清理（`action=clean`）  |

**工作区归属由工具自动判定，不需要入参**：`exec.agent.session.header.cwd` →
`ctx.workspaceRegistry.resolveByPath(cwd)`。任一步失败都返回明确错误，**绝不
静默写进全局桶**——配置按工作区隔离，写错工作区等于数据落进别人的工作区。
`workspaceRegistry` 走软取（`ctx.get('workspaceRegistry')`）而非 `inject`：硬
注入会让插件在无该服务的宿主形态下整个停摆。

`vitepress_project_add` 的 `customContext`（`{ notes?, files? }`）在覆盖更新时
**缺省保留原值**——静默清空用户登记的写作约束比「不更新」更糟；`files` 只登记
相对路径引用，不校验文件是否存在。跨工作区聚合视图会把「工作区已不存在」的
残留单元标注为 `orphan`，但**不自动删除**。

## 配置面监听与进程管理（卡 3）

### 只监听配置面（用户裁定三）

静态文档站更新 md 文件**本身就是文档内容更新**，写完文件即生效，不需要任何
进程。只有 VitePress **配置改动**才可能改变站点行为，才值得起一个
`vitepress dev` 在线看一眼。因此监听对象严格限定为：

- `<docsRoot>/.vitepress/config.{mts,ts,js,mjs}`
- `<docsRoot>/.vitepress/theme/` 的**浅层**条目

变化时提示「配置已改动，建议 vitepress_serve 在线验证」。**md 变化明确忽略**
（不提示、不拉进程，有单测钉住）；`package.json` 变化同样忽略。

只监听浅层既覆盖配置面，又避免大仓全量递归；另有防抖（缺省 300ms）——连写
多个文件只提示一次。

⚠️ **watch 的是两层目录本身，不是 docsRoot**：宿主 `dsh-fs-local` 的目录 watch
固定 `depth: 0`（`lib/index.js:764-770`），只上报直接子项。把 docsRoot 交给它，
`.vitepress/config.ts` 属于第二层，**一个事件都不会有**（chokidar 5.0.0 实测：
改 `docs/.vitepress/config.ts` → `EVENTS: []`），而 fsWatch 一旦「成功」就不再
降级轮询，功能会静默全失效。所以 `configWatchDirs()` 返回
`<docsRoot>/.vitepress` 与 `<docsRoot>/.vitepress/theme` 两个目录，各自在
depth 0 覆盖范围内。

### 双路径与降级

| 环节 | 优先                                         | 降级                                            |
| ---- | -------------------------------------------- | ----------------------------------------------- |
| 监听 | 宿主 `ctx.fs.watch`（provider 不支持即抛错） | 轮询：`setTimeout` 自续期 + `unref`，间隔 800ms |
| 进程 | `node:child_process` spawn                   | —（选型见下）                                   |

轮询范式对齐 `plugins/dsh-kanban-mode/src/harvest/watcher.ts` 的既有实现（单次定时器
自续期 + 不阻止进程退出）。本仓无 chokidar，**不引入新依赖**。

`ctx.fs` 与 `ctx.workspaceRegistry` 都走**软取**（`ctx.get('fs')`）而非
`inject`：硬注入会让插件在没有该服务的宿主形态下整个停摆。且必须**每次调用
重新取**——async provider 在 init 完成前 `ctx.get` 返回 undefined，早捕获会
永久留住 undefined 且永不自愈。

进程用 `node:child_process` 而非宿主 `ctx.subprocess`，三个理由：① 需要拿子
进程句柄主动 kill 整树并在卸载时 `await` 到真的退出（托管语义只保证 dispose
时终止，拿不到这个同步点，会留孤儿）；② `scrubbedParentEnv` 会剔除所有
`DSH_*`，两条路径环境语义不一致很难查；③ 端口探测要读 stdout（`vitepress dev`
会打印 `Local: http://...`），解析比盲猜可靠。

### 不 spawn `.cmd`（Windows 关键约束）

npm/pnpm 在 Windows 上生成的 bin 是 `.cmd` 包装脚本，而 Node 从 18.20.2 /
20.12.2 起（CVE-2024-27980）**禁止** `shell: false` 时执行 `.bat/.cmd`——会同步
抛 `EINVAL`（本机 Node 26.3.1 实测）。改用 `shell: true` 又会把含空格的
`docsRoot` 拼进命令行，重新引入引号注入问题。

因此本插件直接起 vitepress 的 **JS 入口**：
`<root>/node_modules/vitepress/bin/vitepress.js`，用当前 node 解释器执行。这既
绕开 `.cmd` 限制，又能命中**项目本地**安装的 vitepress，不依赖 PATH。本地找
不到时回退 PATH 上的裸命令名，并给出「请先在项目根 `pnpm add -D vitepress`」的
明确提示。

⚠️ spawn 后必须立刻挂 `'error'` 监听：ENOENT/EACCES/EINVAL 会以 `'error'` 事件
异步抛出，没有监听器时 Node 会当成未捕获异常**直接杀掉整个宿主进程**。本插件
把它收敛成「无法启动 vitepress：…」的工具错误。

### 进程语义

| 项目 mode | 命令                       | 起始端口 | 可访问 URL |
| --------- | -------------------------- | -------- | ---------- |
| `dev`     | `vitepress dev <docsRoot>` | 5173     | ✅ 有      |
| `preview` | `vitepress build --watch`  | 4173     | ❌ 无      |

端口从起始值顺延探测（最多 10 个）；dev 追加 `--strictPort`，让「分配的端口」
与「实际监听端口」严格一致（否则 Vite 会自己再顺延，返回的 url 就错了）。
stdout 解析成功则用解析值，失败回退探测值。

⚠️ **端口探测必须双栈 + connect 优先**，两个坑都实测过：

1. `vitepress dev` 在 Windows 上默认只绑 `::1`（`Get-NetTCPConnection` 显示
   `LocalAddress=::1`）。只探 `127.0.0.1` 会把已占端口判成空闲。
2. 光靠 bind 还不够：Windows 的 `SO_REUSEADDR` 允许特定地址与 wildcard 共存
   绑定，别人绑了 `0.0.0.0` / `::` 时，`bind 127.0.0.1` 与 `bind ::1` **都成功**。
   更糟的是 vitepress 随后也能「绑成功」，但客户端连上去被**旧服务应答**——用户
   拿到一个指向别人服务的 url，`--strictPort` 拦不住这种「绑上了但被劫持」。

因此先做 **connect 探测**（能连上就说明有人在听，无论绑的是特定地址还是
wildcard），再用 bind 兜底捕捉「无监听但端口被保留」。地址族不可用
（`EADDRNOTAVAIL`/`EAFNOSUPPORT`，无 IPv6 的机器）按「不可用但不算占用」处理。

**preview 没有 URL**：`build --watch` 只重建静态产物，不起 HTTP 服务——给它一个
`http://localhost:4173/` 会把用户引到 404。preview 也只等 1.5s 启动宽限
（`PREVIEW_GRACE_MS`），不像 dev 那样等满 30s——理由不是 `build --watch` 不支持
（它支持，rollup 的 watch 模式确实会跑），而是它**不打印端口**，等满 30s 纯属空等；
短窗口只用于暴露「启动即失败」。

启动即退出（配置语法错、缺依赖）一律**抛错**而不是登记一个死进程：否则 `status`
永远显示在跑、返回的 url 点开是连接失败，而 `exit` 事件早在挂监听器之前就发过了，
`running` 里的条目再也不会被清掉。

`serve` **不受 `enabled` 限制**——`enabled` 只管监听是否激活，手动显式调用
随时可用。`start`/`stop`/`status` 都校验 `root` 属于当前工作区，跨工作区返回
`notInWorkspace`；`status` 缺省只列本工作区的进程。

Windows 上 `taskkill /PID <pid> /T /F` 兜底整树；POSIX 用 `detached` + 进程组
`kill`。卸载时 `ctx.effect` 的清理函数返回 Promise，cordis 会 await，确保进程
真的退出再返回。同 root 并发 `start` 经「启动占位」复用同一次启动，不会双 spawn。

### 监听范围是插件级

`enabled` 被定义为**全局开关**，因此监听覆盖全部 `enabled` 工作区已登记的
项目，而不是「当前会话所属工作区」——`apply` 没有会话上下文。按会话裁剪的是
`vitepress_serve`。⚠️ **改 `enabled` 或新增项目后仍需重载插件才会重建监听**：
卡 4 的侧栏面板能把 `enabled` 写进工作区单元，但监听列表是在 `apply` 期按当时的
单元快照建的，面板写入不触发热重建。这是已知缺口，写在「剩余风险」里，不靠
「面板已经能改开关」含糊过去。

## 引导链路（卡 4）

引导面由三块组成：一个 **system-prompt section** + 两个工具（`vitepress_detect` /
`vitepress_init`）。

### section 只提示一次

引导文案注册为 `dsh-vitepress-guide` section（`@deepseek-ai/dsh-system-prompt`，
`order = 700`，落在行为准则区与工具说明区之间），正文**纯静态**、不含任何项目
上下文（上下文由 agent 在调用工具时现取，避免每次会话都注入一大段废话）。

提示条件是三条**同时成立**：① 当前项目不是文档站 ② 该工作区没有登记任何项目
③ 该工作区的 `askedCreate` 为 false。第三条由「已问过创建」的持久化状态保证，
所以**同一个工作区不会被反复追问**。`vitepress_detect` 只在调用方显式传
`markAsked: true` 时才置位——检测本身不置位，否则会出现「没问过却再也不会问」
的死角。

`systemPrompt` 服务是**插件级硬依赖**（`export const inject = ['tools', 'systemPrompt']`），
与 cordis.patch.yml 的行级 inject 是两回事。这条依赖**不增加**不可用风险：宿主
`tools` 服务自身就 `inject: ['systemPrompt']`，而本插件已经硬注入 `tools`，
`systemPrompt` 必然随之就绪。即便如此，运行时仍保留一道防御——读服务本身抛错
时只告警并跳过 section，工具面照常可用。

### detect / init 的分工

`vitepress_detect` 走 `src/detect.ts` 的纯函数（卡 1），把首检结果落进工作区
单元的 `probed` 字段（只存信号摘要，不存整棵目录树）。同一工作区重复调用直接
回缓存（`alreadyProbed: true`），不重复读文件系统；`force: true` 可强制重检。

`vitepress_init` 落地三样东西：`<docsRoot>/index.md`（home layout）、
`<docsRoot>/.vitepress/config.mts`、以及 `package.json` 里的
`devDependencies.vitepress` 与三条脚本（`docs:dev` / `docs:build` /
`docs:preview`）。

| 边界     | 行为                                                           |
| -------- | -------------------------------------------------------------- |
| 幂等     | 已有 `.vitepress/` 或已有 `docs:dev` 脚本 → 拒绝覆盖，返回现状 |
| `force`  | 显式 `force: true` 才允许覆盖配置（`index.md` 永不覆盖）       |
| 不装依赖 | 只写声明 + 给 `installHint`（按 lock 文件探测 pnpm/npm/yarn）  |
| 社区主题 | 只在 `themeHint` 提示需自行安装，**不**写进 devDependencies    |
| i18n     | 仅当工作区 `i18n.enabled` 为真时写 `locales` 骨架              |
| 目录逃逸 | `docsRoot` 逃出项目根 → 明确报错                               |

语言判定先看项目（读 README.md / package.json，CJK 字符按 4 倍权重计），再看
宿主语言；主语言落 `root` key，另一语言作附加 locale。写入配置时**保留**既有
`port` / `customContext`。

### 检索指引：先 search 再 read

引导 section 里带一条检索纪律：**知识索引是导航，不是全文**。需要项目细节时先调
`vitepress_wiki_search` 定位条目，命中后再调 `vitepress_wiki_read` 取那一篇的
正文；不要把索引当全文读，也不要凭索引标题猜内容。

section **不含**知识索引正文——那由扩 3 负责（它把索引自动注入本轮上下文），
重复塞正文会双重占用上下文。两个检索工具由扩 3 落地，卡 4 只是先把口径写进
引导文案。

## 侧栏配置面板（卡 4）

面板是 client 半区（React），数据通道在 host 半区：`src/host/panel-routes.ts`
经 `ctx.webServer.register` 注册四条**同源**路由。

| 路由                        | 方法 | 作用                                                            |
| --------------------------- | ---- | --------------------------------------------------------------- |
| `/dsh-vitepress/workspaces` | GET  | 可选工作区列表（id / path / title）                             |
| `/dsh-vitepress/state`      | GET  | 所选工作区的面板状态（登记项目 + 运行态 + 设置）                |
| `/dsh-vitepress/settings`   | POST | 写设置面（`enabled` / `defaultTheme` / `i18n` / `knowledge.*`） |
| `/dsh-vitepress/serve`      | POST | 起停 / 查询该工作区已登记项目的进程                             |

**为什么用 `webServer.register` 而不是 `remote.commands`**：① 零新概念，
面板与工具共用一条 HTTP 通道，不必再桥一套命令协议；② 同源，免鉴权与 CORS
折腾；③ 路由与 handler 都是可读代码，调试时直接看网络面板。代价是
**webServer 路由没有会话上下文**——所以 `workspaceId` 由客户端显式带在 query 上。

⚠️ **因此工作区由用户在面板里选**：宿主会话快照不带工作区 id（客户端无从推断
「当前会话属于哪个工作区」），面板顶部提供工作区选择器，选择结果记在
localStorage，首屏默认取列表第一个。**跨工作区隔离由 host 侧强制**：状态与
进程路由都只按 `workspaceId` 过滤，写设置也只写该工作区单元。别的工作区的项目
不会出现在面板里。

面板只写 `enabled` / `defaultTheme` / `i18n.enabled` / `knowledge.*`，**不碰**
`probed` / `askedCreate` / `projects`——前两者是引导链路的状态，后者在
`vitepress_project_add` 手里，面板与它们不双写。`knowledge.*` 是面板的**唯一**
写入口，扩 3（知识桥接）只读不写。

`webServer` 走**惰性注入**（`ctx.inject(['webServer'], …)`）：服务就绪才触发子
fiber 并注册路由，缺席则子 fiber 保持 PENDING——面板没有路由，九个工具与引导
链路照常可用。因此插件行**不需要** `inject: [webServer]`（行级 inject 是硬依赖，
会让整个插件在非 web profile 下停摆）。

### client 半区怎么来的

面板 UI 是 client 半区（React），宿主以 classic script 加载它的构建产物：

```
plugins/dsh-vitepress/
├── client/src/{main.tsx,plugin.tsx,constants.ts,dict.ts,types.ts,api.ts,logic.ts,theme.ts,theme.css}
├── client/src/components/{VitePressPanel.tsx,VitePressIcon.tsx}
├── client/src/api.test.ts
├── scripts/build-client.ts      # esbuild 打包
└── client/index.js              # 构建产物（.gitignore 忽略，不入库）
```

`scripts/build-client.ts` 用 esbuild 的 `--format=cjs` 打包，再用 banner/footer
把产物包进 `globalThis.__ModuleLoader__.load({ id, factory })` 闭包（`id` 从
package.json 读，必须与包名一致，否则宿主 boot graph 报 "loaded without
registering"）。**react / react-dom / react/jsx-runtime 全部 external**——宿主
seed 表提供它们，打包第二份 React 会让 hooks 跨副本调用而崩。手写 CSS 经
esbuild 压缩后以 `__PANEL_CSS__` 注入产物，运行时由 `theme.ts` 同步挂
`<style data-plugin-css>`（宿主认领与清理）。

构建断言（失败即非零退出）：CSS 非空、无 `box-sizing`（禁全局 reset 污染宿主
DOM）、无硬编码颜色（hex/rgb/hsl）、必须含 `--dsw-alias-`；产物不得含 React
实现特征（`__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED`）与
`react-dom.production`，必须含 `data-plugin-css` 与 `--dsw-alias-`。

面板样式**只用 `--dsw-alias-*` token**，不写死颜色也不引入 Tailwind（Tailwind
的 preflight 会全局 reset 宿主 DOM）；**不用 iframe**——浏览链接走宿主浏览器
（`target="_blank"`）。文案全走 `t()`（`client/src/dict.ts` 的中英双语字典），
组件里不出现中英文字面量。

## 命令面（卡 4 + 扩 1）

注册三条斜杠命令（`@deepseek-ai/dsh-commands`）：

| 命令                    | 作用                                         |
| ----------------------- | -------------------------------------------- |
| `vitepress-theme`       | 改主题风格（先 `ask_user_question` 确认）    |
| `vitepress-i18n`        | 切换多语言（破坏性变更，先确认，拒绝即中止） |
| `vitepress-update-docs` | 基于本轮改动手动更新文档（无需确认，见下）   |

**命令自己完成确认与执行**：宿主命令语义是「对接收方 agent 执行，**不把命令送进
模型**」，返回值直接进 UI——模型看不到命令结果。因此「问用户」不能指望 agent
接手：插件直接调 `ctx.userQuestions.ask()`（宿主 `@deepseek-ai/dsh-user-questions`
的同一服务，出厂 `ask_user_question` 工具只是它的 model-facing 包装）弹确认卡，
拿到选择后**在命令内完成确定性改造**：

| 命令                    | 确认后做什么                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `vitepress-theme`       | 写 `.vitepress/theme/index.ts` 主题入口（VitePress v1 的 config **没有** `theme` 键）+ 同步工作区单元的 `defaultTheme` |
| `vitepress-i18n`        | 主语言文件**留根**（`locales.root` = 默认语言）、建次语言目录与 `index.md` 占位、写 `locales`、置 `i18n.enabled`       |
| `vitepress-update-docs` | 收集本轮 `git status --porcelain` 改动 → 组装更新提示词 → 起子代理改写文档（**不需要**确认：它只改文档，不改代码）     |

**命令数 = 3**（`vitepress-theme` / `vitepress-i18n` / `vitepress-update-docs`），独立登记、不计入
`TOOL_COUNT`。

**取消与「无交互面」都不算同意**：用户拒绝、题目被跳过、或宿主没有问答服务时，
命令直接中止且**不写任何文件**。插件**不注册**同名 `ask_user_question` 工具——
出厂 `@deepseek-ai/dsh-tool-ask-user` 已提供，注册同名会撞车；直接用
`userQuestions` 服务不违反这条约束。

命令数**独立登记**，不计入 `TOOL_COUNT`（工具数只数 `vitepress_*` 工具）。

## 会话结束自动更新（扩 1）

工作区单元新增 `autoUpdate { enabled, confirmed?, pending? }`，**默认关闭**（面板
「会话结束自动更新文档」开关）。打开后监听宿主 `session/disposed`，满足三个条件
才动手：

1. 该工作区 `autoUpdate.enabled === true`；
2. 工作区里**至少有一个**已登记项目（没有登记就无从知道该更新哪个站）；
3. 本轮会话在 `session.header.cwd` 下确实有实质改动（`git status --porcelain=v1
-uall` 非空）。

### 首次触发先问一次，答复按工作区记住

首次真正要执行前弹一次确认卡（`ctx.userQuestions.ask()`，与出厂
`ask_user_question` 同一服务），选择持久化到 `autoUpdate.confirmed`。
**取消、跳过、以及「宿主没有问答服务」都不算同意**——后两种情况只告警、不写
`confirmed`、不执行，下次仍会再问一次。

### 没有活体 agent 时降级为待办

`session/disposed` 触发时那个会话的 agent 已经死了。而起子代理在宿主里要求
`parent: Agent` **必填**（宿主用它推子会话的工作区与委派深度），所以自动路径
常常拿不到父 agent。执行体因此是**降级链**：

| 条件                        | 行为                                                |
| --------------------------- | --------------------------------------------------- |
| 有活体父 agent + 子代理服务 | `ctx.subagents.start` 起子代理执行更新              |
| 二者缺一                    | 写 `autoUpdate.pending { at, files }`，面板显示待办 |

待办由手动命令 `vitepress-update-docs` 接手——手动路径拿得到活体
`invocation.agent`，因此正常情况下能直接起子代理。**手动命令不受 `enabled`
限制**（手动是用户的显式意愿），成功后清掉 `pending`。

其它约束：单会话不重入（`seenSessions`）；同一工作区 60s 内不重复尝试
（`AUTO_UPDATE_MIN_INTERVAL_MS`，**记账在「确有实质变更」之后**，否则先结束的
子代理会话会白烧窗口、静默吞掉主会话的更新）；`subagents` 与 `workspaces` 一样
按取值函数现取（两者都是 async provider）；失败由共用的 `deliverWithRetry`
重试一次，仍失败才告警并转 `pending`——**不跨工作区兜底**（只处理 `cwd` 命中的那个工作区）。

## 文档构建与发布闸门（补A）

`vitepress_build` 是第 7 个工具，把「能不能发布」这件事变成一次可判定的调用。

- **`action=build`**：对**当前工作区已登记**的项目跑一次 `vitepress build <docsRoot>`。
  一次性执行，**绝不带 `--watch`**（`--watch` 是常驻进程，那是 `vitepress_serve`
  的活）。返回 `ok` / `outDir`（默认 `<docsRoot>/.vitepress/dist`）/ `durationMs` /
  `warnings` / `deadLinks` / `errors` / `exitCode` / `stderrTail`；失败时额外给
  `causes`——版本不匹配、配置语法错误、资源缺失、依赖未安装四条常见原因。
- **`action=clean`**：只删 `<docsRoot>/.vitepress/dist` 与 `<docsRoot>/.vitepress/cache`
  两个固定目标。绝对路径、`..` 越界与其他路径一律拒绝（`target` 只接受
  `all` / `dist` / `cache`）。`removed` 列本次**真删掉**的，`absent` 列本次范围
  内**本来就不存在**（因而没被删也没被触碰）的，`skipped` 列因不在本次范围内
  **完全没被触碰**的产物。
- **运行时依赖（Windows 限制）**：vitepress 必须以 devDependency 装在
  **项目本地**（`pnpm add -D vitepress`）。Windows 上 spawn 不经 shell，PATH
  上的全局 `vitepress` 命令必然 ENOENT——全局/PATH 兜底不受支持，该情形会
  明确返回 `dependencyMissing: true` 与安装提示，而不是静默失败。

### 预检只告警，绝不阻断

构建前做一轮源码级预检（不执行用户配置源码，只按文本解析）：

| 检查项                   | 提示                                          |
| ------------------------ | --------------------------------------------- |
| `base` 首尾斜杠          | `base` 不是 `/xx/` 形态，静态资源路径可能错位 |
| `favicon` / `head`       | 站点图标与自定义 head 可能缺失                |
| `lang` / `locales`       | 页面语言属性可能不正确                        |
| 首页 `layout: home`      | 缺 `hero`，首页会缺少主视觉                   |
| 多页但没有 `sidebar`     | 多页站点可能缺少侧边导航                      |
| `vercel.json` 等部署配置 | 部署前请核对 base 与部署路径是否一致          |

预检结果只进 `warnings`——VitePress 各版本配置字段差异太大，源码级正则只能提示，
**绝不能替用户决定「不能构建」**。

### 生命周期与边界

- **超时**：默认 5 分钟（`300000ms`），可用 `timeoutMs` 覆盖。超时/取消会杀掉
  **整棵进程树**（Windows 走 `taskkill /T /F`，POSIX 走进程组）。
- **不留孤儿进程**：构建管理器在插件级共享，卸载时经 `ctx.effect` 统一 `stopAll()`。
- **工作区隔离**：`root` 必须是调用会话所属工作区里已登记的项目；跨工作区返回
  `notInWorkspace`——不能拿本会话权限去构建别人工作区的代码。
- **不受 `enabled` 限制**：`enabled` 只管配置面监听，显式构建/清理是用户明确意图。
- **依赖缺失**：vitepress 没装时明确报告 `dependencyMissing=true` 并给出
  `pnpm add -D vitepress`。

## 知识桥接（扩 3）

把工作区已登记项目的文档编译成一份**只含导航信息**的知识索引，供模型检索定位，
并在 system-prompt 里按 token 预算注入轻量摘要。工具新增两个（工具数 7 → **9 终态**）：

- **`vitepress_wiki_search`**：入参 `query`（必填）、`topK`（默认 5，正整数）、
  `workspaceId`（可选，缺省按调用会话解析）。返回
  `entries[{ path, title, summary, snippet, score }]`。索引只存导航，取正文请用 read。
  排序权重 title 4 / headings 3 / keywords 2 / description 1；同分按 path 升序。
- **`vitepress_wiki_read`**：入参 `path`（取 search 命中里的 path）、`workspaceId`。
  返回 `{ path, content }`。读前经 `realpath` 复核，`..`、绝对路径、**符号链接逃逸**
  一律拒绝，路径必须落在某已登记项目的 docsRoot 内。

### 开关（默认全关，均在工作区单元 `knowledge` 下）

| 字段                      | 默认  | 作用                                                                    |
| ------------------------- | ----- | ----------------------------------------------------------------------- |
| `knowledge.enabled`       | false | **总闸**。关则不建索引、不启 md watcher、不注入上下文、不导出 llms.txt  |
| `knowledge.exportEnabled` | false | `llms.txt` / `llms-full.txt` 导出子开关；**父闸关闭时无效**             |
| `knowledge.tokenBudget`   | 1200  | 注入 system-prompt 的 token 预算上限，超出按「最近更新 → path」整条截断 |

总闸关闭时**两个工具依旧注册**（工具数不随开关漂移），只是执行后返回
「该工作区未启用知识桥接，请在面板设置区开启」。面板改开关后经
`onKnowledgeChanged` 就地重启 watcher 与索引，无需重载插件。

### 索引与注入

- 索引扫 `docsRoot` 下 `.md`/`.markdown`，排除 `.vitepress`、`node_modules`、`dist`、
  `public`、`.git` 与隐藏目录；深度 ≤6、单项目页数 ≤500，**不跟随软链**。
  每条 `{ path, title, description, headings, keywords, updatedAt }`，**不存正文**。
- md watcher 只认 `.md`/`.markdown`、去抖 300ms、轮询 2000ms、越 docsRoot 不回调。
- system-prompt 注入注册名 `vitepress:knowledge-index`、order 190、`interpolate: false`。
  **注入能力边界**：宿主 `PromptContext.text` 是同步 provider 且 `AssembleContext`
  不含任何工作区字段，无法在注入时判定当前会话工作区；因此**仅当恰有一个工作区**
  启用知识桥接时才注入该区索引，0 个或多个一律注入空串（防跨区泄漏）。多工作区
  场景下模型仍可手动调用 `vitepress_wiki_search` / `vitepress_wiki_read` 按 workspaceId 检索。
- `llms.txt` / `llms-full.txt` 写到 docs 根，写前校验 docsRoot，已有同名文件**默认不覆盖**
  （记入 `skipped`）。

## 开发

```sh
pnpm --filter @zhidal/dsh-vitepress typecheck
pnpm test            # 根目录跑，vitest 零配置发现 src/**/*.test.ts
pnpm format && pnpm lint && pnpm format:check
```

## License

MIT
