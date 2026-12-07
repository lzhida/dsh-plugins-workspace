/**
 * 工具注册契约测试（DSH 0.2.3 alpha 兼容 · 宿主契约系列 1/3）。
 *
 * 六层断言，缺一层就有一类漂移漏网：
 *
 * 1. **真实宿主类型（编译期）**：把捕获到的十个工具对象整体赋给「当前安装的
 *    宿主」`@deepseek-ai/dsh-tools` 的 ToolDefinition[]——宿主契约一变，这里
 *    立刻编译失败。
 * 2. **两个目标版本的独立转写（编译期）**：rc.5（0.2.2-rc.5）与 alpha
 *    （0.2.3-alpha.4）的必填成员各转写一份，同一批工具对象必须同时被两个版本
 *    接受——装的是哪个宿主版本都不影响双兼容口径。
 * 3. **反向探针（编译期）**：三条负例（非法 type 关键字、宿主同款非法关键字、
 *    缺 render）必须都不被类型系统接受——任一条被接受，类型约束即不成立，
 *    tsc 直接报错，测试文件根本进不了运行期。
 *    已知边界：宿主的 JsonSchemaNode 是「全可选成员」的 interface，TypeScript
 *    会把带索引签名的类型（`Record<string, unknown>`）也判为可赋值——这是宿主
 *    类型自身的宽松处，本地镜像无法比它更严；schema 形状因此由第 6 层的
 *    宿主运行期校验器兜底。
 * 4. **exec 形状（编译期）**：本地镜像真正读取的路径（agent.id、
 *    agent.session.header.cwd）必须在宿主 ToolRunContext 上存在且类型相容——
 *    宿主改名或改类型即编译失败。
 * 5. **运行期形状**：必填成员齐全、参数 schema 递归落在受限子集内、
 *    output.render 产出模型可读的文本块。
 * 6. **运行期子集与校验**：宿主自己的 assertSupportedJsonSchema 接受全部
 *    编译产物——rc.5 与 alpha 都在注册期校验 output.schema（rc.5 在 register()
 *    内，alpha 经 assertToolDefinition），只是入口不同；defineTool 的参数
 *    校验分支逐条覆盖。
 *
 * 版本对照：
 * - rc.5 契约：`@deepseek-ai/dsh-tools@0.2.2-rc.5` lib/types/contracts.d.ts
 *   （ToolOutputDefinition / ToolDefinition / ToolRunContext:231），
 *   `Agent` 由 `@deepseek-ai/dsh-agent` 的 types.ts + runtime-types.ts 声明合并
 *   增强（id: SessionId、session: Session、header.cwd?: string）。
 * - alpha 契约：`@deepseek-ai/dsh-tools@0.2.3-alpha.4` lib/types/contracts.d.ts
 *   （ToolOutputDefinition:16-23 / ToolDefinition:52-65 / ToolExecutionInput 的
 *   agent?: Agent）——必填成员与 rc.5 逐字相同，alpha 只多出可选成员
 *   （guidance / environment / timeoutMs / projectContent / finalizeContent）。
 */

import { describe, expect, it } from 'vitest';
import {
  assertSupportedJsonSchema,
  type ToolDefinition as HostToolDefinition,
  type ToolRunContext as HostToolRunContext,
} from '@deepseek-ai/dsh-tools';
import {
  defineTool,
  type JsonSchemaNode,
  type ToolDefinition,
} from '../host/sdk.ts';
import { registerTaskboardTools, type ToolRunContext } from '../host/tools.ts';
import type { TaskStore } from '../host/store.ts';
import { createFakeStore } from './fake-store.ts';

/** 宿主 JsonValue（@deepseek-ai/dsh-util-values）。 */
type HostJsonValue =
  | null
  | boolean
  | number
  | string
  | HostJsonValue[]
  | { [key: string]: HostJsonValue };

/** 宿主受限 JSON Schema 节点（@deepseek-ai/dsh-tools json-schema.ts）。 */
interface HostJsonSchemaNode {
  type?:
    'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  oneOf?: HostJsonSchemaNode[];
  properties?: Record<string, HostJsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: HostJsonSchemaNode;
  enum?: (string | number | boolean | null)[];
  const?: string | number | boolean | null;
  description?: string;
  title?: string;
  default?: HostJsonValue;
  examples?: HostJsonValue;
}

