/**
 * 知识索引注入上下文单测（扩 3）。
 *
 * 三层语义：
 *  1. `pickInjectionTarget` 的 0 / 1 / 多 工作区分支——只有恰好一个才注入，
 *     否则一律 null（防跨工作区泄漏）；
 *  2. 宿主没有 `systemPrompt` 时不抛错、只告警并返回 null；
 *  3. 有 `systemPrompt` 时注册一个同步 provider，`text()` 走注入的
 *     `resolveInjection`，且注册返回可释放的 disposer。
 */
import type { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';

import {
  KNOWLEDGE_CONTEXT_NAME,
  KNOWLEDGE_CONTEXT_ORDER,
  pickInjectionTarget,
  registerKnowledgeContext,
} from './context.ts';
import type { WorkspaceUnit } from '../store.ts';

/** 造一个只带 knowledge.enabled / workspaceId 的工作区单元（其余字段用不到）。 */
function unit(workspaceId: string, enabled: boolean): WorkspaceUnit {
  return {
    workspaceId,
    knowledge: { enabled, exportEnabled: false, tokenBudget: 1200 },
  } as unknown as WorkspaceUnit;
}

/** 造一个只捕获 context 注册参数的 systemPrompt 桩。 */
function captureCtx(): {
  ctx: Context;
  get: () => { name: string; order: number; text: () => string };
} {
  let captured: { name: string; order: number; text: () => string } | null =
    null;
  const ctx = {
    systemPrompt: {
      context(options: { name: string; order: number; text: () => string }) {
        captured = options;
        return () => {};
      },
    },
  } as unknown as Context;
  return {
    ctx,
    get: () =>
      captured as unknown as {
        name: string;
        order: number;
        text: () => string;
      },
  };
}

describe('dsh-vitepress 知识索引注入上下文', () => {
  it('恰好一个启用工作区时才注入', () => {
    expect(pickInjectionTarget([])).toBeNull();
    expect(pickInjectionTarget(['ws-1'])).toBe('ws-1');
    expect(pickInjectionTarget(['ws-1', 'ws-2'])).toBeNull();
  });

  it('宿主无 systemPrompt 时返回 null 且只告警', () => {
    const warn = vi.fn();
    const result = registerKnowledgeContext({} as unknown as Context, { warn });
    expect(result).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('注册上下文后 text 走 resolveInjection', () => {
    let registered: { name: string; order: number; text: () => string } | null =
      null;
    const disposer = vi.fn();
    const fakeCtx = {
      systemPrompt: {
        context(options: { name: string; order: number; text: () => string }) {
          registered = options;
          return disposer;
        },
      },
    } as unknown as Context;

    const dispose = registerKnowledgeContext(fakeCtx, {
      warn: vi.fn(),
      resolveInjection: () => 'CACHED-INJECTION',
    });

    expect(dispose).toBeTypeOf('function');
    expect(registered).not.toBeNull();
    const view = registered as unknown as {
      name: string;
      order: number;
      text: () => string;
    };
    expect(view.name).toBe(KNOWLEDGE_CONTEXT_NAME);
    expect(view.order).toBe(KNOWLEDGE_CONTEXT_ORDER);
    expect(view.text()).toBe('CACHED-INJECTION');

    dispose?.();
    expect(disposer).toHaveBeenCalledTimes(1);
  });

  it('多个工作区同时启用时不注入任何索引（防跨工作区泄漏）', async () => {
    const { ctx, get } = captureCtx();
    const renderInjection = vi.fn(
      async (workspaceId: string) => `IDX:${workspaceId}`,
    );
    registerKnowledgeContext(ctx, {
      warn: vi.fn(),
      listUnits: async () => [unit('ws-a', true), unit('ws-b', true)],
      knowledge: { renderInjection },
    });

    get().text();
    await vi.waitFor(() => {
      expect(get().text()).toBe('');
    });
    expect(renderInjection).not.toHaveBeenCalled();
  });

  it('端到端：单工作区启用时注入该工作区索引', async () => {
    const { ctx, get } = captureCtx();
    const renderInjection = vi.fn(
      async (workspaceId: string) => `IDX:${workspaceId}`,
    );
    registerKnowledgeContext(ctx, {
      warn: vi.fn(),
      listUnits: async () => [unit('ws-a', true), unit('ws-b', false)],
      knowledge: { renderInjection },
    });

    expect(get().text()).toBe('');
    await vi.waitFor(() => {
      expect(get().text()).toBe('IDX:ws-a');
    });
    expect(renderInjection).toHaveBeenCalledWith('ws-a');
  });
});
