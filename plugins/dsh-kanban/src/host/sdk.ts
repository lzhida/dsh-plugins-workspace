/**
 * Self-contained replacements for the three @deepseek-ai runtime imports the
 * host half used to take from npm-mirror SDK packages (dsh-home-paths,
 * dsh-llm/brand, dsh-tools' defineTool).
 *
 * Why: a published copy must never resolve `@deepseek-ai/dsh-tools` from the
 * profile's node_modules — an npm-mirror dsh-tools there shadows the
 * CLI-internal build for the WHOLE base layer, and the agent loop's private
 * scheduler symbol then misses (`Cannot read properties of undefined
 * (reading 'prepare')` on every tool call). Everything here is a pure,
 * structure-compatible reimplementation of the exact behavior we relied on:
 *
 * - `dshHomePath` mirrors `join(resolve(env.DSH_HOME ?? ~/.dsh), ...segments)`;
 * - `MessageId` is the identity brand the SDK applies at runtime;
 * - `defineTool` compiles our author-facing parameter specs into the same
 *   raw JSON-Schema subset the registry expects (object/properties/required/
 *   additionalProperties/scalars; the `json` node compiles to an
 *   annotation-only schema) and pre-validates model arguments the same way.
 *
 * @module dsh-kanban/host/sdk
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** The ledger file's parent: the DSH user home (DSH_HOME overrides). */
export function dshHomePath(...segments: string[]): string {
  const override = process.env.DSH_HOME
  const home = resolve(override !== undefined && override.length > 0 ? override : join(homedir(), '.dsh'))
  return join(home, ...segments)
}

/** Identity brand — runtime no-op, exactly like the SDK's MessageId(). */
export function MessageId(id: string): string {
  return id
}

/**
 * 宿主契约镜像（与 @deepseek-ai/dsh-tools 的类型逐字段对齐）。
 *
 * 这里刻意不 `import type` 宿主包：发布产物必须零运行时 @deepseek-ai 引用，
 * 而宿主类型会把 dsh-brand / dsh-util-values / dsh-session 等传递依赖拖进
 * 编译期；镜像只覆盖宿主 ToolDefinition 的必填成员——rc.5 与 alpha 的必填
 * 成员完全一致（差异全在可选成员上），双版本口径由
 * src/local/tool-contract.test.ts 对着「真实宿主类型 + 两个版本的独立转写」
 * 双重断言守住。
 */

/** JSON 标量（宿主 JsonSchemaScalar）。 */
export type JsonSchemaScalar = string | number | boolean | null

/** JSON 值（宿主 JsonValue）。 */
export type JsonValue = JsonSchemaScalar | JsonValue[] | { [key: string]: JsonValue }

/** 受限子集允许的单类型关键字（宿主 JsonSchemaType）。 */
export type JsonSchemaType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'

/**
 * 受限 JSON Schema 子集的节点（宿主 JsonSchemaNode 的逐字段镜像）。
 *
 * 写成 type alias 而非 interface：宿主 `ToolSchema.parameters` 是
 * `Record<string, unknown>`，而 interface 没有隐式索引签名、无法赋给它；
 * type alias 的匿名对象类型可以。
 */
export type JsonSchemaNode = {
  type?: JsonSchemaType
  oneOf?: JsonSchemaNode[]
  properties?: Record<string, JsonSchemaNode>
  required?: string[]
  additionalProperties?: boolean
  items?: JsonSchemaNode
  enum?: JsonSchemaScalar[]
  const?: JsonSchemaScalar
  description?: string
  title?: string
  default?: JsonValue
  examples?: JsonValue
}

/** 模型侧文本内容块（宿主 TextBlock）。 */
export type TextContentBlock = { readonly type: 'text'; readonly text: string }

/** Author-facing scalar spec. */
interface ScalarSpec {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'null'
  readonly description?: string
  readonly enum?: readonly JsonSchemaScalar[]
  readonly const?: JsonSchemaScalar
}

/** Author-facing object spec (additionalProperties is mandatory). */
interface ObjectSpec {
  readonly type: 'object'
  readonly additionalProperties: boolean
  readonly description?: string
  readonly properties?: Readonly<Record<string, ValueSpec>>
}

/** Author-facing value spec. */
type ValueSpec = ScalarSpec | ObjectSpec | { readonly type: 'json' } | { readonly type: 'array'; readonly items?: ValueSpec; readonly description?: string }

/** Author-facing parameter entry (a value spec plus top-level required). */
type ParameterSpec = ValueSpec & { readonly required?: boolean }

