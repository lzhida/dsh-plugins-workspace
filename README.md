# dsh-plugins-workspace

[English](./README.en.md) | 简体中文

[dsh](https://www.npmjs.com/package/@deepseek-ai/dsh)(DeepSeek Harness)插件仓库——TypeScript + cordis 插件 monorepo。当前收录 11 个包:6 个公开包 [@zhidal/dsh-llm-fallback](./plugins/dsh-llm-fallback/README.md)与 [@zhidal/dsh-patent](./plugins/dsh-patent/README.md)(已发布 npm)、[@zhidal/dsh-victauri](./plugins/dsh-victauri/README.md)(构建式发行,首发版本)、任务看板三件套 [@zhidal/dsh-kanban](./plugins/dsh-kanban/README.md) / [@zhidal/dsh-kanban-mode](./plugins/dsh-kanban-mode/README.md) / [@zhidal/dsh-kanban-bundle](./plugins/dsh-kanban-bundle/README.md)(首发版本),以及 5 个内部私有包 [@zhidal/dsh-anytype](./plugins/dsh-anytype/README.md) / [@zhidal/dsh-decision](./plugins/dsh-decision/README.md) / [@zhidal/dsh-guided-goal](./plugins/dsh-guided-goal/README.md) / [@zhidal/dsh-open-design](./plugins/dsh-open-design/README.md) / [@zhidal/dsh-vitepress](./plugins/dsh-vitepress/README.md)(private,未发布 npm);公开包均为构建式发行,入口为 esbuild 打包的 dist。

> **项目状态**:本仓库是个人开发/实验项目,代码主要为开源共享而公开。**不保证持续维护**,Issue / PR 不一定会被处理;各包 API 与插件行为**可能随时发生破坏性变更**(包括 patch / minor 版本),不承诺向后兼容。生产环境使用请自行评估风险并锁定依赖版本。

> **纯 AI 开发**:本仓库的全部代码均由 AI 编码代理生成。

## 插件

### @zhidal/dsh-llm-fallback

dsh 的模型回退插件:拦截全局 LLM 调用,**会话页面指定的模型**(事实主模型)失败时,按回退队列自动切换到下一个 `provider/model`,**对话不中断**。支持每候选重试次数(`retriesBeforeSwitch`)、失败候选冷却跳过与可视化配置卡,失败码路由只按宿主稳定失败码决策。特性、原理、配置与故障排查详见 [plugins/dsh-llm-fallback/README.md](./plugins/dsh-llm-fallback/README.md);后续策略演进(时段限制、成本路由等)的盘点与决策清单见 [docs/llm-fallback-roadmap.md](./docs/llm-fallback-roadmap.md)。

### @zhidal/dsh-patent

dsh 的「专利交底」预设包:以发明人模式提供交底书撰写工具行——权利要求结构校验、交底书模板填充(bundled docx / 用户自带模板 / markdown 自填三路径)与格式合规检查,并内嵌方法论 skill。详见 [plugins/dsh-patent/README.md](./plugins/dsh-patent/README.md)。

### @zhidal/dsh-victauri

dsh 的 Tauri 开发测试环境插件:把 [Victauri](https://github.com/4da-systems/Victauri)(Tauri 应用内嵌的 MCP 服务器)暴露的 **35 个调试/测试工具**全量桥接为 dsh 原生工具,并桥接 `victauri` CLI 能力(check / test / doctor / coverage 等),合计 **39 个 dsh 工具**(含 CLI 桥、CLI 探测、工具发现与 `victauri_doctor` 桥接体检)。主通道 REST 直连 Victauri discovery,辅通道 spawn CLI,连接惰性建立。工具清单、配置与故障排查详见 [plugins/dsh-victauri/README.md](./plugins/dsh-victauri/README.md)。

### @zhidal/dsh-kanban

dsh 的任务看板板服务(vendored 自上游 cloader/dsh-taskboard v0.10.0):多项目任务卡、认领/门禁(blockedBy 依赖)、评论、验收清单、执行报告与定时调度(scheduler 每分钟 tick),并自带看板 Web 面板(`/dsh-kanban`)。以 JS 为入口的构建式发行,支持实体安装。已知限制:上游测试不随包、`engines.dsh >= 0.2.2-rc.3`(对齐上游 README 建议,宿主 0.2.1-rc.2 安装会被兼容性守卫拒绝)。详见 [plugins/dsh-kanban/README.md](./plugins/dsh-kanban/README.md)。

### @zhidal/dsh-kanban-mode

dsh 的「看板模式」agent 预设包:注册 `kanban-mode` 预设、`kanban-task-create` skill 与三个看板工具(`kanban_ready_cards` / `kanban_plan_check` / `kanban_schedule_run`),让 agent 会话按看板纪律工作。零 `@deepseek-ai/*` 运行时依赖;编程式预设注册,与声明式预设互斥;必须与 dsh-kanban 同装(缺服务时降级)。详见 [plugins/dsh-kanban-mode/README.md](./plugins/dsh-kanban-mode/README.md)。

### @zhidal/dsh-kanban-bundle

看板三件套的一键 bundle(纯 manifest,无代码):一条 `plugin add` 同时安装 dsh-kanban 与 dsh-kanban-mode 两个插件行,各带 `!!js` 守卫防同包名不同 id 的双实例双调度器。注意:行 id 必须与组件包一致(loader 按 id 去重);不要把 insert 行拷进 profile patch;组件包与 bundle 同装时面板开关会失效。三个新包均为 0.1.0 首发,按仓库「首发例外」不经 changeset。详见 [plugins/dsh-kanban-bundle/README.md](./plugins/dsh-kanban-bundle/README.md)。

## 安装

前置:Node ≥ 22、pnpm 11、已安装 dsh。

```sh
dsh plugin add @zhidal/dsh-llm-fallback                       # npm 安装(推荐)
dsh plugin add link:<仓库绝对路径>/plugins/dsh-llm-fallback  # 仓库内开发(link: 必须是绝对路径)

dsh plugin add @zhidal/dsh-victauri                           # npm 安装(推荐)
dsh plugin add link:<仓库绝对路径>/plugins/dsh-victauri      # 仓库内开发(link: 必须是绝对路径)

dsh plugin add @zhidal/dsh-patent                             # npm 安装(推荐)
dsh plugin add link:<仓库绝对路径>/plugins/dsh-patent        # 仓库内开发(link: 必须是绝对路径)

dsh plugin add link:<仓库绝对路径>/plugins/dsh-kanban-bundle # 看板三件套一键安装(bundle,开发期 link:)
# 组件包单独安装:
dsh plugin add link:<仓库绝对路径>/plugins/dsh-kanban
dsh plugin add link:<仓库绝对路径>/plugins/dsh-kanban-mode
```

完整安装方式(npm / link / git / tarball)、`allowBuilds` 放行与安装验证见各包 README([dsh-llm-fallback](./plugins/dsh-llm-fallback/README.md) / [dsh-victauri](./plugins/dsh-victauri/README.md) / [dsh-patent](./plugins/dsh-patent/README.md))。

> **新增 TS 源码入口插件时注意**:TS 源码入口(`main: "src/index.ts"`)仅支持本地 `link:`(绝对路径)安装——`link:` 相对路径按 pnpm 语义解析到 profile 目录,必败;git/npm/tarball 实体安装会被 Node 以 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 拒绝。需要实体安装必须像 dsh-llm-fallback 一样以 dist 为入口(esbuild 构建)。

## 开发

```sh
pnpm install        # 安装依赖并自动执行 lefthook install;同时触发各构建式插件的 prepare 构建 dist
pnpm lint           # ESLint(flat config,TS)
pnpm format         # Prettier 写入(format:check 仅校验)
pnpm typecheck      # 递归各包 tsc --noEmit
pnpm test           # Vitest,全仓 src/**/*.test.ts
```

- **构建式发行**:`@zhidal/dsh-llm-fallback` 的 `main` 指向 esbuild 打包的 `dist/index.js`(`pnpm --filter @zhidal/dsh-llm-fallback build` 单独重建)——这是宿主 Node 拒绝对 node_modules 下 `.ts` 文件做 type-stripping 时的唯一可行入口方案;
- **E2E**:无专用脚本——按 [.agents/skills/dsh-plugin-dev/SKILL.md](./.agents/skills/dsh-plugin-dev/SKILL.md) §5 的手工 CLI 流程,以独立 profile(默认 `test`)启动真实 dsh 实例;插件列表按 profile 隔离,`DSH_HOME` 共享全局 `~/.dsh`(模型凭证不隔离);断言 `[dsh-llm-fallback] plugin loaded` 加载日志、端口可达与 tokened URL 页面健康,测完 `plugin remove` 清理;
- **新增插件**:仿照 `plugins/dsh-llm-fallback/package.json` 建 `plugins/<name>/` 即可,`pnpm-workspace.yaml` 自动收录;`@deepseek-ai/cordis` 只放 `devDependencies` 且仅 `import type` 引入(运行时由宿主提供);
- **版本与发布**:Changesets(`pnpm changeset` → `changeset:version`)+ `{短包名}-v{X.Y.Z}` git tag 触发 npm 发布流水线,详见 [.changeset/README.md](./.changeset/README.md) 与 [scripts/release/README.md](./scripts/release/README.md);
- **提交规范**:中文 Conventional Commits;开发走 `feat/*`、`fix/*` 分支合入 `dev`,验证后合入 `main`。
- **CI**:GitHub Actions 流水线([.github/workflows/ci.yml](.github/workflows/ci.yml))在 push / PR 面向 `main`、`dev` 时运行,Ubuntu 上 Node 22 / 24 双版本执行与本地一致的 `format:check → lint → typecheck → test` 门禁链;[tests/ci-workflow.test.ts](tests/ci-workflow.test.ts) 作为配置回归测试,守护工作流引用的脚本、门禁顺序与 action 固定版本。e2e 与 npm 发布不在 CI 范围内(前者需真实 dsh 实例与凭证,后者需发布授权)。

## License

本仓库整体以 [MIT](./LICENSE) 许可;个别包目录内另有 `LICENSE` 的(如源自 Apache-2.0 上游的 `@zhidal/dsh-kanban`),以该包内许可为准。
