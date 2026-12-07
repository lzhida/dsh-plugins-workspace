# 宿主契约兼容说明（DSH 0.2.2-rc.5 与 0.2.3-alpha.4 双兼容）

本文件登记看板插件族（`dsh-kanban` / `dsh-kanban-mode`）对 DSH 宿主契约的核验结论。

- **核验基线**：rc.5（本机已安装 `@deepseek-ai/dsh-tools@0.2.2-rc.5`，解包件
  `.agents/tmp/dsh023old/package/`）与 alpha（`0.2.3-alpha.4` 解包件
  `.agents/tmp/dsh023/pkg-deepseek-ai-dsh-tools-0.2.3-alpha.4/package/`）。
- **核验日期**：2026-12-07（宿主契约系列 3/3 卡、客户端运行时系列 3/3 卡）。
- **口径**：只登记「宿主契约变化是否要求本插件改码」的结论与证据；代码改动另见各卡。

## 0. 结论速览

| 议题                          | rc.5                                       | alpha 0.2.3-alpha.4                                     | 是否需要改码                        |
| ----------------------------- | ------------------------------------------ | ------------------------------------------------------- | ----------------------------------- |
| `ToolDefinition` 必填成员     | name/description/parameters/output/execute | 完全一致（差异全在可选成员）                            | 已由宿主契约系列 1/2 卡完成对齐     |
| `tools.register` 签名与返回值 | `register(def): () => void`                | 完全一致                                                | 已完成（disposer 已保存并接入卸载） |
| `exec.signal`（取消）         | 必填 `AbortSignal`                         | 完全一致                                                | 否：工具体全是短事务，无长耗时路径  |
| `timeoutMs`（协作式预算）     | 可选                                       | 可选，语义一致                                          | 否：不声明即不背该断言              |
| `exec.parent`                 | `ToolExecutionToken`                       | `ToolCallParent { token, environment }`                 | 否：全仓不读 `exec.parent`          |
| cordis `ctx.emit` 错误语义    | cordis 4.1.0                               | 4.2.0-alpha.3：全量跑、AggregateError、分发中注销即跳过 | 否：不依赖旧快照语义                |
| 工具失败的模型可见文本        | `Error: ${message}`                        | 完全一致                                                | 否：本地校验消息形状两版同          |
| 客户端插槽注册                | `ctx.get('slots')` → `register` / `inject` | `ctx.slots`（SlotRegistry），`register` / `inject` 同形 | 否：保留 `inject` 等待语义（见 §5） |

## 1. 工具取消语义（`exec.signal` / `timeoutMs`）

### 1.1 十个看板工具的 `exec` 面

工具清单见 `plugins/dsh-kanban/src/host/tools.ts`：`kanban_list`（:424）、
`kanban_get`（:467）、`kanban_create`（:494）、`kanban_update`（:599）、
`kanban_move`（:658）、`kanban_comment_add`（:753）、`kanban_comments`（:807）、
`kanban_delete`（:836）、`kanban_checklist`（:883）、`kanban_execution_report`（:979）。

十个工具体里的 `await` 只有三类，全部是有界操作：

1. **宿主工作区解析**：`deps.workspaces.resolveByPath` / `deps.linkedRoots` /
   `deps.workspaces.get`（`src/host/tools.ts:242, 260, 266, 274, 306`）——内存态查询；
2. **本地台账写入**：`store.mutate(...)`（:692, 790, 859, 924, 1030, 1047）——进程内互斥的本地存储；
3. **归档卡时的宿主会话归档**：`deps.workspaces.archiveSession`（:744，仅
   `kanban_move` 且 `archiveSessions === true`）。

**工具体内不存在网络等待、宿主执行等待或工作树准备**——工作树是宿主在跑任务时按看板
隔离档位（`isolation`）自己准备的，工具只把偏好写进任务记录。因此
`exec.signal` 没有需要转发的长耗时路径。

### 1.2 宿主侧的取消呈现

alpha 的 `dispatchToolBody` 捕获工具抛出的错误；调用方取消时，成功结果会被改判为
`ABORTED`（alpha `package/src/pipeline.ts:394-402`）。本插件的工具体是短事务，
调用方取消最多等到本次台账写入结束即返回，不会悬挂。

宿主契约注释要求「异步工作必须观察或转发 `exec.signal`」（alpha
`package/lib/types/contracts.d.ts:57-62`）。本插件里真正的异步长工作在**工具体之外**：

- 执行观测服务 `src/host/execution.ts`（随 `session/event` 驱动，与某次工具调用的
  `exec.signal` 无关）；
- 工作树准备 `src/local/official-worktree.ts`（宿主执行时驱动，自带独立 `signal` 形参）；
- 外部服务 HTTP 调用用各自的 `AbortSignal.timeout(...)`（`src/host/external-http.ts:6`、
  `src/host/external-sync.ts:155`）。

这些路径不由 `exec.signal` 取消，也不受宿主工具取消语义影响。

### 1.3 `timeoutMs`

