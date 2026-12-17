/**
 * 冷却/熔断状态原语(路由组共享)。
 *
 * 设计目标:让 groups.ts 只做"流分发 + 记账";冷却表、熔断三态与失败码
 * 白名单判定全部下沉到此处,便于单元测试覆盖。
 *
 * 0.7.0 起旧回退链已移除:per-step 状态机(FallbackState/StepKey/
 * stateFor/nextCandidate/currentEffectiveCandidate/stepStateKey/
 * purgeStaleTurnStates)、每候选重试预算(resolveCandidateRetryPlan)、
 * 指数退避(backoffDelayMs)、轨迹链(ourRetryChain/ProviderRetryChain)
 * 与 step 起点扫描(firstAvailableCandidateIndex)一并删除——路由组的
 * 成员切换发生在适配器流内(见 src/groups.ts),不再需要 step 级状态。
 */

import type { LlmFailure } from '@deepseek-ai/dsh-llm';

/** 一条可执行的路由(provider, model);GroupMember 与链候选均满足该形状。 */
export interface Candidate {
  provider: string;
  model: string;
}

/**
 * 网关 408 请求超时对应的 HTTP 状态码。
 * 单独具名:该值是白名单之外唯一按结构化字段放行的判定,边界必须醒目。
 */
const GATEWAY_REQUEST_TIMEOUT_STATUS = 408;

/**
 * 该 failure 是否可触发切换?
 *
 * 判定分两层,均为结构化字段判定(宿主约定:route on code, never parse
 * message——本函数同样绝不读 failure.message):
 *
 * 1. **网关 408 结构化判定**:`failure.status === 408` 直接视为可重试。
 *    数据面依据(宿主 0.2.1-rc.2 实码):`LlmFailure.status` 仅由 deepseek
 *    路由的 `providerError` 填充(响应头/响应行的 HTTP status);pi-ai 路由
 *    的 `classifyPiAiError` 纯文本分类、不产出 status。deepseek 路由下 408
 *    有两种形态——响应体无已知 type → `HTTP_408`(默认白名单已含),网关
 *    透传 `type: "invalid_request_error"` → `INVALID_REQUEST`(白名单外)。
 *    后者若只看 code 会被当成"请求构造错误"而放弃,但 HTTP 408 的语义是
 *    请求超时(临时性失败,与 429 同类):同成员重试与切换都有意义,故对
 *    status=408 无条件放行。该判定先于白名单——存量自定义白名单(未列
 *    `HTTP_408`)的用户无需任何配置迁移即获得此行为;无 status 的失败
 *    (含 pi-ai 路由退化为纯 code 的 408)完全不受影响,零回归。
 * 2. **失败码白名单**:code 命中用户白名单(默认 `DEFAULT_RETRYABLE_CODES`)
 *    → 可重试;未命中 → 原样上抛,行为与旧版完全一致。
 */
export function isFailureRetryable(
  failure: LlmFailure,
  retryableCodes: ReadonlySet<string>,
): boolean {
  if (failure.status === GATEWAY_REQUEST_TIMEOUT_STATUS) return true;
  return retryableCodes.has(failure.code);
}

// ── 失败冷却(failure cooldown)───────────────────────────────────────
//
// 跨请求的"优先级 × 效率"平衡:白名单失败切走后,失败方(provider/model)
// 进入短冷却窗——组内成员排序跳过仍在冷却期的成员,优先选第一个未冷却成员;
// 观察期内(熔断开启时)的成员作为半开试探但优先级低于其它未冷却成员。
// 冷却与观察期均到期后恢复普通优先级,下次请求按正常顺序重新验证是否恢复
// (恢复则继续使用,未恢复则再次冷却)。
// 表结构:key = cooldownKey(candidate),value = 冷却到期毫秒时间戳。
// 存于插件进程内存(apply 闭包),跨请求/会话共享;宿主重启即清零。

/**
 * 冷却表的键:`provider/model`。
 * provider 段不含 `/` 而 model 段可含(如 openrouter 风格 id),故该拼接
 * 无歧义(组名已禁止含 `/`)。
 */
export function cooldownKey(candidate: Candidate): string {
  return `${candidate.provider}/${candidate.model}`;
}

/** 该候选是否仍在冷却期内(到期时间戳 > now)。过期条目由写入侧惰性清理。 */
export function isCoolingDown(
  table: ReadonlyMap<string, number>,
  candidate: Candidate,
  now: number,
): boolean {
  const until = table.get(cooldownKey(candidate));
  return until !== undefined && until > now;
}

/** 清理已过期的冷却条目(惰性,防表随时间无限增长)。 */
export function purgeExpiredCooldowns(
  table: Map<string, number>,
  now: number,
): void {
  for (const [key, until] of table) {
    if (until <= now) table.delete(key);
  }
}

