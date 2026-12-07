/**
 * Model catalog discovery on the client side (DSH 0.2.3 alpha compat).
 *
 * DSH 0.2.3 alpha moved the catalog into the `models` Remote namespace
 * (`remote.models.catalog()`, authorization `models/catalog`), so the
 * discovery chain has to ask that face first and keep every pre-alpha face
 * as a fallback for older hosts.
 *
 * These tests pin the chain: which face wins, what happens when a face
 * fails, and that the plugin's own `/dsh-kanban/model-catalog` endpoint stays
 * the last resort.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createModelCatalogLoader,
  rowsFromGroups,
  type ModelCatalogContextFace,
} from './model-catalog.ts'

/** The alpha catalog payload (`ModelCatalog` of the settings controller). */
const ALPHA_CATALOG = {
  default: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' },
  routableProviders: ['deepseek'],
  groups: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [
        {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          description: '通用对话模型',
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High', description: '深思' },
            ],
            defaultEffort: 'low',
          },
        },
      ],
    },
  ],
  failures: [{ id: 'openai', name: 'OpenAI', message: 'no credential' }],
}

/** A client context exposing the given services by name. */
function ctxOf(services: Record<string, unknown>): ModelCatalogContextFace {
  return { get: (name: string) => services[name] }
}

/** The alpha models namespace face, answering with the given payload. */
function modelsFace(payload: unknown): { catalog: () => Promise<unknown> } {
  return { catalog: async () => payload }
}

describe('dsh-kanban 模型目录发现（DSH 0.2.3 alpha 兼容）', () => {
  it('走 alpha 的 models 命名空间取目录并保留 reasoning 映射', async () => {
    const loader = createModelCatalogLoader(
      ctxOf({ remote: { models: modelsFace({ ok: true, value: ALPHA_CATALOG }) } }),
      async () => ({}),
    )

    const rows = await loader()

    expect(rows).toEqual([
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        name: 'DeepSeek Chat',
        description: '通用对话模型',
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High', description: '深思' },
          ],
          defaultEffort: 'low',
        },
      },
    ])
  })

  it('models 命名空间排在回退链最前，旧目录服务不再被问', async () => {
    const catalog = vi.fn(async () => ({ ok: true, value: ALPHA_CATALOG }))
    const load = vi.fn(async () => ({ groups: [{ id: 'legacy', name: 'Legacy', models: [{ id: 'legacy-1' }] }] }))
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: { models: { catalog } },
        modelDirectories: { catalog: { load } },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(catalog).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
    expect(rows[0]?.provider).toBe('deepseek')
  })

  it('models 命名空间返回失败信封时回退到旧的目录服务', async () => {
    const load = vi.fn(async () => ({ groups: [{ id: 'legacy', name: 'Legacy', models: [{ id: 'legacy-1', name: 'Legacy 1' }] }] }))
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: { models: modelsFace({ ok: false, error: { code: 'models/provider-credentials-unavailable' } }) },
        modelDirectories: { catalog: { load } },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(load).toHaveBeenCalledTimes(1)
    expect(rows).toEqual([{ provider: 'legacy', model: 'legacy-1', name: 'Legacy 1' }])
  })

  it('models 命名空间抛错时回退到旧的目录服务', async () => {
    const load = vi.fn(async () => ({ groups: [{ id: 'legacy', name: 'Legacy', models: [{ id: 'legacy-1' }] }] }))
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: {
          models: {
            catalog: async () => {
              throw new Error('remote down')
            },
          },
        },
        modelDirectories: { catalog: { load } },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(rows.map(row => row.model)).toEqual(['legacy-1'])
  })

  it('models 命名空间目录为空时继续回退到 session.modelCatalog', async () => {
    const sessionCatalog = vi.fn(async () => ({
      ok: true,
      value: { groups: [{ id: 'session', name: 'Session', models: [{ id: 'session-1' }] }] },
    }))
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: {
          models: modelsFace({ ok: true, value: { ...ALPHA_CATALOG, groups: [] } }),
          session: { modelCatalog: sessionCatalog },
        },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(sessionCatalog).toHaveBeenCalledTimes(1)
    expect(rows.map(row => row.model)).toEqual(['session-1'])
  })

  it('没有 models 命名空间时走 session.modelCatalog', async () => {
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: {
          session: {
            modelCatalog: async () => ({
              ok: true,
              value: { groups: [{ id: 'session', name: 'Session', models: [{ id: 'session-1' }] }] },
            }),
          },
        },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(rows.map(row => row.provider)).toEqual(['session'])
  })

  it('远端命名空间都没有时走 llm.models', async () => {
    const loader = createModelCatalogLoader(
      ctxOf({
        remote: {
          llm: {
            models: async () => ({
              result: { ok: true, value: { groups: [{ id: 'llm', name: 'Llm', models: [{ id: 'llm-1' }] }] } },
            }),
          },
        },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(rows.map(row => row.provider)).toEqual(['llm'])
  })

  it('远端都没有时走旧的 connection.api 面', async () => {
    const loader = createModelCatalogLoader(
      ctxOf({
        connection: {
          api: {
            llm: {
              models: async () => ({
                result: { ok: true, value: { groups: [{ id: 'conn', name: 'Conn', models: [{ id: 'conn-1' }] }] } },
              }),
            },
          },
        },
      }),
      async () => ({}),
    )

    const rows = await loader()

    expect(rows.map(row => row.provider)).toEqual(['conn'])
  })

  it('所有宿主面都没有时走插件自有路由 /dsh-kanban/model-catalog', async () => {
    const hostCatalog = vi.fn(async () => ({
      models: [{ provider: 'host', model: 'host-1' }],
    }))
    const loader = createModelCatalogLoader(ctxOf({}), hostCatalog)

    const rows = await loader()

    expect(hostCatalog).toHaveBeenCalledTimes(1)
    expect(rows.map(row => row.model)).toEqual(['host-1'])
  })

  it('所有面都没有产出时返回空目录', async () => {
    const loader = createModelCatalogLoader(ctxOf({}), async () => ({}))

    const rows = await loader()

    expect(rows).toEqual([])
  })

  it('扁平化分组时保留 reasoning effort 的说明与默认档位', () => {
    const rows = rowsFromGroups([
      {
        id: 'deepseek',
        models: [
          {
            id: 'deepseek-chat',
            reasoning: {
              efforts: [{ id: 'low', name: 'Low', description: '省电' }],
              defaultEffort: 'low',
            },
          },
        ],
      },
    ])

    expect(rows).toEqual([
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        reasoning: { efforts: [{ id: 'low', name: 'Low', description: '省电' }], defaultEffort: 'low' },
      },
    ])
  })
})
