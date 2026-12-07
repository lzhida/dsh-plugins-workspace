# 上游口径对齐登记

本卡（看板模式三工具）有两处「读上游源码搬运」——kanban-mode 是独立插件包，与
dsh-kanban **零跨包运行时 import**，因此把上游语义逐字本地化，并用单测锁定口径。
本文登记来源与对齐方式，供后续跟版核查。

## 1. 依赖判定口径（judgeDependencies）

- **来源**：`plugins/dsh-kanban/src/shared/dependencies.ts` 的 `dependencyState`
  （依赖判定唯一真源）。
- **落点**：`src/tools/board-contract.ts` 的 `judgeDependencies(tasks, task)`。
- **搬运语义（逐字）**：

  ```
  satisfied = 前置存在
            ∧ prerequisite.workspaceId === task.workspaceId（同项目）
            ∧ prerequisite.trashedAt === undefined（未软删）
            ∧ prerequisite.status ∈ { in_review, done }
  ```

  前置 id 不存在于记录表时同样不满足，`status` 回退 `'missing'`、`title` 回退前置 id
  （与上游 `prerequisite?.title ?? id` 一致）。

- **对齐断言**：`src/tools/board-contract.test.ts` 按五个维度构造等价场景矩阵——
  正常满足、状态非 in_review/done（如 in_progress/todo 不满足）、跨项目前置永不满足、
  已软删前置不满足、missing 前置报 `missing`——与上游 `dependencies()` 返回的
  `TaskDependencyView { id, title, status, satisfied }` 逐字段比对。
- **跟版注意**：上游 `dependencies.ts` 若调整判定集合（如纳入新终态），本包需同步
  `SATISFIED_STATUSES` 并跑对齐单测。

## 2. 工具规格机制（defineTool 垫片）

- **来源**：`plugins/dsh-kanban/src/host/sdk.ts`（vendored 包自带的 sdk 垫片，它让
  宿主半区零运行时 `@deepseek-ai` 依赖）与 `src/host/tools.ts` 的注册面
  （`ctx.tools.register(definition)`）。
- **落点**：`src/tools/define-tool.ts`（结构兼容重实现）+ `src/tools/register.ts`
  （注册封装）。
- **对齐要点**：

  - ToolDefinition 形状逐字段对齐：`{ name, description, parameters(编译后 raw
schema: {type:'object', properties, required?}), output: { schema:{},
render(args, value): [{type:'text', text}], execute } }`；
  - execute 前参数预校验，违规抛 `Error: invalid arguments: <violations>`（与上游垫片
    同款消息形状）；
  - `output.schema` 对 `{type:'json'}` 编译为 `{}`（annotation-only）；
  - render 是模型可见输出契约：宿主 registry 用 `output.render(args, value)` 产出
    `result.content`，因此 render 必须带全事实（ids/statuses/execution 等）；
  - 错误消息沿用上游 BoardError 形状 `Error: <code>: <detail>`（码表见
    `src/tools/board-contract.ts` 的 `TOOL_ERR`）。

- **精简范围**：本包参数只有顶层标量与 json 节点，垫片未实现上游的嵌套 ObjectSpec
  编译（注释已声明）；若未来需要嵌套参数，按上游 sdk.ts 补齐即可。
- **跟版注意**：上游 sdk.ts 若调整 ToolDefinition 形状或校验消息，本包需同步重实现并
  跑 `register.test.ts` 的形状断言。

## 3. 软依赖先例

板服务的读取方式照 `plugins/dsh-anytype/src/entries/wiki.ts:114` 的跨插件软依赖先例：
`ctx.get('dsh-kanban') as BoardServiceContract | undefined`，不声明 inject、invoke 时
惰性解析；缺失时转可操作错误而不崩宿主。

## 4. 宿主 ToolDefinition 契约对齐与 disposer 注销（DSH 0.2.3-alpha 兼容）

- **背景**：DSH 0.2.3-alpha.4 的 `tools.register` 签名是 `register(tool: ToolDefinition):
() => void`，且 `ToolDefinition` 的必填成员是 `name` / `description` /
  `parameters` / `output: ToolOutputDefinition`（`schema: JsonSchemaNode` +
  `render(args, value): ContentBlock[]`）/ `execute(args, exec): Promise<unknown>`；
  rc.5 的必填成员与之完全一致（差异全在可选成员上）。
- **落点一**：`src/tools/define-tool.ts` 的 `ToolDefinition` 改成宿主形状（非泛型），
  并补齐宿主契约镜像类型 `JsonSchemaScalar` / `JsonValue` / `JsonSchemaType` /
  `JsonSchemaNode` / `ToolTextBlock`。镜像写成 type alias 而非 interface：宿主
  `ToolSchema.parameters` 是 `Record<string, unknown>`，interface 无隐式索引签名、
  赋不过去。镜像刻意不 `import type` 宿主包（发布产物零运行时 `@deepseek-ai`
  引用，且不牵动 lock 文件），双版本忠实性由单测闸门守住。
- **落点二**：`src/tools/register.ts` 的 `ToolsService.register` 收紧为宿主签名并
  **保存返回的 disposer**；`registerKanbanTools` 返回「注销全部已注册工具」的清理
  函数，由 `src/index.ts` 挂进 `ctx.effect`——插件卸载时逐个注销，避免 hot-reload
  后同 scope 重名触发宿主 `ToolCompositionError`（此前本包直接丢弃 disposer）。
- **对齐断言**：`src/tools/tool-contract.test.ts` 把 rc.5 与 alpha 0.2.3-alpha.4 的
  `ToolDefinition` / `ToolOutputDefinition` / `JsonSchemaNode` / `TextBlock` /
  `ContentBlock` **各自独立转写**（注释标注真实 `.d.ts` 来源行号），编译期断言同一
  批工具定义可同时赋给两个版本——宿主升级时该闸门会直接报错。运行层另断言四工具
  的必填成员齐全、`output.schema` 为注记-only、render 产文本块、execute 预校验
  抛 `invalid arguments`。
- **跟版注意**：宿主若调整 `ToolDefinition` 的必填成员或 `register` 返回值契约，
  本包镜像与 `register.ts` 需同步，`tool-contract.test.ts` 的双版本转写需更新。
