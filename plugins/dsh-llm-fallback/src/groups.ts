/**
 * 模型路由组(0.7.0 起为本插件唯一机制):每个组是一个独立的
 * dsh 提供商——provider id 即组名,该 provider 下只暴露一个同名模型。组内
 * 按配置顺序依次尝试成员,成员不可用(白名单失败码)时自动切到下一个成员
 * ——会话侧只看到组这个提供商,切换全程在适配器内部完成,用户无感知。
 *
 * 宿主契约(0.3.0-rc.2 实测,@deepseek-ai/dsh-llm):
 * - 适配器经 `ctx.llm.registerAdapter(providers, adapter)` 注册(一个适配器
 *   实例可同时服务多个组 provider,`providers` 为当前全部组名);`listModels`
 *   的结果进入会话模型选择器的提供商分组(`providerInfo.name` 显示名)。
 * - 每次请求宿主都会调 `prepareCall(provider, model, signal)` 取本次请求的
 *   模型元数据(`model` 经 `normalizeModelInfo` 校验)并决定外层的消息投影
 *   (图片/工具更新)与默认值回填(`defaultMaxTokens`、`reasoning` 默认力度)。
 *   **元数据决定"外层怎么改请求"**,因此组的元数据策略见 resolveGroupModel。
 * - `stream(options)` 收到的 options 已合并组 provider 的 resolvedConfig
 *   (provider 与 model 都是组名);对成员发起嵌套 `ctx.llm.stream` 时改写
 *   provider/model(以及成员级 reasoningEffort/maxTokens 覆盖)。嵌套调用
 *   返回的 `finish{kind:'error'}` 是成员失败的唯一形态(宿主把适配器 throw
 *   归一成该 chunk;外层 `llm/stream` 中间件 throw 则直接抛出)。
 *
 * 切换判定:
 * - 仅 `isFailureRetryable(failure, cfg.retryableCodes)`(默认白名单含配额/
 *   限流/5xx/超时/传输/空响应/UNSUPPORTED_REASONING_EFFORT/UNKNOWN_MODEL/
 *   HTTP_408)且**尚未输出任何内容块**时切下一成员;非白名单失败、或已输出
 *   内容后的失败不切换(半截输出无法无损回滚),原样交给宿主。
 * - 成员失败记冷却(共享冷却表/熔断表,键为成员真实 `provider/model`);
 *   组内跳过仍在冷却期的成员,观察期(熔断半开)成员降为低优先级;
 *   全部在冷却时降级回原序。
 * - 全部成员耗尽 → 以最后一个失败作为终态 error finish 返回。
 *
 * 0.7.0 增强(对齐 magpie 网关的路由组体验):
 * - **会话粘性路由**:同一会话在上次成功成员健康(未冷却)时优先复用它,
 *   失败或冷却后回到配置顺序;失败切换照常发生。routes 表按会话记最近
 *   成员(有界 LRU,MAX_GROUP_ROUTE_SESSIONS)。
 * - **成员级 maxTokens 覆盖**:派发嵌套请求时覆盖输出上限(缺省透传会话
 *   原值),与会话成员级 reasoningEffort 覆盖同型。
 * - **组内切换可观测性**:每次成员切换 bumpSwitch(按目标成员路由计数)+
 *   deps.onSwitch 事件(index.ts 写入 recent 环形缓冲);GroupRouteUsage
 *   记录每会话累计切换请求数(switches)。
 * - **动态 badge**:`listModels` 的条目带 `badge: "→ <member>"` 显示该组
 *   最近实际服务的成员;成员变化时经 deps.onServingChanged 通知接线层
 *   广播 `llm/models-updated` 刷新目录(magpie owned_by 语义的对应物)。
 * - **冷却来源面板**:成员冷却标记经 deps.onCooldownMarked 上报决策来源
 *   (quota-window / reported-reset / retry-after / breaker)与到期时间,
 *   状态面板据此展示"预计重置时间"。
 *
 * 已知限制(v1,计划 §假设):
 * - 组元数据取成员并集/交集生成(见 resolveGroupModel):不声明
 *   `defaultMaxTokens`(各成员嵌套调用时自行回填自己的默认上限,成员级
 *   maxTokens 覆盖在嵌套请求上生效);`reasoning.defaultEffort` 不声明
 *   (避免外层 materialize 后串给其它成员,未选力度时每个成员各自采用
 *   自己的默认力度)。
 * - 外层按组的 `systemPromptUpdate`/`toolUpdate` 投影一次;仅当全部成员声明
 *   一致时才投影,否则按缺省(完整工具声明/每轮重发)处理,保证成员都能消费。
 * - 历史 assistant 消息的 replayState 只对同一 adapter 保留;组内嵌套调用
 *   成员适配器时组 provider 的历史 replayState 会被宿主剥离,不跨成员
 *   重放(接受)。
 */