/**
 * 把刚失败并切走的候选记入冷却表:`now + cooldownMs` 前不再作为组内首选;
 * 到期后自动恢复优先级(下次请求重新验证)。
 * cooldownMs <= 0 视为立即过期(等效不冷却);写入前顺带惰性清理过期条目。
 */
export function markCooldown(
  table: Map<string, number>,
  candidate: Candidate,
  now: number,
  cooldownMs: number,
): void {
  purgeExpiredCooldowns(table, now);
  table.set(cooldownKey(candidate), now + Math.max(0, cooldownMs));
}

// ── 连续失败熔断(breaker)─────────────────────────────────────────────
//
// 三态时间基断路器:宿主不提供「请求成功」事件,故**纯时间基**是唯一可行
// 口径——用时间推进代替成功信号,状态机如下:
//
//   ① 冷却窗内 → 组内成员排序中被跳过;
//   ② 冷却窗到期 → 进入稳定观察期(probationUntil = 冷却到期 +
//      stabilizationMs):该成员可作半开试探,但排序中低于其它未冷却
//      成员;没有其它可用成员时仍会尝试它。期间再失败 → 连败次数 +1,
//      冷却窗口按 2^failures 继续翻倍;
//   ③ 观察期满且期间无失败 → 视为恢复(连败计数清零,下次失败从头计)。
//
// 「连败计数清零时机延后到观察期结束」是刻意设计:窗口一到期就立刻
// 清零会把「刚好恢复」的候选当成从未失败过,瞬时抖动(上游偶发 5xx)
// 会被反复放大成越来越长的冷却;迟滞观察期给上游一个真正的恢复窗口。
//
// 表结构:key = cooldownKey(candidate),value = { failures, probationUntil }。
// 存于插件进程内存(apply 闭包),与冷却表同生命周期,宿主重启即清零。

/** 单候选的熔断状态(连败计数 + 稳定观察期)。 */
export interface BreakerEntry {
  /**
   * 该候选**已发生**的连续失败次数(不含正在决策的本次失败)。
   * 下一次失败时的冷却窗口倍率为 2^failures(0 → 1 倍,1 → 2 倍,
   * 2 → 4 倍……)。
   */
  failures: number;
  /**
   * 稳定观察期到期时间戳(= 该轮冷却到期 + stabilizationMs)。
   * - 观察期内再失败 → failures + 1(延续翻倍),观察期从新的冷却到期
   *   重新起算;
   * - 观察期满 → 视为已恢复,连败计数清零(stabilizationMs = 0 时该值
   *   等于冷却到期时刻,即"到期即恢复"的旧语义)。
   */
  probationUntil: number;
}

/**
 * 读该候选当前连败次数(= 已发生的连续失败次数)。
 * - 无记录 → 0;
 * - 观察期未满(now < probationUntil)→ entry.failures;
 * - 观察期已满 → 0(已恢复,视为从未失败过)。
 */
export function breakerFailures(
  breakers: ReadonlyMap<string, BreakerEntry>,
  candidate: Candidate,
  now: number,
): number {
  const entry = breakers.get(cooldownKey(candidate));
  if (entry === undefined) return 0;
  return now < entry.probationUntil ? entry.failures : 0;
}

/**
 * 记冷却后推进该候选的熔断计数。
 *
 * - 观察期内(now < 旧 probationUntil)再失败 → failures + 1(延续翻倍);
 * - 观察期已过(已恢复)或首次失败 → failures = 1(重开一轮)。
 *
 * 新的观察期从**本次冷却到期**起算:probationUntil = cooldownUntilMs +
 * stabilizationMs。stabilizationMs 非法(非有限/负数)按 0 处理。
 */
export function advanceBreaker(
  breakers: Map<string, BreakerEntry>,
  candidate: Candidate,
  now: number,
  cooldownUntilMs: number,
  stabilizationMs: number,
): void {
  const key = cooldownKey(candidate);
  const prev = breakers.get(key);
  const inProbation = prev !== undefined && now < prev.probationUntil;
  const failures = inProbation ? prev.failures + 1 : 1;
  const stabilization =
    Number.isFinite(stabilizationMs) && stabilizationMs > 0
      ? Math.floor(stabilizationMs)
      : 0;
  breakers.set(key, {
    failures,
    probationUntil: cooldownUntilMs + stabilization,
  });
}

/**
 * 清理观察期已满的熔断条目(惰性,防表随时间无限增长)。
 * 观察期满 = 连败计数已归零(与 breakerFailures 的读取口径一致),
 * 删除不丢信息:下次失败按 advanceBreaker 重开为 1。
 */
export function purgeExpiredBreakers(
  breakers: Map<string, BreakerEntry>,
  now: number,
): void {
  for (const [key, entry] of breakers) {
    if (entry.probationUntil <= now) breakers.delete(key);
  }
}
