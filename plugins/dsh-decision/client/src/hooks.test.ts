/**
 * 客户端 hooks 单测：模型目录两级源（0.3.0-rc.2 迁移后的兼容面）。
 *
 * @module dsh-decision/client/hooks.test
 */

import { describe, expect, it } from 'vitest';
import { fetchModelCatalog } from './hooks.ts';

describe('dsh-decision 客户端 hooks', () => {
  it('优先走 remote.models.catalog（0.3.0-rc.2 当前面）', async () => {
    let modelsCalls = 0;
    let sessionCalls = 0;
    const response = await fetchModelCatalog({
      models: {
        catalog: async () => {
          modelsCalls += 1;
          return {
            ok: true,
            value: {
              groups: [{ id: 'deepseek', models: [{ id: 'deepseek-chat' }] }],
            },
          };
        },
      },
      session: {
        modelCatalog: async () => {
          sessionCalls += 1;
          return { ok: true, value: { groups: [] } };
        },
      },
    });
    expect(response?.ok).toBe(true);
    expect(response?.value?.groups?.[0]?.id).toBe('deepseek');
    expect(modelsCalls).toBe(1);
    expect(sessionCalls).toBe(0);
  });

  it('models 面抛错时回退 legacy remote.session.modelCatalog', async () => {
    let sessionCalls = 0;
    const response = await fetchModelCatalog({
      models: {
        catalog: async () => {
          throw new Error('catalog unavailable');
        },
      },
      session: {
        modelCatalog: async () => {
          sessionCalls += 1;
          return {
            ok: true,
            value: { groups: [{ id: 'anthropic', models: [] }] },
          };
        },
      },
    });
    expect(sessionCalls).toBe(1);
    expect(response?.value?.groups?.[0]?.id).toBe('anthropic');
  });

  it('models 面返回非 ok 时继续回退 legacy 级', async () => {
    const response = await fetchModelCatalog({
      models: { catalog: async () => ({ ok: false }) },
      session: {
        modelCatalog: async () => ({
          ok: true,
          value: { groups: [{ id: 'openai', models: [] }] },
        }),
      },
    });
    expect(response?.value?.groups?.[0]?.id).toBe('openai');
  });

  it('两级目录源都不可用时返回 undefined', async () => {
    expect(await fetchModelCatalog(undefined)).toBeUndefined();
    expect(await fetchModelCatalog({})).toBeUndefined();
    expect(
      await fetchModelCatalog({
        session: {},
        models: {},
      }),
    ).toBeUndefined();
  });
});
