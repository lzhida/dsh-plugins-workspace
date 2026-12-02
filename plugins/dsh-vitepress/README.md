# @zhidal/dsh-vitepress

dsh（DeepSeek Harness）的 VitePress 文档站插件：**检测项目是否为 VitePress 项目**、
按工作区持久化文档配置、按需在线验证（默认关闭）、会话内引导创建与侧栏配置面板。

> 本包当前处于系列开发中（卡 2 / 共 10 卡）。卡 1 落包骨架与检测纯函数，
> 卡 2 落按工作区隔离的配置持久化与 3 个项目工具，**工具数 = 3**。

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

## 工具（卡 2）

| 工具                       | 作用                                                      |
| -------------------------- | --------------------------------------------------------- |
| `vitepress_project_add`    | 登记/更新当前工作区的一个文档站项目（同 root 覆盖）       |
| `vitepress_project_remove` | 按 root 移除项目；未登记返回 `removed=false` + `notFound` |
| `vitepress_project_list`   | 列当前工作区项目；`allWorkspaces=true` 返回跨工作区聚合   |

**工作区归属由工具自动判定，不需要入参**：`exec.agent.session.header.cwd` →
`ctx.workspaceRegistry.resolveByPath(cwd)`。任一步失败都返回明确错误，**绝不
静默写进全局桶**——配置按工作区隔离，写错工作区等于数据落进别人的工作区。
`workspaceRegistry` 走软取（`ctx.get('workspaceRegistry')`）而非 `inject`：硬
注入会让插件在无该服务的宿主形态下整个停摆。

`vitepress_project_add` 的 `customContext`（`{ notes?, files? }`）在覆盖更新时
**缺省保留原值**——静默清空用户登记的写作约束比「不更新」更糟；`files` 只登记
相对路径引用，不校验文件是否存在。跨工作区聚合视图会把「工作区已不存在」的
残留单元标注为 `orphan`，但**不自动删除**。

## 开发

```sh
pnpm --filter @zhidal/dsh-vitepress typecheck
pnpm test            # 根目录跑，vitest 零配置发现 src/**/*.test.ts
pnpm format && pnpm lint && pnpm format:check
```

## License

MIT
