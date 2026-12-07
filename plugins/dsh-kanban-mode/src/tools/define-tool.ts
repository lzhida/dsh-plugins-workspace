/**
 * 本地工具规格垫片：把 author-facing 参数规格编译成宿主 registry 认的
 * raw JSON-Schema 子集，并在 execute 前做同样的参数预校验。
 *
 * 为什么本包自带一份（而不是 import 上游）：机制真源是 vendored 垫片
 * plugins/dsh-kanban/src/host/sdk.ts 的 defineTool，但 kanban-mode 与
 * dsh-kanban 零跨包运行时 import（本卡硬约束），因此照该垫片**结构兼容
 * 重实现**同一机制——规格形状、编译结果、参数预校验与错误消息形状
 * （`Error: invalid arguments: …`）对齐；宿主 tools.register 拿到的
 * ToolDefinition 与基座看板工具族（`kanban_*`）完全同形。来源登记见
 * docs/upstream-alignment.md。
 *
 * 相对上游垫片的精简（本包参数面只用到这些节点）：标量 string/number/
 * integer/boolean、json（任意 JSON，注记-only）、array（标量/json 元素）；
 * 未实现嵌套 object 规格（上游 ObjectSpec），本包无嵌套对象参数。
 */

/**
 * 宿主契约镜像（与 @deepseek-ai/dsh-tools 的类型逐字段对齐）。
 *
 * 这里刻意不 `import type` 宿主包：发布产物必须零运行时 @deepseek-ai 引用，
 * 而宿主类型会把 dsh-brand / dsh-util-values / dsh-session 等传递依赖拖进
 * 编译期；本包也不新增 devDependency（避免牵动 lock 文件），改由
 * src/tools/tool-contract.test.ts 对着「rc.5 与 alpha 两个版本的独立转写」
 * 做编译期双版本断言。
 */

/** JSON 标量（宿主 JsonSchemaScalar）。 */
export type JsonSchemaScalar = string | number | boolean | null;

/** JSON 值（宿主 JsonValue）。 */
export type JsonValue =
  JsonSchemaScalar | JsonValue[] | { [key: string]: JsonValue };

/** 受限子集允许的单类型关键字（宿主 JsonSchemaType）。 */
export type JsonSchemaType =
  'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

/**
 * 受限 JSON Schema 子集的节点（宿主 JsonSchemaNode 的逐字段镜像）。
 *
 * 写成 type alias 而非 interface：宿主 `ToolSchema.parameters` 是
 * `Record<string, unknown>`，而 interface 没有隐式索引签名、无法赋给它；
 * type alias 的匿名对象类型可以。
 */
export type JsonSchemaNode = {
  type?: JsonSchemaType;
  oneOf?: JsonSchemaNode[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchemaNode;
  enum?: JsonSchemaScalar[];
  const?: JsonSchemaScalar;
  description?: string;
  title?: string;
  default?: JsonValue;
  examples?: JsonValue;
};

/** author-facing 标量规格。 */
export interface ToolScalarSpec {
  readonly type: 'string' | 'number' | 'integer' | 'boolean';
  readonly description?: string;
  readonly enum?: readonly JsonSchemaScalar[];
}

/** author-facing json 规格（任意 JSON 值，编译为注记-only schema）。 */
export interface ToolJsonSpec {
  readonly type: 'json';
  readonly description?: string;
}

/** author-facing 数组规格。 */
export interface ToolArraySpec {
  readonly type: 'array';
  readonly items?: ToolValueSpec;
  readonly description?: string;
}

/** author-facing 值规格。 */
export type ToolValueSpec = ToolScalarSpec | ToolJsonSpec | ToolArraySpec;

/** author-facing 参数条目（值规格 + 顶层 required）。 */
export type ToolParameterSpec = ToolValueSpec & { readonly required?: boolean };

/**
 * 工具 render 的文本块（宿主 TextBlock）。
 *
 * 写成 type alias：宿主 ContentBlock 是若干块的并集，render 的返回值要能
 * 整体赋给它——匿名对象类型走结构化比对，不受 interface 名义约束。
 */
export type ToolTextBlock = { readonly type: 'text'; readonly text: string };

/** defineTool 的入参选项（照上游 DefineToolOptions 形状）。 */
export interface DefineToolOptions<A, V> {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, ToolParameterSpec>>;
  readonly output: {
    readonly schema: { readonly type: 'json' };
    render(args: A, value: V): ToolTextBlock[];
  };
  execute(args: A, exec: unknown): Promise<V>;
}

/**
 * registry-ready 工具定义（宿主 ToolDefinition 形状：仅必填成员）。
 *
 * rc.5 与 alpha 0.2.3-alpha.4 的必填成员完全一致（差异全在可选成员上），
 * 因此同一份定义对象可赋给两个版本的宿主 `ToolDefinition`；双版本口径由
 * src/tools/tool-contract.test.ts 对着「两个版本的独立转写」守住。
 *
 * author-facing 泛型留在 {@link DefineToolOptions}，本类型是宿主看到的形状
 * （`execute(args: unknown, exec: unknown)` 与 `render(args: unknown, value:
 * JsonValue)`）。
 */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly output: {
    readonly schema: JsonSchemaNode;
    /**
     * 宿主签名是 `render(args: unknown, value: JsonValue)`；本镜像把 value
     * 放宽成 unknown——方法参数双变，仍可赋值给宿主的窄签名，而作者侧的
     * 普通 interface 值类型（无索引签名，赋不了 JsonValue）不必到处强转。
     * 宿主契约的忠实性由 src/tools/tool-contract.test.ts 的双版本转写闸门
     * 单独锁住。
     */
    render(args: unknown, value: unknown): ToolTextBlock[];
  };
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

/** 编译一个值规格为 raw 子集节点（json → 注记-only）。 */
function compileValue(spec: ToolValueSpec): JsonSchemaNode {
  const node: JsonSchemaNode = {};
  if (spec.description !== undefined && spec.description.length > 0) {
    node.description = spec.description;
  }
  if (spec.type === 'json') return node;
  if (spec.type === 'array') {
    node.type = 'array';
    if (spec.items !== undefined) node.items = compileValue(spec.items);
    return node;
  }
  node.type = spec.type;
  if (spec.enum !== undefined) node.enum = [...spec.enum];
  return node;
}

/** 编译参数表：properties + 收集 required 列表。 */
function compilePropertyMap(
  spec: Readonly<Record<string, ToolParameterSpec>>,
): {
  properties: Record<string, JsonSchemaNode>;
  required?: string[];
} {
  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];
  for (const [propName, entry] of Object.entries(spec)) {
    const { required: isRequired, ...valueSpec } = entry;
    properties[propName] = compileValue(valueSpec);
    if (isRequired === true) required.push(propName);
  }
  return required.length > 0 ? { properties, required } : { properties };
}