/** 宿主模型侧文本块（@deepseek-ai/dsh-llm TextBlock）。 */
interface HostTextBlock {
  type: 'text';
  text: string;
}

/** rc.5 宿主的工具契约（必填成员转写）。 */
interface Rc5ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly output: {
    readonly schema: HostJsonSchemaNode;
    render(args: unknown, value: HostJsonValue): HostTextBlock[];
  };
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

/** alpha 宿主的工具契约（必填成员转写；可选成员不影响可赋值性）。 */
interface AlphaToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly output: {
    readonly schema: HostJsonSchemaNode;
    render(args: unknown, value: HostJsonValue): HostTextBlock[];
  };
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

/** alpha 宿主的 exec 形状转写（只保留本地镜像真正读取的成员）。 */
interface AlphaToolRunContext {
  readonly agent?: {
    readonly id: string;
    readonly session: { readonly header: { readonly cwd?: string } };
  };
}

/** 宿主 exec 上的 agent（当前安装版本）。 */
type HostAgent = NonNullable<HostToolRunContext['agent']>;
/** 本地镜像读到的 agent。 */
type LocalAgent = NonNullable<ToolRunContext['agent']>;

/** 十个看板工具的注册顺序。 */
const EXPECTED_TOOL_NAMES = [
  'kanban_list',
  'kanban_get',
  'kanban_create',
  'kanban_update',
  'kanban_move',
  'kanban_comment_add',
  'kanban_comments',
  'kanban_delete',
  'kanban_checklist',
  'kanban_execution_report',
] as const;

/** 宿主受限 JSON Schema 子集允许的关键字全集。 */
const HOST_SCHEMA_KEYS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'description',
  'title',
  'default',
  'examples',
]);

/**
 * 反向探针的运行期标记：取值由类型层门禁推导（`true as false` 会编译不过），
 * 因此运行期断言为真 == 编译期门禁成立。
 */
export const NEGATIVE_PROBE_MARKERS = {
  localRejectsIllegalType:
    true as NegativeProbeGates['localRejectsIllegalType'],
  hostRejectsIllegalType: true as NegativeProbeGates['hostRejectsIllegalType'],
  rejectsMissingRender: true as NegativeProbeGates['rejectsMissingRender'],
};

/**
 * 编译期断言：条件为 false 时约束不满足，tsc 直接报错。
 */
export type Expect<T extends true> = T;

/** 类型接受性探针：T 能否赋给目标类型（true = 能）。 */
type Accepts<Target, T> = T extends Target ? true : false;

/**
 * 反向探针（编译期）：三条负例必须都不被类型系统接受——任一条被接受，
 * Expect 约束不满足，tsc 直接报错。写成类型探针而非 @ts-expect-error，
 * 是为了不受 Prettier 的换行影响（换行会让报错位置离开指令的下一行）。
 */
export type NegativeProbeGates = {
  /** 本地镜像拒绝非法 type 关键字。 */
  localRejectsIllegalType: Expect<
    Accepts<JsonSchemaNode, { type: 'not-a-type' }> extends false ? true : false
  >;
  /** 宿主契约同样拒绝非法 type 关键字。 */
  hostRejectsIllegalType: Expect<
    Accepts<
      HostToolDefinition['output']['schema'],
      { type: 'not-a-type' }
    > extends false
      ? true
      : false
  >;
  /** 缺 render 的工具定义不被接受。 */
  rejectsMissingRender: Expect<
    Accepts<
      ToolDefinition,
      {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
        output: { schema: JsonSchemaNode };
      }
    > extends false
      ? true
      : false
  >;
};

/**
 * exec 形状闸门（编译期）：本地镜像读取的每条路径都必须在宿主 exec 上真实
 * 存在，且宿主侧的取值能被本地镜像接住——宿主改名/改类型即编译失败
 * （任一条不成立，Expect 约束不满足，tsc 直接报错）。
 */
