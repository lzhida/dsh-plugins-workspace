/**
 * 看板模式工具定义的**宿主契约闸门**。
 *
 * 本包刻意不 import 宿主 @deepseek-ai 包：发布产物必须零运行时 @deepseek-ai
 * 引用，而宿主类型会把 dsh-brand / dsh-util-values / dsh-session 等传递依赖
 * 拖进编译期；本包也不新增 devDependency（避免牵动 lock 文件）。
 *
 * 替代口径：把宿主 rc.5 与 alpha 0.2.3-alpha.4 的 ToolDefinition **独立转写**
 * 成局部形状（逐字段对照真实宿主 .d.ts，来源标注在每段注释里），断言同一批
 * 工具定义对象可赋值给两个版本——任一版本改了必填成员，这里立刻编译失败。
 *
 * 来源：
 * - rc.5（`@deepseek-ai/dsh-tools@0.2.2-rc.5`）：
 *   `lib/types/contracts.d.ts:14-30`（ToolOutputDefinition）、
 *   `lib/types/json-schema.d.ts:24-49`（JsonSchemaNode）、
 *   `lib/types/types.d.ts:496`（ToolSchema，在 @deepseek-ai/dsh-llm）；
 * - alpha 0.2.3-alpha.4（宿主包 `@deepseek-ai/dsh-tools` 的 alpha 版）：
 *   `lib/types/contracts.d.ts:16-52`（ToolDefinition / ToolOutputDefinition）——
 *   **必填成员与 rc.5 完全一致**，只多可选成员（guidance / timeoutMs /
 *   projectContent / finalizeContent / presentationMeta?），可选成员不参与
 *   可赋值性，故转写只锁必填成员。
 */

import { describe, expect, it } from 'vitest';

import { buildHarvestTool } from './harvest.ts';
import { buildPlanCheckTool } from './plan-check.ts';
import { buildReadyCardsTool } from './ready-cards.ts';
import { buildScheduleRunTool } from './schedule-run.ts';
import { KANBAN_TOOL_NAMES } from './register.ts';
import type { ToolDefinition } from './define-tool.ts';

/* ── rc.5 宿主契约转写 ─────────────────────────────────────────────── */

type Rc5JsonSchemaScalar = string | number | boolean | null;

type Rc5JsonValue =
  Rc5JsonSchemaScalar | Rc5JsonValue[] | { [key: string]: Rc5JsonValue };

type Rc5JsonSchemaType =
  'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

interface Rc5JsonSchemaNode {
  type?: Rc5JsonSchemaType;
  oneOf?: Rc5JsonSchemaNode[];
  properties?: Record<string, Rc5JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Rc5JsonSchemaNode;
  enum?: Rc5JsonSchemaScalar[];
  const?: Rc5JsonSchemaScalar;
  description?: string;
  title?: string;
  default?: Rc5JsonValue;
  examples?: Rc5JsonValue;
}

interface Rc5TextBlock {
  type: 'text';
  text: string;
}

interface Rc5ContentBlockMap {
  text: Rc5TextBlock;
}

type Rc5ContentBlock = Rc5ContentBlockMap[keyof Rc5ContentBlockMap];

interface Rc5ToolOutputDefinition {
  readonly schema: Rc5JsonSchemaNode;
  render(args: unknown, value: Rc5JsonValue): Rc5ContentBlock[];
  presentationMeta?(args: unknown, value: Rc5JsonValue): Rc5JsonValue;
}

interface Rc5ToolRunContext {
  readonly signal?: unknown;
}

interface Rc5ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: Rc5ToolOutputDefinition;
  execute(args: unknown, exec: Rc5ToolRunContext): Promise<unknown>;
}

/* ── alpha 0.2.3-alpha.4 宿主契约转写 ───────────────────────────────── */

type AlphaJsonSchemaScalar = string | number | boolean | null;

