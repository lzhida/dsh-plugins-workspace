import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from './index.ts';
import {
  type UsageStats,
  KEEP_DAYS,
  MAX_RECENT,
  buildUsageSnapshot,
  bumpAttempt,
  bumpCooldownMark,
  bumpFailure,
  bumpSwitch,
  dayKeyOf,
  emptyUsage,
  loadUsageFile,
  persistUsageFile,
  pruneUsage,
} from './observability.ts';

describe('observability(切换可观测性)', () => {
  describe('dayKeyOf(本地日期键)', () => {
    it('格式化为 YYYY-MM-DD 且月份/日期补零', () => {
      expect(dayKeyOf(new Date(2026, 0, 5))).toBe('2026-01-05');
      expect(dayKeyOf(new Date(2026, 10, 19))).toBe('2026-11-19');
    });
  });

  describe('bump 系列(按天×成员路由累加)', () => {
    it('同一路由同日累加,不同路由/日期互不串扰', () => {
      const stats = emptyUsage();
      bumpAttempt(stats, '2026-11-19', 'a/x');
      bumpAttempt(stats, '2026-11-19', 'a/x');
      bumpFailure(stats, '2026-11-19', 'a/x');
      bumpSwitch(stats, '2026-11-19', 'b/y');
      bumpCooldownMark(stats, '2026-11-18', 'a/x');
      expect(stats.days['2026-11-19']?.['a/x']).toEqual({
        attempts: 2,
        failures: 1,
        cooldownMarks: 0,
        switches: 0,
      });
      expect(stats.days['2026-11-19']?.['b/y']?.switches).toBe(1);
      expect(stats.days['2026-11-18']?.['a/x']?.cooldownMarks).toBe(1);
    });

    it('磁盘上的损坏桶(字段缺失)在累加时重置为零值桶', () => {
      const stats: UsageStats = {
        version: 1,
        days: {
          '2026-11-19': {
            'a/x': { attempts: 'oops' } as unknown as never,
          },
        },
      };
      bumpAttempt(stats, '2026-11-19', 'a/x');
      expect(stats.days['2026-11-19']?.['a/x']).toEqual({
        attempts: 1,
        failures: 0,
        cooldownMarks: 0,
        switches: 0,
      });
    });
  });

  describe('pruneUsage(保留窗口)', () => {
    it('删除窗口外的日期,窗口内与当天保留,并报告是否发生删除', () => {
      const stats = emptyUsage();
      stats.days['2026-11-01'] = {};
      stats.days['2026-11-05'] = {};
      stats.days['2026-11-06'] = {};
      stats.days['2026-11-19'] = {};
      // 今天 11-19,保留 14 天 → 窗口起点 11-06(含当天共 14 个自然日),
      // 11-01 / 11-05 应删,11-06 边界日与 11-19 应保留。
      expect(pruneUsage(stats, '2026-11-19')).toBe(true);
      expect(stats.days['2026-11-01']).toBeUndefined();
      expect(stats.days['2026-11-05']).toBeUndefined();
      expect(stats.days['2026-11-06']).toBeDefined();
      expect(stats.days['2026-11-19']).toBeDefined();
      // 再跑一遍:无事可删。
      expect(pruneUsage(stats, '2026-11-19')).toBe(false);
    });

    it('非法日期键直接返回 false 不动数据', () => {
      const stats = emptyUsage();
      stats.days['2026-11-19'] = {};
      expect(pruneUsage(stats, 'not-a-date')).toBe(false);
      expect(stats.days['2026-11-19']).toBeDefined();
    });

    it('默认保留窗口为 14 天', () => {
      expect(KEEP_DAYS).toBe(14);
    });
  });

  describe('loadUsageFile / persistUsageFile(落盘往返)', () => {
    let dir: string;
    let file: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'llmfb-obs-'));
      file = join(dir, 'usage.json');
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('persist 后 load 原样恢复', () => {
      const stats = emptyUsage();
      bumpSwitch(stats, '2026-11-19', 'a/x');
      bumpAttempt(stats, '2026-11-19', 'a/x');
      persistUsageFile(file, stats);
      const loaded = loadUsageFile(file);
      expect(loaded.version).toBe(1);
      expect(loaded.days['2026-11-19']?.['a/x']).toEqual({
        attempts: 1,
        failures: 0,
        cooldownMarks: 0,
        switches: 1,
      });
    });

    it('缺文件/坏 JSON/版本不对/缺 days 都回落空表,绝不抛', () => {
      expect(loadUsageFile(join(dir, 'missing.json'))).toEqual(emptyUsage());
      writeFileSync(file, '{ not json');
      expect(loadUsageFile(file)).toEqual(emptyUsage());
      writeFileSync(file, JSON.stringify({ version: 2, days: {} }));
      expect(loadUsageFile(file)).toEqual(emptyUsage());
      writeFileSync(file, JSON.stringify({ version: 1 }));
      expect(loadUsageFile(file)).toEqual(emptyUsage());
    });

    it('persist 在不存在的目录下自动建目录', () => {
      const nested = join(dir, 'deep', 'dir', 'usage.json');
      persistUsageFile(nested, emptyUsage());
      expect(loadUsageFile(nested)).toEqual(emptyUsage());
    });
  });

  describe('buildUsageSnapshot(面板快照)', () => {
    it('成员按 switches+failures 降序,totals 为合计,零活动成员不出现', () => {
      const stats = emptyUsage();
      bumpSwitch(stats, '2026-11-19', 'quiet/a');
      bumpSwitch(stats, '2026-11-19', 'busy/b');
      bumpFailure(stats, '2026-11-19', 'busy/b');
      bumpFailure(stats, '2026-11-19', 'busy/b');
      bumpSwitch(stats, '2026-11-19', 'busy/b');
      bumpSwitch(stats, '2026-11-19', 'mid/c');
      bumpFailure(stats, '2026-11-19', 'mid/c');
      const snap = buildUsageSnapshot(stats, '2026-11-19', []);
      expect(snap.day).toBe('2026-11-19');
      expect(snap.candidates.map((c) => c.route)).toEqual([
        'busy/b',
        'mid/c',
        'quiet/a',
      ]);
      expect(snap.totals).toEqual({
        attempts: 0,
        failures: 3,
        cooldownMarks: 0,
        switches: 4,
      });
    });

    it('空表给出零值快照;recent 按传入顺序截断到 MAX_RECENT', () => {
      const snap = buildUsageSnapshot(emptyUsage(), '2026-11-19', []);
      expect(snap.totals).toEqual({
        attempts: 0,
        failures: 0,
        cooldownMarks: 0,
        switches: 0,
      });
      expect(snap.candidates).toEqual([]);
      expect(snap.recent).toEqual([]);
      const recent = Array.from({ length: MAX_RECENT + 5 }, (_, i) => ({
        at: i,
        group: 'g',
        from: 'a',
        to: 'b',
        reason: 'RATE_LIMIT',
      }));
      expect(
        buildUsageSnapshot(emptyUsage(), '2026-11-19', recent).recent,
      ).toHaveLength(MAX_RECENT);
    });
  });
});

