/**
 * Tests for the session → workspace resolution on the controller.
 *
 * The view only renders what the controller resolves, so the three failure
 * classes must stay distinct:
 *
 * - credential failure → the shared auth banner (authExpired), no throw;
 * - "session has no workspace" (404 / not_found) → `undefined` (empty state);
 * - anything else (transport, server error) → propagates to the caller.
 *
 * @module dsh-kanban/client/controller-session-workspace.test
 */
import { describe, expect, it } from 'vitest'
import { BoardController } from './controller.ts'
import { TaskboardApiError, type TaskboardClient } from './api.ts'
import { UNAUTHORIZED_PREFIX } from './http-key.ts'

function controllerWith(sessionWorkspace: () => Promise<unknown>): BoardController {
  const client = { sessionWorkspace } as unknown as TaskboardClient
  return new BoardController(client)
}

describe('dsh-kanban', () => {
  it('把凭据失效归一到 authExpired 横幅而不是抛错', async () => {
    const controller = controllerWith(async () => {
      throw new Error(`${UNAUTHORIZED_PREFIX}HTTP 401 from /dsh-kanban/session-workspace`)
    })

    await expect(controller.fetchSessionWorkspace('session-1')).resolves.toBeUndefined()
    expect(controller.getSnapshot().authExpired).toBe(true)
    expect(controller.getSnapshot().error).toBeUndefined()
  })

  it('把「会话未绑定工作区」的 404 读作未绑定而不是失败', async () => {
    const controller = controllerWith(async () => {
      throw new TaskboardApiError('not_found', 'session is not bound to a workspace')
    })

    await expect(controller.fetchSessionWorkspace('session-1')).resolves.toBeUndefined()
    expect(controller.getSnapshot().authExpired).not.toBe(true)
    expect(controller.getSnapshot().error).toBeUndefined()
  })

  it('其它错误码照常上抛', async () => {
    const controller = controllerWith(async () => {
      throw new TaskboardApiError('invalid_input', 'sessionId is required')
    })

    await expect(controller.fetchSessionWorkspace('session-1')).rejects.toThrow(/invalid_input/)
    expect(controller.getSnapshot().authExpired).not.toBe(true)
  })

  it('传输错误照常上抛', async () => {
    const controller = controllerWith(async () => {
      throw new Error('taskboard: /dsh-kanban/session-workspace: network request failed')
    })

    await expect(controller.fetchSessionWorkspace('session-1')).rejects.toThrow(/network request failed/)
    expect(controller.getSnapshot().authExpired).not.toBe(true)
  })

  it('解析成功时返回宿主给出的工作区绑定', async () => {
    const controller = controllerWith(async () => ({ workspaceId: 'ws-1', title: '项目一' }))

    await expect(controller.fetchSessionWorkspace('session-1')).resolves.toEqual({
      workspaceId: 'ws-1',
      title: '项目一',
    })
  })
})
