/**
 * Credential-failure handling in the board controller (credential series 2/3).
 *
 * The key gate answers 401; the controller must turn that into the single
 * "reload the page" state (authExpired) instead of a raw error message, and
 * it must stop asking the gate once it knows the credential is dead.
 */
import { describe, expect, it, vi } from 'vitest'
import { BoardController } from './controller.ts'
import type { ControllerState } from './controller.ts'
import type { TaskboardClient } from './api.ts'
import type { UpdateTaskBody } from '../shared/api.ts'

const UNAUTHORIZED = 'taskboard: unauthorized: bad key'

function makeClient(overrides: Partial<TaskboardClient> = {}): TaskboardClient {
  return {
    state: vi.fn(async () => ({ revision: 1, tasks: [] })),
    workspaces: vi.fn(async () => []),
    stream: vi.fn(() => () => {}),
    ...overrides,
  } as unknown as TaskboardClient
}

function stateOf(controller: BoardController): ControllerState {
  return (controller as unknown as { state: ControllerState }).state
}

describe('看板控制器的凭据失效处理（凭据校验系列 2/3）', () => {
  it('refresh 收到 401 → 置 authExpired 并清掉错误文案', async () => {
    const client = makeClient({ state: vi.fn(async () => { throw new Error(UNAUTHORIZED) }) })
    const controller = new BoardController(client)
    await controller.refresh()
    expect(stateOf(controller).authExpired).toBe(true)
    expect(stateOf(controller).error).toBeUndefined()
  })

  it('refresh 收到普通错误 → 只记 error，不置 authExpired', async () => {
    const client = makeClient({ state: vi.fn(async () => { throw new Error('network boom') }) })
    const controller = new BoardController(client)
    await controller.refresh()
    expect(stateOf(controller).authExpired).toBeUndefined()
    expect(stateOf(controller).error).toContain('network boom')
  })

  it('authExpired 之后不再向网关发请求（refresh 早退）', async () => {
    const state = vi.fn(async () => { throw new Error(UNAUTHORIZED) })
    const controller = new BoardController(makeClient({ state }))
    await controller.refresh()
    const callsAfterFirst = state.mock.calls.length
    await controller.refresh()
    expect(state.mock.calls.length).toBe(callsAfterFirst)
  })

  it('SSE 通道被判 401 → 置 authExpired', () => {
    let notifyUnauthorized: (() => void) | undefined
    const client = makeClient({
      stream: vi.fn((_onChange: unknown, _onGap: unknown, onUnauthorized?: () => void) => {
        notifyUnauthorized = onUnauthorized
        return () => {}
      }),
    })
    const controller = new BoardController(client)
    controller.start()
    expect(notifyUnauthorized).toBeTypeOf('function')
    notifyUnauthorized?.()
    expect(stateOf(controller).authExpired).toBe(true)
  })

  it('写操作遇到 401 → 走 reportError 置 authExpired（不显示原始文案）', async () => {
    const failing = vi.fn(async () => { throw new Error(UNAUTHORIZED) })
    const controller = new BoardController(makeClient({ update: failing }))
    await controller.update('t-1', 1, { title: 'x' } as unknown as Omit<UpdateTaskBody, 'ifVersion'>)
    expect(stateOf(controller).authExpired).toBe(true)
    expect(stateOf(controller).error).toBeUndefined()
  })

  it('写操作遇到普通错误 → 只记 error', async () => {
    const failing = vi.fn(async () => { throw new Error('disk on fire') })
    const controller = new BoardController(makeClient({ update: failing }))
    await controller.update('t-1', 1, { title: 'x' } as unknown as Omit<UpdateTaskBody, 'ifVersion'>)
    expect(stateOf(controller).authExpired).toBeUndefined()
    expect(stateOf(controller).error).toContain('disk on fire')
  })
})
