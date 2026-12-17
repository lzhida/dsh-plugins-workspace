import { describe, expect, it, vi } from 'vitest';
import type {
  GenerateOptions,
  LlmFailure,
  LlmResolvedModelInfo,
  StreamChunk,
} from '@deepseek-ai/dsh-llm';

import type { Context } from '@deepseek-ai/cordis';
import { resolveConfig } from './config.ts';
import {
  MAX_GROUP_ROUTE_SESSIONS,
  createGroupAdapter,
  groupMemberOrder,
  normalizeErrorToFailure,
  type GroupAdapterDeps,
  type GroupRouteUsage,
} from './groups.ts';
import { apply } from './index.ts';
import { dayKeyOf, emptyUsage } from './observability.ts';
import type { BreakerEntry } from './state.ts';

// ── 公共 fixture ─────────────────────────────────────────────────────

interface MemberSpec {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

const member = (
  provider: string,
  model: string,
  reasoningEffort?: string,
): MemberSpec => ({
  provider,
  model,
  ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
});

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
const usageChunk = (): StreamChunk => ({
  type: 'usage',
  usage: { inputTokens: 3, outputTokens: 2 },
});

async function* yieldAll(
  chunks: readonly StreamChunk[],
): AsyncIterable<StreamChunk> {
  for (const chunk of chunks) yield chunk;
}
async function* throwBeforeYield(error: unknown): AsyncIterable<StreamChunk> {
  if (error === undefined) return;
  yield* [];
  throw error;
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
  groups: unknown[];
  config?: Record<string, unknown>;
  /** 按 'provider/model' 返回的元数据补充(缺省最小可用信息)。 */
  memberInfos?: Record<string, Record<string, unknown>>;
  /** 按 'provider/model' 指定流行为(缺省输出 'ok' + stop)。 */
  scripts?: Record<string, Script>;
  /** 按 'provider/model' 使 resolveModelInfo 失败。 */
  unresolvable?: readonly string[];
}

function harness(opts: HarnessOptions): {
  adapter: ReturnType<typeof createGroupAdapter>;
  cfg: ReturnType<typeof resolveConfig>;
  cooldowns: Map<string, number>;
  breakers: Map<string, BreakerEntry>;
  usage: ReturnType<typeof emptyUsage>;
  routes: Map<string, GroupRouteUsage>;
  calls: GenerateOptions[];
  logs: string[];
  flush: ReturnType<typeof vi.fn>;
  advance: (ms: number) => void;
  now: () => number;
  cell: (
    route: string,
  ) =>
    { attempts: number; failures: number; cooldownMarks: number } | undefined;
} {
  const cfg = resolveConfig({
    groups: opts.groups,
    ...(opts.config ?? {}),
  });
  const cooldowns = new Map<string, number>();
  const breakers = new Map<string, BreakerEntry>();
  const usage = emptyUsage();
  const routes = new Map<string, GroupRouteUsage>();
  const calls: GenerateOptions[] = [];
  const logs: string[] = [];
  const flush = vi.fn();
  let clock = Date.UTC(2026, 11, 16, 10, 0, 0);
  const llm = {
    resolveModelInfo: (
      provider: string,
      model: string,
    ): Promise<LlmResolvedModelInfo> => {
      const key = `${provider}/${model}`;
      if (opts.unresolvable?.includes(key)) {
        return Promise.reject(
          Object.assign(new Error(`no such model ${key}`), {
            code: 'UNKNOWN_MODEL',
          }),
        );
      }
      const extra = opts.memberInfos?.[key] ?? {};
      return Promise.resolve({
        provider,
        id: model,
        name: model,
        ...extra,
      } as LlmResolvedModelInfo);
    },
    stream: (options: GenerateOptions): AsyncIterable<StreamChunk> => {
      calls.push(options);
      const key = `${options.provider}/${options.model}`;
      const script = opts.scripts?.[key];
      if (script !== undefined) return script(options);
      return yieldAll([textChunk('ok'), finishStop()]);
    },
  };
  const deps: GroupAdapterDeps = {
    getConfig: () => cfg,
    llm,
    cooldowns,
    breakers,
    usage,
    scheduleFlush: flush,
    routes,
    now: () => clock,
    log: (message) => logs.push(message),
  };
  return {
    adapter: createGroupAdapter(deps),
    cfg,
    cooldowns,
    breakers,
    usage,
    routes,
    calls,
    logs,
    flush,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    cell: (route: string) => usage.days[dayKeyOf(new Date(clock))]?.[route],
  };
}

// ── 1. 错误归一 ─────────────────────────────────────────────────────

describe('dsh-llm-fallback route groups · normalizeErrorToFailure', () => {
  it('优先采用错误上携带的宿主 failure 快照', () => {
    const carried: LlmFailure = {
      code: 'RATE_LIMIT',
      message: 'slow down',
      status: 429,
    };
    const error = Object.assign(new Error('wrapper'), { failure: carried });
    expect(normalizeErrorToFailure(error)).toEqual(carried);
  });

  it('无快照时取 message 与自有 code,缺省 code 为 UNKNOWN', () => {
    expect(
      normalizeErrorToFailure(
        Object.assign(new Error('socket hang up'), { code: 'TRANSPORT' }),
      ),
    ).toEqual({ message: 'socket hang up', code: 'TRANSPORT' });
    expect(normalizeErrorToFailure(new Error('plain'))).toEqual({
      message: 'plain',
      code: 'UNKNOWN',
    });
    expect(normalizeErrorToFailure('string boom')).toEqual({
      message: 'string boom',
      code: 'UNKNOWN',
    });
    expect(normalizeErrorToFailure(undefined)).toEqual({
      message: 'LLM adapter failed',
      code: 'UNKNOWN',
    });
  });
});

// ── 2. 成员排序 ─────────────────────────────────────────────────────

describe('dsh-llm-fallback route groups · groupMemberOrder', () => {
  const cfg = resolveConfig({
    groups: [
      {
        name: 'main',
        members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')],
      },
    ],
  });
  const members = cfg.groups[0]?.members ?? [];
  const keys = (list: readonly MemberSpec[]): string[] =>
    list.map((item) => `${item.provider}/${item.model}`);

  it('冷却关闭 → 原配置顺序', () => {
    const order = groupMemberOrder(
      members,
      { cooldownEnabled: false, cooldownBreakerEnabled: true },
      new Map([['a/m1', Date.now() + 60_000]]),
      new Map(),
      0,
    );
    expect(keys(order)).toEqual(['a/m1', 'b/m2', 'c/m3']);
  });

  it('冷却开启 → 跳过仍在冷却期的成员', () => {
    const now = 1_000;
    const order = groupMemberOrder(
      members,
      { cooldownEnabled: true, cooldownBreakerEnabled: true },
      new Map([['a/m1', now + 60_000]]),
      new Map(),
      now,
    );
    expect(keys(order)).toEqual(['b/m2', 'c/m3']);
  });

  it('冷却开启且全部成员在冷却 → 降级回原序(仍全量尝试)', () => {
    const now = 1_000;
    const cooldowns = new Map([
      ['a/m1', now + 60_000],
      ['b/m2', now + 60_000],
      ['c/m3', now + 60_000],
    ]);
    const order = groupMemberOrder(
      members,
      { cooldownEnabled: true, cooldownBreakerEnabled: true },
      cooldowns,
      new Map(),
      now,
    );
    expect(keys(order)).toEqual(['a/m1', 'b/m2', 'c/m3']);
  });

  it('熔断观察期中的成员降到未观察期成员之后(组内保序)', () => {
    const now = 1_000;
    const breakers = new Map<string, BreakerEntry>([
      ['a/m1', { failures: 2, probationUntil: now + 60_000 }],
    ]);
    const order = groupMemberOrder(
      members,
      { cooldownEnabled: true, cooldownBreakerEnabled: true },
      new Map(),
      breakers,
      now,
    );
    expect(keys(order)).toEqual(['b/m2', 'c/m3', 'a/m1']);
  });

  it('熔断关闭 → 不按观察期重排', () => {
    const now = 1_000;
    const breakers = new Map<string, BreakerEntry>([
      ['a/m1', { failures: 2, probationUntil: now + 60_000 }],
    ]);
    const order = groupMemberOrder(
      members,
      { cooldownEnabled: true, cooldownBreakerEnabled: false },
      new Map(),
      breakers,
      now,
    );
    expect(keys(order)).toEqual(['a/m1', 'b/m2', 'c/m3']);
  });
});

// ── 3. 适配器元数据 ─────────────────────────────────────────────────

describe('dsh-llm-fallback route groups · 适配器元数据', () => {
  const groups = [
    {
      name: 'main',
      displayName: '主力',
      description: '描述',
      members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')],
    },
  ];

  it('providerInfo / 重试策略 / 图片原型方法满足宿主契约', () => {
    const { adapter } = harness({ groups });
    expect(adapter.providerInfo('main')).toEqual({
      id: 'main',
      name: '主力',
    });
    expect(adapter.providerRetryPolicy('main')).toBeUndefined();
    expect(adapter.imageRequestPricing('main', 'main')).toBeUndefined();
    const image = {
      attachmentId: 'att-1',
      mediaType: 'image/png',
      bytes: 1234,
      width: 100,
      height: 50,
      name: 'x.png',
    };
    expect(
      adapter.imageRequestTarget(
        'main',
        'main',
        image as unknown as Parameters<typeof adapter.imageRequestTarget>[2],
      ),
    ).toEqual({
      width: 100,
      height: 50,
      maxImageBytes: 1234,
      imageTargetBytes: 1234,
    });
  });

  it('listModels 每组即一个提供商:该 provider 下只有同名模型;未知 provider 返回空', async () => {
    const { adapter } = harness({ groups });
    const models = await adapter.listModels('main');
    expect(models).toEqual([
      {
        provider: 'main',
        id: 'main',
        name: '主力',
        description: '描述 · a/m1 → b/m2 → c/m3',
      },
    ]);
    expect(await adapter.listModels('nope')).toEqual([]);
  });

  it('多组各自为提供商:providerInfo/listModels 互相独立', async () => {
    const { adapter } = harness({
      groups: [
        groups[0],
        { name: '备份组', displayName: '', members: [member('c', 'm3')] },
      ],
    });
    expect(adapter.providerInfo('备份组')).toEqual({
      id: '备份组',
      name: '备份组',
    });
    expect(await adapter.listModels('备份组')).toEqual([
      { provider: '备份组', id: '备份组', name: '备份组', description: 'c/m3' },
    ]);
    expect(await adapter.listModels('main')).toHaveLength(1);
  });

  it('resolveModel 合并成员元数据:并集 reasoning、一致能力才声明、不声明默认值', async () => {
    const { adapter, cfg } = harness({
      groups,
      unresolvable: ['c/m3'],
      memberInfos: {
        'a/m1': {
          context: { contextWindow: 100_000 },
          inputModalities: ['text', 'image'],
          defaultMaxTokens: 4096,
          systemPromptUpdate: 'in-history',
          toolUpdate: 'in-history',
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'high',
          },
        },
        'b/m2': {
          systemPromptUpdate: 'in-history',
          toolUpdate: 'addition-only',
          reasoning: {
            efforts: [{ id: 'medium', name: 'Medium' }],
            defaultEffort: 'medium',
          },
        },
      },
    });
    const info = await adapter.resolveModel('main', 'main');
    expect(cfg.groups[0]?.name).toBe('main');
    expect(info.provider).toBe('main');
    expect(info.id).toBe('main');
    expect(info.name).toBe('主力');
    expect(info.context).toEqual({ contextWindow: 100_000 });
    expect(info.inputModalities).toEqual(['text', 'image']);
    expect(info.reasoning).toEqual({
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
        { id: 'medium', name: 'Medium' },
      ],
    });
    expect(info.reasoning?.defaultEffort).toBeUndefined();
    expect(info.systemPromptUpdate).toBe('in-history');
    // 成员不一致 → 不声明(宿主按保守路径处理)
    expect(info.toolUpdate).toBeUndefined();
    expect(info.defaultMaxTokens).toBeUndefined();
  });

