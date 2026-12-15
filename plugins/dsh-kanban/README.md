# @zhidal/dsh-kanban

源自 [cloader/dsh-taskboard](https://github.com/cloader/dsh-taskboard) v0.10.1（Apache-2.0），**已与上游脱钩、独立演进**（2026-12-01 起：不跟随上游版本，上游仓库仅作历史参考；品牌统一为 `dsh-kanban`：包名 / 行 id / 服务名 / 工具名 / 数据文件名）——宿主权威任务看板插件，与「看板模式」插件（`@zhidal/dsh-kanban-mode`）用 bundle 组合发布。

## 它是什么

宿主权威的任务台账 + 十个 `kanban_*` agent 工具：

- **台账**：任务、评论、验收清单、执行记录全部落宿主本地账本（`dsh-kanban.json`），Web GUI 侧栏实时看板（SSE）。
- **十个工具**：`kanban_list` / `kanban_get` / `kanban_create` / `kanban_update` / `kanban_move` / `kanban_comment_add` / `kanban_comments` / `kanban_delete` / `kanban_checklist` / `kanban_execution_report`。
- **项目边界**：认领与写入按 workspace（项目）划界，跨项目前置引用会被拒绝（`dependency must belong to the same project: <id>`）。
- **依赖门禁**（上游 0.10.0 新增）：卡可声明 `blockedBy` 前置；前置满足口径 = 同项目 ∧ 未删 ∧ 状态 ∈ {`in_review`, `done`}`；四类门禁（agent / manual / scheduled / review）可在看板设置里逐项关闭。
- **依赖总开关**（上游 0.10.1 新增「启用任务依赖」）：**上游缺省关闭，本仓把缺省钉为开启**（`docs/local-patches.json` 登记偏离，见 [`docs/local-changes.md`](./docs/local-changes.md)）——依赖门禁在本仓默认生效；在看板设置里显式关闭后行为与上游一致。
- **执行面**：任务级模型、任务级 agent 预设（`presetId`）、任务级权限、**官方 worktree 隔离**（软依赖 `@deepseek-ai/dsh-experimental-worktree` 的 `ctx.worktrees` 服务；默认分支 `task/<标题>+<任务ID>`）。
- **定时调度**：宿主侧 cron；错过窗口不补跑（一次性卡回退为认领模式，周期卡保留后续窗口）；并发上限默认 3。
- **会话视图看板**：会话视图标签行新增「任务看板」页签，只显示**当前会话所属工作区**的任务（作用域固定，不提供跨工作区切换）。

## 上游来源与脱钩声明

本包源码**源自**上游 `cloader/dsh-taskboard` **v0.10.1**（取自 npm 安装包 `dsh-taskboard@0.10.1` 的 `src/`，63 个文件；上游 README 英文原文存档于 [`docs/upstream-readme.md`](./docs/upstream-readme.md)）。**2026-12-01 起与上游正式脱钩、独立演进**：不再跟随上游版本、不做任何上游侧操作，上游仓库仅作历史参考读物。

脱钩前本仓曾以「vendored 副本 + 逐字一致性契约」方式维护（上游原始哈希清单 [`docs/upstream-sha256.txt`](./docs/upstream-sha256.txt) 与本地哈希快照 [`docs/local-sha256.txt`](./docs/local-sha256.txt) 已**冻结为历史档案**，不再被测试引用）；本地扩展集中在 `src/local/`，历史改动逐条登记在 [`docs/local-patches.json`](./docs/local-patches.json) 与 [`docs/local-changes.md`](./docs/local-changes.md)（保留为历史台账，新改动不再要求逐项登记哈希）。许可与署名见 [`NOTICE.md`](./NOTICE.md) 与 [`LICENSE`](./LICENSE)。

## Worktree 隔离：改用官方服务（本仓本地改造）

本包**不再自建 worktree 能力**（上游的 `prepareWorktree` / `removeWorktree` / 多仓镜像 `prepareMirror` 已全部移除），隔离层改为**软依赖**官方插件 `@deepseek-ai/dsh-experimental-worktree`（由官方 bundle `@deepseek-ai/dsh-experimental-forge-bundle` 提供，服务名 `ctx.worktrees`）：

- **创建**：`ctx.worktrees.create(agent, { name: 分支名, from: 基线提交 })` → 返回 `{ path, branch, baseCommit, repositoryRoot }`；宿主会把该执行会话的有效工作目录切到该检出（会话头 `cwd` 不变，故工作区归属、侧栏分组、文件沙箱边界均不受影响）。
- **缺席即降级**：宿主未启用官方服务时，任务**不报错阻塞**，而是降级为 `isolation:none` 并在执行记录与任务详情页注明「请启用官方 @deepseek-ai/dsh-experimental-forge-bundle 以使用 worktree 隔离」。
- **单仓库**：官方服务只服务一个仓库（池为 `<repo>/.agents/worktrees/<branch>`），上游的**多仓库整区镜像已禁用**；历史遗留的多仓 `branches` 记录仍按仓库合并。
- **续跑语义变化**：官方服务拒绝覆盖既有分支，故同一任务重跑时**优先续用仍存活的检出**（`workingDirectory.set` 指回原检出）；检出已丢失时才会新建，旧版「每次执行重置为全新基线」的行为不再存在。
- **回收**：官方服务把回收挂在**会话归档**事件上（默认 `retainOnArchive=false` 时回收干净且未被引用的检出，**分支保留**）；任务结算不触发回收。检出有未提交修改（含未跟踪文件）时官方拒绝删除，本包的删除入口（任务详情页「🗑 删除 worktree」、⚙ 诊断「遗留 worktree 清理」）同样拒绝并给出提示。
- 决策过程、实测命令与输出见 [`docs/official-worktree-spike.md`](./docs/official-worktree-spike.md)。

## 安装

本包是 **构建式发行**（`main` → `dist/index.js`）：实体安装（npm / git / tarball）可用，TS 源码入口只支持 `link:`。

```sh
# 开发：先构建产物，再装进 profile
pnpm --filter @zhidal/dsh-kanban build
pnpm dsh --profile <profile> plugin add link:<仓库绝对路径>/plugins/dsh-kanban
```

插件行由本包的 `cordis.patch.yml` 提供（行 id `dsh-kanban`）。⚠️ 行 id 已不再与上游一致：**同一 profile 严禁同时安装本包与上游官方 npm 包 `dsh-taskboard`**——两者行 id 不同、互不去重，同装会出现双调度器（定时卡重复执行）与双看板面板。浏览器半区由 `package.json` 的 `dsh.client` 声明加载。

### git 安装（monorepo 子目录）

```sh
pnpm dsh --profile <profile> plugin add "github:lzhida/dsh-plugins-workspace#<ref>&path:plugins/dsh-kanban"
```

`&path:` 是 pnpm 安装 git monorepo 子目录的标准语法，`#<ref>` 可用 `dev` / `main` / commit sha（**本包改名后的代码只在 `dev`，`main` 尚无本包**）。

首次安装会被 pnpm 的构建脚本闸门拦下：

```
[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] Failed to prepare git-hosted package ... : "@zhidal/dsh-kanban@0.1.0" needs to execute build scripts but is not in the "allowBuilds" allowlist.
```

把宿主打印的键抄进**消费 profile 的 `pnpm-workspace.yaml`**（`@` 开头的键务必加 YAML 引号），并固定加一行 `esbuild: true`：

```yaml
allowBuilds:
  '@zhidal/dsh-kanban@https://codeload.github.com/lzhida/dsh-plugins-workspace/tar.gz/<40位sha>#path:plugins/dsh-kanban': true
  '@zhidal/dsh-kanban-mode@https://codeload.github.com/lzhida/dsh-plugins-workspace/tar.gz/<40位sha>#path:plugins/dsh-kanban-mode': true
  esbuild: true
```

要点：

- **每个包各一个键**，键里的包名段必须是该包自己的 `@zhidal/…` 名（写错包名会被 pnpm 直接拒，报 `not in the allowBuilds allowlist`）；第二个键是「看板模式」插件 `@zhidal/dsh-kanban-mode`（npm 安装不需要这一步，git 安装才要为它单独加键）。
- **sha 段是 40 位完整 commit sha**，随远端提交变化——每次更新远端提交后都要把两个键的 sha 一起改掉，否则装到的是旧提交。
- 键内含 `#` 与 URL，须用 YAML 引号包裹；`pnpm` 打印的示例漏了引号，照抄会得到 `bad indentation of a mapping entry`。
- 仓库根 `prepare` 已改为 `lefthook install || exit 0`：git 安装时 pnpm 会在**无 `.git` 的解包目录**里跑嵌套 `pnpm install`，`lefthook install` 在那里必然报 `fatal: not a git repository` 并中断整条安装。
- 聚合包 `@zhidal/dsh-kanban-bundle` **无法 git 安装**：它的依赖写成 `workspace:*`，git / npm / tarball 都无法解析，只能 `link:` 本地装。

实测（2026-11-30，DSH 0.2.2-rc.1 + 隔离 profile）：基座包与 `@zhidal/dsh-kanban-mode` 的 git 安装均通过，`dist/index.js` / `dist/invariant.js` / `dist/client/index.js` 就位；实例加载、十个工具、Web 面板与旧数据文件迁移全部正常。

> **2026-12-15 适配 DSH 0.3.0-rc.2**：`dist/invariant.js` 伴生半区已随宿主移除运行时 invariant 约定一并退役（宿主不再发布 `@deepseek-ai/dsh-invariants`，也不再认 `<包名>/invariant` 子路径；指向旧 invariant id 的 patch 会 warn `patch: entry <id> not found`）。当前产物只余 `dist/index.js`（宿主半区）与 `dist/client/index.js`（浏览器半区）。

## 会话视图看板

会话视图（Conversation）的标签行里多出一个**「任务看板」**页签（`conversation.view` 槽位，order 30）：

- **作用域固定**：只显示**当前会话所属工作区**的任务，不提供跨工作区切换器，也不改动侧栏面板的筛选状态——两侧共用同一份台账与同一条实时流（SSE）。
- **选中态隔离**：会话视图里的详情面板用**本地选中态**，不写共享 controller——在会话视图点卡片不会让侧栏面板跟着打开，在侧栏面板选中别的任务也不会把别的任务拽进会话视图（详情只从本工作区的任务里找）。详情面板的关闭按钮同样只清本地选中态，不会关掉侧栏正在看的任务。
- **跟随侧栏的折叠**：侧栏面板折叠「已完成」后，会话视图的已完成列同步变空（两者共用同一份台账快照，这是有意的联动）。
- **归属解析**：会话 → 工作区的映射由宿主侧解析（workspace registry 持有每个工作区的会话列表），客户端只请求一次 `GET /dsh-kanban/session-workspace?sessionId=…`，随后在本地按 `workspaceId` 过滤。
- **未绑定工作区**：纯聊天会话或已归档的会话没有工作区归属，页签显示提示文案而非错误；任务数量为 0 时各列显示空态。
- **失败与凭据**：归属解析失败显示错误条并提供「重试」；凭据失效（密钥随实例重启轮换）显示统一的「凭据已失效，请刷新页面」横幅，刷新即恢复。
- **实现位置**：视图组件 `src/client/session-board.tsx`（独立文件），槽位注册在 `src/client/official-panel.tsx`。

## 插件详情页设置

看板设置从侧栏面板的设置模态**迁移到插件详情页**（`plugins.row.config` 槽位；key 按「组合包 npm 名 `#` 行 id」规则，两种安装形态各注册一次——`@zhidal/dsh-kanban-bundle#dsh-kanban` 与 `@zhidal/dsh-kanban#dsh-kanban`），做法与官方 `dsh-mnemon` 一致：

- **入口**：宿主「插件管理」里看板基座那一行的详情页（行标题旁出现「配置」控件）；侧栏面板不再保留设置按钮与模态（避免两处入口各自维护）。
- **内容**：与原模态一致的分区——依赖门禁、界面语言、默认工作区、分支命名、外部会话同步、多根工作区认领、默认模型/推理档/预设、默认权限、调度数值、已完成显示上限、数据目录迁移；外部会话同步面板也一并搬进详情页。
- **数据源不变**：设置仍写在插件自己的本地设置文件里，经 `GET/POST /dsh-kanban/settings(/update)` 读写。宿主 `ConfigPageForm` 通道**未被使用**——与 mnemon 一样自持数据源，避免把二十多项看板设置改写成宿主配置语义。
- **实现位置**：无外壳的表单 `src/client/board/SettingsSections.tsx`（自带保存按钮），详情页贡献 `src/client/plugin-settings.tsx`，槽位注册在 `src/client/official-panel.tsx`。
- **前提**：宿主的「配置」控件只在**该行处于启用状态**时出现——行被禁用时浏览器半区不加载，槽位注册也就不存在；启用后重进插件页即可看到。保存成功后表单自动回到「与看板当前设置一致」，其他打开的面板经变更流同步刷新。

## 数据文件位置（插件专属目录）

本插件的全部配置与数据归拢在 `DSH_HOME` 下的专属目录 **`~/.dsh/plugins/dsh-kanban/`**，不与上游官方包（数据散在 `~/.dsh/` 根部）共用任何路径：

| 内容                 | 位置                                                  |
| -------------------- | ----------------------------------------------------- |
| 任务台账             | `~/.dsh/plugins/dsh-kanban/dsh-kanban.json`           |
| 任务模板             | `~/.dsh/plugins/dsh-kanban/dsh-kanban-templates.json` |
| 附件（内容哈希寻址） | `~/.dsh/plugins/dsh-kanban/dsh-kanban-assets/`        |
| 存储位置引导文件     | `~/.dsh/plugins/dsh-kanban/dsh-kanban-storage.json`   |
| 外部同步配置         | `~/.dsh/plugins/dsh-kanban/dsh-kanban-external.json`  |

- 首次启动时自动把**旧默认位置（`~/.dsh/` 根部）**的本插件自有文件搬入专属目录；目标同名已存在则保留两边并告警（防覆盖），搬迁失败只告警不阻断启动，重复启动幂等。
- 旧版官方包的 `dsh-taskboard*` 文件永不被本插件读取、改名或改写——两包可在同一 `DSH_HOME` 下并存（但同一 dsh profile 内仍严禁双装，见安装节的行 id 警告）。
- 存储位置引导文件仍支持自定义数据目录（插件详情页的看板设置可改）：显式配置的自定义目录优先于默认专属目录，其内容不会被搬迁触碰。

## 安全模型（路由密钥校验）

看板的 HTTP 路由面（`/dsh-kanban/*`）需要一枚**实例级密钥**：

- 实例每次启动生成一枚 64 位随机密钥（只在内存里，不落盘），经宿主的 `tapIndex` 注入首页的 `<meta name="dsh-kanban-key">`；宿主首页本身受宿主令牌保护，同机其他进程既拿不到首页，也就拿不到密钥。
- **所有请求都带请求头 `x-dsh-kanban-key`，URL 里不再是任何凭据**：面板请求、`fetch` 事件流（0.4.0 起用 `fetch` + `ReadableStream` 取代 `EventSource`，因为它无法自定义请求头）、附件图片（`fetch` + blob）全部走请求头。早期的 `?key=` / 短时效票据 `?ticket=` 通道已彻底移除，不会再进浏览器历史或可能被写入的访问日志。
- 首页同时注入 `<meta name="referrer" content="no-referrer">`：即便用户手动复制链接/打开新标签，浏览器也不会把带密钥的页面地址作为 Referer 带出去。
- 缺失或不匹配的密钥一律返回 `401 {"ok":false,"error":{"code":"unauthorized",…}}`；跨站预检（OPTIONS）直接 `204`。
- **agent 工具链路不受影响**：`kanban_*` 工具走进程内通道，不需要密钥。
- **宿主与客户端必须同版本发布**：宿主不再识别 `?key=` / `?ticket=` 查询参数（0.2.x 客户端会失效）；客户端 0.4.0 也不再兼容旧宿主（缺 meta 直接报「凭据已失效，请刷新页面」）。

外部脚本调用看板接口需两步（先取密钥，再用密钥请求）：

```bash
# ① 取首页里的密钥（需要宿主令牌；Cookie 形如 dsh-auth-<会话 id>=<token>）
KEY=$(curl -s -H "Cookie: dsh-auth-<会话 id>=<token>" http://127.0.0.1:3865/ \
  | grep -o 'dsh-kanban-key" content="[0-9a-f]\{64\}"' | cut -d'"' -f3)
# ② 带密钥调用
curl -s -H "x-dsh-kanban-key: $KEY" http://127.0.0.1:3865/dsh-kanban/state
```

只读订阅（事件流）同样带请求头，不带 query：

```bash
# ③ 带密钥订阅事件流（URL 无凭据）
curl -s -N -H "x-dsh-kanban-key: $KEY" http://127.0.0.1:3865/dsh-kanban/events
```

已知取舍：

- 密钥每次实例启动轮换：实例重启后旧页面显示「凭据已失效，请刷新页面」横幅，点刷新即恢复（不会白屏，也不会继续打无效请求）。
- 事件流改用 `fetch` + `ReadableStream` 自行解析 SSE 帧（浏览器 `EventSource` 无法自定义请求头），断线后自动重连；连续 5 次失败才提示刷新。
- 跨源图片（markdown 里的外链）**直连加载、不携带任何凭据**（同源附件才走 `fetch` + blob）；保持上游行为，不做改动。

## 已知限制

- **worktree 隔离依赖官方插件**：需宿主启用 `@deepseek-ai/dsh-experimental-forge-bundle`（内含 worktree / tool-worktree 等插件行）。缺席时任务自动降级为原目录执行（不报错），但**不会**再自建 worktree。
- **官方服务为单仓库**：工作区含多个 git 仓库时，只有根仓库获得隔离检出；上游的多仓整区镜像已禁用（历史多仓分支记录仍可按仓合并）。
- **官方回收挂在会话归档**：任务完成/取消本身不回收检出；检出与分支需在任务详情页手动删除，或在会话归档后由官方服务回收（检出有未提交修改时官方保留并仅告警）。
- **重跑不再重置基线**：官方服务拒绝覆盖既有分支，同一任务重跑优先续用存活检出（见上节）。
- 上游测试未随 npm 包发布，本仓副本零上游测试；行为回归由本仓测试（构建/产物契约纪律断言）与实机 e2e 覆盖。
- `engines.node` 取 `>=22.18`：源码实测未用 Node 24 专属 API，但构建脚本 `node scripts/build.ts` 依赖 Node 原生 type-stripping（22.18 起默认开启），而 `prepare`/`prepack` 会触发构建——**构建下限即安装下限**。
- `engines.dsh` 取 `>=0.2.2-rc.3`（对齐上游 README 建议）；宿主桌面运行时 0.2.2-rc.5 满足。**宿主低于该版本时安装会被 dsh 兼容性守卫直接拒绝并自动回滚**（实测：dsh 0.2.1-rc.2 上 `plugin add` 报 `installation rejected: Plugin @zhidal/dsh-kanban@0.1.0 is incompatible with dsh 0.2.1-rc.2: requirements {"engines.dsh":">=0.2.2-rc.3"}`）；降级运行需走 `dsh plugin allow-version` 显式豁免，不建议。
- 发布 tarball 不含 `tsconfig.json`（其 `extends` 指向仓库根配置，tarball 内不存在），tarball 内跑不了 `npm run typecheck`；**构建不受影响**——构建脚本已固定 `absWorkingDir` 并内联 `tsconfigRaw`，实测在无 tsconfig 环境下重建可得到与工作区字节一致的产物。
- `esbuild` 放在 `dependencies`（而非 devDependencies）：实体安装会触发 `prepare` → 构建，而 pnpm 对 git 依赖不保证安装 devDependencies。`@deepseek-ai/*` 则**只作 devDependency 且只 `import type`**，绝不进入运行时依赖。