import type {
  GenerateOptions,
  LlmAdapter,
  LlmFailure,
  LlmModelInfo,
  LlmModelReasoningInfo,
  LlmProviderInfo,
  LlmReasoningEffortInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ReasoningEffortId,
  StreamChunk,
  SystemPromptUpdate,
  ToolUpdate,
} from '@deepseek-ai/dsh-llm';

import {
  type GroupMember,
  type ModelGroup,
  type ResolvedConfig,
} from './config.ts';
import {
  bumpAttempt,
  bumpCooldownMark,
  bumpFailure,
  bumpSwitch,
  type SwitchEvent,
  type UsageStats,
} from './observability.ts';
import { type CooldownDuration, resolveCooldownDuration } from './quota.ts';
import {
  advanceBreaker,
  breakerFailures,
  cooldownKey,
  isCoolingDown,
  isFailureRetryable,
  markCooldown,
  purgeExpiredBreakers,
  type BreakerEntry,
} from './state.ts';

/** 组路由内存里保留的会话→成员使用记录上限(有界 LRU)。 */
export const MAX_GROUP_ROUTE_SESSIONS = 200;

/** 最近一次组请求实际成功使用的成员(会话维度,状态路由可观测)。 */
export interface GroupRouteUsage {
  /** 组名(即 provider id / 模型 id)。 */
  group: string;
  /** 实际提供服务的成员 `provider/model`。 */
  member: string;
  /** 记录时间(毫秒时间戳)。 */
  at: number;
  /**
   * 本会话累计发生过的"组内切换后成功"请求数(粘性路由的 seq 语义;
   * 仅成功请求计数,全失败的请求不计)。
   */
  switches: number;
}

/** 组适配器嵌套调用宿主 LLM 运行时的能力面(便于单测注入假实现)。 */
export interface GroupLlmFacade {
  /** 嵌套发起一次成员模型请求(返回原始 chunk 流)。 */
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
  /** 解析成员模型元数据(宿主 `llm.resolveModelInfo`)。 */
  resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo>;
}

/** createGroupAdapter 的依赖注入形状(全部由 index.ts 的 apply 闭包提供)。 */
export interface GroupAdapterDeps {
  /** 当前解析后的插件配置(每次现取,不缓存 volatile)。 */
  getConfig(): ResolvedConfig;
  /** 宿主 LLM 运行时能力(嵌套成员调用 + 元数据解析)。 */
  llm: GroupLlmFacade;
  /** 共享冷却表(键为真实 `provider/model`)。 */
  cooldowns: Map<string, number>;
  /** 共享熔断表。 */
  breakers: Map<string, BreakerEntry>;
  /** 共享观测统计(按真实成员路由计数)。 */
  usage: UsageStats;
  /** 请求持久化刷新(5s debounce)。 */
  scheduleFlush(): void;
  /** 会话→最近实际成员 的记录表(有界 LRU,状态路由读取 + 粘性路由)。 */
  routes: Map<string, GroupRouteUsage>;
  /** 组内成员切换事件(每次 hop 一条;接线层写入 recent 环形缓冲)。 */
  onSwitch?: (event: SwitchEvent) => void;
  /** 组实际服务成员变化通知(接线层去重后广播 llm/models-updated 刷新 badge)。 */
  onServingChanged?: (group: string, member: string) => void;
  /** 成员冷却标记通知(带决策来源与到期时间;状态面板展示冷却来源)。 */
  onCooldownMarked?: (
    route: string,
    untilMs: number,
    source: CooldownDuration['source'],
  ) => void;
  /** 可注入时钟(测试);缺省 Date.now。 */
  now?: () => number;
  /** 可注入日志(测试);缺省 console.log。 */
  log?: (message: string) => void;
}

// ── 失败/错误归一 ────────────────────────────────────────────────────