  it('成员元数据全部解析失败 → 抛 UNKNOWN_MODEL 并列出各成员原因', async () => {
    const { adapter } = harness({
      groups,
      unresolvable: ['a/m1', 'b/m2', 'c/m3'],
    });
    await expect(adapter.resolveModel('main', 'main')).rejects.toMatchObject({
      code: 'UNKNOWN_MODEL',
    });
    await expect(adapter.resolveModel('main', 'main')).rejects.toThrow(
      /a\/m1: no such model a\/m1/,
    );
  });

  it('未知 provider 或组内不存在的模型 id → 抛 UNKNOWN_MODEL', async () => {
    const { adapter } = harness({ groups });
    await expect(adapter.resolveModel('nope', 'nope')).rejects.toMatchObject({
      code: 'UNKNOWN_MODEL',
    });
    await expect(adapter.resolveModel('nope', 'nope')).rejects.toThrow(
      /route group provider not found: nope/,
    );
    await expect(adapter.resolveModel('main', 'main2')).rejects.toMatchObject({
      code: 'UNKNOWN_MODEL',
    });
    await expect(adapter.resolveModel('main', 'main2')).rejects.toThrow(
      /has no model "main2"/,
    );
  });

  it('signal 已中止时 resolveModel 不吞掉成员解析错误', async () => {
    const controller = new AbortController();
    controller.abort();
    const groupsLocal = [{ name: 'main', members: [member('a', 'm1')] }];
    const { adapter } = harness({
      groups: groupsLocal,
      unresolvable: ['a/m1'],
    });
    await expect(
      adapter.resolveModel('main', 'main', controller.signal),
    ).rejects.toThrow(/no such model a\/m1/);
  });

