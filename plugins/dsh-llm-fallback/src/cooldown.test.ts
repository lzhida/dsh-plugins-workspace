/**
 * 失败成员冷却(cooldown)与连续失败熔断(breaker)行为契约测试。
 *
 * 0.7.0 起旧回退链退役,冷却的作用面是路由组成员:白名单失败切走后,失败
 * 成员在冷却窗内不再作为组内首选,窗口期满自动恢复优先级(重新验证)。
 * 组内排序与切换的完整行为契约在 groups.test.ts,本文件聚焦冷却本身:
 * - 冷却表纯函数:cooldownKey 键形态与跨 provider 无歧义 / isCoolingDown
 *   窗口判定 / markCooldown 写入与过期惰性清理 / purgeExpiredCooldowns;
 * - 组适配器冷却生命周期(真实冷却表 + 可注入时钟):
 *   白名单失败进冷却表并切到下一成员 / 到期自动恢复首选 / 全员冷却降级
 *   原序仍全量尝试(冷却绝不吞链);
 * - 冷却来源决策(onCooldownMarked):固定档 default / 熔断档 breaker
 *   (观察期内连败翻倍 + 独立封顶 + 安静期恢复)/ retry-after 服务端对齐
 *   与总上限截断 / 配额档 quota-window 与关闭回落 / 总开关关闭无标记;
 * - protocol section 文本说明冷却跳过与到期重新验证语义;
 * - 熔断状态纯函数:advanceBreaker 三态(连败递增 / 观察期满恢复)/
 *   breakerFailures 判定 / purgeExpiredBreakers 清理。
 *
 * 时间控制:适配器依赖可注入时钟(now),测试直接推进内部 clock,不使用
 * vi.useFakeTimers。
 */

import { describe, expect, it } from 'vitest';
import type {
  GenerateOptions,
  LlmFailure,
  StreamChunk,
} from '@deepseek-ai/dsh-llm';

import { resolveConfig } from './config.ts';
import {
  createGroupAdapter,
  type GroupAdapterDeps,
  type GroupRouteUsage,
} from './groups.ts';
import { modelFallbackSection } from './protocol.ts';
import { emptyUsage } from './observability.ts';
import {
  advanceBreaker,
  breakerFailures,
  cooldownKey,
  isCoolingDown,
  markCooldown,
  purgeExpiredBreakers,
  purgeExpiredCooldowns,
  type BreakerEntry,
  type Candidate,
} from './state.ts';

// ── 公共 fixture ─────────────────────────────────────────────────────

type Script = (options: GenerateOptions) => AsyncIterable<StreamChunk>;

const textChunk = (text: string): StreamChunk => ({
  type: 'text-delta',
  index: 0,
  text,
});
const finishStop = (): StreamChunk => ({
  type: 'finish',
  reason: { kind: 'stop' },
});
const finishError = (failure: LlmFailure): StreamChunk => ({
  type: 'finish',
  reason: { kind: 'error', failure },
});

async function* yieldAll(
  chunks: readonly StreamChunk[],
): AsyncIterable<StreamChunk> {
  for (const chunk of chunks) yield chunk;
}

async function collect(
  iterable: AsyncIterable<StreamChunk>,
): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

function optionsOf(overrides: Record<string, unknown> = {}): GenerateOptions {
  return {
    provider: 'main',
    model: 'main',
    ...overrides,
  } as unknown as GenerateOptions;
}

interface HarnessOptions {
  /** 逐条并入 resolveConfig 的配置覆盖(缺省冷却档 1000ms、观察期 10s)。 */
  config?: Record<string, unknown>;
  groups?: unknown[];
  /** 按 'provider/model' 指定成员流行为(缺省输出 'ok' + stop)。 */
  scripts?: Record<string, Script>;
}