`timeoutMs` 是 `ToolDefinition` 的**可选**成员（alpha
`package/lib/types/contracts.d.ts:92-95`），宿主口径是「协作式预算」——声明它即断言
工具会把 `exec.signal` 转发给可协作的实现。本插件不声明该成员，因此不作此断言，也
不受其约束。`dsh-kanban-mode` 的四个工具同理（`src/tools/ready-cards.ts` 等的
`execute` 连 `exec` 形参都没有）。

## 2. `exec.parent` 语义变更（token → `{ token, environment }`）

- rc.5：`ToolExecutionInput.parent?: ToolExecutionToken`
  （`.agents/tmp/dsh023old/package/lib/types/contracts.d.ts:188`）；
- alpha：`parent?: ToolCallParent`，即 `{ token, environment }`
  （alpha `package/lib/types/contracts.d.ts:259` 与 `270-275`），`environment` 为
  `undefined` 表示外层执行跑在本机。

**本插件族全仓不读 `exec.parent`**：看板工具只从 `exec` 取 `agent.id` 与
`agent.session.header.cwd`（`src/host/tools.ts:233-240, 262`），本地窄类型
`ToolRunContext`（`src/host/tools.ts:382-390`）也只声明了 `agent` 面；看板模式包四个
工具的 `execute` 不接 `exec` 参数。

结论：**无需改码**。若将来要消费「嵌套程序调用」语义（`parent.environment` 表示外层
执行的环境目标），需先在窄类型上补 `parent?: { token: unknown; environment: unknown }`。

## 3. cordis 4.2 事件行为

alpha 宿主使用 cordis `~4.2.0-alpha.3`（本机插件侧仍是 `@deepseek-ai/cordis@4.1.0`）。
4.2 的三条变化：`ctx.emit` 跑完全部监听器、同步错误合并为 `AggregateError`、分发过程
中被注销的监听器被跳过。

本插件的 `session/event` 监听在 `plugins/dsh-kanban/src/index.ts:205-210`：

```ts
const events: EventsFace = {
  onSessionEvent: (listener) =>
    wsCtx.on('session/event', (session, event) => {
      listener(
        session.id,
        event as { type: string; data?: unknown },
        session as never,
      );
    }),
};
```

- **不依赖「同分发内已注销仍被调用」的旧行为**：监听体只做转发，不假设监听器集合在
  分发期间稳定；
- **消费端不同步抛**：执行观测服务把异步工作都用 `.catch()` 兜住
  （`src/host/execution.ts:328-353`），因此监听体在 4.2 的 `AggregateError` 聚合下也
  不会成为错误来源；
- **卸载路径安全**：`ExecutionService.dispose()`（`src/host/execution.ts:357-367`）置
  `disposed` 并清空 `runs`；即便旧行为下当前分发仍回调一次，回调体在 `runs` 已清空后
  是空操作（`noteActivity` 找不到 run 直接返回），不会产生脏写；
- 本插件**不直接调用 `ctx.emit()`**，故 `AggregateError` 聚合对它无直接影响。

结论：**无需改码**。4.2 的「分发中注销即跳过」只会让卸载更干净。

## 4. 本地参数校验的失败呈现路径

- **校验点**：vendored 垫片在 `execute` 前校验参数，失败抛
  `new Error('Error: invalid arguments: …')`（`plugins/dsh-kanban/src/host/sdk.ts:255`）；
  看板模式包同款（`plugins/dsh-kanban-mode/src/tools/define-tool.ts`）。
- **宿主呈现**：rc.5 与 alpha 都把工具抛出的错误收敛成
  `content: [{ type: 'text', text: 'Error: ' + message }]`、`isError: true`
  （rc.5 `package/src/pipeline.ts:719-726`；alpha `package/src/pipeline.ts:840-847`）。
  rc.5 的消息提取 `toolErrorMessage` 原样返回 `error.message`
  （rc.5 `package/src/pipeline.ts:656-669`）；alpha 换成 `@deepseek-ai/dsh-error` 的
  `errorMessage`（alpha `package/src/pipeline.ts:7, 841`）。

结论：**两版呈现路径一致**，模型可见文本形状不变。注意 thrown message 自带
`Error: ` 前缀（vendored 垫片沿用上游形状），因此模型可见文本会出现
`Error: Error: invalid arguments: …`——这在 rc.5 就是既有行为，**不是 alpha 引入的
回归**。若要收敛前缀，需改动 vendored 垫片的消息形状，须按
`docs/local-changes.md` 的登记流程留痕。

## 5. 客户端插槽注册契约（`ctx.slots` / `SlotRegistry`）

### 5.1 注册表的形状

alpha 的客户端运行时把插槽注册表作为**上下文属性**发布：`ctx.slots` 就是渲染进程持有的
`SlotRegistry`（alpha `pkg-client-ui-renderer/package/src/client/index.ts:42-56` 的
`declare module '@deepseek-ai/cordis'` 增补 `slots: SlotRegistry`）。该注册表**同时**
提供两个方法：