/** 一个 JS 值是否匹配标量类型。 */
function matchesScalarType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return true;
  }
}

/** 对一个值做 raw 子集校验，返回带路径的违规清单。 */
function validateValue(
  schema: JsonSchemaNode,
  value: unknown,
  pathName: string,
): string[] {
  if (typeof schema.type !== 'string' || schema.type.length === 0) return [];
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${pathName} must be an array`];
    const violations: string[] = [];
    const items = schema.items;
    if (items !== undefined) {
      value.forEach((item, index) => {
        violations.push(...validateValue(items, item, `${pathName}[${index}]`));
      });
    }
    return violations;
  }
  if (!matchesScalarType(value, schema.type)) {
    return [`${pathName} must be ${schema.type}`];
  }
  const enumValues = schema.enum;
  if (
    enumValues !== undefined &&
    !enumValues.some((candidate) => candidate === value)
  ) {
    return [`${pathName} must be one of ${enumValues.map(String).join(', ')}`];
  }
  return [];
}

/** 对整包参数做顶层校验（required + 类型 + enum）。 */
function validateArguments(
  parameters: JsonSchemaNode,
  args: unknown,
): string[] {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return ['arguments must be an object'];
  }
  const present = args as Record<string, unknown>;
  const violations: string[] = [];
  for (const key of parameters.required ?? []) {
    if (!(key in present) || present[key] === undefined) {
      violations.push(`arguments.${key} is required`);
    }
  }
  const properties = parameters.properties ?? {};
  for (const [key, child] of Object.entries(properties)) {
    if (key in present && present[key] !== undefined) {
      violations.push(
        ...validateValue(child, present[key], `arguments.${key}`),
      );
    }
  }
  return violations;
}

/**
 * 定义一个看板模式工具：编译参数规格、预校验入参（消息格式与上游垫片
 * 一致），透传 render / execute。
 */
export function defineTool<A extends object, V>(
  options: DefineToolOptions<A, V>,
): ToolDefinition {
  const compiled = compilePropertyMap(options.parameters);
  const parameters: JsonSchemaNode = {
    type: 'object',
    properties: compiled.properties,
  };
  if (compiled.required !== undefined) parameters.required = compiled.required;
  const userExecute = options.execute;
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      // 与上游一致：json 输出节点编译为注记-only schema（空对象）。
      schema: {},
      render(args: unknown, value: unknown) {
        return options.output.render(args as A, value as unknown as V);
      },
    },
    async execute(args: unknown, exec: unknown) {
      const violations = validateArguments(parameters, args);
      if (violations.length > 0) {
        throw new Error(`Error: invalid arguments: ${violations.join('; ')}`);
      }
      return userExecute(args as A, exec);
    },
  };
}
