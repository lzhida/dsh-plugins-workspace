/**
 * dsh-llm-fallback 行为契约测试(0.7.0 起:路由组是唯一机制)。
 *
 * 覆盖:
 * - 插件契约(name / inject / 装载日志 / section / 监听器接线面 / 卸载);
 * - resolveConfig:默认值 / undefined-null 宽容 / 残留旧键忽略 / 冷却与
 *   配额与熔断三组时长档 / 失败码白名单(默认码表、旧码别名并集);
 * - 路由组配置:组名校验 / 组归一 / 成员与自嵌套校验 / 错误文案定位;
 * - isFailureRetryable:白名单判定 + 网关 408 结构化放行(status=408);
 * - protocol section:无 {{var}} + 关键失败码 + 路由组语义说明;
 * - Config schema:volatile 字段面 / i18n 描述映射 / JSON 序列化;
 * - volatile 解包(cosmokit 协议);
 * - index.ts re-export Config(dsh loader 读 schema 的硬前提)。
 *
 * 旧回退链的监听器行为、状态机推进、退避曲线、轨迹事件等测试已随 0.7.0
 * 的旧链删除一并移除;路由组运行时行为见 groups.test.ts / cooldown.test.ts /
 * observability.test.ts。
 *
 * 风格采用 stubCtx + spyOn(console.log);用
 * `as unknown as Context` 强制把 stub 对象窄化为 cordis Context 类型,
 * 满足 `@typescript-eslint/no-explicit-any` 约束。
 */

import type { Context } from '@deepseek-ai/cordis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name } from './index.ts';
import {
  resolveConfig,
  normalizeGroup,
  isValidGroupName,
  GROUP_NAME_MAX_LENGTH,
  isVolatileLike,
  unwrapVolatile,
  volatileField,
  desc,
  DEFAULT_RETRYABLE_CODES,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_QUOTA_COOLDOWN_MS,
  DEFAULT_COOLDOWN_CAP_MS,
  DEFAULT_COOLDOWN_BREAKER_CAP_MS,
  DEFAULT_COOLDOWN_STABILIZATION_MS,
  Config,
} from './config.ts';
import { Config as ConfigFromIndex } from './index.ts';
import { isFailureRetryable } from './state.ts';
import {
  PROTOCOL_SECTION_NAME,
  PROTOCOL_SECTION_ORDER,
  modelFallbackSection,
} from './protocol.ts';

// ── 测试工具 ─────────────────────────────────────────────────────────

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** cordis Context 最小假体:effect 立即执行,section/on/llm 记录。 */
function stubCtx(): {
  ctx: Context;
  sections: Array<{ name: string; order: number; text: string }>;
  listeners: Array<{ event: string; listener: unknown }>;
  cleanups: Array<() => void>;
  registered: Array<{ providers: string[]; adapter: unknown }>;
  emits: Array<unknown[]>;
} {
  const sections: Array<{ name: string; order: number; text: string }> = [];
  const listeners: Array<{ event: string; listener: unknown }> = [];
  const cleanups: Array<() => void> = [];
  const registered: Array<{ providers: string[]; adapter: unknown }> = [];
  const emits: Array<unknown[]> = [];
  const ctx = {
    effect(fn: () => unknown): void {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void);
    },
    systemPrompt: {
      section(s: { name: string; order: number; text: string }): () => void {
        sections.push(s);
        return () => {};
      },
    },
    on(event: string, listener: unknown): () => boolean {
      listeners.push({ event, listener });
      return () => true;
    },
    llm: {
      registerAdapter(providers: string[], adapter: unknown): () => void {
        registered.push({ providers, adapter });
        return () => {};
      },
      stream(): void {},
      resolveModelInfo(): void {},
    },
    inject(): void {
      // 依赖服务(webServer 等)缺失语义:回调不执行(子 fiber PENDING)。
    },
    emit(...args: unknown[]): void {
      emits.push(args);
    },
  } as unknown as Context;
  return { ctx, sections, listeners, cleanups, registered, emits };
}

/** 构造失败 fixture(只覆盖 LlmFailure 的最小字段;status 可选)。 */
function stubFailure(
  code: string,
  message = 'fake failure',
  status?: number,
): { code: string; message: string; status?: number } {
  return status === undefined ? { code, message } : { code, message, status };
}

// ── 1. 插件契约 ─────────────────────────────────────────────────────