export type ExecShapeGates = {
  /** 宿主 agent 可选，与本地镜像一致。 */
  hostAgentIsOptional: Expect<
    undefined extends HostToolRunContext['agent'] ? true : false
  >;
  /** 本地镜像的 agent 同样可选。 */
  localAgentIsOptional: Expect<
    undefined extends ToolRunContext['agent'] ? true : false
  >;
  /** 宿主 session / header 是必填的（本地镜像按必填读）。 */
  hostSessionRequired: Expect<
    undefined extends HostAgent['session'] ? false : true
  >;
  hostHeaderRequired: Expect<
    undefined extends HostAgent['session']['header'] ? false : true
  >;
  /** 宿主 agent.id（品牌化的 SessionId）能被本地的 string 接住。 */
  hostIdFitsLocal: Expect<
    HostAgent['id'] extends LocalAgent['id'] ? true : false
  >;
  /** 宿主 session.header.cwd 的类型与本地镜像相容。 */
  hostCwdFitsLocal: Expect<
    HostAgent['session']['header']['cwd'] extends LocalAgent['session']['header']['cwd']
      ? true
      : false
  >;
  /** alpha 转写同样相容。 */
  alphaIdFitsLocal: Expect<
    NonNullable<AlphaToolRunContext['agent']>['id'] extends LocalAgent['id']
      ? true
      : false
  >;
  alphaCwdFitsLocal: Expect<
    NonNullable<
      AlphaToolRunContext['agent']
    >['session']['header']['cwd'] extends LocalAgent['session']['header']['cwd']
      ? true
      : false
  >;
};

/** 注册全部工具并捕获定义。 */
function captureTools(): ToolDefinition[] {
  const captured: ToolDefinition[] = [];
  registerTaskboardTools(
    {
      tools: {
        register: (tool) => {
          captured.push(tool);
          return () => {};
        },
      },
    },
    {
      store: createFakeStore() as unknown as TaskStore,
      now: () => 0,
      workspaces: {
        get: () => undefined,
        list: () => [],
        resolveByPath: async () => undefined,
      },
    },
  );
  return captured;
}

/** 递归收集一个 schema 节点用到的全部关键字（含嵌套 properties/items/oneOf）。 */
function collectSchemaKeys(
  node: unknown,
  into: Set<string> = new Set(),
): Set<string> {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) {
    return into;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    into.add(key);
    if (key === 'properties' && typeof value === 'object' && value !== null) {
      for (const child of Object.values(value as Record<string, unknown>)) {
        collectSchemaKeys(child, into);
      }
    } else if (key === 'items') {
      collectSchemaKeys(value, into);
    } else if (key === 'oneOf' && Array.isArray(value)) {
      for (const child of value) collectSchemaKeys(child, into);
    }
  }
  return into;
}

