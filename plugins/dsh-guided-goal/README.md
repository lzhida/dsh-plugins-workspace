# @zhidal/dsh-guided-goal

dsh（DeepSeek Harness）的私有插件：注册 `/guided-goal` 斜杠命令，用**一次结构化访谈**
把模糊需求逼成一份 **5 段固定格式、可验证的目标契约**，再交给 dsh 内置的 goal
子系统（`ctx.goals.create`）执行；自动续跑、轮数预算、状态展示都复用 `dsh-goal` 与
`goal-round-driver`，本插件**不自建续跑循环**。

## 安装（开发期）

本包是 **TS 源码入口**（`main: "src/index.ts"`），只支持 `link:` 安装——Node 原生
type-stripping 仅在 link 形态下可用，实体安装（git/npm/tarball）会被
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` 拒绝。

```sh
dsh plugin --profile test add link:<仓库绝对路径>/plugins/dsh-guided-goal
```

`cordis.patch.yml` 提供单条 insert 插件行，行 id 与入口导出的 `name` 一致
（`dsh-guided-goal`）。入口 `inject = ['commands']`；`goals` 与 `userQuestions` 是
软依赖，在命令 handler 里按需取用，缺失时返回可读错误而不影响插件加载。

## 用法

```text
/guided-goal <一句话目标>
/guided-goal <粘贴已含 5 段的契约>
```

- **带一句话目标**：跑 5 题访谈（成功标准 / 验证方式 / 轮数上限 / 范围边界 / 停止条件），
  目标描述直接作为 `## Objective`。
- **不带参数**：跑 6 题访谈，第一题先问目标本身。
- **粘贴 5 段契约**：看到五个标题（`## Objective`、`## Success criteria`、
  `## Verification`、`## Boundaries`、`## Stop conditions`）且 `Objective` 非空时
  跳过访谈；文本里写了 `maxGoalRounds=12` 或「最多 12 轮」就按它定预算，否则默认 8。

访谈一次只问一个问题，用户随时可取消；取消后不创建目标。每题除选项外都可自填文本，
多条标准/边界用换行或分号分隔即可拆成多条 bullet。

### 生成的 objective

命令把访谈结果渲染成固定 5 段（每段至少一条 `- ` bullet，空段写 `- (未指定)`），
并把轮数预算折成 `Stop conditions` 的末条 bullet：

```markdown
## Objective

- 给 foo 加 --json 输出

## Success criteria

- pnpm test 通过

## Verification

- 运行 pnpm test

## Boundaries

- 不要改动无关文件

## Stop conditions

- 同一阻塞连续 3 轮无进展
- 轮数上限：8 轮（maxGoalRounds=8）；达到上限即停止并回报，不得自行加轮。
```

`goal-round-driver` 每轮把 objective 原文随 `<goal_round>` 携带，所以轮数预算必须在
objective 内自洽，不依赖外部上下文。

### 行为与失败路径

| 情形                                      | 结果                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| 已有 `active` / `paused` / `blocked` 目标 | 返回与 `/goal` 逐字一致的错误，不发起访谈、不创建目标；`complete` 目标允许替换 |
| `goals` 服务缺失                          | 错误「goals 服务不可用」                                                       |
| `userQuestions` 缺失 / 无应答者           | 错误并提示可直接粘贴 5 段契约（`NO_PROVIDER` 同理）                            |
| 访谈被取消（`ASK_ABORTED`）               | 错误「访谈已取消，未创建目标。」                                               |
| `goals.create` 抛 `GOAL_ALREADY_EXISTS`   | 同 `/goal` 的「已有目标」文案                                                  |
| 缺 `Success criteria` 或 `Verification`   | 照常创建，但摘要提示「契约不完整，模型可能自行判定完成」                       |

成功时返回中文摘要：目标 id、轮数上限、`activation`、缺项提示、objective 全文，
以及下一步提示（下一轮空闲时 `goal-round-driver` 自动开始；用 `/goal` 查看/暂停/清除）。

### 边界（v1）

- 不注入 system prompt，也不注册让模型提交目标的工具；目标创建只发生在宿主侧命令
  handler 里（人类按的命令），不经过模型。
- 不写 goal 事件、不改 dsh 内核、不存任何本地文件。
- 命令不支持附件输入（只消费文本 `rawInput`）。
- 只消费目标与访谈内容；已被创建的目标 `objective` 之后若手工改写会丢失预算行时的
  语义由用户负责（用 `/goal edit` 改回或换新目标）。

## 开发与门禁

```sh
pnpm --filter @zhidal/dsh-guided-goal typecheck
pnpm vitest run plugins/dsh-guided-goal/src
pnpm lint && pnpm typecheck && pnpm test
```

设计决策与语义边界见 [`docs/design.md`](./docs/design.md)。

本包为私有包（`private: true`），不发布 npm；版本递增仍走 Changesets。