function isLlmFailure(value: unknown): value is LlmFailure {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.message === 'string' &&
    record.message.length > 0 &&
    typeof record.code === 'string' &&
    record.code.length > 0
  );
}

/** 构造带宿主可识别 `failure` 快照的 Error(`normalizeLlmFailure` 会保留该快照)。 */
function failureError(failure: LlmFailure): Error {
  const error = new Error(failure.message);
  return Object.assign(error, { code: failure.code, failure: { ...failure } });
}

/** 把嵌套调用抛出的任意错误归一为 LlmFailure(优先采用宿主已有的 failure 快照)。 */
export function normalizeErrorToFailure(error: unknown): LlmFailure {
  if (error !== null && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const carried = record.failure;
    if (isLlmFailure(carried)) return { ...carried };
    const message =
      error instanceof Error && error.message.length > 0
        ? error.message
        : typeof record.message === 'string' && record.message.length > 0
          ? record.message
          : 'LLM adapter failed';
    const code =
      typeof record.code === 'string' && record.code.length > 0
        ? record.code
        : 'UNKNOWN';
    return { message, code };
  }
  return {
    message:
      typeof error === 'string' && error.length > 0
        ? error
        : 'LLM adapter failed',
    code: 'UNKNOWN',
  };
}

/** 合成一个 error 终态 finish chunk。 */
function errorFinish(failure: LlmFailure): StreamChunk {
  return { type: 'finish', reason: { kind: 'error', failure } };
}

/** 由 abort signal 推导终态 aborted finish 的 failure 文案。 */
function abortFailure(signal: AbortSignal | undefined): LlmFailure {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) {
    const carried = (reason as unknown as Record<string, unknown>).failure;
    if (isLlmFailure(carried)) return { ...carried };
    return { message: reason.message || 'request aborted', code: 'ABORTED' };
  }
  if (typeof reason === 'string' && reason.length > 0) {
    return { message: reason, code: 'ABORTED' };
  }
  return { message: 'request aborted', code: 'ABORTED' };
}

// ── 组内成员排序(冷却/熔断感知 + 会话粘性)────────────────────────────

/**
 * 决定一次组请求的成员尝试顺序(纯函数,便于单测):
 * 1. 冷却关闭 → 原配置顺序(粘性成员仍提前);
 * 2. 冷却开启 → 过滤仍在冷却期的成员;若全部在冷却 → 降级回原序(仍全量
 *    尝试,且不应用粘性——粘性只在健康成员里生效);
 * 3. 熔断观察期开启 → 观察期内(`breakerFailures > 0`)的成员降到未观察期
 *    成员之后(两组内部保持原序);
 * 4. 粘性成员(0.7.0 起):该会话上次成功的成员若仍在尝试列表里(未冷却)
 *    → 提到最前。粘性不改变其余成员的相对顺序,失败/冷却后自然回落。
 */
export function groupMemberOrder(
  members: readonly GroupMember[],
  cfg: Pick<ResolvedConfig, 'cooldownEnabled' | 'cooldownBreakerEnabled'>,
  cooldowns: ReadonlyMap<string, number>,
  breakers: ReadonlyMap<string, BreakerEntry>,
  now: number,
  sticky?: GroupMember,
): GroupMember[] {
  const sameRoute = (a: GroupMember, b: GroupMember): boolean =>
    a.provider === b.provider && a.model === b.model;
  const bringToFront = (list: GroupMember[]): GroupMember[] => {
    if (sticky === undefined) return list;
    const index = list.findIndex((member) => sameRoute(member, sticky));
    if (index <= 0) return list;
    const reordered = [...list];
    const picked = reordered.splice(index, 1)[0];
    if (picked !== undefined) reordered.unshift(picked);
    return reordered;
  };
  const base = [...members];
  if (!cfg.cooldownEnabled) return bringToFront(base);
  const available = base.filter(
    (member) => !isCoolingDown(cooldowns, member, now),
  );
  if (available.length === 0) return base;
  if (!cfg.cooldownBreakerEnabled) return bringToFront(available);
  const normal: GroupMember[] = [];
  const probation: GroupMember[] = [];
  for (const member of available) {
    if (breakerFailures(breakers, member, now) > 0) probation.push(member);
    else normal.push(member);
  }
  return bringToFront([...normal, ...probation]);
}

// ── 组元数据(模型选择器 + 每次请求外层投影的依据)────────────────────

