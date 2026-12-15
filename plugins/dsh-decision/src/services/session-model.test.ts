/**
 * 会话当前模型解析的契约防回归测试（宿主 0.3.0-rc.2 兼容面）。
 *
 * @module dsh-decision/services/session-model.test
 */

import { describe, expect, it } from 'vitest';

import { resolveSessionModel } from './session-model.ts';

describe('dsh-decision 会话当前模型解析', () => {
  it('主路径读 Agent 自有模型选择（rc.2 非弃用面）', () => {
    let projectionReads = 0;
    const resolved = resolveSessionModel(
      {
        agent: {
          model: { current: () => ({ provider: 'deepseek', model: 'chat' }) },
          session: {},
        },
      },
      () => {
        projectionReads += 1;
        return undefined;
      },
    );
    expect(resolved).toEqual({ provider: 'deepseek', model: 'chat' });
    // 主路径可用时不读（已弃用的）投影面。
    expect(projectionReads).toBe(0);
  });

  it('投影原始形态（rc.2 {lastUsed, pending}）按 pending 优先', () => {
    const resolved = resolveSessionModel(
      {
        agent: {
          session: {},
        },
      },
      () => ({
        lastUsed: { provider: 'anthropic', model: 'old' },
        pending: { provider: 'openai', model: 'new' },
      }),
    );
    expect(resolved).toEqual({ provider: 'openai', model: 'new' });
  });

  it('投影 wire 视图形态（{lastUsed, next}）按 next 优先', () => {
    const resolved = resolveSessionModel({ agent: { session: {} } }, () => ({
      lastUsed: { provider: 'anthropic', model: 'old' },
      next: { provider: 'openai', model: 'next' },
    }));
    expect(resolved).toEqual({ provider: 'openai', model: 'next' });
  });

  it('投影带壳形态（更早宿主 {state: {…}}）按 pending 优先', () => {
    const resolved = resolveSessionModel({ agent: { session: {} } }, () => ({
      state: {
        pending: { provider: 'openai', model: 'pending' },
        lastUsed: { provider: 'anthropic', model: 'old' },
      },
    }));
    expect(resolved).toEqual({ provider: 'openai', model: 'pending' });
  });

  it('投影只有 lastUsed 时取 lastUsed', () => {
    const resolved = resolveSessionModel({ agent: { session: {} } }, () => ({
      lastUsed: { provider: 'anthropic', model: 'old' },
    }));
    expect(resolved).toEqual({ provider: 'anthropic', model: 'old' });
  });

  it('投影不可用时回退最近一次请求头', () => {
    const resolved = resolveSessionModel({
      agent: {
        session: {
          requestHeader: () => ({
            config: { provider: 'deepseek', model: 'reasoner' },
          }),
        },
      },
    });
    expect(resolved).toEqual({ provider: 'deepseek', model: 'reasoner' });
  });

  it('provider/model 不齐备的候选一律丢弃', () => {
    const resolved = resolveSessionModel({ agent: { session: {} } }, () => ({
      pending: { provider: 'openai' },
    }));
    expect(resolved).toBeUndefined();
  });

  it('执行上下文缺 agent 时返回 undefined', () => {
    expect(resolveSessionModel(undefined)).toBeUndefined();
    expect(resolveSessionModel({})).toBeUndefined();
    expect(resolveSessionModel({ agent: {} })).toBeUndefined();
  });

  it('宿主读取抛错时返回 undefined（不把异常抛给工具调用）', () => {
    const resolved = resolveSessionModel(
      {
        agent: {
          model: {
            current: () => {
              throw new Error('boom');
            },
          },
          session: {},
        },
      },
      undefined,
    );
    expect(resolved).toBeUndefined();
  });
});