type AlphaJsonValue =
  AlphaJsonSchemaScalar | AlphaJsonValue[] | { [key: string]: AlphaJsonValue };

type AlphaJsonSchemaType =
  'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

interface AlphaJsonSchemaNode {
  type?: AlphaJsonSchemaType;
  oneOf?: AlphaJsonSchemaNode[];
  properties?: Record<string, AlphaJsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: AlphaJsonSchemaNode;
  enum?: AlphaJsonSchemaScalar[];
  const?: AlphaJsonSchemaScalar;
  description?: string;
  title?: string;
  default?: AlphaJsonValue;
  examples?: AlphaJsonValue;
}

interface AlphaTextBlock {
  type: 'text';
  text: string;
}

interface AlphaContentBlockMap {
  text: AlphaTextBlock;
}

type AlphaContentBlock = AlphaContentBlockMap[keyof AlphaContentBlockMap];

interface AlphaToolOutputDefinition {
  readonly schema: AlphaJsonSchemaNode;
  render(args: unknown, value: AlphaJsonValue): AlphaContentBlock[];
  presentationMeta?(args: unknown, value: AlphaJsonValue): AlphaJsonValue;
}

interface AlphaToolRunContext {
  readonly signal?: unknown;
  readonly parent?: { readonly token: unknown; readonly environment: unknown };
}

interface AlphaToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: AlphaToolOutputDefinition;
  execute(args: unknown, exec: AlphaToolRunContext): Promise<unknown>;
}

/* ── 断言 ──────────────────────────────────────────────────────────── */

/** 工具消费方上下文（板服务缺席，构造期不解析）。 */
const CTX = { get: (): unknown => undefined };

/** 构造四个看板模式工具定义（宿主 registry 看到的形状）。 */
function buildDefinitions(): ToolDefinition[] {
  return [
    buildReadyCardsTool(CTX),
    buildPlanCheckTool(),
    buildScheduleRunTool(CTX),
    buildHarvestTool(CTX),
  ];
}

describe('dsh-kanban-mode 工具定义：宿主契约闸门', () => {
  it('四个工具定义同时可赋值给 rc.5 与 alpha 的宿主 ToolDefinition', () => {
    const definitions = buildDefinitions();
    // 编译期闸门：这两行赋值在任一宿主版本改了必填成员时会直接编译失败。
    const rc5: readonly Rc5ToolDefinition[] = definitions;
    const alpha: readonly AlphaToolDefinition[] = definitions;
    expect(rc5.map((tool) => tool.name)).toEqual([...KANBAN_TOOL_NAMES]);
    expect(alpha.map((tool) => tool.name)).toEqual([...KANBAN_TOOL_NAMES]);
  });

  it('每个工具定义带齐宿主必填成员，output.schema 为注记-only 节点', () => {
    for (const tool of buildDefinitions()) {
      expect(tool.name.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.parameters).toMatchObject({ type: 'object' });
      // json 输出节点编译为注记-only schema（宿主两版都接受空节点）。
      expect(tool.output.schema).toEqual({});
      expect(typeof tool.output.render).toBe('function');
      expect(typeof tool.execute).toBe('function');
    }
  });

  it('render 把返回值渲染成宿主可消费的文本块', () => {
    const [readyCards] = buildDefinitions();
    const blocks = readyCards.output.render(
      {},
      {
        workspaceId: 'w1',
        ready: [],
        blocked: [],
        parallelBatches: [],
        concurrencyNote: 'note',
        todoCount: 0,
        excludedCount: 0,
      },
    );
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block.type).toBe('text');
      expect(typeof block.text).toBe('string');
    }
  });

  it('execute 预校验入参，类型不符时抛 invalid arguments 错误', async () => {
    const [readyCards] = buildDefinitions();
    await expect(
      readyCards.execute({ workspaceId: 42 }, undefined),
    ).rejects.toThrowError(/invalid arguments/);
  });
});