/** 组的展示名(缺省回填组名)。 */
function groupDisplayName(group: ModelGroup): string {
  return group.displayName.length > 0 ? group.displayName : group.name;
}

/** 组的描述文案:用户描述 + 成员链(如 `deepseek/deepseek-chat → ...`)。 */
function groupDescription(group: ModelGroup): string {
  const chain = group.members
    .map((member) => `${member.provider}/${member.model}`)
    .join(' → ');
  return [group.description, chain]
    .filter((part) => part.length > 0)
    .join(' · ');
}

/** 合并所有成功成员的 reasoning 力度(按 id 去重保序,不声明默认力度)。 */
function unionReasoningEfforts(
  infos: readonly LlmResolvedModelInfo[],
): LlmReasoningEffortInfo[] {
  const seen = new Set<string>();
  const out: LlmReasoningEffortInfo[] = [];
  for (const info of infos) {
    const efforts = info.reasoning?.efforts;
    if (efforts === undefined) continue;
    for (const effort of efforts) {
      if (seen.has(effort.id)) continue;
      seen.add(effort.id);
      out.push({ ...effort });
    }
  }
  return out;
}

/**
 * 所有成功成员对某个"请求整形能力"的声明一致时才输出;不一致(含部分缺省)
 * 时返回 undefined(缺省 = 宿主按最保守的每轮完整声明处理,各成员都能消费)。
 */
function consistentCapability<
  K extends 'systemPromptUpdate' | 'toolUpdate',
  V extends SystemPromptUpdate | ToolUpdate,
>(infos: readonly LlmResolvedModelInfo[], key: K): V | undefined {
  const first = infos[0]?.[key] as V | undefined;
  for (const info of infos) {
    if ((info[key] as V | undefined) !== first) return undefined;
  }
  return first;
}

// ── 适配器工厂 ───────────────────────────────────────────────────────

/**
 * 创建组适配器。一个实例同时服务全部已配置组的 provider(注册一次,
 * providers 为当前组名列表;配置变更由接线层通过注册句柄的 replace 热更新)。
 */
