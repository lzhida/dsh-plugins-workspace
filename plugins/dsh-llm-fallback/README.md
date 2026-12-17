# @zhidal/dsh-llm-fallback

[![npm version](https://img.shields.io/npm/v/@zhidal/dsh-llm-fallback)](https://www.npmjs.com/package/@zhidal/dsh-llm-fallback)
[![license](https://img.shields.io/npm/l/@zhidal/dsh-llm-fallback)](./LICENSE)

dsh 的模型路由组插件：把多个 `provider/model` 按顺序组成一个**模型路由组**，每组注册为一个独立提供商（provider id 与模型 id 均为组名）。在会话里选定该组后，**单次请求内**按成员顺序自动切换——首个内容块产出前的白名单失败透明切到下一成员，对话不中断；产出内容后的失败原样上抛，全部成员失败时抛最后的失败。成员复用共享的冷却 / 配额感知 / 熔断 / `retry-after` 记账，同一会话在成员健康时粘住上次成功的成员。

> **0.7.0 破坏性变更**：旧回退链（`fallbackChains` / `roleChains` / `perTurn` / `maxRetries` / `baseDelayMs` / `maxDelayMs` / `timeWindowEnabled` / `timeWindowRules`）已整体移除，**路由组是唯一回退机制**。存量配置里的残留键被宽松解析自然忽略，无需迁移；`groups` 配置不受影响。

> **0.7.1**：`NO_ADAPTER`（成员 provider 被删除/改名、或指向运行期被删除的组名）纳入默认可重试码，失效成员照常切下一成员；`retryableCodes` 已自定义的用户不受影响（见[失败码白名单](#失败码白名单)）。

## 目录

- [特性](#特性)
- [工作原理](#工作原理)
- [安装](#安装)
- [配置](#配置)
- [模型路由组（唯一回退机制）](#模型路由组唯一回退机制)
- [会话路由粘性](#会话路由粘性)
- [成员级参数覆盖（reasoningEffort / maxTokens）](#成员级参数覆盖reasoningeffort--maxtokens)
- [冷却 / 熔断 / 配额 / 限流对齐（成员级记账）](#冷却--熔断--配额--限流对齐成员级记账)
- [组内切换可观测性（状态面板 / 统计）](#组内切换可观测性状态面板--统计)
- [流式中途失败的行为边界](#流式中途失败的行为边界)
- [失败码白名单](#失败码白名单)
- [行为](#行为)
- [已知限制](#已知限制)
- [故障排查](#故障排查)
- [开发](#开发)
- [演进路线](#演进路线)
- [许可证](#许可证)

## 特性

- 🧩 **模型路由组（唯一机制）**——把多个 `provider/model` 按顺序组成组，每组以独立提供商身份暴露（provider = 组名、模型 = 组名）；会话选中即经组派发，见[模型路由组](#模型路由组唯一回退机制)
- 🔄 **请求内透明切换**——单次请求内按成员顺序尝试：首个内容块产出前命中白名单的失败自动切到下一成员，用户无感知、对话不中断；产出内容后的失败原样上抛；全部成员失败时抛最后的失败
- 🎯 **会话路由粘性**——同一会话在同一组内优先上次成功的成员（若该成员仍在冷却则按正常顺序）；新会话无记录按配置顺序，见[会话路由粘性](#会话路由粘性)
- 🧊 **失败成员冷却（优先级 × 效率平衡）**——失败成员进入冷却窗（`cooldownMs`，默认 5 分钟）：后续请求跳过冷却中的成员；窗口期满自动恢复优先级并重新验证
- 📊 **配额感知自适应冷却**——订阅制提供商（GLM Coding Plan / MiniMax Token Plan 等）的用量窗口耗尽失败（GLM 1308/1310、MiniMax 2056 等）自动延长冷却：报错带重置时间直接采用，无重置时间用配额档（默认 5 小时，对齐用量窗口周期），受 7 天硬上限封顶
- 🔥 **连续失败熔断升级（默认开启）**——同一成员连续失败时冷却窗指数递增（5 分钟 → 10 分钟 → 20 分钟 …，封顶 `cooldownBreakerCapMs` 默认 30 分钟）；冷却期满进入稳定观察期（默认 10 分钟），安静度过才恢复原优先级
- ⏱️ **限流对齐（retry-after）**——上游响应带 `retry-after` 时，冷却到期时间直接对齐服务端要求；宿主未透传该字段时优雅降级
- 🎚️ **成员级参数覆盖**——成员可配置 `reasoningEffort` / `maxTokens`：只对命中该成员的那次尝试生效，不泄漏到其它成员，见[成员级参数覆盖](#成员级参数覆盖reasoningeffort--maxtokens)
- 🏷️ **组条目动态徽标**——模型目录里的组条目显示上次成功成员（`listModels` 的 badge/description 随服务成员变化刷新）
- 📊 **组内切换可观测性**——状态面板与状态路由：今日计数 / 按成员明细 / 冷却表（含来源与到期时间）/ 组快照 / 粘性路由 / 最近 20 条切换事件；统计按天落盘保留 14 天，见[组内切换可观测性](#组内切换可观测性状态面板--统计)
- 🎛️ **可视化配置卡**——内嵌设置面板：编辑组与成员顺序、配置成员覆盖、调冷却参数，保存即生效，无需重载插件
- 🌐 **中英双语设置表单**——配置卡文案与 schema 字段描述跟随 dsh 语言设置即时切换
- 🧩 **失败码路由**——只按宿主稳定失败码（`RATE_LIMIT` / `QUOTA` / `SERVER` / `TIMEOUT` / `TRANSPORT` …）与结构化 `status` 字段（网关 408 请求超时）决策，从不解析错误消息
- 🧭 **流式中途失败的行为边界**——插件在组适配器内部能精确判定「是否已产出内容」：产出前失败切换、产出后失败原样上抛，见[流式中途失败的行为边界](#流式中途失败的行为边界)

## 工作原理

1. **组即提供商**：每个组注册为独立提供商（`provider id = 组名`），该提供商下只有一个同名模型（`model id = 组名`）。在模型选择器里选中它，会话的 selection 就是该组模型；
2. **请求内派发**：请求到达组适配器后，按成员顺序逐个尝试——每尝试一个成员，经宿主 `ctx.llm.stream` 以该成员的 `provider/model` 发起一次嵌套调用；
3. **透明切换**：成员的失败若命中白名单且**尚未产出任何内容块**，自动切到下一成员（同一次请求内，用户无感知）；已产出内容块后的失败原样上抛；全部成员失败时抛最后一个失败；
4. **成员健康记录**：失败成员记入共享冷却表（时长按失败内容自适应，见[冷却 / 熔断 / 配额 / 限流对齐](#冷却--熔断--配额--限流对齐成员级记账)）；冷却中的成员跳过，全部成员都在冷却时退回正常顺序（冷却绝不吞掉全部成员）；
5. **会话粘性**：成功的成员记入该会话在该组的路由记录，下次同会话同组请求优先它（健康时排首位），见[会话路由粘性](#会话路由粘性)；
6. **不改变会话 selection**：切换完全发生在请求内部，selection 恒为组模型——宿主侧不会出现模型切换事件、模型上下文不出现「换模型」提示；成员级 `maxTokens` / `reasoningEffort` 只作用于那一次嵌套调用；
7. **观测**：每次组内切换计入 usage（按天 × 成员）并进入内存事件环（最近 20 条）；状态面板通过 `GET /dsh-llm-fallback/status` 拉取快照、冷却表、组快照与路由表。

## 安装

### 环境要求

- dsh 宿主 **0.3.0-rc.2+**（`engines.dsh` 声明 `>=0.3.0-rc.2 <0.4.0-0`，宿主兼容性校验自动拦截旧版）
- Node `^24.22.3 || >=26.13.1`（对齐宿主引擎下限）

### npm 安装（推荐）

```sh
dsh plugin add @zhidal/dsh-llm-fallback          # 最新版
dsh plugin add @zhidal/dsh-llm-fallback@0.7.0    # 或锁定版本
```

刚发布的新版本建议用精确版本号：registry 元数据有分钟级边缘缓存，裸包名短期可能仍解析到旧版；回滚同理用 `@<version>` 锁定。已发布版本见 [npm versions](https://www.npmjs.com/package/@zhidal/dsh-llm-fallback?activeTab=versions)。

> 首次安装可能被 pnpm 11 构建脚本闸门拦截，见[故障排查](#故障排查)。

### 仓库内开发（link）

```sh
pnpm install                                                    # 仓库根，包内 prepare 自动产出 dist
dsh plugin add link:<仓库绝对路径>/plugins/dsh-llm-fallback    # link: 必须是绝对路径
```

包内 `dsh.bundle.patch` 声明使其自动进入 profile 层，无需 overlay 注入。注意 pnpm 对 `link:` 安装不触发生命周期脚本，dist 必须预先存在（根 `pnpm install` 已自动构建；单独重建用 `pnpm --filter @zhidal/dsh-llm-fallback build`）。

### Git / tarball 安装

```sh
# github: 简写；<ref> 可替换为分支 / tag / 提交
dsh plugin add github:lzhida/dsh-plugins-workspace#main\&path:plugins/dsh-llm-fallback
```

也支持 `git+https` / `git+ssh`（把 URL 换成对应形式即可）；`&path:<subdir>` 是 pnpm 安装 git monorepo 子目录的标准语法。git 安装时 pnpm 会执行包内 `prepare` 现场构建 dist，首次安装会报 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` 并原样打印需要追加的 `allowBuilds` 键（注意 pnpm 示例漏了 YAML 引号，`@` 开头的键务必加引号），抄进消费 profile 的 `pnpm-workspace.yaml` 后重跑，同时固定加 `esbuild: true` 一行。

### 安装验证

1. 启动日志首行出现 `[dsh-llm-fallback] plugin loaded`；
2. 设置 → 插件 → 点开本插件，显示「已启用」+「模型回退」配置卡；
3. 保存至少一个路由组后，模型选择器中出现 provider = 组名、模型 = 组名的条目。

## 配置

启用插件后，在 设置 → 插件 → `@zhidal/dsh-llm-fallback` 详情页的「模型回退」配置卡中配置：

| 字段                      | 类型                                                        | 默认                            | 说明                                                                                                                               |
| ------------------------- | ----------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                 | `boolean`                                                   | `true`                          | 总开关，关闭后不注册任何路由组 provider，请求不受影响                                                                              |
| `groups`                  | `Array<{name, displayName?, description?, members[], ...}>` | `[]`                            | 模型路由组，见[模型路由组](#模型路由组唯一回退机制)；组名字符串为必填，成员顺序即尝试顺序                                          |
| `cooldownEnabled`         | `boolean`                                                   | `true`                          | 失败成员冷却跳过总开关；关闭后每个请求按正常顺序从头尝试                                                                           |
| `cooldownMs`              | `number`                                                    | `300000`（5 分钟）              | 失败成员的固定冷却窗口时长（毫秒）；`0` = 立即过期（等效禁用）                                                                     |
| `quotaCooldownEnabled`    | `boolean`                                                   | `true`                          | 配额感知自适应冷却总开关，见[冷却 / 熔断 / 配额 / 限流对齐](#冷却--熔断--配额--限流对齐成员级记账)                                 |
| `quotaCooldownMs`         | `number`                                                    | `18000000`（5 小时）            | 配额型失败在报错无重置时间时的冷却档（毫秒）；`0` = 关闭配额延长（之后仍可命中 retry-after / 熔断档）                              |
| `cooldownCapMs`           | `number`                                                    | `604800000`（7 天）             | 配额派生与 retry-after 冷却时长的硬上限（毫秒）：重置时间解析到极远未来时截断到这里；熔断递增使用独立封顶                          |
| `cooldownBreakerEnabled`  | `boolean`                                                   | `true`                          | 连续失败熔断升级总开关：开启后同成员连续失败时冷却窗指数递增，关闭后退回固定档                                                     |
| `cooldownBreakerCapMs`    | `number`                                                    | `1800000`（30 分钟）            | 熔断递增冷却的独立上限（毫秒）；若固定档 `cooldownMs` 更长，有效上限不低于固定档                                                   |
| `cooldownStabilizationMs` | `number`                                                    | `600000`（10 分钟）             | 熔断递增的稳定观察期（毫秒）：冷却期满后该成员进入观察期，其它未冷却成员优先接流量；没有其它可用成员时仍会半开试探；`0` = 无观察期 |
| `retryableCodes`          | `string[]`                                                  | 见[失败码白名单](#失败码白名单) | 可触发成员切换的失败码白名单                                                                                                       |

**组成员**（`groups[].members[]` 条目）：

| 字段              | 类型     | 说明                                                                                        |
| ----------------- | -------- | ------------------------------------------------------------------------------------------- |
| `provider`        | `string` | 必填，成员提供商的 provider id（必须指向真实 provider，不能指向另一个组）                   |
| `model`           | `string` | 必填，成员模型 id（即请求路由键）                                                           |
| `reasoningEffort` | `string` | 可选，本次尝试的推理力度覆盖（adapter 不透明 id，合法值由模型文档决定）；未配置沿用请求原值 |
| `maxTokens`       | `number` | 可选正整数，本次尝试的输出上限覆盖；清空 = 不覆盖                                           |

**组字段**（`groups[]` 条目）：`name`（必填，组名 = 该组提供商 id 与模型 id，不得含 `/`）、`displayName`（可选显示名）、`description`（可选描述）、`members`（必填数组，至少 1 个成员）。

配置卡功能：启用开关；路由组列表（添加 / 删除组、编辑组名 / 显示名 / 描述、从宿主模型目录挑选成员、上移 / 下移 / 移除成员、成员级推理力度与输出上限两个可清空输入）；成员池按 provider 分组、支持按 provider 组名 / 模型 id / 显示名搜索过滤；冷却参数（开关、窗口时长、配额档、硬上限、熔断开关 / 上限 / 观察期）；状态面板（见[组内切换可观测性](#组内切换可观测性状态面板--统计)）；保存 / 放弃，带 revision 冲突检测。所有改动保存后即时生效，无需重载插件。配色接入 dsh web 主题变量（`--dsw-alias-*`），明暗模式均保持文字可读。

### 配置存储与持久化

配置卡（设置面板）保存的字段**不落在本插件的私有文件里**——宿主把它们写进当前 profile 的补丁层 `~/.dsh/profiles/<profile>/cordis.patch.yml`，形如：

```yaml
- id: dsh-llm-fallback
  name: '@zhidal/dsh-llm-fallback'
  config:
    enabled: true
    groups:
      - name: group-fast
        displayName: 高速组
        members:
          - provider: deepseek-account
            model: deepseek-chat
          - provider: pi-ai
            model: gpt-4o-mini
            maxTokens: 4096
    cooldownEnabled: true
    cooldownMs: 300000
```

- **per-profile 隔离**：补丁层按 profile 分目录存放——`web` / `desktop` / `test` 各存各的，同机多 profile 的路由组互不影响；
- **重启保留**：补丁层是宿主托管的配置文件，宿主重启、插件重载后配置仍在（设置面板的「保存」= 落盘 + 热生效两步）；
- **实测口径**：以上路径与 YAML 结构按 dsh 宿主 0.3.0-rc.2 的实际行为核对（其他宿主版本的补丁层实现若有差异，以实测为准）。

#### 补丁层的两个角色

「为什么第三方插件的配置会写在官方插件的配置文件里」——同一个 `cordis.patch.yml` 同时承担两件事：

1. **条目注册**：插件条目必须出现在组合树里，宿主才会加载它。本插件包内自带 bundle 层补丁（`package.json` 的 `dsh.bundle.patch` → 包内 `cordis.patch.yml`，`- insert:` 块），`dsh plugin add` 时由宿主注入，装完即在位；**未自带 bundle 层补丁的第三方插件**（以及需要额外汇总实例的 MCP 客户端等）则必须在本文件用 `- insert:` 块登记条目——注意必须 `insert`、不能平级 `- id:` 覆盖（bundle 层不存在该条目，覆盖会报 entry not found 被丢弃）；
2. **volatile 配置持久化**：设置面板保存的插件设置一律回写到同一文件同名条目的 `config:` 下（写入的是该插件完整的一份配置——volatile 字段取新值，其余字段按当前值一并固定在该层；本插件的字段全部是 volatile，故 `config:` 就是配置卡的内容）。**官方插件也不例外**——设置 → 通用 → 语言 的偏好落在同文件的 `- id: locale`（`@deepseek-ai/dsh-client-locale`）条目 `config.preference` 下（见[国际化](#国际化i18n)）。

组合树按 **bundle 层 → profile 层 → home 层（`~/.dsh/cordis.patch.yml`）→ 命令行 `--patch` overlay** 依次叠加（后者覆盖前者）：bundle 层是插件包自带的补丁（随 `dsh plugin add` 注入），profile 层是本节说的用户补丁层，home 层是机器级、跨 profile 的覆盖层，命令行 overlay 是单次运行的覆盖。**设置面板只写 profile 层**——某条目若已被 home 层或命令行 overlay 覆盖，profile 层的写入会被宿主拒绝。

**手改补丁层的适用场景**：仅限**预置配置**——例如为一批新机器预先落一份默认路由组，或在无 UI 环境下批量部署。日常改配置一律走设置面板（带字段校验与 revision 冲突检测）；手改的文件绕过配置卡的合法性校验——写坏的值会在插件装载时被拒绝（保留上一次成功配置），见[行为](#行为)。生效方式随 profile 而异：开启 HMR 的 profile（web / desktop）会实时监听补丁层文件，改动即时重算生效；关掉 HMR 的 profile（headless / sdk / acp）需重启宿主实例。

#### `~/.dsh` 下的两类文件

| 类别         | 例子                                                                                      | 谁写、是什么                                                                                |
| ------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 宿主托管配置 | `profiles/<profile>/cordis.patch.yml`                                                     | 宿主 loader 读写的组合树补丁层：条目注册 + 全部插件的 volatile 配置落点（本插件配置在这里） |
| 插件自有数据 | `dsh-llm-fallback-usage.json`（按天切换统计）、`dsh-kanban.json`、`storages/`（其他插件） | 插件自己写自己读的业务数据，宿主不解析、不参与组合                                          |

本插件**不引入自有配置文件**：配置只走宿主统一层（单一真相源——不存在「配置在 A 处、状态在 B 处」的双写漂移）。运行状态里只有**按天切换统计**（按天 × 成员计数，不含会话内容与会话 id）落盘到 `~/.dsh/dsh-llm-fallback-usage.json`（5s debounce 原子写，保留 14 天）；冷却表 / 熔断计数 / 会话路由 / 最近切换事件都在插件进程内存，宿主重启即清零。

### 国际化（i18n）

设置表单全程跟随 dsh 的语言配置（设置 → 通用 → 语言，偏好持久化在设置命名空间 `locale` 的 `preference` 字段，缺省依次回退浏览器语言、English）：

- **配置卡文案**：中英字典经 `ctx.locale` 注册为 `llm-fallback` 命名空间，卡片订阅 locale 快照——切换语言后已打开的配置页**立即重渲染**，无需刷新或重载插件；
- **schema 字段描述**：全部字段（含 `groups` 组的 `name` / `displayName` / `description` / `members` 与成员级 `provider` / `model` / `reasoningEffort` / `maxTokens`）的描述均为 schemastery i18n 映射 `{ '': 英文默认, zh, en }`，随宿主 `settings.describe()` 原样下发、由前端按当前语言解析；`''` 键保证不识别映射的旧渲染端原样显示英文，行为零回归；
- **降级**：宿主组合未含 locale 服务时配置卡回退英文文案，功能不受影响。

## 模型路由组（唯一回退机制）

**定义**：一个有序的 `provider/model` 列表，注册为独立提供商（provider id 与唯一模型 id 均为组名）。

**暴露**：会话选择器里出现该组条目（显示名取 `displayName`，缺省为组名；徽标显示上次成功成员）。会话选定后，请求经组适配器派发。

**成员顺序即尝试顺序**：每个请求按成员顺序逐个尝试——第一个成功即返回；成员失败若**尚未产出任何内容块**且失败码命中白名单，立即切到下一成员（不经过退避，同一次请求内完成）；产出内容后的失败原样上抛；全部成员失败时抛最后一个失败。冷却中的成员跳过，被粘性命中的成员（见下节）排首位。

**不改变会话 selection**：会话选的模型始终是组本身；宿主轨迹里不会出现「模型已切换」事件，模型上下文里也不会出现换模型提示——这是与旧回退链的本质区别（旧链在 turn 级改写 selection、下一 step 才生效且 turn 以错误结束）。代价是切换发生在请求内部、不写 `llm/retry` 轨迹事件（编号契约无法在适配器内满足，见[已知限制](#已知限制)），观测走状态面板。

**组名约束**：组名即模型路由键，不得含 `/`（会被解析为 `provider/model` 两段）；建议用短横线分隔的 slug。组名不要与真实 provider id 重名。

**不可嵌套**：成员必须指向真实 provider/model，不能指向另一个组（防止组间递归与循环）。

**失效成员**：成员模型从 provider 配置中删除后，该成员请求会以 `UNKNOWN_MODEL` 失败（默认白名单内）→ 自动切下一成员；配置卡里成员池来自宿主模型目录，目录中不存在的成员仍可保留在草稿里（运行时兜底），建议及时清理。

## 会话路由粘性

同一会话在同一组内**优先上次成功的成员**（该成员仍在冷却时按正常顺序）。含义：

- 每个会话 × 每组记一条「上次成功成员」（`sessionId + 组名 → provider/model`），保存在插件进程内存（有界 LRU，最多 200 条会话路由）；
- 该会话下次同组请求：粘性成员健康（未冷却）则排首位，试它成功即返回，避免每次都从配置顺序头部重新试错；若它正在冷却或失败，按正常顺序继续；
- 冷却到期后粘性仍指向它（先验证它是否恢复）；新会话/无记录按配置顺序。

状态面板的「会话路由」区块列出当前路由表（`会话 id × 组 → 成员 × 序号`）；`GET /dsh-llm-fallback/status` 的 `groupRoutes` 字段同源。路由表进程内存、重启清零。

## 成员级参数覆盖（reasoningEffort / maxTokens）

成员可带两个可选覆盖，只影响**命中该成员的那次尝试**，不泄漏到其它成员或会话 selection：

- `reasoningEffort`：本次嵌套调用带上该力度（adapter 自有不透明 id，dsh-llm 类型层无全局枚举，合法值看各 provider/model 文档；宿主对未知力度抛 `UNSUPPORTED_REASONING_EFFORT`，默认白名单内，自动切下一成员——所以即使填错也不会卡住请求，只是该成员每次都会被跳过）；
- `maxTokens`：本次嵌套调用的输出上限覆盖（正整数）；不配置或清空 = 不覆盖；配置卡对非法值（负数 / 小数 / 空）阻止保存并回空。**无宿主层边界校验**——超出 provider 侧上限时以普通失败暴露，请按成员模型的实际上限填写。

## 冷却 / 熔断 / 配额 / 限流对齐（成员级记账）

冷却与健康度按成员（`provider/model`）记账，跨组共享（同一模型在多个组里被冷却，处处跳过）：

- **固定档**：失败成员 `cooldownMs`（默认 5 分钟，`0` = 立即过期）；冷却窗内成员跳过，窗口期满自动恢复优先级并重新验证；
- **配额感知**：失败被识别为配额耗尽（GLM 1308/1310、MiniMax 2056 等业务码，或 `usage limit` / `用量上限` 等措辞——**仅此一处解析 message，且只影响冷却时长、不影响路由决策**）→ 冷却延长到报错携带的重置时间（有则采用），否则用 `quotaCooldownMs`（默认 5 小时），上限 `cooldownCapMs`（默认 7 天）；
- **限流对齐（retry-after）**：失败对象带 `providerRetryAfterMs` 时到期时间对齐服务端要求（不超过 `cooldownCapMs`）；仅 deepseek 路由会填充该字段，pi-ai 路由自动降级；
- **熔断升级**：同一成员连续失败时冷却窗指数递增（首次失败不翻倍：5 → 10 → 20 分钟 …），封顶 `cooldownBreakerCapMs`（默认 30 分钟，不低于固定档）；冷却期满进入稳定观察期（默认 10 分钟），期间其它未冷却成员优先接流量；观察期内再失败继续翻倍，安静度过才清零连败计数；
- **冷却来源**：每次冷却记录来源（`default` / `quota-window` / `reported-reset` / `retry-after` / `breaker`），状态面板与 status 路由的 `cooldowns[].source` 给出，面板映射为「固定档 / 配额档 / 重置时间 / retry-after / 熔断递增」；
- **全冷降级**：若组成员全部在冷却中，退回正常顺序（冷却绝不吞掉全部成员）；
- **总开关**：`cooldownEnabled: false` 整体不跳过成员（每请求按正常顺序从头试）；`cooldownBreakerEnabled: false` 退回固定档；`quotaCooldownEnabled: false` / `quotaCooldownMs: 0` 关闭配额延长（仍可命中 retry-after / 熔断档）；
- **不冷却的情况**：非白名单失败、以及冷却窗口内的重复失败不重置计数（沿用既有记录）。

## 组内切换可观测性（状态面板 / 统计）

**状态路由**：`GET /dsh-llm-fallback/status`（经宿主 webServer 暴露，本机回环无鉴权、无写入面），返回：

- `snapshot`：今日计数（按组/成员明细）、累计切换数 `switches`、最近切换事件 `recent`（新的在前，最多 20 条：`group / from / to / reason / at / seq`；仅内存，不落盘）；
- `cooldowns`：冷却表（`member / source / untilMs / at`）；
- `groups`：组快照（`displayName / description / members` 及各成员冷却态、首选标记）；
- `groupRoutes`：会话路由表（`sessionId / group / member / seq`）。

**按天统计落盘**：按天 × 成员计数写入 `~/.dsh/dsh-llm-fallback-usage.json`（5s debounce 内合并、原子写、保留 14 天），重启后按天计数恢复；`recent` / 冷却 / 熔断 / 路由表不落盘。

**状态面板**（配置卡内）：当状态路由 ready 时渲染——今日切换总数 / 按成员明细 / 冷却表（含来源与重置时间）/ 组快照（显示名、成员徽标、冷却琥珀态、首选标记）/ 粘性路由 / 最近切换事件；不可用（未配置路由组、路由未注册）时给出提示。

**模型目录徽标**：组条目的 `displayName` / `description` 在 `listModels` 时反映上次成功成员（`→ provider/model`），成员变化时插件广播 `llm/models-updated` 使目录刷新。

**轨迹**：组内切换**不写** `llm/retry` / `llm/retry-started` 轨迹事件（见[已知限制](#已知限制)）；切换记录在状态面板与 `recent` 事件里可查。

## 流式中途失败的行为边界

「流式已经吐了一半字才断」与「首 token 前就失败」是两类失败。路由组在适配器内部能精确判定**是否已产出内容块**，边界如下：

1. **产出前失败 → 透明切换**：未向调用方提交任何内容块前，命中白名单的失败切到下一成员（同一次请求内，调用方无感知）；
2. **产出后失败 → 原样上抛**：已有内容块提交给调用方后失败不切换（重试会重复/错位已产出的内容，且调用方可能已消费部分输出），错误照常上抛；成员级参数不改变该语义；
3. **呈现侧不合并**：失败与重试的呈现由宿主 UI 语义决定，插件不改写、不合并；
4. **能力缺口**：如需在产出后自动续跑/补全，属宿主 loop 编排职责，插件不做（自动补发「继续」会凭空多出一轮用户消息，且失败形态不可靠，不纳入）。

## 失败码白名单

插件按 `LlmFailure.code` 白名单与唯一一个结构化 `status` 判定（`status === 408` 网关请求超时）路由（宿主约定：route on code, never parse message——**切换路由**绝不解析 message；唯一例外是记冷却时的配额感知，message 解析只影响冷却时长、不影响路由）。默认白名单是宿主官方重试码（`EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`）的超集——多出配额与上下文类；另含三类确定性失败：`UNSUPPORTED_REASONING_EFFORT`（模型不支持所请求的 reasoning effort）、`UNKNOWN_MODEL`（成员模型已从 provider 配置中删除或 id 变更）与 `NO_ADAPTER`（成员 provider 已被删除/改名，或成员指向运行期被删除的组名——0.7.1 起纳入）。

| 失败场景                                         | 宿主 `code`                                                                                               | 默认可切换                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 连接类传输失败（"Connection error." / 网络中断） | `TRANSPORT`                                                                                               | ✅                                                       |
| 5xx 服务器错误                                   | `SERVER`                                                                                                  | ✅                                                       |
| 429 限流                                         | `RATE_LIMIT`                                                                                              | ✅                                                       |
| 配额 / 余额耗尽                                  | `QUOTA`、`ACCOUNT_QUOTA`                                                                                  | ✅                                                       |
| 上下文超限                                       | `CONTEXT_WINDOW_EXCEEDED`                                                                                 | ✅                                                       |
| 空响应（正常结束但零内容块）                     | `EMPTY_RESPONSE`                                                                                          | ✅                                                       |
| 流空闲 / 请求超时                                | `TIMEOUT`                                                                                                 | ✅                                                       |
| 模型不支持所请求的 reasoning effort              | `UNSUPPORTED_REASONING_EFFORT`                                                                            | ✅ 切可能支持的成员                                      |
| 成员模型已从 provider 配置删除 / id 变更         | `UNKNOWN_MODEL`                                                                                           | ✅ 切下一成员                                            |
| 成员 provider 被删除 / 改名，或指向已删除的组名  | `NO_ADAPTER`（`no adapter registered for provider "X"`）                                                  | ✅ 切下一成员（0.7.1 起）                                |
| 网关 408 请求超时（deepseek 路由）               | `HTTP_408`；网关响应体透传 `invalid_request_error` type 时为 `INVALID_REQUEST`（两形态均带 `status=408`） | ✅ 默认白名单 + `status=408` 结构化判定双通道            |
| 网关 408 请求超时（pi-ai 路由）                  | `INVALID_REQUEST`（宿主纯文本分类，不透传 `status`）                                                      | ❌ 无 `status` 可判，插件侧无解，[见故障排查](#故障排查) |
| 鉴权 / 请求构造 / 凭据错误                       | `AUTH` / `INVALID_REQUEST` / `INVALID_CREDENTIAL`                                                         | ❌ 换模型无解，立即上抛                                  |
| 其他 HTTP 状态                                   | `HTTP_<status>`（如 `HTTP_502`）                                                                          | ❌ 可自行加入白名单                                      |

存量配置兼容：0.3.1 及之前版本的默认白名单误含宿主不产出的 `NETWORK` / `SERVER_ERROR`；升级到 0.3.2+ 后，运行时会对你已保存的自定义白名单按并集自动补入 `TRANSPORT` / `SERVER`（旧码保留无害），无需手动改配置。

## 行为

- **配置校验**：非法配置（组名含 `/`、成员指向另一组、空成员、成员缺 `provider`/`model`、成员级 `maxTokens` 非正整数等）不阻塞宿主：报错并跳过装载/保存；设置面板存入非法值时保留上一次成功配置；
- **旧链字段**：`fallbackChains` / `roleChains` / `perTurn` / `maxRetries` / `baseDelayMs` / `maxDelayMs` / `timeWindowEnabled` / `timeWindowRules` 已从 schema 移除，存量配置里的残留值被宽松忽略（不报错、不改变行为、不被自动清除），无需迁移；
- **切换记录**：组内切换计入 usage 与 `recent`；不写 `llm/retry` 轨迹事件；
- **重试语义**：组内成员切换立即发生、不经过退避；宿主官方 `dsh-llm-retry` 的同候选重试仍照常作用在组模型上（重试即重新走一遍成员序列），插件不自定义重试预算；
- **状态路由**：`GET /dsh-llm-fallback/status` 本机回环无鉴权；插件卸载时注销；
- **热生效**：设置面板保存即生效（HMR profile）；插件升级或 headless profile 需重启宿主（见[故障排查](#故障排查)）。

## 已知限制

- **冷却表 / 熔断 / 会话路由 / 最近切换事件都在进程内存**：宿主重启或插件重载后清零，重启后首轮请求会重新验证成员；按天统计从落盘文件恢复（`recent` 不落盘）；
- **组内切换不进会话轨迹**：`llm/retry` 事件编号契约基于 `(turn, step, provider, policyKey)`，组适配器内没有该语境，无法安全写轨迹；观测走状态面板 / status 路由 / usage 统计。会话轨迹中只看到组模型的请求记录，看不到成员级切换；
- **熔断恢复是时间基而非成功事件驱动**：冷却期满进入观察期（默认 10 分钟），期间其它成员优先；没有其它可用成员时仍会半开试探；「恢复」的实际含义是「这段时间它没再失败」；
- **`retry-after` 对齐依赖宿主透传**：仅 deepseek 路由的 provider 错误路径会填充 `providerRetryAfterMs`；pi-ai 路由自动降级为配额档 / 熔断档 / 固定档；
- **`reasoningEffort` 是 adapter 自有的不透明 id**：合法值由各 provider/model 决定；填错时该成员每次被跳过（`UNSUPPORTED_REASONING_EFFORT` 白名单内，自动切下一成员）；
- **`maxTokens` 覆盖无宿主层边界校验**：超出成员模型上限时以普通失败暴露（可能不在白名单 → 原样上抛），请按模型实际上限填写；
- **组不可嵌套**、成员必须指向真实 provider/model；
- **组名即路由键**：重命名组后旧会话 selection 指向不存在的模型，需重新选择；组名不得含 `/`，建议不与真实 provider id 重名；
- **状态路由是本机回环无鉴权面**：`GET /dsh-llm-fallback/status` 经宿主 webServer 暴露（与宿主其它路由同一信任边界），无 token、无写入面；
- **统计落盘文件无加密**：`~/.dsh/dsh-llm-fallback-usage.json` 只含路由键与计数（不含会话内容与会话 id），`recent` 不落盘；
- **流式中途失败无法在插件侧细分到 token 级**：只能按「是否已提交内容块」判定；若要在更细粒度上做续跑，属宿主 loop 编排职责。

## 故障排查

**npm 安装报 `ERR_PNPM_IGNORED_BUILDS: esbuild`**
依赖里的 esbuild 自身 postinstall 被 pnpm 11 构建脚本闸门拦截（硬失败）。宿主会在消费 profile 的 `pnpm-workspace.yaml` 自动写入占位行，把它改成 `true` 后重跑 add：

```yaml
allowBuilds:
  esbuild: true
```

**重跑 add 后插件不激活**
首次 add 中途失败会留下依赖但丢失 bundles 注册（重跑走「已安装」短路，不会补写）。先 `dsh plugin --profile <name> remove @zhidal/dsh-llm-fallback` 再重新 add；或手动把包名加进 profile `package.json` 的 `dsh.profile.bundles` 数组。

**add 解析到旧版本**
registry 元数据分钟级边缘缓存。安装 / 升级 / 回滚都用精确版本号 `@zhidal/dsh-llm-fallback@<version>`。

**升级插件或修改配置后行为不变**
宿主进程在**启动时**加载插件代码与配置，运行中不感知 profile 的 `package.json`（插件升级）与 `cordis.patch.yml`（配置修改）变更——**升级插件后必须重启宿主（或重启对应 profile 实例）才生效**。配置修改在开启 HMR 的 profile（web / desktop）会实时生效，headless / sdk / acp 需重启。

**状态面板不显示组 / 冷却 / 最近切换**
面板仅在状态路由 ready 时渲染：确认至少配置了一个有效路由组且插件已启用；`GET /dsh-llm-fallback/status` 在浏览器里应返回 JSON（本机回环）。空态（未配置组）是正常提示，不是故障。

**网关 408 请求超时，成员未切换**
在状态面板「最近切换」里看该请求是否走了切换：

- **出现在最近切换里但最终失败**：组成员已全部试过——检查成员是否都在冷却/熔断，或成员顺序是否符合预期；
- **无切换记录、失败码为 `INVALID_REQUEST` 且无 `status`**：pi-ai 路由的网关 408——宿主纯文本分类不透传 status，插件按 route-on-code 原则无法识别为超时，属宿主上游缺口。临时逃生：把 `INVALID_REQUEST` 手动加进 `retryableCodes`——**不推荐**：它同时覆盖真正的请求构造错误，加白后这类错误会被无意义地重试与切换，拖慢失败反馈并浪费配额；优先推动宿主上游修复（408 归类为超时类失败、或透传 status）；
- **deepseek 路由的网关 408**：失败带 `status=408`（无论 `code` 是 `HTTP_408` 还是 `INVALID_REQUEST`），由结构化判定放行、与白名单配置无关——应能正常切换；若未切换，先确认插件已升级，再检查成员与冷却状态。

## 开发

```sh
pnpm install                                 # 仓库根，包内 prepare 自动产出 dist 与 client 产物
pnpm test                                    # vitest 全仓测试
pnpm typecheck                               # 递归 tsc --noEmit
pnpm --filter @zhidal/dsh-llm-fallback build # 单独重建 dist 与 client 产物
```

**为什么入口是 dist**：dsh 宿主经 Node 原生 type-stripping 加载 TS 插件，而 Node 硬性拒绝转译 realpath 位于任何 node_modules 之下的 `.ts` 文件（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），纯 TS 源码入口在 git/npm/tarball 实体安装下必然加载失败。本插件因此以 esbuild 打包 `dist/index.js` 单文件发行（内联运行时依赖），源码仍是 `src/*.ts`；git 安装依赖包内 `prepare` 现场构建，消费方需按 pnpm 要求放行构建脚本（见上文）。其他 TS 插件如需支持实体安装，照此模式改造。

**客户端半区（配置卡）**：源码在 `client/src/`（TSX 组件化 + hooks + 纯函数分层，React 仅作 devDependency 供类型与测试），经 `scripts/build-client.ts`（esbuild JS API）打包为惰性 CJS 注册壳 `client/index.js` 并随包提交——产物顶层只有 `globalThis.__ModuleLoader__.load({ id, factory })`，整个模块体（含 react 解析）都在 factory 闭包内，react 保持 external 经宿主模块表注入（绝不可打第二份 React）。`id` 由构建脚本从 package.json 读取，与 keyed 插槽 key（`PKG_NAME` 常量）共同受 `src/client-bundle.test.ts` 契约断言保护；组件行为另有 jsdom 渲染冒烟测试（`client/src/components/FallbackCard.test.tsx`）。改动 client 源码后重跑 `build` 并连同产物一起提交。

## 演进路线

成本路由、健康度路由等后续策略维度的盘点与立项决策清单，见仓库根目录的 [`docs/llm-fallback-roadmap.md`](../../docs/llm-fallback-roadmap.md)（仓库内相对链接，npm 上不可点）。

## 许可证

[MIT](./LICENSE)
