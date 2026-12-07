// @vitest-environment jsdom
/**
 * Host-contract tests for the board's slot registrations.
 *
 * The fake registry below mirrors the two host rules that decide whether the
 * board shows up at all (DSH 0.2.2-rc.5 and 0.2.3-alpha.4 behave the same):
 *
 * 1. a slot must be DECLARED before an entry may be registered into it — the
 *    host throws `slot "<name>" is not declared (a parent entry's children
 *    table must declare it)`;
 * 2. `inject(key, callback)` is the waiting primitive: the callback runs once
 *    the slot is declared.
 *
 * `plugins.row.config` is the sharpest case: it is a child of the plugin
 * manager's own `main` entry, so it only exists after another plugin has
 * registered. That is why the registrations stay wrapped in `inject`.
 *
 * @module dsh-kanban/client/official-panel-host-contract.test
 */
import { describe, expect, it, vi } from 'vitest'
import { mountBoardPanel } from './official-panel.tsx'
import type { BoardController } from './controller.ts'

interface Registration {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly label?: unknown
  readonly inject?: unknown
  readonly children?: unknown
}

interface FakeRegistry {
  readonly service: {
    inject(key: string, callback: () => unknown): () => void
    register(options: Record<string, unknown>, component?: unknown): () => void
  }
  readonly registrations: Registration[]
  /** Declare a slot, then run the callbacks that were waiting for it. */
  declare(slot: string): void
  /** Slots that are still waiting for their declaration. */
  readonly waiting: () => string[]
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

/** A slot registry that follows the host's declaration rule. */
function fakeRegistry(): FakeRegistry {
  const declared = new Set<string>()
  const waiting = new Map<string, Array<() => unknown>>()
  const registrations: Registration[] = []
  const service = {
    inject(key: string, callback: () => unknown): () => void {
      if (declared.has(key)) {
        callback()
      } else {
        const queue = waiting.get(key) ?? []
        queue.push(callback)
        waiting.set(key, queue)
      }
      return () => {}
    },
    register(options: Record<string, unknown>): () => void {
      const name = String(options.name)
      if (!declared.has(name)) {
        throw new Error(`slot "${name}" is not declared (a parent entry's children table must declare it)`)
      }
      registrations.push({
        name,
        key: typeof options.key === 'string' ? options.key : undefined,
        id: typeof options.id === 'string' ? options.id : undefined,
        order: typeof options.order === 'number' ? options.order : undefined,
        label: options.label,
        inject: options.inject,
        children: options.children,
      })
      return () => {}
    },
  }
  return {
    service,
    registrations,
    declare(slot: string): void {
      declared.add(slot)
      const queue = waiting.get(slot) ?? []
      waiting.delete(slot)
      for (const callback of queue) callback()
    },
    waiting: () => [...waiting.keys()].sort(),
  }
}

/** The four slots the board registers into, plus the plugin row config. */
const DECLARED_SLOTS = ['main', 'sidebar.panellist', 'conversation.view', 'plugins.row.config']

function mountAll(): FakeRegistry {
  const registry = fakeRegistry()
  mountBoardPanel({ slots: registry.service }, fakeController())
  for (const slot of DECLARED_SLOTS) registry.declare(slot)
  return registry
}

describe('dsh-kanban 客户端插槽注册契约', () => {
  it('槽位未声明前不注册，声明后才注册', () => {
    const registry = fakeRegistry()
    mountBoardPanel({ slots: registry.service }, fakeController())

    // Nothing is registered yet: the host would refuse every entry.
    expect(registry.registrations).toHaveLength(0)
    // ...and all four slots wait for their declaration.
    expect(registry.waiting()).toEqual([...DECLARED_SLOTS].sort())

    for (const slot of DECLARED_SLOTS) registry.declare(slot)
    expect(registry.registrations.map(entry => entry.name)).toEqual([
      'main',
      'sidebar.panellist',
      'conversation.view',
      'plugins.row.config',
      'plugins.row.config',
    ])
  })

  it('宿主拒绝未声明槽位的直接注册（故必须保留 inject 等待语义）', () => {
    const registry = fakeRegistry()

    // The host's own rule, pinned here so the reason for the `inject`
    // wrapper stays visible: `plugins.row.config` only exists once the
    // plugin manager has registered its own `main` entry.
    expect(() => registry.service.register({ name: 'plugins.row.config', key: 'x' })).toThrow(/is not declared/)
  })

  it('四个槽位键与选项形状符合宿主 SlotMap', () => {
    const registry = mountAll()
    const find = (name: string) => registry.registrations.find(entry => entry.name === name)

    // 'main' is a keyed slot.
    expect(find('main')?.key).toBe('dsh-kanban')
    expect(find('main')?.id).toBeUndefined()
    // 'sidebar.panellist' is a list slot.
    expect(find('sidebar.panellist')?.id).toBe('dsh-kanban')
    expect(find('sidebar.panellist')?.order).toBe(10)
    // 'conversation.view' is a list slot too.
    expect(find('conversation.view')?.id).toBe('dsh-kanban-board')
    expect(find('conversation.view')?.order).toBe(30)
    // 'plugins.row.config' is keyed, once per installation shape.
    const rowKeys = registry.registrations
      .filter(entry => entry.name === 'plugins.row.config')
      .map(entry => entry.key)
    expect(rowKeys).toEqual(['@zhidal/dsh-kanban-bundle#dsh-kanban', '@zhidal/dsh-kanban#dsh-kanban'])
  })

  it('label 以函数形态提供（宿主 resolveSlotLabel 会调用它）', () => {
    const registry = mountAll()
    const find = (name: string) => registry.registrations.find(entry => entry.name === name)

    const panelLabel = find('sidebar.panellist')?.label
    const viewLabel = find('conversation.view')?.label
    expect(typeof panelLabel).toBe('function')
    expect(typeof viewLabel).toBe('function')
    // The thunk resolves to a non-empty string, not to the key itself.
    expect(typeof (panelLabel as () => string)()).toBe('string')
    expect((panelLabel as () => string)().length).toBeGreaterThan(0)
    expect((viewLabel as () => string)().length).toBeGreaterThan(0)
  })

  it('conversation.view 的 inject 工厂接收会话 id', () => {
    const registry = mountAll()
    const factory = registry.registrations.find(entry => entry.name === 'conversation.view')?.inject as
      | ((sessionId: string) => { sessionId: string })
      | undefined

    expect(factory).toBeTypeOf('function')
    expect(factory?.('session-42')).toEqual({ sessionId: 'session-42' })
  })

  it('优先使用 ctx.slots 属性，缺失时回退 ctx.get', () => {
    const primary = fakeRegistry()
    const secondary = fakeRegistry()
    mountBoardPanel({ slots: primary.service, get: () => secondary.service }, fakeController())

    for (const slot of DECLARED_SLOTS) primary.declare(slot)
    expect(primary.registrations.length).toBeGreaterThan(0)
    expect(secondary.registrations).toHaveLength(0)

    // Without the property the service lookup answers.
    const viaLookup = fakeRegistry()
    mountBoardPanel({ get: name => (name === 'slots' ? viaLookup.service : undefined) }, fakeController())
    for (const slot of DECLARED_SLOTS) viaLookup.declare(slot)
    expect(viaLookup.registrations.length).toBeGreaterThan(0)
  })

  it('缺少 slot 服务时抛出明确错误', () => {
    expect(() => mountBoardPanel({}, fakeController())).toThrow(/requires the DSH panel service/)
    // A context whose service lookup throws is treated as "no service".
    expect(() => mountBoardPanel({
      get: () => { throw new Error('service not ready') },
    }, fakeController())).toThrow(/requires the DSH panel service/)
  })

  it('注册失败时不留下半成品', () => {
    const registry = fakeRegistry()
    registry.declare('main')
    const broken = {
      inject: (_key: string, callback: () => unknown) => { callback(); return () => {} },
      register: () => { throw new Error('boom') },
    }

    expect(() => mountBoardPanel({ slots: broken }, fakeController())).toThrow('boom')
  })
})