/** Compile one value spec to the raw subset (json → annotation-only). */
function compileValue(spec: ValueSpec): JsonSchemaNode {
  const node: JsonSchemaNode = {}
  const description = (spec as { description?: string }).description
  if (typeof description === 'string' && description.length > 0) node.description = description
  // 防御：历史上 type 缺失的 spec 会编译成 annotation-only 节点，这里保持同一行为
  // （类型上 type 是必填的，判空只为 JS 调用方兜底）。
  const declaredType = (spec as { type?: string }).type
  if (declaredType === undefined) return node
  if (spec.type === 'json') return node
  if (spec.type === 'object') {
    node.type = 'object'
    node.additionalProperties = spec.additionalProperties
    if (spec.properties !== undefined) node.properties = compilePropertyMap(spec.properties).properties
    return node
  }
  if (spec.type === 'array') {
    node.type = 'array'
    if (spec.items !== undefined) node.items = compileValue(spec.items)
    return node
  }
  node.type = spec.type
  if (spec.enum !== undefined) node.enum = [...spec.enum]
  if (spec.const !== undefined) node.const = spec.const
  return node
}

/** Compile a property map: properties + collected required list. */
function compilePropertyMap(spec: Readonly<Record<string, ParameterSpec>>): { properties: Record<string, JsonSchemaNode>; required?: string[] } {
  const properties: Record<string, JsonSchemaNode> = {}
  const required: string[] = []
  for (const [name, entry] of Object.entries(spec)) {
    const { required: isRequired, ...valueSpec } = entry as ParameterSpec & Record<string, unknown>
    properties[name] = compileValue(valueSpec as ValueSpec)
    if (isRequired === true) required.push(name)
  }
  return required.length > 0 ? { properties, required } : { properties }
}

/** Does a JS value match a raw-subset scalar type? */
function matchesScalarType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number'
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    default: return true
  }
}

/** Validate a value against the compiled subset; returns path-qualified violations. */
function validateValue(schema: JsonSchemaNode, value: unknown, path: string): string[] {
  if (typeof schema.type !== 'string' || schema.type.length === 0) return []
  if (schema.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${path} must be an object`]
    const violations: string[] = []
    const present = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!(key in present)) violations.push(`${path}.${key} is required`)
    }
    if (schema.additionalProperties === false) {
      const known = new Set(Object.keys(schema.properties ?? {}))
      for (const key of Object.keys(present)) {
        if (!known.has(key)) violations.push(`${path}.${key} is not a declared property`)
      }
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in present) violations.push(...validateValue(child, present[key], `${path}.${key}`))
    }
    return violations
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${path} must be an array`]
    const violations: string[] = []
    const items = schema.items
    if (items !== undefined) {
      value.forEach((item, index) => { violations.push(...validateValue(items, item, `${path}[${index}]`)) })
    }
    return violations
  }
  if (!matchesScalarType(value, schema.type)) return [`${path} must be ${schema.type}`]
  // T10: enum/const are compiled into the schema — validate them at runtime
  // too, so the "pre-validates the same way" promise holds for every node.
  const enumValues = schema.enum
  if (enumValues !== undefined && !enumValues.some(v => v === value)) {
    return [`${path} must be one of ${enumValues.map(String).join(', ')}`]
  }
  const constValue = schema.const
  if (constValue !== undefined && constValue !== value) {
    return [`${path} must be ${String(constValue)}`]
  }
  return []
}

/** Options shape we consume (a structural subset of the SDK's defineTool). */
export interface DefineToolOptions<A, V> {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, ParameterSpec>>
  readonly output: {
    readonly schema: { readonly type: 'json' }
    render(args: A, value: V): TextContentBlock[]
  }
  execute(args: A, exec: unknown): Promise<V>
}

/**
 * A registry-ready tool definition — the host's `ToolDefinition` shape
 * (required members only, so it is assignable to both rc.5 and alpha).
 *
 * The author-facing generics live in {@link DefineToolOptions}; this type is
 * what the host registry sees, hence the host-shaped signatures
 * (`execute(args: unknown, exec: unknown)`) instead of the author's narrower
 * ones.
 */
export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: JsonSchemaNode
    render(args: unknown, value: JsonValue): TextContentBlock[]
  }
  execute(args: unknown, exec: unknown): Promise<unknown>
}

/**
 * Define a first-party tool: compile the parameter spec, pre-validate
 * arguments (message format matches the SDK's ToolArgsError), and pass
 * through the execution.
 */
export function defineTool<A extends Record<string, unknown>, V>(options: DefineToolOptions<A, V>): ToolDefinition {
  const compiled = compilePropertyMap(options.parameters as Readonly<Record<string, ParameterSpec>>)
  const parameters: JsonSchemaNode = { type: 'object', properties: compiled.properties }
  if (compiled.required !== undefined) parameters.required = compiled.required
  const userExecute = options.execute
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      // The SDK compiles the `json` node to an annotation-only schema.
      schema: {},
      render(args: unknown, value: JsonValue) {
        return options.output.render(args as A, value as unknown as V)
      },
    },
    async execute(args: unknown, exec: unknown) {
      const violations = validateValue(parameters, args, 'arguments')
      if (violations.length > 0) {
        throw new Error(`Error: invalid arguments: ${violations.join('; ')}`)
      }
      return userExecute(args as A, exec)
    },
  }
}