function harness(opts: HarnessOptions = {}): {
  adapter: ReturnType<typeof createGroupAdapter>;
  cooldowns: Map<string, number>;
  breakers: Map<string, BreakerEntry>;
  routes: Map<string, GroupRouteUsage>;
  marks: Array<{ route: string; untilMs: number; source: string }>;
  switches: Array<{
    at: number;
    group: string;
    from: string;
    to: string;
    reason: string;
  }>;
  calls: string[];
  logs: string[];
  advance: (ms: number) => void;
  now: () => number;
} {
  const groups = opts.groups ?? [
    {
      name: 'main',
      members: [
        { provider: 'a', model: 'm1' },
        { provider: 'b', model: 'm2' },
      ],
    },
  ];
  const cfg = resolveConfig({
    enabled: true,
    cooldownMs: 1000,
    cooldownStabilizationMs: 10_000,
    groups,
    ...opts.config,
  });
  const cooldowns = new Map<string, number>();
  const breakers = new Map<string, BreakerEntry>();
  const routes = new Map<string, GroupRouteUsage>();
  const marks: Array<{ route: string; untilMs: number; source: string }> = [];
  const switches: Array<{
    at: number;
    group: string;
    from: string;
    to: string;
    reason: string;
  }> = [];
  const calls: string[] = [];
  const logs: string[] = [];
  let clock = Date.UTC(2026, 11, 16, 10, 0, 0);
  const deps: GroupAdapterDeps = {
    getConfig: () => cfg,
    llm: {
      resolveModelInfo: (provider: string, model: string) =>
        Promise.resolve({ provider, id: model, name: model }),
      stream: (options: GenerateOptions): AsyncIterable<StreamChunk> => {
        const key = `${options.provider}/${options.model}`;
        calls.push(key);
        const script = opts.scripts?.[key];
        if (script !== undefined) return script(options);
        return yieldAll([textChunk('ok'), finishStop()]);
      },
    },
    cooldowns,
    breakers,
    usage: emptyUsage(),
    scheduleFlush: () => {},
    routes,
    onSwitch: (event) => {
      switches.push(event);
    },
    onCooldownMarked: (route, untilMs, source) => {
      marks.push({ route, untilMs, source });
    },
    now: () => clock,
    log: (message) => {
      logs.push(message);
    },
  };
  return {
    adapter: createGroupAdapter(deps),
    cooldowns,
    breakers,
    routes,
    marks,
    switches,
    calls,
    logs,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

/** 单成员组固定失败流:每次请求恰好产生一条冷却标记,专测来源决策。 */
function soloHarness(
  failure: LlmFailure,
  config: Record<string, unknown> = {},
): ReturnType<typeof harness> {
  return harness({
    config,
    groups: [{ name: 'main', members: [{ provider: 'a', model: 'm1' }] }],
    scripts: { 'a/m1': () => yieldAll([finishError(failure)]) },
  });
}

/** 只保留冷却决策日志(排除组适配器的耗尽收尾日志)。 */
function cooldownLogs(h: ReturnType<typeof harness>): string[] {
  return h.logs.filter((line) => line.includes('cooldown for '));
}

// ── 1. 冷却表纯函数 ──────────────────────────────────────────────────

describe('冷却表(cooldown table)纯函数', () => {
  it('cooldownKey 为 provider/model 形态;model 含 / 时跨 provider 无歧义', () => {
    expect(cooldownKey({ provider: 'a', model: 'x' })).toBe('a/x');
    // provider 段不含 /(组名校验禁 /),拼接可逆无歧义
    expect(cooldownKey({ provider: 'b', model: 'x' })).toBe('b/x');
    expect(cooldownKey({ provider: 'a', model: 'org/sub/model' })).toBe(
      'a/org/sub/model',
    );
  });

  it('isCoolingDown:窗口内 true,过期 false,无记录 false', () => {
    const table = new Map<string, number>([['a/x', 1000]]);
    expect(isCoolingDown(table, { provider: 'a', model: 'x' }, 999)).toBe(true);
    expect(isCoolingDown(table, { provider: 'a', model: 'x' }, 1000)).toBe(
      false,
    ); // until > now 才算冷却:到期即恢复
    expect(isCoolingDown(table, { provider: 'a', model: 'y' }, 0)).toBe(false);
  });

  it('markCooldown 写入 now + cooldownMs,并顺带惰性清理过期条目', () => {
    const table = new Map<string, number>([['old/x', 100]]);
    markCooldown(table, { provider: 'a', model: 'x' }, 1000, 60_000);
    expect(table.get('a/x')).toBe(61_000);
    expect(table.has('old/x')).toBe(false); // 过期条目被顺带清理
    expect(table.size).toBe(1);
  });

  it('markCooldown cooldownMs<=0 → 立即过期(等效不冷却)', () => {
    const table = new Map<string, number>();
    markCooldown(table, { provider: 'a', model: 'x' }, 1000, 0);
    expect(isCoolingDown(table, { provider: 'a', model: 'x' }, 1000)).toBe(
      false,
    );
    markCooldown(table, { provider: 'a', model: 'x' }, 1000, -5);
    expect(isCoolingDown(table, { provider: 'a', model: 'x' }, 1000)).toBe(
      false,
    );
  });

  it('冷却按 provider+model 区分:同 model 名不同 provider 互不影响', () => {
    const table = new Map<string, number>();
    markCooldown(table, { provider: 'a', model: 'x' }, 1000, 60_000);
    expect(isCoolingDown(table, { provider: 'b', model: 'x' }, 1001)).toBe(
      false,
    );
    expect(isCoolingDown(table, { provider: 'a', model: 'x' }, 1001)).toBe(
      true,
    );
  });

  it('purgeExpiredCooldowns 只删过期条目,未冷却的保留', () => {
    const table = new Map<string, number>([
      ['gone/a', 100],
      ['stay/b', 5000],
    ]);
    purgeExpiredCooldowns(table, 1000);
    expect(table.has('gone/a')).toBe(false);
    expect(table.has('stay/b')).toBe(true);
  });
});

// ── 2. 组适配器冷却生命周期(真实冷却表 + 时钟推进)──────────────────

describe('组适配器冷却生命周期', () => {
  it('白名单失败成员进冷却表并切到下一成员;冷却到期退出跳过名单,观察期后恢复首选', async () => {
    const h = harness({
      scripts: {
        'a/m1': () =>
          yieldAll([finishError({ code: 'RATE_LIMIT', message: '429' })]),
      },
    });
    const first = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-1' })),
    );
    expect(first).toEqual([textChunk('ok'), finishStop()]);
    expect(h.calls).toEqual(['a/m1', 'b/m2']);
    // 冷却表 + 来源标记 + 切换事件三处同步落位。
    expect(h.marks).toEqual([
      { route: 'a/m1', untilMs: h.now() + 1000, source: 'default' },
    ]);
    expect(h.cooldowns.get('a/m1')).toBe(h.now() + 1000);
    expect(h.switches).toEqual([
      {
        at: h.now(),
        group: 'main',
        from: 'a/m1',
        to: 'b/m2',
        reason: 'RATE_LIMIT',
        sessionId: 'sess-1',
      },
    ]);

    // 推进过冷却窗口(观察期进行中):新会话(无粘性)不再跳过 a,但 a 在
    // 观察期降级策略下仍排在 b 之后 → b 继续服务,a 仍可被尝试。
    h.advance(2000);
    const second = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-2' })),
    );
    expect(second).toEqual([textChunk('ok'), finishStop()]);
    expect(h.calls[2]).toBe('b/m2');
    expect(h.switches).toHaveLength(1);

    // 推进过稳定观察期:连败计数视为恢复,a 完全回到首选位并重新验证
    // (失败脚本仍失败 → 再次切换,这正是「到期恢复优先级、重新验证」语义)。
    h.advance(20_000);
    const third = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-3' })),
    );
    expect(third).toEqual([textChunk('ok'), finishStop()]);
    expect(h.calls[3]).toBe('a/m1');
    expect(h.switches).toHaveLength(2);
    expect(h.switches[1]).toMatchObject({
      group: 'main',
      from: 'a/m1',
      to: 'b/m2',
      sessionId: 'sess-3',
    });
  });

  it('剩余候选全部冷却 → 降级按原序仍全量尝试(冷却绝不吞链)', async () => {
    const h = harness({
      scripts: {
        'a/m1': () =>
          yieldAll([finishError({ code: 'RATE_LIMIT', message: '429' })]),
        'b/m2': () =>
          yieldAll([finishError({ code: 'SERVER', message: '502' })]),
      },
    });
    const first = await collect(
      h.adapter.stream(optionsOf({ sessionId: 's1' })),
    );
    expect(first.at(-1)).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'SERVER' } },
    });
    expect(h.calls).toEqual(['a/m1', 'b/m2']);

    // 全员冷却 → 第二次请求(新会话)仍按配置原序全量尝试,以最后失败收尾。
    h.advance(10);
    const second = await collect(
      h.adapter.stream(optionsOf({ sessionId: 's2' })),
    );
    expect(second.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'SERVER' } },
    });
    expect(h.calls).toEqual(['a/m1', 'b/m2', 'a/m1', 'b/m2']);
    expect(h.marks).toHaveLength(4);
  });
});