// ── apply 集成:路由组接线 + 状态路由 ─────────────────────────────────

/** 适配器注册记录(真实 registerAdapter 返回可 dispose 且带 replace 的句柄)。 */
interface AdapterRegistration {
  providers: string[];
  adapter: unknown;
}

/** 状态路由 payload 形状(只断言用到的字段)。 */
interface StatusPayload {
  ok: boolean;
  value: {
    day: string;
    totals: {
      attempts: number;
      failures: number;
      cooldownMarks: number;
      switches: number;
    };
    candidates: Array<{ route: string }>;
    recent: Array<{ group: string; from: string; to: string; reason: string }>;
    cooldowns: Array<{ route: string; untilMs: number; source?: string }>;
    groups: Array<{
      name: string;
      members: Array<{
        provider: string;
        model: string;
        reasoningEffort?: string;
        maxTokens?: number;
        cooling: boolean;
      }>;
    }>;
    groupRoutes: Array<{
      sessionId: string;
      group: string;
      member: string;
      switches: number;
    }>;
  };
}

type RouteHandler = (
  req: { url?: string },
  res: {
    writeHead: (status: number, headers: Record<string, string>) => void;
    end: (body?: string) => void;
  },
) => void;

/** 状态路由假体:register 记录路由并返回注销函数。 */
interface WebServerStub {
  register(route: {
    kind: string;
    path: string;
    handler: RouteHandler;
  }): () => void;
}

/** 两成员测试组;prov-a/m1 由注入的 stream 假体决定成败。 */
const GROUP_CONFIG = {
  enabled: true,
  groups: [
    {
      name: 'g-a',
      description: '测试组',
      members: [
        { provider: 'prov-a', model: 'm1' },
        {
          provider: 'prov-b',
          model: 'm2',
          reasoningEffort: 'high',
          maxTokens: 4096,
        },
      ],
    },
  ],
};

/** 立即抛可重试错误的嵌套流假体。 */
function failingStream(): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]: () =>
      // eslint-disable-next-line require-yield -- 假体语义就是「立即 throw」,无产出
      (async function* () {
        throw Object.assign(new Error('boom'), { code: 'RATE_LIMIT' });
      })(),
  };
}

/** 立即产出内容块并正常 finish 的嵌套流假体。 */
function okStream(): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'block-start', index: 0 };
      yield { type: 'text-delta', delta: 'ok' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}

