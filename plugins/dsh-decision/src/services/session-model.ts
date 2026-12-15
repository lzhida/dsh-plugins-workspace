/**
 * 会话当前模型解析（宿主 0.3.0-rc.2 兼容面）。
 *
 * 真源与取值顺序（对齐宿主 `@deepseek-ai/dsh-agent` 的 modelSelection 语义）：
 * ① Agent 自有的模型选择 `agent.model.current()`——**非弃用面**，宿主内部
 *    按 pending → lastUsed → Agent 实时 options 解析，返回
 *    `{provider, model, reasoningEffort?}`；
 * ② 宿主 modelSelection 投影——rc.2 的 `sessionProjections.stateOf()` 返回
 *    **原始投影状态** `{lastUsed, pending}`（wire 视图为 `{lastUsed, next}`），
 *    更早的宿主曾返回 `{state: {…}}` 带壳；三者都要认；
 * ③ 最近一次请求头 `session.requestHeader().config`。
 *
 * 任一步取不到就退到下一步；全都不确定时返回 undefined（裁判随后回
 * arbiter-unavailable），**绝不猜模型**。
 *
 * @module dsh-decision/services/session-model
 */

/** 会话当前模型的最小形状（provider + model 齐备才算数）。 */
export interface SessionModelSelection {
  provider: string;
  model: string;
}

/** 宿主侧的模型选择（`ModelSelection` 兼容形状）。 */
interface ModelSelectionLike {
  provider?: string;
  model?: string;
}

/** 投影值的兼容形状：rc.2 原始状态 / wire 视图 / 更早宿主的带壳形态。 */
interface ProjectionLike {
  lastUsed?: ModelSelectionLike | null;
  pending?: ModelSelectionLike | null;
  next?: ModelSelectionLike | null;
  state?: {
    lastUsed?: ModelSelectionLike | null;
    pending?: ModelSelectionLike | null;
    next?: ModelSelectionLike | null;
  } | null;
}

/** 工具执行上下文里与模型解析相关的最小形状（全部可选，缺面不报错）。 */
interface ExecLike {
  agent?:
    | {
        model?: { current?: () => ModelSelectionLike | undefined } | undefined;
        session?: unknown;
      }
    | undefined;
}

/** 会话对象上与请求头相关的最小形状。 */
interface SessionLike {
  requestHeader?: () => { config?: ModelSelectionLike } | undefined;
}

/**
 * 从候选里挑出 provider/model 齐备的模型。
 *
 * @param candidate - 候选模型（可空）。
 * @returns 齐备的 `{provider, model}`，否则 undefined。
 */
function pick(candidate: unknown): SessionModelSelection | undefined {
  if (typeof candidate !== 'object' || candidate === null) return undefined;
  const { provider, model } = candidate as ModelSelectionLike;
  if (
    typeof provider !== 'string' ||
    typeof model !== 'string' ||
    provider === '' ||
    model === ''
  ) {
    return undefined;
  }
  return { provider, model };
}

/**
 * 读取宿主 modelSelection 投影（best-effort）。
 *
 * rc.2 起 `stateOf` 被标记弃用（每次读取按 key 记一条 warn），但它仍能给出
 * 正确值；主路径 `agent.model.current()` 不可用时才走这里。
 *
 * @param stateOf - 宿主投影读取函数（`sessionProjections.stateOf`）。
 * @param session - 目标会话。
 * @returns 投影里的 pending/next/lastUsed（按优先级），否则 undefined。
 */
function readProjection(
  stateOf: ((session: unknown, key: string) => unknown) | undefined,
  session: unknown,
): SessionModelSelection | undefined {
  if (stateOf === undefined || session === undefined) return undefined;
  const raw = stateOf(session, 'modelSelection');
  if (typeof raw !== 'object' || raw === null) return undefined;
  const projection = raw as ProjectionLike;
  // 更早宿主返回 `{state: {…}}` 带壳；rc.2 原始状态直接是 `{lastUsed, pending}`。
  const inner = projection.state ?? projection;
  return (
    pick(inner.pending) ?? pick(inner.next) ?? pick(inner.lastUsed) ?? undefined
  );
}

/**
 * 解析工具执行上下文里「会话当前模型」。
 *
 * @param exec - 工具执行上下文（`{agent}`）。
 * @param stateOf - 可选的宿主投影读取函数（`sessionProjections.stateOf`）。
 * @returns 当前模型 `{provider, model}`，全不可确定时 undefined。
 */
export function resolveSessionModel(
  exec: unknown,
  stateOf?: (session: unknown, key: string) => unknown,
): SessionModelSelection | undefined {
  try {
    const agent = (exec as ExecLike | undefined)?.agent;
    if (agent === undefined) return undefined;

    // ① Agent 自有模型选择（rc.2 主路径，非弃用面）。
    const current = agent.model?.current?.();
    const picked = pick(current);
    if (picked !== undefined) return picked;

    // ② 宿主 modelSelection 投影（兼容面，仅在主路径不可用时使用）。
    const session = agent.session as SessionLike | undefined;
    const projected = readProjection(stateOf, session);
    if (projected !== undefined) return projected;

    // ③ 最近一次请求头。
    return pick(session?.requestHeader?.()?.config);
  } catch {
    // 宿主形态可能变化：取不到就返回 undefined（裁判随后回
    // arbiter-unavailable），绝不猜模型。
    return undefined;
  }
}
