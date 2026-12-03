/**
 * `json` 根输出的共享序列化工具。
 *
 * `defineTool` 的 `output.schema: { type: 'json' }` 会被宿主归一为 `{}`，但
 * `execute` 的返回值仍必须是可无损序列化的普通 JSON 值——直接把 `Record<string,
 * unknown>` 交出去既过不了 TS（TS2719/TS2322），也可能在宿主序列化时静默丢字段。
 *
 * 本仓两处工具（project / serve）原本各写一份：一处深拷贝 + 序列化校验，一处
 * 零拷贝 cast。零拷贝那版遇到 `Map`/`Date`/`undefined`/`BigInt` 会静默产出
 * 不可序列化的值，因此统一收敛到深拷贝这一版。
 *
 * @module dsh-vitepress/tools/json
 */

/** 可赋给 `JsonValue` 的递归联合（本地定义，避免依赖宿主内部类型）。 */
export type JsonLike =
  string | number | boolean | null | JsonLike[] | { [key: string]: JsonLike };

/**
 * 深度 JSON 化：确保返回值是可无损序列化的普通对象。
 *
 * 走一次真实的序列化/反序列化，因此 `Date` → ISO 字符串、`Map`/`Set` → `{}`、
 * `undefined` 字段被丢弃——与宿主最终的落盘形态完全一致，不会出现「工具以为
 * 返回了某个字段、模型却看不到」的错位。
 *
 * @param value 任意值。
 * @returns 可赋给 `JsonValue` 的普通 JSON 值。
 */
export function json<T>(value: T): JsonLike {
  return JSON.parse(JSON.stringify(value)) as JsonLike;
}