// ── 3. 冷却来源决策(onCooldownMarked)───────────────────────────────

describe('冷却来源决策(onCooldownMarked)', () => {
  it('首次失败落固定档(default),不产生日志', async () => {
    const h = soloHarness({ code: 'RATE_LIMIT', message: '429' });
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks).toEqual([
      { route: 'a/m1', untilMs: h.now() + 1000, source: 'default' },
    ]);
    // default 档保持安静(无冷却日志;单成员组的耗尽日志不算冷却日志)。
    expect(cooldownLogs(h)).toEqual([]);
  });

  it('观察期内再失败 → 熔断档翻倍(breaker),日志注明来源与时长', async () => {
    const h = soloHarness({ code: 'RATE_LIMIT', message: '429' });
    await collect(h.adapter.stream(optionsOf()));
    h.advance(1500); // 固定档(1000ms)已过期,观察期(10s)进行中
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[1]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 2000,
      source: 'breaker',
    });
    const logs = cooldownLogs(h);
    expect(logs[0]).toContain('2000ms');
    expect(logs[0]).toContain('(breaker');
  });

  it('熔断递增窗口按 cooldownBreakerCapMs 独立封顶', async () => {
    const h = soloHarness(
      { code: 'RATE_LIMIT', message: '429' },
      { cooldownBreakerCapMs: 1500 },
    );
    await collect(h.adapter.stream(optionsOf())); // default 1000ms
    h.advance(1500);
    await collect(h.adapter.stream(optionsOf())); // breaker 2×1000 → 1500ms
    h.advance(500);
    await collect(h.adapter.stream(optionsOf())); // 4×1000 → 1500ms
    expect(h.marks[2]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 1500,
      source: 'breaker',
    });
  });

  it('观察期安静度过视为恢复:下一次失败回落固定档', async () => {
    const h = soloHarness({ code: 'RATE_LIMIT', message: '429' });
    await collect(h.adapter.stream(optionsOf()));
    h.advance(20_000); // 冷却窗(1s)与观察期(10s)均已届满
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[1]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 1000,
      source: 'default',
    });
  });

  it('cooldownBreakerEnabled=false:窗口恒为固定档', async () => {
    const h = soloHarness(
      { code: 'RATE_LIMIT', message: '429' },
      { cooldownBreakerEnabled: false },
    );
    await collect(h.adapter.stream(optionsOf()));
    h.advance(1500);
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[1]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 1000,
      source: 'default',
    });
  });

  it('服务端 retry-after 直接对齐(retry-after)', async () => {
    const h = soloHarness({
      code: 'RATE_LIMIT',
      message: '429',
      providerRetryAfterMs: 45_000,
    });
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks).toEqual([
      { route: 'a/m1', untilMs: h.now() + 45_000, source: 'retry-after' },
    ]);
    expect(cooldownLogs(h)[0]).toContain('(retry-after');
  });

  it('retry-after 超 cooldownCapMs 时被总上限截断', async () => {
    const h = soloHarness(
      { code: 'RATE_LIMIT', message: '429', providerRetryAfterMs: 45_000 },
      { cooldownCapMs: 30_000 },
    );
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[0]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 30_000,
      source: 'retry-after',
    });
  });

  it('配额型失败走配额档(quota-window)', async () => {
    const h = soloHarness({ code: 'QUOTA', message: 'quota exhausted' });
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[0]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 18_000_000,
      source: 'quota-window',
    });
    expect(cooldownLogs(h)[0]).toContain('(quota-window');
  });

  it('quotaCooldownEnabled=false → 配额型失败落固定档', async () => {
    const h = soloHarness(
      { code: 'QUOTA', message: 'quota exhausted' },
      { quotaCooldownEnabled: false },
    );
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks[0]).toEqual({
      route: 'a/m1',
      untilMs: h.now() + 1000,
      source: 'default',
    });
  });

  it('cooldownEnabled=false:完全无冷却标记', async () => {
    const h = soloHarness(
      { code: 'RATE_LIMIT', message: '429' },
      { cooldownEnabled: false },
    );
    await collect(h.adapter.stream(optionsOf()));
    expect(h.marks).toEqual([]);
    expect(h.cooldowns.size).toBe(0);
  });
});