- `register(options, component)`——向一个**已声明**的槽位登记一条条目；
- `inject(key, callback)`——宿主的「等待声明」原语：槽位已声明则同步执行回调，否则等
  该槽位的声明提交后再执行（alpha
  `pkg-client-ui-renderer/package/src/client/registry.ts:228`；rc.5 同形于
  `rc5-dsh-client-ui-renderer/src/client/registry.ts:209`）。

注册表在 `super(ctx, 'slots')` 构造时把自己 provide 成名为 `slots` 的 cordis 服务
（alpha `registry.ts:179`），所以 `ctx.get('slots')` 在两版都能取到同一个实例——本插件
因此同时认这两条取值路径（先属性、后服务查找）。

### 5.2 为什么注册必须保留 `inject` 包装

`SlotCore.register` 对**未声明**的槽位直接抛错：

```
slot "<name>" is not declared (a parent entry's children table must declare it)
```

（alpha `pkg-client-ui-slots/package/src/client/index.ts:1270-1272`；rc.5
`rc5-dsh-client-ui-slots/src/index.ts:1269`。）本插件的四个槽位**全部**由别的包声明：
`plugins.row.config` 是插件管理器自己 `main` 条目 `children` 表里的子槽位（alpha
`dsh-client-ui-plugin-manager/src/client/index.ts:154`），只有那条 `main` 登记提交之后
它才存在；`main` / `sidebar.panellist` / `conversation.view` 分别由布局、侧栏、会话包
声明。插件客户端半区 apply 时这些声明未必已经提交——直接 `register` 会抛错，把整个
客户端半区带下去。

宿主自己的插件管理器在两版上都是 `inject` 包 `register`：

```ts
yield ctx.slots.inject('main', function* () {
  yield ctx.slots.register({ name: 'main', key: PANEL_ID, ... }, PluginManagerPage)
})
```

（alpha `dsh-client-ui-plugin-manager/src/client/index.ts:127,134,178,186`。）⇒ **保留
`inject` 才是官方写法**；「旧的独立 `slots.inject` 已不存在、应改成直接 `register`」
的前提在 alpha.4 上不成立（卡面原描述如此，已按实证纠正，见
`docs/local-changes.md` 客户端运行时 3/3 张卡）。

### 5.3 四个槽位键在 alpha 的 SlotMap 里仍存在

| 槽位键               | 形态           | 声明位置                                                                                |
| -------------------- | -------------- | --------------------------------------------------------------------------------------- |
| `main`               | keyed / root   | `dsh-client-ui-layout/src/client/index.ts:75`                                           |
| `sidebar.panellist`  | list / root    | `dsh-client-ui-sidebar` 0.2.3-alpha.4 `package/lib/types/client/contract/slots.d.ts:77` |
| `conversation.view`  | list / session | `dsh-client-ui-conversation/src/client/contract/slots.ts:289`                           |
| `plugins.row.config` | keyed / root   | `dsh-client-ui-plugin-manager/src/client/slot-contract.ts:180`                          |

（rc.5 对照：`rc5-ui-conversation/src/client/apply.ts:399`。）

### 5.4 label 形态与 `inject` 工厂的参数

- `SlotLabel = string | (() => string)`（alpha
  `pkg-client-ui-slots/package/src/client/index.ts:801`），宿主用 `resolveSlotLabel`
  （同文件 :926）取文案——函数形态会被调用。本插件两处 `label: () => translate(...)`
  正是函数形态，两版都合法。
- `conversation.view` 是 session 作用域的 list 槽位，其 `InjectParams`（alpha
  `pkg-client-ui-slots/package/src/client/index.ts:658-665`）只有会话 id 一个入参，
  运行时由 `runInject` 以绑定键（会话 id）作第一实参调用（alpha
  `pkg-client-ui-renderer/package/src/client/scoped-slots.tsx:194-207`）。本插件的
  `inject: (sessionId: string) => ({ sessionId })` 与之吻合——会话 id **不**来自 owner
  props（alpha 的 `SessionStandardProps` 只有 `useConversation` / `useInput` /
  `inputActions`，`ConvViewOwnerProps` 也没有会话 id 字段）。

结论：**无需改注册语义**，但要把「`inject` 不可去」这一条钉进代码与留痕
（`src/client/official-panel.tsx` 的 `registerSlot` / `resolveSlotsService`，以及
`src/client/official-panel-host-contract.test.tsx` 的契约用例）。

## 6. 跟版要点

1. 宿主若给 `ToolDefinition` 增加**必填**成员，两个插件包的镜像类型与各自的
   `tool-contract.test.ts` 双版本转写需同步更新（该闸门会在宿主升级时直接报错）；
2. 宿主若期望插件消费 `exec.parent`（如嵌套程序调用的环境继承），本插件族需先扩窄类型
   再取用；
3. 本插件将来若自己调用 `ctx.emit()`，需按 cordis 4.2 的「全量跑 + `AggregateError`」
   写错误处理，而不是假设首个监听器抛错即中断。
