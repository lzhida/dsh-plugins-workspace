---
'@zhidal/dsh-kanban': patch
---

工具注册契约对齐 DSH 0.2.3 alpha 的目标宿主 `ToolDefinition`：本地 SDK 补齐宿主 JSON Schema 镜像类型（`JsonValue` / `JsonSchemaScalar` / `JsonSchemaType` / `JsonSchemaNode`），`output.schema` 由过宽的 `Record<string, unknown>` 收紧为宿主 `JsonSchemaNode` 形状，工具定义去掉泛型参数并改用宿主式 `execute(args: unknown, exec): Promise<unknown>` 与 `render(args: unknown, value): ContentBlock[]`；`ctx.tools.register` 的本地声明从 `{ name: string }` 强转改为完整 `ToolDefinition` 注册面（单参调用同时适用于 `0.2.2-rc.5` 与 `0.2.3-alpha.4`），并在 `src/local/tool-contract.test.ts` 增加契约测试：注册名与顺序清单、必填成员齐备、参数 schema 落在宿主受限子集内、`output.render` 产出文本内容块，以及对已安装宿主与两份独立转写的目标版本契约的编译期可赋值性校验。

运行时行为不变：参数校验错误文案、输出渲染内容与十个 `kanban_*` 工具的注册顺序保持逐字一致，发布产物依旧零运行时 `@deepseek-ai/*` 引用。