// ── 4. protocol section 冷却语义 ─────────────────────────────────────

describe('protocol section 冷却说明', () => {
  it('协议文本说明冷却跳过与到期重新验证语义', () => {
    const s = modelFallbackSection();
    expect(s.text).toContain('cooldown');
    expect(s.text).toContain('re-verified');
    expect(s.text).toContain('efficiency');
  });
});

// ── 5. 连续失败熔断(breaker):纯函数 ────────────────────────────────

describe('熔断状态(breaker)纯函数', () => {
  const CAND: Candidate = { provider: 'openai', model: 'a' };

  it('首次失败:连败计数为 1,观察期自本次冷却到期起算', () => {
    const breakers = new Map<string, BreakerEntry>();
    advanceBreaker(breakers, CAND, 1_000, 61_000, 600_000);
    expect(breakers.get('openai/a')).toEqual({
      failures: 1,
      probationUntil: 661_000,
    });
  });

  it('观察期内再失败:连败计数 +1(窗口继续翻倍)', () => {
    const breakers = new Map<string, BreakerEntry>();
    advanceBreaker(breakers, CAND, 1_000, 61_000, 600_000);
    advanceBreaker(breakers, CAND, 30_000, 90_000, 600_000);
    expect(breakers.get('openai/a')).toEqual({
      failures: 2,
      probationUntil: 690_000,
    });
  });

  it('观察期已满再失败:连败计数重开为 1(视为已恢复)', () => {
    const breakers = new Map<string, BreakerEntry>();
    advanceBreaker(breakers, CAND, 1_000, 61_000, 600_000);
    advanceBreaker(breakers, CAND, 700_000, 760_000, 600_000);
    expect(breakers.get('openai/a')?.failures).toBe(1);
  });

  it('breakerFailures:观察期内返回计数,观察期满归零,无记录为 0', () => {
    const breakers = new Map<string, BreakerEntry>();
    expect(breakerFailures(breakers, CAND, 1_000)).toBe(0);
    advanceBreaker(breakers, CAND, 1_000, 61_000, 600_000);
    expect(breakerFailures(breakers, CAND, 30_000)).toBe(1);
    expect(breakerFailures(breakers, CAND, 700_000)).toBe(0);
  });

  it('观察期时长为 0:冷却窗内的直接重试仍算连败,冷却到期后立即清零', () => {
    const breakers = new Map<string, BreakerEntry>();
    advanceBreaker(breakers, CAND, 1_000, 61_000, 0);
    expect(breakerFailures(breakers, CAND, 30_000)).toBe(1);
    // 组适配器冷却到期即恢复首选,冷却窗内的直接重试仍可递增连败。
    advanceBreaker(breakers, CAND, 30_000, 90_000, 0);
    expect(breakers.get('openai/a')?.failures).toBe(2);
    // 冷却窗届满即恢复(无额外观察期),下一次失败重新从 1 起算。
    expect(breakerFailures(breakers, CAND, 90_000)).toBe(0);
    advanceBreaker(breakers, CAND, 90_000, 150_000, 0);
    expect(breakers.get('openai/a')?.failures).toBe(1);
  });

  it('purgeExpiredBreakers 只删观察期已满的条目', () => {
    const breakers = new Map<string, BreakerEntry>();
    advanceBreaker(breakers, CAND, 1_000, 61_000, 600_000);
    advanceBreaker(breakers, { provider: 'b', model: 'x' }, 1_000, 900_000, 0);
    purgeExpiredBreakers(breakers, 700_000);
    expect(breakers.has('openai/a')).toBe(false);
    expect(breakers.has('b/x')).toBe(true);
  });
});