describe('dsh-llm-fallback plugin contract', () => {
  it('name 与 cordis id 约定一致', () => {
    expect(name).toBe('dsh-llm-fallback');
  });

  it('inject 声明 systemPrompt 与 llm 依赖(section 需 systemPrompt 就绪,路由组需 llm)', () => {
    // apply() 内调用 ctx.systemPrompt.section(...) 注册协议,需要让 cordis
    // 等到 systemPrompt service 就绪后再调 apply;路由组经
    // ctx.llm.registerAdapter 注册提供商并嵌套调用 ctx.llm.stream /
    // resolveModelInfo,两者缺一不可。
    expect(inject).toEqual(['systemPrompt', 'llm']);
  });

  it('apply 打印 `[dsh-llm-fallback] plugin loaded` 装载日志(e2e 契约)', () => {
    const { ctx } = stubCtx();
    apply(ctx);
    expect(console.log).toHaveBeenCalledWith(
      '[dsh-llm-fallback] plugin loaded',
    );
  });

  it('apply 注册 system-prompt section,order=2970', () => {
    const { ctx, sections } = stubCtx();
    apply(ctx, {
      groups: [
        {
          name: '主力',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
      ],
    });
    expect(sections.length).toBeGreaterThan(0);
    expect(sections[0]?.name).toBe(PROTOCOL_SECTION_NAME);
    expect(sections[0]?.order).toBe(PROTOCOL_SECTION_ORDER);
    expect(sections[0]?.order).toBe(2970);
  });

  it('apply 只挂 loader/volatile-update 一个监听器(旧链 agent/* 监听器已随 0.7.0 移除)', () => {
    const { ctx, listeners } = stubCtx();
    apply(ctx, {
      groups: [
        {
          name: '主力',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
      ],
    });
    expect(listeners.map((l) => l.event)).toEqual(['loader/volatile-update']);
    expect(listeners.some((l) => l.event.startsWith('agent/'))).toBe(false);
  });

  it('apply 在 disabled 时:section 与 volatile 监听器仍挂,但不注册组适配器', () => {
    const { ctx, listeners, sections, registered } = stubCtx();
    apply(ctx, {
      enabled: false,
      groups: [
        {
          name: '主力',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
      ],
    });
    // 路由组经 loader/volatile-update 热更新(设置面板保存即生效)
    expect(listeners.map((l) => l.event)).toEqual(['loader/volatile-update']);
    expect(sections.length).toBeGreaterThan(0); // section 仍注册
    expect(registered).toHaveLength(0); // 不注册 provider
  });

  it('apply 在非法配置时不抛(只 console.error,section 与监听器与适配器都不挂)', () => {
    const { ctx, listeners, sections, registered } = stubCtx();
    apply(ctx, {
      groups: [
        {
          name: ' lead',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
      ],
    });
    expect(console.error).toHaveBeenCalled();
    expect(listeners).toHaveLength(0);
    expect(sections).toHaveLength(0);
    expect(registered).toHaveLength(0);
  });

  it('apply 无第二参数(undefined 配置)不抛,仍注册 section,不注册适配器', () => {
    // 全新 profile + 用户尚未填任何配置 = loader 传 undefined;应走全 default
    // 路径(enabled=true, groups=[])而非 console.error 路径。
    const { ctx, listeners, sections, registered } = stubCtx();
    expect(() => apply(ctx)).not.toThrow();
    // section 仍注册(协议说明)
    expect(sections.length).toBeGreaterThan(0);
    expect(sections[0]?.name).toBe(PROTOCOL_SECTION_NAME);
    // 空 groups → 不注册组适配器,只挂配置同步监听器
    expect(listeners.map((l) => l.event)).toEqual(['loader/volatile-update']);
    expect(registered).toHaveLength(0);
  });

  it('effect 卸载时 dispose 被收集(section + usage 落盘 + 组适配器监听)', () => {
    const { ctx, cleanups } = stubCtx();
    apply(ctx, {
      groups: [
        {
          name: '主力',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
      ],
    });
    // 3 个 cleanup:protocol section、usage flush + 状态路由、组适配器监听
    expect(cleanups.length).toBeGreaterThanOrEqual(3);
  });

  it('apply 注册组适配器:provider id = 组名(设置面板保存前即注册)', () => {
    const { ctx, registered } = stubCtx();
    apply(ctx, {
      groups: [
        {
          name: '主力',
          members: [{ provider: 'deepseek', model: 'deepseek-chat' }],
        },
        { name: '备用', members: [{ provider: 'openai', model: 'gpt-4o' }] },
      ],
    });
    expect(registered).toHaveLength(1);
    expect(registered[0]?.providers).toEqual(['主力', '备用']);
  });
});

// ── 2. resolveConfig ────────────────────────────────────────────────

describe('resolveConfig', () => {
  it('默认值:enabled=true / groups=[] / 冷却与配额与熔断全默认档 / 默认失败码', () => {
    const c = resolveConfig({});
    expect(c.enabled).toBe(true);
    expect(c.groups).toEqual([]);
    expect(c.cooldownEnabled).toBe(true);
    expect(c.cooldownMs).toBe(DEFAULT_COOLDOWN_MS);
    expect(c.quotaCooldownEnabled).toBe(true);
    expect(c.quotaCooldownMs).toBe(DEFAULT_QUOTA_COOLDOWN_MS);
    expect(c.cooldownCapMs).toBe(DEFAULT_COOLDOWN_CAP_MS);
    expect(c.cooldownBreakerEnabled).toBe(true);
    expect(c.cooldownBreakerCapMs).toBe(DEFAULT_COOLDOWN_BREAKER_CAP_MS);
    expect(c.cooldownStabilizationMs).toBe(DEFAULT_COOLDOWN_STABILIZATION_MS);
    expect(c.retryableCodes).toEqual(new Set(DEFAULT_RETRYABLE_CODES));
    // 0.7.0:旧链字段已彻底移除——ResolvedConfig 不再携带
    expect('chain' in c).toBe(false);
    expect('maxRetries' in c).toBe(false);
    expect('perTurn' in c).toBe(false);
    expect('fallbackChains' in c).toBe(false);
    expect('roleChains' in c).toBe(false);
  });

  it('undefined / null 输入视为空对象,默认值与 resolveConfig({}) 一致', () => {
    // 回归:loader 在全新 profile / 用户未填任何配置时传入 undefined,
    // 不应让解构默认值抛 TypeError。
    const cEmpty = resolveConfig({});
    const cUndef = resolveConfig(undefined);
    const cNull = resolveConfig(null);
    expect(cUndef).toEqual(cEmpty);
    expect(cNull).toEqual(cEmpty);
    expect(cUndef.enabled).toBe(true);
    expect(cUndef.groups).toEqual([]);
  });

  it('0.7.0:旧链残留配置(fallbackChains/roleChains/perTurn/timeWindow/maxRetries/retryPolicy)被宽松忽略', () => {
    // 存量用户升级后 settings 里还存着旧键:resolveConfig 不抛错、不产生
    // 任何效果,直接忽略(路由组是唯一机制,旧键不再是半支持状态)。
    const legacy = {
      fallbackChains: ['deepseek/deepseek-chat'],
      roleChains: { subagent: ['glm/glm-4.6'] },
      perTurn: false,
      timeWindowEnabled: true,
      timeWindowRules: [],
      maxRetries: 3,
      retryPolicy: { mode: 'normal', maxRetries: 5 },
      retriesBeforeSwitch: 2,
      baseDelayMs: 500,
      maxDelayMs: 30_000,
    } as Record<string, unknown>;
    const c = resolveConfig(legacy);
    expect(c.enabled).toBe(true);
    expect(c.groups).toEqual([]);
    for (const key of [
      'fallbackChains',
      'roleChains',
      'perTurn',
      'timeWindowEnabled',
      'maxRetries',
      'retriesBeforeSwitch',
    ]) {
      expect(key in c).toBe(false);
    }
  });

  it('冷却配置:cooldownEnabled 默认 true;cooldownMs 默认 300000,负数/非有限回落默认,0 合法(立即过期)', () => {
    const d = resolveConfig({});
    expect(d.cooldownEnabled).toBe(true);
    expect(d.cooldownMs).toBe(DEFAULT_COOLDOWN_MS);
    expect(d.cooldownMs).toBe(300_000);
    expect(resolveConfig({ cooldownEnabled: false }).cooldownEnabled).toBe(
      false,
    );
    expect(resolveConfig({ cooldownMs: 1000 }).cooldownMs).toBe(1000);
    expect(resolveConfig({ cooldownMs: 0 }).cooldownMs).toBe(0);
    expect(resolveConfig({ cooldownMs: 2.9 }).cooldownMs).toBe(2); // 向下取整
    expect(resolveConfig({ cooldownMs: '1500' }).cooldownMs).toBe(1500);
    expect(resolveConfig({ cooldownMs: -5 }).cooldownMs).toBe(
      DEFAULT_COOLDOWN_MS,
    );
    expect(resolveConfig({ cooldownMs: Number.NaN }).cooldownMs).toBe(
      DEFAULT_COOLDOWN_MS,
    );
    expect(
      resolveConfig({ cooldownMs: Number.POSITIVE_INFINITY }).cooldownMs,
    ).toBe(DEFAULT_COOLDOWN_MS);
  });

  it('配额配置:quotaCooldownEnabled 默认 true;配额档默认 5 小时,负数/非有限回落默认,0 合法(关闭延长);capMs 默认 7 天(≤0 回落)', () => {
    const d = resolveConfig({});
    expect(d.quotaCooldownEnabled).toBe(true);
    expect(d.quotaCooldownMs).toBe(DEFAULT_QUOTA_COOLDOWN_MS);
    expect(d.quotaCooldownMs).toBe(18_000_000);
    expect(d.cooldownCapMs).toBe(DEFAULT_COOLDOWN_CAP_MS);
    expect(d.cooldownCapMs).toBe(604_800_000);
    expect(
      resolveConfig({ quotaCooldownEnabled: false }).quotaCooldownEnabled,
    ).toBe(false);
    expect(resolveConfig({ quotaCooldownMs: 60_000 }).quotaCooldownMs).toBe(
      60_000,
    );
    // 配额档 0 = 关闭配额延长(合法值,配额型失败落普通冷却档)
    expect(resolveConfig({ quotaCooldownMs: 0 }).quotaCooldownMs).toBe(0);
    expect(resolveConfig({ quotaCooldownMs: -1 }).quotaCooldownMs).toBe(
      DEFAULT_QUOTA_COOLDOWN_MS,
    );
    expect(resolveConfig({ quotaCooldownMs: Number.NaN }).quotaCooldownMs).toBe(
      DEFAULT_QUOTA_COOLDOWN_MS,
    );
    // 硬上限不接受 0(护栏必须有界,防解析异常冻死成员)
    expect(resolveConfig({ cooldownCapMs: 0 }).cooldownCapMs).toBe(
      DEFAULT_COOLDOWN_CAP_MS,
    );
    expect(resolveConfig({ cooldownCapMs: -1 }).cooldownCapMs).toBe(
      DEFAULT_COOLDOWN_CAP_MS,
    );
  });

  it('熔断配置:cooldownBreakerEnabled 默认 true;封顶默认 30 分钟(≤0 回落);观察期默认 10 分钟(0 合法)', () => {
    const d = resolveConfig({});
    expect(d.cooldownBreakerEnabled).toBe(true);
    expect(d.cooldownBreakerCapMs).toBe(1_800_000);
    expect(d.cooldownStabilizationMs).toBe(600_000);
    expect(
      resolveConfig({ cooldownBreakerEnabled: false }).cooldownBreakerEnabled,
    ).toBe(false);
    expect(
      resolveConfig({ cooldownBreakerCapMs: 1500 }).cooldownBreakerCapMs,
    ).toBe(1500);
    // 封顶不接受 0(递增档护栏必须有界)
    expect(
      resolveConfig({ cooldownBreakerCapMs: 0 }).cooldownBreakerCapMs,
    ).toBe(1_800_000);
    expect(
      resolveConfig({ cooldownBreakerCapMs: -1 }).cooldownBreakerCapMs,
    ).toBe(1_800_000);
    // 观察期 0 合法(显式关闭迟滞 = 到期即恢复)
    expect(
      resolveConfig({ cooldownStabilizationMs: 0 }).cooldownStabilizationMs,
    ).toBe(0);
    expect(
      resolveConfig({ cooldownStabilizationMs: -5 }).cooldownStabilizationMs,
    ).toBe(DEFAULT_COOLDOWN_STABILIZATION_MS);
    expect(
      resolveConfig({ cooldownStabilizationMs: 2.9 }).cooldownStabilizationMs,
    ).toBe(2);
  });

  it('retryableCodes 自定义白名单', () => {
    const c = resolveConfig({
      retryableCodes: ['RATE_LIMIT', 'CUSTOM_CODE'],
    });
    expect(c.retryableCodes).toEqual(new Set(['RATE_LIMIT', 'CUSTOM_CODE']));
  });

  it('默认白名单对齐宿主失败码:含 SERVER / TRANSPORT,不含 omp 系旧码', () => {
    // 回归:0.3.1 及之前默认含 omp 系码 NETWORK / SERVER_ERROR——宿主两套
    // 适配器(deepseek / pi-ai)均不产出这两个码,导致 "Connection error."
    // (宿主归类为 TRANSPORT)与 5xx(SERVER)不触发切换。
    const c = resolveConfig({});
    // 宿主实际产出且官方 dsh-llm-retry 默认重试的码
    expect(c.retryableCodes.has('SERVER')).toBe(true);
    expect(c.retryableCodes.has('TRANSPORT')).toBe(true);
    expect(c.retryableCodes.has('RATE_LIMIT')).toBe(true);
    expect(c.retryableCodes.has('TIMEOUT')).toBe(true);
    expect(c.retryableCodes.has('EMPTY_RESPONSE')).toBe(true);
    // 本插件有意超集:配额 / 上下文类(切模型是这些失败的本职出路)
    expect(c.retryableCodes.has('QUOTA')).toBe(true);
    expect(c.retryableCodes.has('ACCOUNT_QUOTA')).toBe(true);
    expect(c.retryableCodes.has('CONTEXT_WINDOW_EXCEEDED')).toBe(true);
    // 本插件有意超集:reasoning effort 不被当前模型支持(请求构建期确定性
    // 失败,同 provider 重试必复现)——切下一成员是唯一有意义的恢复路径
    expect(c.retryableCodes.has('UNSUPPORTED_REASONING_EFFORT')).toBe(true);
    // 旧错码不应再出现在默认白名单
    expect(c.retryableCodes.has('NETWORK')).toBe(false);
    expect(c.retryableCodes.has('SERVER_ERROR')).toBe(false);
    // 防过切:换模型也无解的失败码保持白名单外(INVALID_REQUEST 覆盖真
    // 400 参数错误;PI_AI_ERROR 是 pi-ai 异质兜底码:pending/deferred/
    // 未分类网关错误混在一起,route-on-code 下不能整体放行)
    expect(c.retryableCodes.has('AUTH')).toBe(false);
    expect(c.retryableCodes.has('INVALID_REQUEST')).toBe(false);
    expect(c.retryableCodes.has('INVALID_CREDENTIAL')).toBe(false);
    expect(c.retryableCodes.has('PI_AI_ERROR')).toBe(false);
  });

  it('旧码别名:自定义白名单含 NETWORK / SERVER_ERROR 时并集补入 TRANSPORT / SERVER', () => {
    // 存量配置兼容:升级前保存过的自定义白名单里可能是旧码,
    // resolveConfig 按并集补入宿主实际码,旧码保留无害(宿主不产出)。
    const c = resolveConfig({
      retryableCodes: ['RATE_LIMIT', 'NETWORK', 'SERVER_ERROR'],
    });
    expect(c.retryableCodes).toEqual(
      new Set(['RATE_LIMIT', 'NETWORK', 'SERVER_ERROR', 'TRANSPORT', 'SERVER']),
    );
  });

  it('新码自定义白名单原样保留,不做别名变换', () => {
    const c = resolveConfig({
      retryableCodes: ['TRANSPORT', 'SERVER'],
    });
    expect(c.retryableCodes).toEqual(new Set(['TRANSPORT', 'SERVER']));
  });
});

// ── 2a. 路由组配置(0.7.0 起为唯一链路来源)────────────────

describe('路由组配置(normalizeGroup / resolveConfig groups)', () => {
  const VALID_GROUP = {
    name: 'general',
    displayName: '通用组',
    description: '测试组',
    members: [
      { provider: 'deepseek', model: 'deepseek-chat' },
      { provider: 'glm', model: 'glm-4.6', reasoningEffort: 'high' },
    ],
  };

  it('组名校验 isValidGroupName:自定义名称可用,限制空/超长/首尾空白/斜杠/控制字符', () => {
    expect(GROUP_NAME_MAX_LENGTH).toBe(64);
    expect(isValidGroupName('general')).toBe(true);
    expect(isValidGroupName('General')).toBe(true);
    expect(isValidGroupName('主力 route 1')).toBe(true);
    expect(isValidGroupName('roup')).toBe(true);
    expect(isValidGroupName('')).toBe(false);
    expect(isValidGroupName(' lead')).toBe(false);
    expect(isValidGroupName('lead ')).toBe(false);
    expect(isValidGroupName('a/b')).toBe(false);
    expect(isValidGroupName('a\nb')).toBe(false);
    expect(isValidGroupName('a'.repeat(64))).toBe(true);
    expect(isValidGroupName('a'.repeat(65))).toBe(false);
  });

  it('resolveConfig 默认 groups=[](旧配置零迁移)', () => {
    expect(resolveConfig({}).groups).toEqual([]);
  });

  it('组归一:name/displayName 缺省回填/description 缺省空串/members 保序', () => {
    const c = resolveConfig({ groups: [VALID_GROUP] });
    expect(c.groups).toHaveLength(1);
    const g = c.groups[0]!;
    expect(g.name).toBe('general');
    expect(g.displayName).toBe('通用组');
    expect(g.description).toBe('测试组');
    expect(g.members).toEqual([
      { provider: 'deepseek', model: 'deepseek-chat' },
      { provider: 'glm', model: 'glm-4.6', reasoningEffort: 'high' },
    ]);
  });

  it('displayName 缺省回填 name;description 缺省空串;reasoningEffort 空串视为未配置', () => {
    const norm = normalizeGroup(
      {
        name: 'g1',
        members: [{ provider: 'a', model: 'x', reasoningEffort: '' }],
      },
      0,
    );
    if ('error' in norm) throw norm.error;
    expect(norm.displayName).toBe('g1');
    expect(norm.description).toBe('');
    expect(norm.members[0]).toEqual({ provider: 'a', model: 'x' });
  });

  it('非法组名:首尾空白/含斜杠/控制字符/超长/空串;合法边界:大小写/中文/空格/64 字符', () => {
    expect(() =>
      resolveConfig({
        groups: [{ name: ' lead', members: [{ provider: 'a', model: 'x' }] }],
      }),
    ).toThrow(/must be a non-empty name/);
    expect(() =>
      resolveConfig({
        groups: [{ name: 'a/b', members: [{ provider: 'a', model: 'x' }] }],
      }),
    ).toThrow(/must be a non-empty name/);
    expect(() =>
      resolveConfig({
        groups: [{ name: 'a\nb', members: [{ provider: 'a', model: 'x' }] }],
      }),
    ).toThrow(/must be a non-empty name/);
    expect(() =>
      resolveConfig({
        groups: [
          {
            name: 'a'.repeat(65),
            members: [{ provider: 'a', model: 'x' }],
          },
        ],
      }),
    ).toThrow(/must be a non-empty name/);
    expect(() =>
      resolveConfig({
        groups: [{ name: '', members: [{ provider: 'a', model: 'x' }] }],
      }),
    ).toThrow(/must be a non-empty string/);
    for (const name of [
      'General',
      '主力 route 1',
      '0g',
      'a-b_c',
      'a'.repeat(64),
    ]) {
      expect(
        resolveConfig({
          groups: [{ name, members: [{ provider: 'a', model: 'x' }] }],
        }).groups,
      ).toHaveLength(1);
    }
  });

  it('成员校验:members 非空 / provider-model 非空 / 禁自嵌套(成员 provider 不得为组名)/ reasoningEffort 类型', () => {
    const err = (input: unknown) =>
      expect(() => resolveConfig({ groups: [input] }));
    err({ name: 'g', members: [] }).toThrow(
      /members must be a non-empty array/,
    );
    err({ name: 'g' }).toThrow(/members must be a non-empty array/);
    err({ name: 'g', members: [{ provider: '', model: 'x' }] }).toThrow(
      /must have non-empty "provider" and "model"/,
    );
    err({ name: 'g', members: [{ provider: 'g', model: 'x' }] }).toThrow(
      /is a route group name/,
    );
    err({
      name: 'g',
      members: [{ provider: 'a', model: 'x', reasoningEffort: 3 }],
    }).toThrow(/reasoningEffort must be a non-empty string/);
    // 非对象组 / 非对象成员
    err('bogus').toThrow(/must be an object/);
    err({ name: 'g', members: ['a/x'] }).toThrow(/must be an object/);
  });

  it('错误文案带 groups[i] / groups[i].members[j] 定位(含跨组自嵌套)', () => {
    expect(() =>
      resolveConfig({
        groups: [
          { name: 'g2', members: [{ provider: 'deepseek', model: 'x' }] },
          { name: 'g1', members: [{ provider: 'g2', model: 'x' }] },
        ],
      }),
    ).toThrow(
      /groups\[1\]\.members\[0\]\.provider = "g2" is a route group name/,
    );
  });

  it('组名重复抛错(重复名会让两个组共用同一 provider/模型 id)', () => {
    expect(() =>
      resolveConfig({
        groups: [
          { name: 'dup', members: [{ provider: 'a', model: 'x' }] },
          { name: 'dup', members: [{ provider: 'b', model: 'y' }] },
        ],
      }),
    ).toThrow(/is duplicated/);
  });

  it('多组并存:互不影响,旧链残留键被宽松忽略(0.7.0)', () => {
    const c = resolveConfig({
      fallbackChains: ['deepseek/deepseek-chat'],
      roleChains: { subagent: ['glm/glm-4.6'] },
      groups: [
        VALID_GROUP,
        { name: 'backup', members: [{ provider: 'openai', model: 'gpt-4o' }] },
      ],
    });
    expect(c.groups.map((g) => g.name)).toEqual(['general', 'backup']);
    expect('chain' in c).toBe(false);
    expect('roleChains' in c).toBe(false);
  });
});

// ── 3. 失败码白名单判定(isFailureRetryable)─────────────────────────

describe('isFailureRetryable', () => {
  it('在白名单内 → true', () => {
    expect(
      isFailureRetryable(
        stubFailure('RATE_LIMIT'),
        new Set(['RATE_LIMIT', 'QUOTA']),
      ),
    ).toBe(true);
  });

  it('不在白名单 → false', () => {
    expect(
      isFailureRetryable(
        stubFailure('INVALID_CREDENTIAL'),
        new Set(['RATE_LIMIT']),
      ),
    ).toBe(false);
  });

  it('默认码表命中 UNSUPPORTED_REASONING_EFFORT(真实失败消息)', () => {
    // 回归:宿主 pi-ai / deepseek 适配器对不支持 reasoning effort 的模型
    // 抛此码(请求构建期、网络 I/O 之前),须按默认白名单切换成员。
    expect(
      isFailureRetryable(
        stubFailure(
          'UNSUPPORTED_REASONING_EFFORT',
          'provider "e2e-broken" model "broken-model" does not support reasoning effort "high"',
        ),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(true);
  });

  it('默认码表命中 UNKNOWN_MODEL(失效候选:模型被删除/id 变更)', () => {
    // 回归:pi-ai 适配器对配置中不存在的模型在请求构建期抛此码
    // (`pi-ai provider "X" has no configured model "Y"`)——用户在 dsh 侧
    // 删除模型或改其 id 后,组内残留的失效成员必然命中。默认白名单不含
    // 它时组内不切换,整组在失效成员上中断。
    expect(
      isFailureRetryable(
        stubFailure(
          'UNKNOWN_MODEL',
          'pi-ai provider "my-gw" has no configured model "old-model"',
        ),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(true);
  });

  it('默认码表命中 NO_ADAPTER(失效候选:provider 被删除/改名/组名被删)', () => {
    // 回归:宿主 dsh-llm 对未注册 provider 的请求构建期抛此码
    // (`no adapter registered for provider "X"`)——组内成员指向已删除/
    // 改名的 provider,或指向运行期被删除的组名时必然命中。与
    // UNKNOWN_MODEL 同构的确定性成员失效:同 provider 重试必复现,切
    // 下一成员是唯一有意义的恢复路径;不含它则整组在失效成员上中断。
    expect(
      isFailureRetryable(
        stubFailure('NO_ADAPTER', 'no adapter registered for provider "my-gw"'),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(true);
  });

  it('status=408 + code=INVALID_REQUEST → 可切换(网关透传 invalid_request_error type 的 408)', () => {
    // 用户实测 antirion-gateway 场景:OpenAI 兼容网关返回 408,响应体
    // {"code":"request_timeout","type":"invalid_request_error"}。deepseek
    // 路由 providerError 命中 type 分支 → INVALID_REQUEST(白名单外),
    // 但 failure 带 status=408——HTTP 408 语义是请求超时(临时性失败),
    // 按 isFailureRetryable 的结构化 status 判定放行,绝不解析 message。
    expect(
      isFailureRetryable(
        stubFailure(
          'INVALID_REQUEST',
          'gateway answered 408 with invalid_request_error',
          408,
        ),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(true);
    // 自定义白名单(未列 HTTP_408、未列 INVALID_REQUEST)同样放行:
    // status 判定先于白名单,存量自定义白名单零迁移即获得此行为。
    expect(
      isFailureRetryable(
        stubFailure('INVALID_REQUEST', 'gateway 408', 408),
        new Set(['RATE_LIMIT']),
      ),
    ).toBe(true);
  });

  it('status=408 + code=HTTP_408 → 可切换(双通道:status 判定与默认白名单均命中)', () => {
    // deepseek 路由 408 且响应体无已知 type → HTTP_408 + status=408。
    expect(
      isFailureRetryable(
        stubFailure('HTTP_408', 'DeepSeek Messages request failed (408)', 408),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(true);
  });

  it('无 status 的 INVALID_REQUEST → 不可切换(pi-ai 路由退化形态,零回归)', () => {
    // pi-ai 路由 classifyPiAiError 纯文本分类、不产出 status 字段——网关
    // 408 在那条路上退化为无 status 的 INVALID_REQUEST/PI_AI_ERROR。
    // 该形态不可判超时(408 与真 400 构造错误无法区分),保持白名单外
    // 原样透传——这是默认行为零回归的关键断言。
    expect(
      isFailureRetryable(
        stubFailure(
          'INVALID_REQUEST',
          'gateway answered 408 with invalid_request_error',
        ),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(false);
    expect(
      isFailureRetryable(
        stubFailure('PI_AI_ERROR', 'pi-ai stream error'),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(false);
  });

  it('HTTP_408 已入默认白名单(存量子集断言)', () => {
    expect(DEFAULT_RETRYABLE_CODES).toContain('HTTP_408');
  });

  it('status 非 408 时行为不变(400 构造错误 / 500 服务器错误按 code 路由)', () => {
    // status 结构化判定只对 408 生效:真 400 构造错误(status=400)依旧
    // 白名单外不切换;HTTP_502 不在默认白名单,依旧透传——零回归。
    expect(
      isFailureRetryable(
        stubFailure('INVALID_REQUEST', 'bad parameter', 400),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(false);
    expect(
      isFailureRetryable(
        stubFailure('HTTP_502', 'bad gateway', 502),
        new Set(DEFAULT_RETRYABLE_CODES),
      ),
    ).toBe(false);
  });
});

// ── 4. protocol section ────────────────────────────────────────────

describe('modelFallbackSection', () => {
  it('name 与 order 与常量一致', () => {
    const s = modelFallbackSection();
    expect(s.name).toBe(PROTOCOL_SECTION_NAME);
    expect(s.order).toBe(PROTOCOL_SECTION_ORDER);
    expect(s.order).toBe(2970);
  });

  it('文本不含 {{var}} 占位符(dsh rc.2 renderPrompt 严格校验)', () => {
    const s = modelFallbackSection();
    expect(s.text).not.toMatch(/\{\{[a-zA-Z]/);
  });

  it('文本提到关键失败码 RATE_LIMIT / QUOTA / CONTEXT_WINDOW_EXCEEDED', () => {
    const s = modelFallbackSection();
    expect(s.text).toContain('RATE_LIMIT');
    expect(s.text).toContain('QUOTA');
    expect(s.text).toContain('CONTEXT_WINDOW_EXCEEDED');
    expect(s.text).toContain('UNSUPPORTED_REASONING_EFFORT');
  });

  it('文本说明路由组核心语义(组内透明切换 / 冷却跳过 / 首块前才切换),不再提旧链与轨迹', () => {
    const s = modelFallbackSection();
    expect(s.text).toContain('cooldown');
    expect(s.text).toContain('transparently switches');
    expect(s.text).toContain('before the first content chunk');
    // 0.7.0:协议文本不再提及已移除的旧链机制
    expect(s.text).not.toContain('retriesBeforeSwitch');
    expect(s.text).not.toContain('fallbackChains');
    expect(s.text).not.toContain('llm/retry');
  });
});

// ── 5. Config schema ───────────────────────────────────────────────

describe('Config schema', () => {
  it('导出的是 schemastery Schema 对象,有 default 链式方法', () => {
    // schemastery Schema 是链式 fluent API;.default / .description 都是方法
    // 该测试只断言 Config 是 truthy 且 schema 形态(避免 loader 把 schema 类型搞错)
    expect(Config).toBeDefined();
    expect(typeof (Config as unknown as { default: unknown }).default).toBe(
      'function',
    );
    expect(
      typeof (Config as unknown as { description: unknown }).description,
    ).toBe('function');
  });

  it('每个字段都标了 meta.volatile(否则设置面板整个不出现该插件)', () => {
    // 宿主 `@deepseek-ai/dsh-settings` 的 describe() 用 volatileForm(schema) 过滤,
    // 没有 volatile 字段的条目会被整个丢弃(describe 返回 [] + 写入抛
    // "Plugin entry X has no volatile fields")。故这是设置 UI 的硬前提。
    const dict = (
      Config as unknown as {
        dict: Record<string, { meta?: { volatile?: unknown } }>;
      }
    ).dict;
    const fields = [
      'enabled',
      'groups',
      'cooldownEnabled',
      'cooldownMs',
      'quotaCooldownEnabled',
      'quotaCooldownMs',
      'cooldownCapMs',
      'cooldownBreakerEnabled',
      'cooldownBreakerCapMs',
      'cooldownStabilizationMs',
      'retryableCodes',
    ];
    for (const field of fields) {
      expect(dict[field], `missing field ${field}`).toBeDefined();
      expect(dict[field]?.meta?.volatile, `${field} not volatile`).toBe(true);
    }
    // 0.7.0:旧链字段已移除——schema 不再暴露这些键
    for (const field of [
      'fallbackChains',
      'roleChains',
      'maxRetries',
      'baseDelayMs',
      'maxDelayMs',
      'perTurn',
      'timeWindowEnabled',
      'timeWindowRules',
    ]) {
      expect(dict[field], `${field} should be removed`).toBeUndefined();
    }
  });
});

// ── 6. Config schema 国际化(desc i18n 映射)─────────────────────────

/**
 * 设置表单国际化的契约:所有字段描述都是 schemastery i18n 映射
 * `{ '': 英文默认, zh, en }`——宿主 settings.describe 以 form.toJSON() 原样
 * 下发该映射,前端按 dsh 语言配置(Host 偏好 → 浏览器 → en)解析。
 * `''` 键 = 默认文案:不识别映射的旧渲染端原样显示英文,行为零回归。
 */
describe('Config schema 国际化(desc i18n 映射)', () => {
  /** schemastery 节点里测试关心的最小形状。 */
  interface SchemaNode {
    meta?: { description?: unknown };
  }

  /** Config 顶层字段节点。 */
  function fieldOf(fieldName: string): SchemaNode | undefined {
    return (Config as unknown as { dict: Record<string, SchemaNode> }).dict?.[
      fieldName
    ];
  }

  /** 断言一个 description 是形态完整的三键映射,且默认文案 = 英文。 */
  function expectDescMap(raw: unknown, label: string): void {
    expect(raw, `${label} 应为对象`).toBeTypeOf('object');
    const map = raw as Record<string, unknown>;
    for (const key of ['', 'en', 'zh'] as const) {
      expect(
        typeof map[key],
        `${label}.${key === '' ? '""' : key} 应为 string`,
      ).toBe('string');
      expect(
        (map[key] as string).length,
        `${label}.${key === '' ? '""' : key} 应非空`,
      ).toBeGreaterThan(0);
    }
    // '' 默认文案 = 英文:旧渲染端(只认字符串描述)回退显示英文,零回归
    expect(map[''], `${label}."" 默认文案应与 en 一致`).toBe(map.en);
  }

  it("desc() helper 产出 {'': en, en, zh} 映射(默认文案为英文)", () => {
    const map = desc('Hello world', '你好世界');
    expect(map).toEqual({
      '': 'Hello world',
      en: 'Hello world',
      zh: '你好世界',
    });
  });

  it("每个 volatile 字段的 description 都是 {'', zh, en} 映射", () => {
    const fields = [
      'enabled',
      'groups',
      'cooldownEnabled',
      'cooldownMs',
      'quotaCooldownEnabled',
      'quotaCooldownMs',
      'cooldownCapMs',
      'cooldownBreakerEnabled',
      'cooldownBreakerCapMs',
      'cooldownStabilizationMs',
      'retryableCodes',
    ];
    for (const fieldName of fields) {
      const node = fieldOf(fieldName);
      expect(node, `missing field ${fieldName}`).toBeDefined();
      expectDescMap(node?.meta?.description, fieldName);
    }
  });

  it('groups 内层 Group / GroupMember 字段同样携带 i18n 描述映射', () => {
    const groupsNode = fieldOf('groups') as unknown as
      | {
          inner?: {
            dict?: Record<
              string,
              {
                meta?: { description?: unknown };
                inner?: { dict?: Record<string, SchemaNode> };
              }
            >;
          };
        }
      | undefined;
    const groupFields = groupsNode?.inner?.dict ?? {};
    for (const fieldName of ['name', 'displayName', 'description', 'members']) {
      expect(
        groupFields[fieldName],
        `missing group field ${fieldName}`,
      ).toBeDefined();
      expectDescMap(
        groupFields[fieldName]?.meta?.description,
        `groups.${fieldName}`,
      );
    }
    const memberFields = groupFields.members?.inner?.dict ?? {};
    for (const fieldName of [
      'provider',
      'model',
      'reasoningEffort',
      'maxTokens',
    ]) {
      expect(
        memberFields[fieldName],
        `missing group member field ${fieldName}`,
      ).toBeDefined();
      expectDescMap(
        memberFields[fieldName]?.meta?.description,
        `groups.members.${fieldName}`,
      );
    }
  });

  it('中文文案覆盖关键字段语义(可读性抽查)', () => {
    const enabled = fieldOf('enabled')?.meta?.description as Record<
      string,
      string
    >;
    expect(enabled.zh).toContain('路由组');
    const groups = fieldOf('groups')?.meta?.description as Record<
      string,
      string
    >;
    expect(groups.zh).toContain('provider');
    expect(groups.zh).toContain('成员');
    expect(groups.en.toLowerCase()).toContain('route group');
    const cooldownOn = fieldOf('cooldownEnabled')?.meta?.description as Record<
      string,
      string
    >;
    // 冷却跳过:失败模型短窗内不再作为起点,窗口期满恢复优先级
    expect(cooldownOn.zh).toContain('冷却');
    expect(cooldownOn.zh).toContain('优先级');
    expect(cooldownOn.en.toLowerCase()).toContain('cooldown');
    const cooldownMs = fieldOf('cooldownMs')?.meta?.description as Record<
      string,
      string
    >;
    expect(cooldownMs.zh).toContain('窗口');
    expect(cooldownMs.en.toLowerCase()).toContain('window');
  });

  it('description 映射可 JSON 序列化(settings.describe 的 form.toJSON 下发路径不炸)', () => {
    // 宿主 SettingsForms.describe 用 JSON.stringify(schema.toJSON()) 计算
    // revision 并下发;描述若含函数/循环会让该路径抛错——此断言防回归。
    const serialized = JSON.stringify(Config.toJSON());
    expect(typeof serialized).toBe('string');
    expect(serialized).toContain('路由组');
    expect(JSON.parse(serialized)).toBeTypeOf('object');
  });
});

describe('volatile 解包', () => {
  it('isVolatileLike 按 cosmokit 协议识别(全局 Symbol)', () => {
    const write = Symbol.for('cosmokit.volatile.write');
    const ref = { get: () => 1, [write]: () => {} };
    expect(isVolatileLike(ref)).toBe(true);
    expect(isVolatileLike({ get: () => 1 })).toBe(false);
    expect(isVolatileLike(null)).toBe(false);
    expect(isVolatileLike(42)).toBe(false);
  });

  it('unwrapVolatile 深度解包对象/数组里的引用', () => {
    const write = Symbol.for('cosmokit.volatile.write');
    const wrap = (value: unknown): unknown => ({
      get: () => value,
      [write]: () => {},
    });
    const input = {
      enabled: wrap(false),
      groups: wrap([
        wrap({
          name: 'g1',
          members: [wrap({ provider: 'a', model: 'x' })],
        }),
        { name: 'g2', members: [{ provider: 'b', model: 'y' }] },
      ]),
    };
    expect(unwrapVolatile(input)).toEqual({
      enabled: false,
      groups: [
        { name: 'g1', members: [{ provider: 'a', model: 'x' }] },
        { name: 'g2', members: [{ provider: 'b', model: 'y' }] },
      ],
    });
  });

  it('resolveConfig 接受 volatile 引用形态的配置(设置面板写入路径)', () => {
    const write = Symbol.for('cosmokit.volatile.write');
    const wrap = (value: unknown): unknown => ({
      get: () => value,
      [write]: () => {},
    });
    // 模拟 loader 把 volatile 字段投影给 apply() 的形态
    const resolved = resolveConfig({
      enabled: wrap(true),
      groups: wrap([
        wrap({
          name: '主力',
          members: [
            wrap({ provider: 'deepseek', model: 'deepseek-chat' }),
            { provider: 'openai', model: 'gpt-4o' },
          ],
        }),
      ]),
    });
    expect(resolved.enabled).toBe(true);
    expect(resolved.groups).toEqual([
      {
        name: '主力',
        displayName: '主力',
        description: '',
        members: [
          { provider: 'deepseek', model: 'deepseek-chat' },
          { provider: 'openai', model: 'gpt-4o' },
        ],
      },
    ]);
  });

  it('volatileField 无 volatile 方法时原样返回(守卫)', () => {
    const plain = { tag: 'plain' } as { tag: string; volatile?: unknown };
    expect(volatileField(plain)).toBe(plain);
  });
});

// ── 7. index.ts re-exports Config(避免 dsh settings UI 不渲染字段)──

describe('Config re-export from index.ts', () => {
  it('index.ts 显式 re-export Config(否则 dsh loader 读不到 schema)', () => {
    // 回归:`Config` 定义在 config.ts,但 dsh 加载器 import 的是
    // package.json `main` 指向的 src/index.ts。若 index.ts 不 re-export,
    // dsh-app-boot 的 collectConfigSchemas 拿不到 schema,configRef
    // 会变成 "#/$defs/unknownConfig",settings 面板不渲染本插件字段。
    expect(ConfigFromIndex).toBeDefined();
    expect(ConfigFromIndex).toBe(Config); // 与 config.ts 同一对象引用
  });
});