export function createGroupAdapter(deps: GroupAdapterDeps): LlmAdapter {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((message: string) => console.log(message));

  /** 按 provider id 找组(provider id 即组名)。 */
  function findGroup(provider: string): ModelGroup | undefined {
    return deps.getConfig().groups.find((group) => group.name === provider);
  }

  /** 该组最近一次实际服务的成员(跨会话取最新;badge 数据源)。 */
  function lastServingMember(groupName: string): string | undefined {
    let latest: GroupRouteUsage | undefined;
    for (const route of deps.routes.values()) {
      if (route.group !== groupName) continue;
      if (latest === undefined || route.at > latest.at) latest = route;
    }
    return latest?.member;
  }

  /** 会话粘性:该会话在本组上次成功的成员(不在本组/无会话 → undefined)。 */
  function pickStickyMember(
    group: ModelGroup,
    sessionId: string | undefined,
  ): GroupMember | undefined {
    if (sessionId === undefined || sessionId.length === 0) return undefined;
    const route = deps.routes.get(sessionId);
    if (route === undefined || route.group !== group.name) return undefined;
    return group.members.find(
      (member) => `${member.provider}/${member.model}` === route.member,
    );
  }

  /**
   * 解析组的元数据(宿主 prepareCall 每次请求都会调):
   * - 依次解析全部成员的元数据,失败成员跳过(signal 中止则原样抛出);
   * - 全部失败 → 抛 UNKNOWN_MODEL(列各成员失败原因);
   * - 身份/上下文字段取首个成功成员;`reasoning.efforts` 取并集且不声明
   *   `defaultEffort`;`systemPromptUpdate`/`toolUpdate` 仅在全体一致时投影;
   *   不声明 `defaultMaxTokens`(由各成员嵌套调用时回填自己的默认上限)。
   */
  async function resolveGroupModel(
    group: ModelGroup,
    signal: AbortSignal | undefined,
  ): Promise<LlmResolvedModelInfo> {
    const successes: LlmResolvedModelInfo[] = [];
    const failures: string[] = [];
    for (const member of group.members) {
      try {
        const info = await deps.llm.resolveModelInfo(
          member.provider,
          member.model,
          signal,
        );
        successes.push(info);
      } catch (error) {
        if (signal?.aborted) throw error;
        failures.push(
          `${member.provider}/${member.model}: ${normalizeErrorToFailure(error).message}`,
        );
      }
    }
    if (successes.length === 0) {
      throw failureError({
        message: `route group "${group.name}" has no resolvable member (${failures.join('; ') || 'no members'})`,
        code: 'UNKNOWN_MODEL',
      });
    }
    const first = successes[0] as LlmResolvedModelInfo;
    const description = groupDescription(group);
    const efforts = unionReasoningEfforts(successes);
    const systemPromptUpdate = consistentCapability<
      'systemPromptUpdate',
      SystemPromptUpdate
    >(successes, 'systemPromptUpdate');
    const toolUpdate = consistentCapability<'toolUpdate', ToolUpdate>(
      successes,
      'toolUpdate',
    );
    const reasoning: LlmModelReasoningInfo | undefined =
      efforts.length > 0 ? { efforts } : undefined;
    return {
      provider: group.name,
      id: group.name,
      name: groupDisplayName(group),
      ...(description.length > 0 ? { description } : {}),
      ...(first.inputModalities !== undefined
        ? { inputModalities: [...first.inputModalities] }
        : {}),
      ...(first.context !== undefined ? { context: first.context } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(systemPromptUpdate !== undefined ? { systemPromptUpdate } : {}),
      ...(toolUpdate !== undefined ? { toolUpdate } : {}),
    };
  }

  async function resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const group = findGroup(provider);
    if (group === undefined) {
      throw failureError({
        message: `route group provider not found: ${provider}`,
        code: 'UNKNOWN_MODEL',
      });
    }
    if (model !== group.name) {
      throw failureError({
        message: `route group "${group.name}" has no model "${model}"`,
        code: 'UNKNOWN_MODEL',
      });
    }
    return resolveGroupModel(group, signal);
  }

  // ── 观测与冷却记录 ──────────────────────────────────────────────

  /** 成员失败:计入统计 + 冷却/熔断(白名单判定在调用方,已确保通过)。 */
  function recordMemberFailure(
    member: GroupMember,
    failure: LlmFailure,
    cfg: ResolvedConfig,
    timestamp: number,
  ): void {
    const dayKey = dayKeyOfDate(timestamp);
    const route = cooldownKey(member);
    bumpFailure(deps.usage, dayKey, route);
    deps.scheduleFlush();
    if (!cfg.cooldownEnabled) return;
    if (cfg.cooldownBreakerEnabled) {
      purgeExpiredBreakers(deps.breakers, timestamp);
    }
    const cooldown = resolveCooldownDuration(failure, {
      cooldownMs: cfg.cooldownMs,
      quotaEnabled: cfg.quotaCooldownEnabled,
      quotaCooldownMs: cfg.quotaCooldownMs,
      cooldownCapMs: cfg.cooldownCapMs,
      retryAfterMs: failure.providerRetryAfterMs,
      breakerEnabled: cfg.cooldownBreakerEnabled,
      breakerFailures: cfg.cooldownBreakerEnabled
        ? breakerFailures(deps.breakers, member, timestamp)
        : 0,
      breakerCapMs: cfg.cooldownBreakerCapMs,
      now: timestamp,
    });
    markCooldown(deps.cooldowns, member, timestamp, cooldown.durationMs);
    bumpCooldownMark(deps.usage, dayKey, route);
    // 冷却来源上报(0.7.0):状态面板按来源展示"预计重置时间"。
    deps.onCooldownMarked?.(route, cooldown.untilMs, cooldown.source);
    if (cfg.cooldownBreakerEnabled) {
      advanceBreaker(
        deps.breakers,
        member,
        timestamp,
        cooldown.untilMs,
        cfg.cooldownStabilizationMs,
      );
    }
    if (cooldown.source !== 'default') {
      log(
        `[dsh-llm-fallback] cooldown for ${member.provider}/${member.model}: ${cooldown.durationMs}ms (${cooldown.source}, until ${new Date(cooldown.untilMs).toISOString()})`,
      );
    }
  }

  /** 记录某会话最近一次组请求实际成功使用的成员(有界 LRU + 粘性数据源)。 */
  function recordRoute(
    group: ModelGroup,
    member: GroupMember,
    sessionId: string | undefined,
    timestamp: number,
    switched: boolean,
  ): void {
    if (sessionId === undefined || sessionId.length === 0) return;
    const servedBy = `${member.provider}/${member.model}`;
    const previous = deps.routes.get(sessionId);
    const switches = (previous?.switches ?? 0) + (switched ? 1 : 0);
    deps.routes.delete(sessionId);
    deps.routes.set(sessionId, {
      group: group.name,
      member: servedBy,
      at: timestamp,
      switches,
    });
    while (deps.routes.size > MAX_GROUP_ROUTE_SESSIONS) {
      const oldest = deps.routes.keys().next();
      if (oldest.done) break;
      deps.routes.delete(oldest.value);
    }
    // 实际服务成员通知(接线层去重后广播目录刷新,badge 跟随变化)。
    deps.onServingChanged?.(group.name, servedBy);
  }

  // ── 请求分发:组内顺序切换(粘性优先)─────────────────────────────

  async function* stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const cfg = deps.getConfig();
    const group = findGroup(options.provider);
    if (group === undefined) {
      const failure: LlmFailure = {
        message: `route group provider not found: ${options.provider}`,
        code: 'UNKNOWN_MODEL',
      };
      yield errorFinish(failure);
      return;
    }
    const timestamp = now();
    const sticky = pickStickyMember(group, options.sessionId);
    const order = groupMemberOrder(
      group.members,
      cfg,
      deps.cooldowns,
      deps.breakers,
      timestamp,
      sticky,
    );
    if (order.length === 0) {
      yield errorFinish({
        message: `route group "${group.name}" has no members`,
        code: 'UNKNOWN_MODEL',
      });
      return;
    }
    const firstMember = order[0] as GroupMember;
    let lastFailure: LlmFailure | undefined;
    let switched = false;

    for (let index = 0; index < order.length; index += 1) {
      const member = order[index] as GroupMember;
      const next = order[index + 1];
      if (options.signal?.aborted) {
        yield {
          type: 'finish',
          reason: { kind: 'aborted', failure: abortFailure(options.signal) },
        };
        return;
      }
      bumpAttempt(deps.usage, dayKeyOfDate(timestamp), cooldownKey(member));
      deps.scheduleFlush();

      const memberOptions: GenerateOptions = {
        ...options,
        provider: member.provider,
        model: member.model,
      };
      if (member.reasoningEffort !== undefined) {
        memberOptions.reasoningEffort =
          member.reasoningEffort as ReasoningEffortId;
      }
      if (member.maxTokens !== undefined) {
        memberOptions.maxTokens = member.maxTokens;
      }

      const buffered: StreamChunk[] = [];
      let committed = false;
      let failure: LlmFailure | undefined;

      try {
        for await (const chunk of deps.llm.stream(memberOptions)) {
          if (chunk.type === 'finish') {
            if (chunk.reason.kind === 'error') {
              if (
                !committed &&
                isFailureRetryable(chunk.reason.failure, cfg.retryableCodes)
              ) {
                failure = chunk.reason.failure;
                break;
              }
              // 已输出内容后的失败、或非白名单失败:原样交给宿主,不切换。
              recordMemberFailure(member, chunk.reason.failure, cfg, now());
              for (const item of buffered) yield item;
              yield chunk;
              log(
                `[dsh-llm-fallback] route group ${group.name}: ${member.provider}/${member.model} failed after response start (${chunk.reason.failure.code}: ${chunk.reason.failure.message}); not switching`,
              );
              return;
            }
            // 正常结束 / aborted:终态结果。
            if (chunk.reason.kind !== 'aborted') {
              const finishedAt = now();
              if (member !== firstMember || switched) {
                log(
                  `[dsh-llm-fallback] route group ${group.name}: served by ${member.provider}/${member.model}${switched ? ' (switched)' : ''}`,
                );
              }
              recordRoute(
                group,
                member,
                options.sessionId,
                finishedAt,
                switched,
              );
            }
            for (const item of buffered) yield item;
            yield chunk;
            return;
          }
          if (chunk.type === 'usage') {
            if (committed) yield chunk;
            else buffered.push(chunk);
            continue;
          }
          // 内容块(block-start / 文本 / 推理 / 工具调用增量 / block-end):
          // 一旦输出即视为已提交,后续失败不再切换。
          if (!committed) {
            committed = true;
            for (const item of buffered) yield item;
            buffered.length = 0;
          }
          yield chunk;
        }
      } catch (error) {
        if (options.signal?.aborted) {
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: abortFailure(options.signal) },
          };
          return;
        }
        const normalized = normalizeErrorToFailure(error);
        if (committed) throw error;
        if (!isFailureRetryable(normalized, cfg.retryableCodes)) {
          recordMemberFailure(member, normalized, cfg, now());
          yield errorFinish(normalized);
          return;
        }
        failure = normalized;
      }

      // 走到这里只有一种情况:未输出内容即失败(白名单失败 / 内层无 finish 结束)。
      if (committed) {
        // 已输出内容后内层流却意外结束(无 finish;宿主正常路径已把失败归一为
        // finish chunk):不切换成员(半截输出不可回滚),以 EMPTY_RESPONSE 收尾。
        const broken: LlmFailure = {
          message: `${member.provider}/${member.model} stream ended without a finish chunk`,
          code: 'EMPTY_RESPONSE',
        };
        recordMemberFailure(member, broken, cfg, now());
        yield errorFinish(broken);
        return;
      }
      if (failure === undefined) {
        failure = {
          message: `${member.provider}/${member.model} stream ended without a finish chunk`,
          code: 'EMPTY_RESPONSE',
        };
      }
      lastFailure = failure;
      recordMemberFailure(member, failure, cfg, now());
      if (next === undefined) {
        log(
          `[dsh-llm-fallback] route group ${group.name}: all members failed; last failure ${failure.code}: ${failure.message}`,
        );
        yield errorFinish(lastFailure);
        return;
      }
      switched = true;
      // 切换可观测性(0.7.0):按目标成员路由计切换数 + 上报切换事件
      // (接线层写入 recent 环形缓冲;最近事件与状态面板可见)。
      bumpSwitch(deps.usage, dayKeyOfDate(timestamp), cooldownKey(next));
      deps.scheduleFlush();
      deps.onSwitch?.({
        at: now(),
        group: group.name,
        from: `${member.provider}/${member.model}`,
        to: `${next.provider}/${next.model}`,
        reason: failure.code,
        ...(options.sessionId !== undefined && options.sessionId.length > 0
          ? { sessionId: options.sessionId }
          : {}),
      });
      log(
        `[dsh-llm-fallback] route group ${group.name}: ${member.provider}/${member.model} failed (${failure.code}: ${failure.message}), switching to ${next.provider}/${next.model}`,
      );
    }

    // 理论不可达(最后一名成员已在循环内返回),兜底保证函数有终态。
    yield errorFinish(
      lastFailure ?? {
        message: `route group "${group.name}" has no available member`,
        code: 'EMPTY_RESPONSE',
      },
    );
  }

  const adapter: LlmAdapter = {
    providerInfo(provider: string): LlmProviderInfo {
      const group = findGroup(provider);
      return { id: provider, name: group ? groupDisplayName(group) : provider };
    },
    providerRetryPolicy() {
      return undefined;
    },
    imageRequestPricing() {
      return undefined;
    },
    imageRequestTarget(_provider, _model, image) {
      return {
        width: image.width,
        height: image.height,
        maxImageBytes: image.bytes,
        imageTargetBytes: image.bytes,
      };
    },
    async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
      const group = findGroup(provider);
      if (group === undefined) return [];
      const description = groupDescription(group);
      const serving = lastServingMember(group.name);
      return [
        {
          provider: group.name,
          id: group.name,
          name: groupDisplayName(group),
          ...(description.length > 0 ? { description } : {}),
          // 动态 badge(0.7.0):显示该组最近实际服务的成员;成员变化时
          // 接线层广播 llm/models-updated 刷新目录(见 recordRoute)。
          ...(serving !== undefined
            ? { badge: { text: `→ ${serving}`, tone: 'info' as const } }
            : {}),
        },
      ];
    },
    resolveModel(provider: string, model: string, signal?: AbortSignal) {
      return resolveModel(provider, model, signal);
    },
    async prepareCall(
      provider: string,
      model: string,
      signal?: AbortSignal,
    ): Promise<PreparedAdapterCall> {
      const resolved = await resolveModel(provider, model, signal);
      return {
        model: resolved,
        stream: (callOptions: GenerateOptions) => stream(callOptions),
      };
    },
    stream,
  };
  return adapter;
}

/** 日期 → 观测统计用的 `YYYY-MM-DD` 键(本地时区,与 observability.dayKeyOf 一致)。 */
function dayKeyOfDate(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}
