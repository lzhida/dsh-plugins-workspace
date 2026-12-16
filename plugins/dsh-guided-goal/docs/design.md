# dsh-guided-goal 设计说明

## 1. 目标与问题

接受「模糊需求直接开跑」会让目标执行在缺少可判定标准时自行宣告完成，或把轮数预算
烧在错误方向上。本插件用**一次结构化访谈**把需求逼成 5 段可验证目标契约，再交给
dsh 内置 goal 子系统执行：

1. 成功标准（Success criteria）——怎样算做完，必须可判定；
2. 验证方式（Verification）——确切命令或检查步骤；
3. 轮数上限（maxGoalRounds）——停止条件里预算；
4. 范围边界（Boundaries）——禁止项；
5. 停止升级条件（Stop conditions）——何时停下汇报。

借鉴 oh-my-pi 的 `/guided-goal`，5 段标题固定为英文并按固定顺序输出：

```markdown
## Objective

## Success criteria

## Verification

## Boundaries

## Stop conditions
```

## 2. 关键决策与理由

### 2.1 为什么是宿主侧命令，而不是模型工具

问答答案到达模型时是**工具结果**，不是 `{kind:'user'}` 消息；模型不能凭此伪造「人类
授权」去调 `create_goal` 这类入口（dsh 对模型可见的工具集本就没有创建 goal 的工具，
只有 `get_goal`/`update_goal` 等）。因此访谈与 `goals.create` 全部走宿主侧命令
handler：`/guided-goal` 由人类按下，`ctx.goals.create(invocation.agent, …)` 登记的
人类授权就是这次命令调用本身。

### 2.2 为什么不自建续跑循环

dsh 已有 `dsh-goal`（goal 服务、轮数预算、状态持久化）与 `goal-round-driver`
（空闲时自动续跑并在每轮发送 `<goal_round>`）。插件只负责「把需求问清楚并登记成
goal」，不写 goal 事件、不改内核、不存本地文件。

### 2.3 为什么轮数预算折进 Stop conditions

`goal-round-driver` 每轮把 objective 原文随 `<goal_round>` 携带（JSON 转义换行），
模型不依赖外部上下文也能读到预算。预算写成 `Stop conditions` 的末条 bullet：

```text
- 轮数上限：N 轮（maxGoalRounds=N）；达到上限即停止并回报，不得自行加轮。
```

回读时由 `parseMaxGoalRounds` 识别 `maxGoalRounds=N` 或「最多 N 轮」；重渲染会按
`BUDGET_LINE_PATTERN` 去掉旧预算行再追加，保证往返幂等。默认 8 轮，上界 1000
（`clampMaxGoalRounds`），`0` 或非整数视为未指定（用默认值）。

### 2.4 访谈设计

- 有命令参数时 5 题（跳过 Objective），无参数时 6 题（第一题问目标）；
- **逐题单独调用** `userQuestions.ask({ questions: [item], agent, signal })`：用户答完
  一题看到下一题，可随时取消（AbortSignal → `ASK_ABORTED`），取消不创建目标；
- 题目带选项（成功标准、验证方式、边界、停止条件多选；轮数单选候选 4/8/12/16），
  每道题都支持「其他」自填文本；自定义列表按换行或分号拆条，选中项与自填项去重；
- 目标描述为空（无参数且第一题留空）时拒绝创建并提示重新运行；
- 缺失 `Success criteria` / `Verification` 时仍创建，但摘要提示「契约不完整，模型可能
  自行判定完成」，并由渲染写 `- (未指定)` 占位（回读时识别为缺项）。

### 2.5 粘贴 5 段契约直接跳过访谈

输入已含五个标题且 `Objective` 非空时按契约解析、跳过访谈（`parseContract`）。解析
容忍大小写、`-`/`*`/编号 bullet、续行与纯段落写法；任何标题缺失或 Objective 为空
视为「不是契约」，落入访谈路径。

### 2.6 服务依赖与软取

- 入口 `export const inject = ['commands']`：命令是插件本体，commands 服务恒被
  dsh-base 挂载；插件加载后 `ctx.effect(() => ctx.commands.register(...))` 并在卸载时
  反注册。
- `goals` 与 `userQuestions` 在 handler 里**软取**（先 `ctx.get(key)`，再属性访问），
  缺失返回可读错误，不让 fiber 停在 INACTIVE。`CommandDefinition.handler` 支持
  async（dsh-commands 会 `await` 并在 `signal` 中止时收口）。
- 不做 attachments 输入：不声明 `input.attachments`，只消费文本 `rawInput`。

### 2.7 错误路径

| 触发                                      | 返回                                                                                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `goals` 缺失                              | `goals 服务不可用：…`                                                                                                                         |
| 已有未完成 goal（`phase !== 'complete'`） | 逐字对齐 `/goal`：`A goal is already ${phase}. Use /goal edit <objective> to change it or /goal clear before replacing it.`（在访谈之前检查） |
| `userQuestions` 缺失                      | `userQuestions 服务不可用：…` + 提示可粘贴 5 段契约                                                                                           |
| `ASK_ABORTED`                             | `访谈已取消，未创建目标。`                                                                                                                    |
| `NO_PROVIDER`                             | `访谈无法进行：…` + 提示可粘贴 5 段契约                                                                                                       |
| `goals.create` 抛 `GOAL_ALREADY_EXISTS`   | 同 `/goal` 的已有目标文案（尽力取当前 phase）                                                                                                 |
| 其他异常                                  | `/guided-goal 创建目标失败：${message}`                                                                                                       |

## 3. v1 不做的事

- 不做模型可调用的 `guided_goal_submit` 工具（会绕开人类权威，且需要宿主侧登记表），
  列为 v1.1 候选；
- 不注入 system prompt 段：访谈已是宿主侧一次性流程；
- 不持久化访谈草稿、不做多轮目标编辑（用 `/goal edit`）；
- 不自动顺延/复制已有目标，不做 goal 替换。

## 4. 文件与测试

| 文件               | 职责                                                     |
| ------------------ | -------------------------------------------------------- |
| `src/contract.ts`  | 5 段渲染、解析、缺项判定、轮数解析与夹紧                 |
| `src/interview.ts` | 题目定义、答案合并、逐题 `ask` 编排                      |
| `src/command.ts`   | 存在性检查 → 访谈/解析 → `goals.create` → 摘要；错误路径 |
| `src/index.ts`     | `name`/`inject`/`definitionId` 与 `/guided-goal` 注册    |
| `src/*.test.ts`    | 渲染/解析往返、访谈编排、命令编排与失败路径、注册与卸载  |

单元测试用结构化 stub 注入 goals / userQuestions 服务，不依赖真实 cordis 上下文。