  it('prepareCall 返回 resolveModel 的结果与 stream 分发函数', async () => {
    const { adapter } = harness({
      groups: [{ name: 'main', members: [member('a', 'm1')] }],
    });
    const call = await adapter.prepareCall('main', 'main');
    expect(call.model.id).toBe('main');
    expect(call.model.provider).toBe('main');
    const chunks = await collect(call.stream(optionsOf()));
    expect(chunks.map((c) => c.type)).toEqual(['text-delta', 'finish']);
  });
});

// ── 4. 流式请求内切换 ───────────────────────────────────────────────

describe('dsh-llm-fallback route groups · 流式切换', () => {
  const twoMembers = [
    { name: 'main', members: [member('a', 'm1'), member('b', 'm2')] },
  ];

  it('首个成员未输出内容即白名单失败 → 无感切到下一成员,输出只含成功成员的内容', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          yieldAll([
            finishError({ code: 'RATE_LIMIT', message: '429 too many' }),
          ]),
        'b/m2': () => yieldAll([textChunk('hello'), finishStop()]),
      },
    });
    const chunks = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-1' })),
    );
    expect(chunks).toEqual([textChunk('hello'), finishStop()]);
    expect(h.calls.map((c) => `${c.provider}/${c.model}`)).toEqual([
      'a/m1',
      'b/m2',
    ]);
    expect(h.logs.some((line) => line.includes('switching to b/m2'))).toBe(
      true,
    );
    expect(h.routes.get('sess-1')).toMatchObject({
      group: 'main',
      member: 'b/m2',
    });
    // 共享冷却/观测/落盘:失败成员被冷却并计数,尝试次数按成员计
    expect(h.cooldowns.get('a/m1')).toBeGreaterThan(h.now());
    expect(h.cell('a/m1')?.failures).toBe(1);
    expect(h.cell('a/m1')?.attempts).toBe(1);
    expect(h.cell('b/m2')?.attempts).toBe(1);
    expect(h.flush).toHaveBeenCalled();
  });

  it('首个成员直接成功 → 不切换,记录该成员为会话实际路由', async () => {
    const h = harness({ groups: twoMembers });
    const chunks = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-2' })),
    );
    expect(chunks).toEqual([textChunk('ok'), finishStop()]);
    expect(h.calls).toHaveLength(1);
    expect(h.routes.get('sess-2')).toMatchObject({
      group: 'main',
      member: 'a/m1',
    });
    expect(h.logs).toEqual([]);
  });

  it('非白名单失败 → 不切换,原样返回 error finish', async () => {
    const failure: LlmFailure = { code: 'AUTH_ERROR', message: 'bad key' };
    const h = harness({
      groups: twoMembers,
      scripts: { 'a/m1': () => yieldAll([finishError(failure)]) },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([finishError(failure)]);
    expect(h.calls).toHaveLength(1);
    expect(h.logs.some((line) => line.includes('not switching'))).toBe(true);
    expect(h.routes.size).toBe(0);
    // 失败仍计入观测/冷却(与旧链口径一致)
    expect(h.cell('a/m1')?.failures).toBe(1);
    expect(h.cooldowns.get('a/m1')).toBeGreaterThan(h.now());
  });

  it('已输出内容后失败 → 不切换(半截输出不可回滚),原样透传失败', async () => {
    const failure: LlmFailure = { code: 'RATE_LIMIT', message: 'late 429' };
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () => yieldAll([textChunk('partial'), finishError(failure)]),
      },
    });
    const chunks = await collect(
      h.adapter.stream(optionsOf({ sessionId: 'sess-3' })),
    );
    expect(chunks).toEqual([textChunk('partial'), finishError(failure)]);
    expect(h.calls).toHaveLength(1);
    expect(
      h.logs.some((line) => line.includes('failed after response start')),
    ).toBe(true);
    expect(h.routes.has('sess-3')).toBe(false);
  });

  it('全部成员失败 → 返回最后一个失败作为终态 error finish', async () => {
    const last: LlmFailure = { code: 'SERVER', message: '502' };
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          yieldAll([finishError({ code: 'RATE_LIMIT', message: '429' })]),
        'b/m2': () => yieldAll([finishError(last)]),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([finishError(last)]);
    expect(h.calls.map((c) => `${c.provider}/${c.model}`)).toEqual([
      'a/m1',
      'b/m2',
    ]);
    expect(h.logs.some((line) => line.includes('all members failed'))).toBe(
      true,
    );
    expect(h.cooldowns.get('a/m1')).toBeGreaterThan(h.now());
    expect(h.cooldowns.get('b/m2')).toBeGreaterThan(h.now());
  });

  it('未输出内容且内层流无 finish 结束 → 合成 EMPTY_RESPONSE 并切换下一成员', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () => yieldAll([]),
        'b/m2': () => yieldAll([textChunk('second'), finishStop()]),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([textChunk('second'), finishStop()]);
    expect(h.calls).toHaveLength(2);
    expect(h.logs.some((line) => line.includes('EMPTY_RESPONSE'))).toBe(true);
  });

  it('已输出内容但内层流无 finish 结束 → 不切换,以 EMPTY_RESPONSE error finish 收尾', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () => yieldAll([textChunk('partial')]),
        'b/m2': () => yieldAll([textChunk('should-not-run'), finishStop()]),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual(textChunk('partial'));
    expect(chunks[1]).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } },
    });
    expect(h.calls).toHaveLength(1);
  });

  it('usage chunk 在内层流中先于失败到达时随失败丢弃,不泄漏给外层', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          yieldAll([
            usageChunk(),
            finishError({ code: 'RATE_LIMIT', message: '429' }),
          ]),
        'b/m2': () => yieldAll([usageChunk(), textChunk('ok'), finishStop()]),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([usageChunk(), textChunk('ok'), finishStop()]);
  });

  it('内层抛出的可重试错误(无 finish)→ 归一后切换;返回成员的输出', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          throwBeforeYield(
            Object.assign(new Error('socket hang up'), { code: 'TRANSPORT' }),
          ),
        'b/m2': () => yieldAll([textChunk('ok'), finishStop()]),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([textChunk('ok'), finishStop()]);
    expect(h.calls).toHaveLength(2);
    expect(h.logs.some((line) => line.includes('TRANSPORT'))).toBe(true);
  });

  it('内层抛出的非白名单错误 → 不切换,归一为 error finish', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          throwBeforeYield(
            Object.assign(new Error('bad key'), { code: 'AUTH_ERROR' }),
          ),
      },
    });
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'AUTH_ERROR', message: 'bad key' },
      },
    });
    expect(h.calls).toHaveLength(1);
  });

  it('已输出内容后内层抛出可重试错误 → 直接向上抛出(不包装、不切换)', async () => {
    const thrown = Object.assign(new Error('reset by peer'), {
      code: 'TRANSPORT',
    });
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          (async function* (): AsyncIterable<StreamChunk> {
            yield textChunk('partial');
            throw thrown;
          })(),
      },
    });
    const seen: StreamChunk[] = [];
    let caught: unknown;
    try {
      for await (const chunk of h.adapter.stream(optionsOf())) {
        seen.push(chunk);
      }
    } catch (err) {
      caught = err;
    }
    expect(seen).toEqual([textChunk('partial')]);
    expect(caught).toBe(thrown);
    expect(h.calls).toHaveLength(1);
  });

  it('请求 signal 已中止 → 直接返回 aborted finish,不尝试任何成员', async () => {
    const h = harness({ groups: twoMembers });
    const controller = new AbortController();
    controller.abort();
    const chunks = await collect(
      h.adapter.stream(optionsOf({ signal: controller.signal })),
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      type: 'finish',
      reason: { kind: 'aborted', failure: { code: 'ABORTED' } },
    });
    expect(h.calls).toHaveLength(0);
  });

  it('流中 signal 中止(内层抛错)→ 返回 aborted finish 而非切换', async () => {
    const controller = new AbortController();
    const h = harness({
      groups: twoMembers,
      scripts: {
        'a/m1': () =>
          (async function* (): AsyncIterable<StreamChunk> {
            yield textChunk('partial');
            controller.abort();
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          })(),
      },
    });
    const chunks = await collect(
      h.adapter.stream(optionsOf({ signal: controller.signal })),
    );
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toEqual(textChunk('partial'));
    expect(chunks[1]).toMatchObject({
      type: 'finish',
      reason: { kind: 'aborted', failure: { code: 'ABORTED' } },
    });
    expect(h.calls).toHaveLength(1);
  });

  it('未知组 provider → 返回 UNKNOWN_MODEL 的 error finish', async () => {
    const h = harness({
      groups: [{ name: 'main', members: [member('a', 'm1')] }],
    });
    const unknown = await collect(
      h.adapter.stream(optionsOf({ provider: 'nope', model: 'nope' })),
    );
    expect(unknown).toEqual([
      finishError({
        message: 'route group provider not found: nope',
        code: 'UNKNOWN_MODEL',
      }),
    ]);
    expect(h.calls).toHaveLength(0);
  });

  it('空成员组(配置层已拒绝,适配器兜底)→ 返回 UNKNOWN_MODEL 的 error finish', async () => {
    const cfg = resolveConfig({
      groups: [{ name: 'main', members: [member('a', 'm1')] }],
    });
    const cfgWithEmpty = {
      ...cfg,
      groups: [
        { name: 'empty', displayName: '', description: '', members: [] },
      ],
    };
    const routes = new Map<string, GroupRouteUsage>();
    const adapter = createGroupAdapter({
      getConfig: () => cfgWithEmpty,
      llm: {
        resolveModelInfo: () => Promise.reject(new Error('unused')),
        stream: () => yieldAll([]),
      },
      cooldowns: new Map(),
      breakers: new Map(),
      usage: emptyUsage(),
      scheduleFlush: () => {},
      routes,
      log: () => {},
    });
    const empty = await collect(
      adapter.stream(optionsOf({ provider: 'empty', model: 'empty' })),
    );
    expect(empty).toMatchObject([
      {
        type: 'finish',
        reason: { kind: 'error', failure: { code: 'UNKNOWN_MODEL' } },
      },
    ]);
  });

  it('成员级 reasoningEffort 覆盖会话选择;未配置成员沿用会话力度', async () => {
    const h = harness({
      groups: [
        {
          name: 'main',
          members: [member('a', 'm1', 'high'), member('b', 'm2')],
        },
      ],
      scripts: {
        'a/m1': () =>
          yieldAll([finishError({ code: 'RATE_LIMIT', message: '429' })]),
        'b/m2': () => yieldAll([textChunk('ok'), finishStop()]),
      },
    });
    await collect(h.adapter.stream(optionsOf({ reasoningEffort: 'low' })));
    const first = h.calls[0] as unknown as Record<string, unknown>;
    const second = h.calls[1] as unknown as Record<string, unknown>;
    expect(first.provider).toBe('a');
    expect(first.model).toBe('m1');
    expect(first.reasoningEffort).toBe('high');
    expect(second.provider).toBe('b');
    expect(second.model).toBe('m2');
    expect(second.reasoningEffort).toBe('low');
  });

  it('冷却期内的成员被跳过;冷却关闭时不写冷却表', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'b/m2': () => yieldAll([textChunk('b'), finishStop()]),
      },
    });
    h.cooldowns.set('a/m1', h.now() + 60_000);
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toEqual([textChunk('b'), finishStop()]);
    expect(h.calls.map((c) => `${c.provider}/${c.model}`)).toEqual(['b/m2']);

    const off = harness({
      groups: twoMembers,
      config: { cooldownEnabled: false },
      scripts: {
        'a/m1': () =>
          yieldAll([finishError({ code: 'RATE_LIMIT', message: '429' })]),
        'b/m2': () => yieldAll([textChunk('ok'), finishStop()]),
      },
    });
    await collect(off.adapter.stream(optionsOf()));
    expect(off.cooldowns.size).toBe(0);
    expect(off.calls).toHaveLength(2);
  });

  it('冷却中的成员不计入「全部成员在冷却 → 回退原序」之外的尝试', async () => {
    const h = harness({
      groups: twoMembers,
      scripts: {
        'b/m2': () =>
          yieldAll([finishError({ code: 'SERVER', message: '502' })]),
      },
    });
    h.cooldowns.set('a/m1', h.now() + 60_000);
    const chunks = await collect(h.adapter.stream(optionsOf()));
    expect(chunks).toMatchObject([
      {
        type: 'finish',
        reason: { kind: 'error', failure: { code: 'SERVER' } },
      },
    ]);
    expect(h.calls.map((c) => `${c.provider}/${c.model}`)).toEqual(['b/m2']);
  });

  it('sessionId 缺省时不记路由;路由表按会话有界 LRU(超过上限淘汰最旧)', async () => {
    const h = harness({
      groups: [{ name: 'main', members: [member('a', 'm1')] }],
    });
    await collect(h.adapter.stream(optionsOf()));
    expect(h.routes.size).toBe(0);
    for (let i = 0; i <= MAX_GROUP_ROUTE_SESSIONS; i += 1) {
      await collect(h.adapter.stream(optionsOf({ sessionId: `sess-${i}` })));
    }
    expect(h.routes.size).toBe(MAX_GROUP_ROUTE_SESSIONS);
    expect(h.routes.has('sess-0')).toBe(false);
    expect(h.routes.has(`sess-${MAX_GROUP_ROUTE_SESSIONS}`)).toBe(true);
  });
});

