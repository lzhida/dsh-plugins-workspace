/**
 * 更新执行体（扩 1）。
 *
 * ## spike 结论（2026-12-03，实测宿主源码）
 *
 * 本卡原计划的两条路径，逐条核过宿主实现后结论如下：
 *
 * - **① 插件侧 spawn isolated subagent：seam 存在，但要求「活的父 agent」。**
 *   宿主 `ctx.subagents.start(request)` 的 `SubagentStartRequest.parent` 是
 *   **必填的活体 Agent**（`packages/subagent/subagent/lib/types/types.d.ts`），
 *   宿主自己也是用「父 agent 的 durable session 状态」推算子会话的工作区与
 *   委派深度的。手动命令拿得到活的 `invocation.agent`，所以**手动路径可用**；
 *   但 `session/disposed` 时刻原会话的 agent 已经死亡（卡面也写明
 *   「disposed 时刻不能依赖原会话 agent」），所以**自动钩子拿不到父 agent**。
 * - **② `ctx.schedule.run` 立即投递 new_once：宿主没有这个插件级 seam。**
 *   `@deepseek-ai/dsh-schedule` 是「agent 内、会话内」的持久提醒
 *   （`ScheduleDeliveryMode = 'session-local'`），它的 `new_once` 目标属于
 *   宿主工具层的能力，**没有** `ctx.schedule.run` 这种可被插件调用的入口。
 *   全仓 grep `new_once` 在 `packages/**` 下零命中。
 *
 * 因此本卡的实际执行体是**一条带降级的链**：
 *
 * 1. 有活体父 agent（手动命令）→ 直接 `ctx.subagents.start` 起一个隔离子代理，
 *    提示词原样投进去，秒级起跑；
 * 2. 没有活体父 agent（自动钩子）→ 降级为**待办标记**：把「该更新什么」写进
 *    该工作区单元的 `autoUpdate.pending`，面板可见、下一次手动命令接手。
 *
 * 降级不是失败：更新动作照样被记下来、照样能被用户看到和执行，
 * 只是执行时机从「会话结束的同一刻」挪到「用户下次触发」。
 */

/** 子代理启动请求的最小形状（只取本卡用得到的字段）。 */
export interface SubagentStartInput {
  /** 活的父 agent——宿主据此推算子会话的工作区与委派深度。 */
  parent: unknown;
  /** 投给子代理的内容。 */
  prompt: { type: 'text'; text: string }[];
  /** 取消信号。 */
  signal?: AbortSignal;
}

/** 子代理运行时面（`ctx.subagents` 的最小形状）。 */
export interface SubagentFace {
  start(request: SubagentStartInput): Promise<{ id: string }>;
}

/** 一次投递的结果。 */
export type DeliveryOutcome =
  /** 已交给隔离子代理执行。 */
  | { kind: 'subagent'; id: string }
  /** 无活体父 agent（或宿主无子代理服务），降级为待办标记。 */
  | { kind: 'pending'; reason: string };

/** 一次投递请求。 */
export interface DeliveryRequest {
  /** 工作区根目录。 */
  cwd: string;
  /** 要投出去的提示词。 */
  prompt: string;
  /** 活体父 agent；缺省＝没有可用父 agent（会话已死的自动钩子）。 */
  parent?: unknown;
  /** 受影响的文件清单（写待办标记时用）。 */
  files?: string[];
  /** 取消信号。 */
  signal?: AbortSignal;
}

/** 执行体的依赖。 */
export interface DeliveryDeps {
  /**
   * 子代理运行时面的**取值函数**；缺省＝宿主没有该服务。
   *
   * 必须是函数而不是对象：`subagents` 是 cordis 的 async provider
   * （宿主 `dsh-subagent` 的 `async [Service.init]()`），apply 期 `ctx.get`
   * 可能还没看到它。早捕获会把 `undefined` 永久留住，手动命令明明拿得到活体
   * parent 也会一直假性降级为待办。
   */
  subagents?: () => SubagentFace | undefined;
  /** 告警回调。 */
  warn?: (message: string) => void;
}

/**
 * 创建执行体。
 *
 * @returns 一个把提示词投出去的函数。**只有「压根没法执行」才返回 pending**；
 * `start` 抛错则**原样抛出**，交给 `deliverWithRetry` 去做「重试一次 → 告警 →
 * 转待办」。把异常在内部吞掉会让重试逻辑变成死代码。
 */
export function createUpdateDelivery(
  deps: DeliveryDeps,
): (request: DeliveryRequest) => Promise<DeliveryOutcome> {
  return async (request: DeliveryRequest): Promise<DeliveryOutcome> => {
    if (request.parent === undefined) {
      return {
        kind: 'pending',
        reason: '会话已结束，没有活体 agent 可以挂子代理',
      };
    }
    const subagents = deps.subagents?.();
    if (subagents === undefined) {
      return { kind: 'pending', reason: '宿主没有可用的子代理服务' };
    }
    const run = await subagents.start({
      parent: request.parent,
      prompt: [{ type: 'text', text: request.prompt }],
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    return { kind: 'subagent', id: run.id };
  };
}

/** 投递尝试次数上限：首次 + 重试一次（卡面「失败重试 1 次后放弃」）。 */
export const DELIVERY_MAX_ATTEMPTS = 2;

/**
 * 带重试的投递。
 *
 * 自动钩子与手动命令共用这一条：失败重试 1 次，仍失败则告警并降级为待办——
 * 既不静默丢弃，也不把异常抛回宿主的事件回调或命令面。
 *
 * @param deliver 单次投递函数。
 * @param request 投递请求。
 * @param warn 告警出口。
 * @returns 最终结果（失败时为 pending）。
 */
export async function deliverWithRetry(
  deliver: (request: DeliveryRequest) => Promise<DeliveryOutcome>,
  request: DeliveryRequest,
  warn?: (message: string) => void,
): Promise<DeliveryOutcome> {
  let lastError: unknown;
  for (let attempt = 0; attempt < DELIVERY_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await deliver(request);
    } catch (error: unknown) {
      lastError = error;
      if (attempt + 1 < DELIVERY_MAX_ATTEMPTS) {
        warn?.('文档更新投递失败，准备重试一次…');
      }
    }
  }
  const message =
    lastError instanceof Error ? lastError.message : String(lastError);
  warn?.(`文档更新重试一次后仍失败，放弃自动执行并记为待办：${message}`);
  return { kind: 'pending', reason: `执行失败：${message}` };
}
