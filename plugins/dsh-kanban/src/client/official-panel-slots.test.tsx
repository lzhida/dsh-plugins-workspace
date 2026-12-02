// @vitest-environment jsdom
/**
 * Tests for the slot registrations the board contributes to the host.
 *
 * The host looks a bundle row up by `<bundle npm name>#<row id>`, so the row
 * configuration must be registered once per installation shape — otherwise
 * the plugin detail page shows no settings at all.
 *
 * @module dsh-kanban/client/official-panel-slots.test
 */
import { describe, expect, it, vi } from 'vitest'
import { mountBoardPanel, PLUGIN_ROW_CONFIG_KEYS } from './official-panel.tsx'
import type { BoardController } from './controller.ts'

interface Registration {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly children?: unknown
}

function fakeController(): BoardController {
  return {
    installCloseRequester: vi.fn(),
    subscribe: () => () => {},
    getSnapshot: () => ({
      ledger: { tasks: [], settings: undefined },
      workspaces: [],
      storage: undefined,
      storageNotice: undefined,
      error: undefined,
    }),
  } as unknown as BoardController
}

function mount(): { registrations: Registration[]; dispose: () => void } {
  const registrations: Registration[] = []
  const slots = {
    inject: (_key: string, callback: () => unknown) => {
      callback()
      return () => {}
    },
    register: (options: Record<string, unknown>) => {
      registrations.push({
        name: String(options.name),
        key: typeof options.key === 'string' ? options.key : undefined,
        id: typeof options.id === 'string' ? options.id : undefined,
        children: options.children,
      })
      return () => {}
    },
  }
  const dispose = mountBoardPanel({ get: name => (name === 'slots' ? slots : undefined) }, fakeController())
  return { registrations, dispose }
}

describe('dsh-kanban', () => {
  it('按两种安装形态注册行配置槽位', () => {
    const { registrations } = mount()

    const rowConfigs = registrations.filter(item => item.name === 'plugins.row.config')
    // Independent literals (derived from the package names + the patch row id),
    // not the exported constant: a self-comparison cannot catch a typo.
    expect(rowConfigs.map(item => item.key)).toEqual(['@zhidal/dsh-kanban-bundle#dsh-kanban', '@zhidal/dsh-kanban#dsh-kanban'])
    expect([...PLUGIN_ROW_CONFIG_KEYS]).toEqual(['@zhidal/dsh-kanban-bundle#dsh-kanban', '@zhidal/dsh-kanban#dsh-kanban'])
    // The host matches the key with exact equality: exactly one '#' per key.
    for (const key of PLUGIN_ROW_CONFIG_KEYS) {
      expect(key.indexOf('#')).toBe(key.lastIndexOf('#'))
    }
  })

  it('同时注册面板与会话视图槽位', () => {
    const { registrations } = mount()

    const names = registrations.map(item => item.name)
    expect(names).toContain('main')
    expect(names).toContain('sidebar.panellist')
    expect(names).toContain('conversation.view')
  })

  it('行配置注册不带子命名空间声明', () => {
    // A child namespace name must be unique per slot; declaring one shared
    // child for both installation shapes makes the host reject the second
    // registration with "slot ... is already declared" and takes the whole
    // client half down with it.
    const { registrations } = mount()

    for (const item of registrations.filter(entry => entry.name === 'plugins.row.config')) {
      expect(item.children).toBeUndefined()
    }
  })

  it('卸载时释放全部注册', () => {
    const { dispose } = mount()

    expect(() => { dispose() }).not.toThrow()
  })
})
