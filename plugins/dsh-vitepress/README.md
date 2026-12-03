# @zhidal/dsh-vitepress

dsh（DeepSeek Harness）的 VitePress 文档站插件：**检测项目是否为 VitePress 项目**、
按工作区持久化文档配置、按需在线验证（默认关闭）、会话内引导创建与侧栏配置面板。

> 本包当前处于系列开发中（卡 3 / 共 10 卡）。卡 1 落包骨架与检测纯函数，
> 卡 2 落按工作区隔离的配置持久化与 3 个项目工具，卡 3 落配置面监听与
> vitepress 进程管理，**工具数 = 4**。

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
| 补A 构建闸门           | `vitepress_build`                                                               | 7             |
| 扩3 知识桥接           | `vitepress_wiki_search` / `vitepress_wiki_read`                                 | **9（终态）** |

## 安装（开发期）

本包是 **TS 源码入口**（`main: "src/index.ts"`），只支持 `link:` 安装——
Node 原生 type-stripping 仅在 link 形态下可用，实体安装（git/npm/tarball）会被
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 拒绝。

```sh
dsh plugin --profile test add link:<仓库绝对路径>/plugins/dsh-vitepress
```

`cordis.patch.yml` 提供单条 insert 插件行，行 id 与入口导出的 `name`
（`dsh-vitepress`）一致。**不**声明行级 `inject`：cordis 的 inject 是硬依赖，
服务缺失时整个 fiber 停在 INACTIVE、`apply` 根本不执行，而本插件没有任何必须
依赖的 web 面——声明 `webServer` 会让它在 headless / CLI profile 下完全不装载。
卡 4 真正注册侧栏面板数据路由时再追加。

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

## 工具（卡 2 + 卡 3）

| 工具                       | 作用                                                      |
| -------------------------- | --------------------------------------------------------- |
| `vitepress_project_add`    | 登记/更新当前工作区的一个文档站项目（同 root 覆盖）       |
| `vitepress_project_remove` | 按 root 移除项目；未登记返回 `removed=false` + `notFound` |
| `vitepress_project_list`   | 列当前工作区项目；`allWorkspaces=true` 返回跨工作区聚合   |
| `vitepress_serve`          | 手动启停 vitepress 进程（`action=start\|stop\|status`）   |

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
`vitepress_serve`。改 `enabled` 或新增项目后需要重载插件才会重建监听（卡 4 的
设置面板会补上热重建）。

## 开发

```sh
pnpm --filter @zhidal/dsh-vitepress typecheck
pnpm test            # 根目录跑，vitest 零配置发现 src/**/*.test.ts
pnpm format && pnpm lint && pnpm format:check
```

## License

MIT
