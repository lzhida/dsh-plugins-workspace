# @zhidal/dsh-vitepress

dsh（DeepSeek Harness）的 VitePress 文档站插件：**检测项目是否为 VitePress 项目**、
按工作区持久化文档配置、按需在线验证（默认关闭）、会话内引导创建与侧栏配置面板。

> 本包当前处于系列开发中（卡 1 / 共 10 卡）。卡 1 只落包骨架与检测纯函数，
> 尚未注册任何工具，**工具数 = 0**。

## 状态与工具数口径

工具数在三处保持一致：本 README、`src/index.ts` 头注释与契约测试
`src/index.test.ts` 的 `TOOL_COUNT` 断言（卡 5 再补第四处
`docs/plugins/dsh-vitepress/index.md`）。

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
（`dsh-vitepress`）一致。卡 1 **不**声明行级 `inject`：cordis 的 inject 是硬
依赖，服务缺失时整个 fiber 停在 INACTIVE、`apply` 根本不执行，而卡 1 的插件
没有任何 web 面——声明 `webServer` 会让它在 headless / CLI profile 下完全不
装载。卡 4 真正注册侧栏面板数据路由时再追加。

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

## 开发

```sh
pnpm --filter @zhidal/dsh-vitepress typecheck
pnpm test            # 根目录跑，vitest 零配置发现 src/**/*.test.ts
pnpm format && pnpm lint && pnpm format:check
```

## License

MIT