// ── 5. 与 index.ts 的接线(apply 注册/释放适配器)────────────────────

describe('dsh-llm-fallback route groups · apply 接线', () => {
  interface Registered {
    providers: string[];
    adapter: ReturnType<typeof createGroupAdapter>;
    dispose: ReturnType<typeof vi.fn>;
    replace: ReturnType<typeof vi.fn<(next: string[]) => void>>;
  }

  function stubCtx(): {
    ctx: Context;
    listeners: Array<{
      event: string;
      listener: (...args: unknown[]) => unknown;
    }>;
    registered: Registered[];
    emits: Array<[string, ...unknown[]]>;
    cleanups: Array<() => void>;
  } {
    const listeners: Array<{
      event: string;
      listener: (...args: unknown[]) => unknown;
    }> = [];
    const registered: Registered[] = [];
    const emits: Array<[string, ...unknown[]]> = [];
    const cleanups: Array<() => void> = [];
    const ctx = {
      effect(fn: () => unknown): void {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup as () => void);
      },
      systemPrompt: {
        section(s: unknown): () => void {
          return () => {
            void s;
          };
        },
      },
      on(
        event: string,
        listener: (...args: unknown[]) => unknown,
      ): () => boolean {
        listeners.push({ event, listener });
        return () => true;
      },
      inject(): void {},
      emit(event: string, ...args: unknown[]): void {
        emits.push([event, ...args]);
      },
      llm: {
        registerAdapter(
          providers: string[],
          adapter: Registered['adapter'],
        ): (() => void) & { replace(next: string[]): void } {
          const dispose = vi.fn();
          const record: Registered = {
            providers: [...providers],
            adapter,
            dispose,
            replace: vi.fn(),
          };
          record.replace.mockImplementation((next: string[]) => {
            record.providers = [...next];
          });
          registered.push(record);
          return Object.assign(dispose, { replace: record.replace });
        },
        stream(): AsyncIterable<StreamChunk> {
          return yieldAll([finishStop()]);
        },
        resolveModelInfo(
          provider: string,
          model: string,
        ): Promise<LlmResolvedModelInfo> {
          return Promise.resolve({ provider, id: model, name: model });
        },
      },
    } as unknown as Context;
    return { ctx, listeners, registered, emits, cleanups };
  }

  const rawGroup = {
    name: 'main',
    displayName: '主力',
    members: [member('a', 'm1'), member('b', 'm2')],
  };

  it('配置了路由组 → 每个组名作为一个提供商注册一次适配器并广播模型目录更新', () => {
    const { ctx, registered, emits } = stubCtx();
    apply(ctx, {
      groups: [rawGroup, { name: '备份组', members: [member('c', 'm3')] }],
    });
    expect(registered).toHaveLength(1);
    expect(registered[0]?.providers).toEqual(['main', '备份组']);
    expect(emits).toContainEqual(['llm/models-updated', 'main']);
    expect(emits).toContainEqual(['llm/models-updated', '备份组']);
  });

  it('未配置路由组或 disabled → 不注册组适配器(旧链空/非空都不受影响)', () => {
    const a = stubCtx();
    apply(a.ctx, {});
    expect(a.registered).toHaveLength(0);

    const b = stubCtx();
    apply(b.ctx, { enabled: false, groups: [rawGroup] });
    expect(b.registered).toHaveLength(0);
  });

  it('路由组 + 旧回退链共存 → 组适配器注册且旧链监听器也照常挂载', () => {
    const { ctx, registered, listeners } = stubCtx();
    apply(ctx, {
      fallbackChains: ['deepseek/deepseek-chat'],
      groups: [rawGroup],
    });
    expect(registered).toHaveLength(1);
    const events = listeners.map((l) => l.event);
    expect(events).toContain('agent/request');
    expect(events).toContain('agent/request-error');
    expect(events).toContain('loader/volatile-update');
  });

  it('仅路由组(旧链空)→ 不挂旧链请求监听器,但挂配置同步监听器', () => {
    const { ctx, listeners } = stubCtx();
    apply(ctx, { groups: [rawGroup] });
    const events = listeners.map((l) => l.event);
    expect(events.filter((e) => e.startsWith('agent/'))).toHaveLength(0);
    expect(events).toEqual(['loader/volatile-update']);
  });

  it('volatile 配置变更(热更新)→ 增删组用 replace 热更新提供商集合,清空即释放', () => {
    const { ctx, listeners, registered, emits } = stubCtx();
    const config: Record<string, unknown> = { groups: [] };
    apply(ctx, config);
    expect(registered).toHaveLength(0);
    const volatileListener = listeners.find(
      (l) => l.event === 'loader/volatile-update',
    )?.listener;
    expect(volatileListener).toBeDefined();

    // 新增路由组 → 注册并提供 provider main
    config.groups = [rawGroup];
    volatileListener?.();
    expect(registered).toHaveLength(1);
    expect(registered[0]?.providers).toEqual(['main']);
    expect(emits).toContainEqual(['llm/models-updated', 'main']);

    // 再次保存(仍非空、已注册且相同)→ 幂等,不 replace 不重复注册
    volatileListener?.();
    expect(registered).toHaveLength(1);
    expect(registered[0]?.replace).not.toHaveBeenCalled();

    // 改名/新增 → replace 原子替换集合,新旧提供商都广播刷新
    config.groups = [
      rawGroup,
      { name: '备份组', members: [member('c', 'm3')] },
    ];
    volatileListener?.();
    expect(registered[0]?.replace).toHaveBeenCalledWith(['main', '备份组']);
    expect(registered[0]?.providers).toEqual(['main', '备份组']);
    expect(emits).toContainEqual(['llm/models-updated', '备份组']);

    // 清空路由组 → 释放适配器,旧提供商广播刷新
    config.groups = [];
    volatileListener?.();
    expect(registered[0]?.dispose).toHaveBeenCalledTimes(1);
    expect(emits).toContainEqual(['llm/models-updated', '备份组']);
  });

  it('插件卸载 cleanup 释放组适配器', () => {
    const { ctx, registered, cleanups } = stubCtx();
    apply(ctx, { groups: [rawGroup] });
    for (const cleanup of cleanups) cleanup();
    expect(registered[0]?.dispose).toHaveBeenCalled();
  });

  it('组请求(provider=组名)旧链 agent/request 监听器原样透传,不介入', async () => {
    const { ctx, listeners } = stubCtx();
    apply(ctx, {
      fallbackChains: ['deepseek/deepseek-chat'],
      groups: [rawGroup],
    });
    const onRequest = listeners.find(
      (l) => l.event === 'agent/request',
    )?.listener;
    expect(onRequest).toBeDefined();
    const seed = { provider: 'main', model: 'main' };
    const next = vi.fn(async () => ({ ...seed }));
    const result = await onRequest?.(
      { agent: { session: { id: 's1' } }, turn: 0, step: 0 },
      next,
    );
    expect(result).toEqual(seed);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('组请求(provider=组名)旧链 agent/request-error 监听器原样透传决策', async () => {
    const { ctx, listeners } = stubCtx();
    apply(ctx, {
      fallbackChains: ['deepseek/deepseek-chat'],
      groups: [rawGroup],
    });
    const onError = listeners.find(
      (l) => l.event === 'agent/request-error',
    )?.listener;
    expect(onError).toBeDefined();
    const decision = { action: 'retry' };
    const next = vi.fn(async () => decision);
    const payload = {
      provider: 'main',
      agent: { session: { id: 's1' } },
      turn: 0,
      step: 0,
      failure: { code: 'RATE_LIMIT', message: '429' },
    };
    const result = await onError?.(payload, next);
    expect(result).toBe(decision);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