/** 参数校验分支探针：覆盖 required / 类型 / enum / const / additionalProperties。 */
function probeTool(): ToolDefinition {
  return defineTool({
    name: 'kanban_contract_probe',
    description: '契约探针',
    parameters: {
      need: { type: 'string', required: true },
      pick: { type: 'string', enum: ['x', 'y'] },
      fixed: { type: 'string', const: 'k' },
      bag: {
        type: 'object',
        additionalProperties: false,
        properties: { inner: { type: 'string' } },
      },
    },
    output: {
      schema: { type: 'json' },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => ({ ok: true }),
  });
}

describe('dsh-kanban 工具注册契约', () => {
  it('注册十个看板工具', () => {
    expect(captureTools().map((tool) => tool.name)).toEqual([
      ...EXPECTED_TOOL_NAMES,
    ]);
  });

  it('同时被 rc.5 与 alpha 的宿主契约接受', () => {
    const tools = captureTools();
    // 编译期闸门：三个赋值语句就是断言本身，写法变了这里就编译不过。
    const asInstalledHost: HostToolDefinition[] = tools;
    const asRc5: Rc5ToolDefinition[] = tools;
    const asAlpha: AlphaToolDefinition[] = tools;
    expect(asInstalledHost.map((tool) => tool.name)).toEqual([
      ...EXPECTED_TOOL_NAMES,
    ]);
    expect(asRc5.map((tool) => tool.name)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(asAlpha.map((tool) => tool.name)).toEqual([...EXPECTED_TOOL_NAMES]);
  });

  it('反向探针在编译期就被类型系统拒绝', () => {
    // 负例本身是类型层的（见 NegativeProbeGates）：任一条被接受，tsc 会报错，
    // 本文件根本进不了运行期。运行期标记由类型推导，断言为真即门禁成立。
    expect(NEGATIVE_PROBE_MARKERS).toEqual({
      localRejectsIllegalType: true,
      hostRejectsIllegalType: true,
      rejectsMissingRender: true,
    });
  });

  it('执行时读取调用方 agent（缺 agent 直接拒绝）', async () => {
    const tools = captureTools();
    const update = tools.find((tool) => tool.name === 'kanban_update');
    expect(update).toBeDefined();
    // 没有 agent：被 requiresAgent 门禁拒绝（exec.agent.id 是唯一的身份来源）。
    await expect(
      update!.execute({ id: 'missing', ifVersion: 1 }, {}),
    ).rejects.toThrow('taskboard tools require a calling agent session');
    // 带完整 agent（含 session.header.cwd）：越过 agent 门禁，落到任务不存在。
    await expect(
      update!.execute(
        { id: 'missing', ifVersion: 1 },
        {
          agent: { id: 'session-1', session: { header: { cwd: 'C:\\work' } } },
        },
      ),
    ).rejects.toThrow(/missing/);
  });

  it('每个工具声明宿主要求的必填成员', () => {
    for (const tool of captureTools()) {
      expect(typeof tool.name).toBe('string');
      expect(tool.name.startsWith('kanban_')).toBe(true);
      expect(typeof tool.description).toBe('string');
      expect(tool.description.length).toBeGreaterThan(0);
      expect(typeof tool.execute).toBe('function');
      expect(typeof tool.output.render).toBe('function');
      expect(tool.output.schema).toBeTypeOf('object');
      const parameters = tool.parameters as {
        type?: unknown;
        properties?: unknown;
      };
      expect(parameters.type).toBe('object');
      expect(parameters.properties).toBeTypeOf('object');
    }
  });

  it('参数对象根只声明受限子集字段（递归）', () => {
    for (const tool of captureTools()) {
      const parameters = tool.parameters as {
        type?: unknown;
        properties?: unknown;
      };
      expect(Object.keys(parameters)).toEqual(
        expect.arrayContaining(['type', 'properties']),
      );
      const outside = [...collectSchemaKeys(tool.parameters)].filter(
        (key) => !HOST_SCHEMA_KEYS.has(key),
      );
      expect(
        outside,
        `${tool.name} 的参数 schema 越出受限子集：${outside.join(', ')}`,
      ).toEqual([]);
    }
  });

  it('output.render 产出模型可读文本块', () => {
    for (const tool of captureTools()) {
      const blocks = tool.output.render({}, {});
      expect(Array.isArray(blocks)).toBe(true);
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block.type).toBe('text');
        expect(typeof block.text).toBe('string');
      }
    }
  });

  it('宿主自己的 schema 子集校验器接受全部编译产物', () => {
    // 两个宿主版本都在**注册期**校验 output.schema：rc.5 在 register() 内直接调用
    // （src/index.ts:136），alpha 走 assertToolDefinition → assertSupportedJsonSchema
    // （src/entries.ts:40-48）——入口不同，校验本身两版都在。用宿主自己的校验器跑
    // 一遍本地编译产物，就不必等真机装载才暴露「schema 越出受限子集」。
    for (const tool of captureTools()) {
      expect(() => assertSupportedJsonSchema(tool.output.schema)).not.toThrow();
      // parameters 走的是宿主**编译期**校验（src/schema.ts:441、:457 同样用
      // assertSupportedJsonSchema）——本地 defineTool 的编译产物形状与之对齐。
      expect(() => assertSupportedJsonSchema(tool.parameters)).not.toThrow();
    }
  });

  it('defineTool 的参数校验覆盖 required / 类型 / enum / const / additionalProperties', async () => {
    const probe = probeTool();
    await expect(probe.execute({}, {})).rejects.toThrow(
      'invalid arguments: arguments.need is required',
    );
    await expect(probe.execute({ need: 1 }, {})).rejects.toThrow(
      'arguments.need must be string',
    );
    await expect(probe.execute({ need: 'a', pick: 'z' }, {})).rejects.toThrow(
      'arguments.pick must be one of x, y',
    );
    await expect(
      probe.execute({ need: 'a', fixed: 'nope' }, {}),
    ).rejects.toThrow('arguments.fixed must be k');
    await expect(
      probe.execute({ need: 'a', bag: { extra: 1 } }, {}),
    ).rejects.toThrow('arguments.bag.extra is not a declared property');
    await expect(probe.execute({ need: 'a' }, {})).resolves.toEqual({
      ok: true,
    });
  });
});