/** 最小 ctx 假体:记录 effect cleanup / section / 事件 / 路由 / 适配器。 */
function stubCtx(options: {
  stream: (opt: unknown) => AsyncIterable<unknown>;
}): {
  ctx: Context;
  cleanups: Array<() => void>;
  sections: unknown[];
  listeners: Array<{ event: string; listener: () => void }>;
  emits: Array<[string, unknown]>;
  routes: Array<{ kind: string; path: string; handler: RouteHandler }>;
  adapters: AdapterRegistration[];
} {
  const cleanups: Array<() => void> = [];
  const sections: unknown[] = [];
  const listeners: Array<{ event: string; listener: () => void }> = [];
  const emits: Array<[string, unknown]> = [];
  const routes: Array<{ kind: string; path: string; handler: RouteHandler }> =
    [];
  const adapters: AdapterRegistration[] = [];
  const ctx = {
    effect(fn: () => (() => void) | void): void {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    systemPrompt: {
      section(content: unknown): () => void {
        sections.push(content);
        return () => {};
      },
    },
    on(event: string, listener: () => void): () => void {
      listeners.push({ event, listener });
      return () => {};
    },
    emit(event: string, arg: unknown): void {
      emits.push([event, arg]);
    },
    inject(
      _deps: readonly string[],
      cb: (sub: { webServer: WebServerStub }) => void,
    ): void {
      cb({
        webServer: {
          register(route: {
            kind: string;
            path: string;
            handler: RouteHandler;
          }): () => void {
            routes.push(route);
            return () => {};
          },
        },
      });
    },
    llm: {
      registerAdapter(
        providers: readonly string[],
        adapter: unknown,
      ): { (): void; replace: (next: readonly string[]) => void } {
        const registration: AdapterRegistration = {
          providers: [...providers],
          adapter,
        };
        adapters.push(registration);
        const handle = (): void => {};
        handle.replace = (next: readonly string[]): void => {
          registration.providers = [...next];
        };
        return handle;
      },
      resolveModelInfo(
        provider: string,
        model: string,
      ): { provider: string; id: string; name: string } {
        return { provider, id: model, name: model };
      },
      stream: options.stream,
    },
  } as unknown as Context;
  return { ctx, cleanups, sections, listeners, emits, routes, adapters };
}

describe('observability apply 集成(路由组接线 + 状态路由)', () => {
  let homeDir: string;
  const realHome = process.env.DSH_HOME;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    homeDir = mkdtempSync(join(tmpdir(), 'llmfb-obs-home-'));
    // 统计落盘隔离:绝不写真实 ~/.dsh。
    process.env.DSH_HOME = homeDir;
  });

  afterEach(() => {
    if (realHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = realHome;
    rmSync(homeDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** 调用注册的状态路由 handler 并解析 JSON envelope。 */
  function readStatus(routes: Array<{ handler: RouteHandler }>): StatusPayload {
    expect(routes).toHaveLength(1);
    let body = '';
    routes[0]?.handler(
      { url: '/dsh-llm-fallback/status' },
      {
        writeHead: (): void => {},
        end: (text?: string): void => {
          body = text ?? '';
        },
      },
    );
    return JSON.parse(body) as StatusPayload;
  }

  it('配置路由组后注册组适配器并广播 models-updated;disabled 时不注册', () => {
    const enabled = stubCtx({ stream: okStream });
    apply(enabled.ctx, GROUP_CONFIG);
    expect(enabled.sections).toHaveLength(1);
    expect(enabled.adapters).toHaveLength(1);
    expect(enabled.adapters[0]?.providers).toEqual(['g-a']);
    // 注册即广播:模型目录刷新以出现组 provider + badge。
    expect(enabled.emits).toContainEqual(['llm/models-updated', 'g-a']);
    expect(enabled.listeners.map((l) => l.event)).toContain(
      'loader/volatile-update',
    );
    // 状态路由已挂(webServer inject 回调同步执行)。
    expect(enabled.routes).toHaveLength(1);
    expect(enabled.routes[0]?.path).toBe('/dsh-llm-fallback');

    const disabled = stubCtx({ stream: okStream });
    apply(disabled.ctx, { ...GROUP_CONFIG, enabled: false });
    expect(disabled.adapters).toHaveLength(0);
    expect(disabled.sections).toHaveLength(1);
    expect(disabled.routes).toHaveLength(1);
  });

  it('状态路由 payload:组视图带成员级 maxTokens/reasoningEffort,未冷却时 cooling=false', () => {
    const h = stubCtx({ stream: okStream });
    apply(h.ctx, GROUP_CONFIG);
    const payload = readStatus(h.routes);
    expect(payload.ok).toBe(true);
    expect(typeof payload.value.day).toBe('string');
    expect(payload.value.totals).toEqual({
      attempts: 0,
      failures: 0,
      cooldownMarks: 0,
      switches: 0,
    });
    expect(payload.value.cooldowns).toEqual([]);
    expect(payload.value.groupRoutes).toEqual([]);
    const group = payload.value.groups[0];
    expect(group?.name).toBe('g-a');
    expect(group?.members[0]).toEqual({
      provider: 'prov-a',
      model: 'm1',
      cooling: false,
    });
    expect(group?.members[1]?.maxTokens).toBe(4096);
    expect(group?.members[1]?.reasoningEffort).toBe('high');
    expect(group?.members[1]?.cooling).toBe(false);
  });

  it('非 /status 路径返回 404 envelope', () => {
    const h = stubCtx({ stream: okStream });
    apply(h.ctx, GROUP_CONFIG);
    let status = 0;
    let body = '';
    h.routes[0]?.handler(
      { url: '/dsh-llm-fallback/other' },
      {
        writeHead: (code: number): void => {
          status = code;
        },
        end: (text?: string): void => {
          body = text ?? '';
        },
      },
    );
    expect(status).toBe(404);
    const parsed = JSON.parse(body) as { ok: boolean };
    expect(parsed.ok).toBe(false);
  });

  it('嵌套成员失败 → 冷却标记进 payload(带来源);usage 计数与 groupRoutes 同步更新', async () => {
    // 两成员都失败 → 适配器以 error finish 收尾,两个成员都进冷却表。
    const h = stubCtx({ stream: failingStream });
    apply(h.ctx, GROUP_CONFIG);
    const adapter = h.adapters[0]?.adapter as {
      stream: (options: Record<string, unknown>) => AsyncIterable<unknown>;
    };
    const chunks: Array<{ type: string }> = [];
    for await (const chunk of adapter.stream({
      provider: 'g-a',
      model: 'g-a',
      messages: [],
      sessionId: 'sess-x',
    })) {
      chunks.push(chunk as { type: string });
    }
    const finish = chunks.at(-1);
    expect(finish?.type).toBe('finish');
    expect(
      (finish as unknown as { reason: { kind: string } }).reason.kind,
    ).toBe('error');

    const payload = readStatus(h.routes);
    // 两次成员尝试、两次失败,首成员冷却。
    expect(payload.value.totals.attempts).toBe(2);
    expect(payload.value.totals.failures).toBe(2);
    expect(payload.value.totals.cooldownMarks).toBe(2);
    expect(payload.value.totals.switches).toBe(1);
    expect(payload.value.cooldowns).toHaveLength(2);
    const first = payload.value.cooldowns.find((c) => c.route === 'prov-a/m1');
    expect(first?.source).toBe('default');
    expect(first?.untilMs).toBeGreaterThan(Date.now());
    expect(
      payload.value.groups[0]?.members[0]?.cooling,
      '首成员刚被冷却标记,cooling 应为 true',
    ).toBe(true);
    // 失败请求不产生会话路由。
    expect(payload.value.groupRoutes).toEqual([]);
    // 切换事件进 recent。
    expect(payload.value.recent[0]).toMatchObject({
      group: 'g-a',
      from: 'prov-a/m1',
      to: 'prov-b/m2',
      reason: 'RATE_LIMIT',
      sessionId: 'sess-x',
    });
  });

  it('嵌套成员成功 → groupRoutes 记录粘性服务成员;badge 依赖的目录刷新被广播', async () => {
    const h = stubCtx({ stream: okStream });
    apply(h.ctx, GROUP_CONFIG);
    const adapter = h.adapters[0]?.adapter as {
      stream: (options: Record<string, unknown>) => AsyncIterable<unknown>;
    };
    for await (const chunk of adapter.stream({
      provider: 'g-a',
      model: 'g-a',
      messages: [],
      sessionId: 'sess-y',
    })) {
      void chunk;
      // 消费完毕即可
    }
    const payload = readStatus(h.routes);
    expect(payload.value.totals.attempts).toBe(1);
    expect(payload.value.totals.failures).toBe(0);
    expect(payload.value.groupRoutes).toEqual([
      {
        sessionId: 'sess-y',
        group: 'g-a',
        member: 'prov-a/m1',
        at: expect.any(Number),
        switches: 0,
      },
    ]);
    expect(payload.value.cooldowns).toEqual([]);
  });

  it('插件卸载时统计落盘到 DSH_HOME(重启可恢复)', () => {
    const h = stubCtx({ stream: okStream });
    apply(h.ctx, GROUP_CONFIG);
    const file = join(homeDir, 'dsh-llm-fallback-usage.json');
    expect(existsSync(file)).toBe(false);
    for (const cleanup of h.cleanups) cleanup();
    expect(existsSync(file)).toBe(true);
    const loaded = loadUsageFile(file);
    expect(loaded.version).toBe(1);
  });
});
