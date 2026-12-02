// @vitest-environment jsdom
/**
 * The board inside a conversation view tab: the ledger is shared with the
 * sidebar panel, but the view only shows the tasks of the workspace the
 * session belongs to — and the scope is fixed (no workspace switcher).
 *
 * The assertions avoid user-facing copy: the locale depends on the runtime,
 * so the states are asserted through the `data-dsh-atb-state` marker and the
 * stable task titles instead.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SessionBoardView } from './session-board.tsx'
import type { BoardController } from './controller.ts'
import type { TaskRecord } from '../shared/protocol.ts'

function task(id: string, title: string, workspaceId: string, status: TaskRecord['status'] = 'todo', extra: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    title,
    description: '',
    prompt: '',
    workspaceId,
    urgency: 'normal',
    status,
    blocked: false,
    execution: { mode: 'claim' },
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    createdBy: 'user',
    updatedBy: 'user',
    comments: [],
    executions: [],
    ...extra,
  } as unknown as TaskRecord
}

interface FakeOptions {
  tasks?: TaskRecord[]
  resolve?: (sessionId: string, signal?: AbortSignal) => Promise<{ workspaceId: string; title: string } | undefined>
  selectedId?: string
  authExpired?: boolean
}

function fakeController(options: FakeOptions = {}): BoardController {
  const listeners = new Set<() => void>()
  const snapshot = {
    ledger: { tasks: options.tasks ?? [] },
    workspaces: [],
    selectedId: options.selectedId,
    authExpired: options.authExpired,
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => snapshot,
    fetchSessionWorkspace: vi.fn(options.resolve ?? (async () => ({ workspaceId: 'ws-1', title: '项目一' }))),
    select: vi.fn(),
    getSessionTitle: (): string | undefined => undefined,
    reject: vi.fn(async () => true),
    openSession: vi.fn(async () => 'ok'),
    reportError: vi.fn(),
  } as unknown as BoardController
}

function state(container: HTMLElement): string | undefined {
  return container.querySelector('[data-dsh-atb-session-board]')?.getAttribute('data-dsh-atb-state') ?? undefined
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('dsh-kanban 会话视图看板', () => {
  it('只渲染当前会话工作区的任务，其他工作区任务不出现', async () => {
    const controller = fakeController({
      tasks: [task('t-1', '本工作区的任务', 'ws-1'), task('t-2', '别的工作区的任务', 'ws-2')],
    })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    expect(await screen.findByText('本工作区的任务')).toBeTruthy()
    expect(screen.queryByText('别的工作区的任务')).toBeNull()
    expect(state(container)).toBe('ready')
  })

  it('解析工作区期间显示加载态', async () => {
    const controller = fakeController({ resolve: async () => new Promise(() => { /* never resolves */ }) })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    expect(state(container)).toBe('loading')
  })

  it('会话未绑定工作区时显示空态而不是报错', async () => {
    const controller = fakeController({ tasks: [task('t-1', '不该出现', 'ws-1')], resolve: async () => undefined })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(state(container)).toBe('unbound') })
    expect(screen.queryByText('不该出现')).toBeNull()
  })

  it('会话 id 缺失时按未绑定处理，不发起解析请求', async () => {
    const controller = fakeController()
    const { container } = render(<SessionBoardView controller={controller} />)
    await waitFor(() => { expect(state(container)).toBe('unbound') })
    expect(controller.fetchSessionWorkspace).not.toHaveBeenCalled()
  })

  it('解析失败时展示错误信息并保留重试入口', async () => {
    const controller = fakeController({ resolve: async () => { throw new Error('taskboard: boom') } })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(container.querySelector('[data-dsh-atb-error]')).not.toBeNull() })
    expect(container.querySelector('[data-dsh-atb-error]')?.getAttribute('role')).toBe('alert')
    expect(container.querySelector('[data-dsh-atb-error] button')).not.toBeNull()
  })

  it('凭据失效时展示凭据提示而不是看板内容', async () => {
    const controller = fakeController({ authExpired: true, tasks: [task('t-1', '不该出现', 'ws-1')] })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(state(container)).toBe('auth-expired') })
    expect(screen.queryByText('不该出现')).toBeNull()
  })

  it('列头显示当前工作区各状态的任务数', async () => {
    const controller = fakeController({
      tasks: [task('t-1', '甲', 'ws-1'), task('t-2', '乙', 'ws-1', 'in_progress'), task('t-3', '丙', 'ws-2')],
    })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await screen.findByText('甲')
    const counts = Array.from(container.querySelectorAll('.dsh-atb-colcount')).map(node => node.textContent)
    // One counter per column (backlog, todo, in_progress, in_review, done).
    expect(counts).toEqual(['0', '1', '1', '0', '0'])
  })

  it('工作区范围提示带上工作区标题', async () => {
    const controller = fakeController()
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(container.querySelector('.dsh-atb-scope')).not.toBeNull() })
    expect(container.querySelector('.dsh-atb-scope')?.textContent).toContain('项目一')
  })

  it('已进回收站的任务不出现在看板里', async () => {
    const controller = fakeController({
      tasks: [task('t-1', '活着的任务', 'ws-1'), task('t-2', '已删除的任务', 'ws-1', 'todo', { trashedAt: 1 })],
    })
    render(<SessionBoardView controller={controller} sessionId="session-a" />)
    expect(await screen.findByText('活着的任务')).toBeTruthy()
    expect(screen.queryByText('已删除的任务')).toBeNull()
  })

  it('切换会话时按新的会话重新解析工作区', async () => {
    const controller = fakeController()
    const { rerender, container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(state(container)).toBe('ready') })
    rerender(<SessionBoardView controller={controller} sessionId="session-b" />)
    await waitFor(() => {
      const calls = (controller.fetchSessionWorkspace as unknown as { mock: { calls: unknown[][] } }).mock.calls
      expect(calls.map(call => call[0])).toEqual(['session-a', 'session-b'])
    })
  })

  it('打开卡片不驱动侧栏面板的共享选中态', async () => {
    const controller = fakeController({ tasks: [task('t-1', '本工作区的任务', 'ws-1')] })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    const card = await screen.findByText('本工作区的任务')
    fireEvent.click(card)
    await waitFor(() => { expect(container.querySelector('.dsh-atb-detailpanel')).not.toBeNull() })
    expect(controller.select).not.toHaveBeenCalled()
  })

  it('别的工作区被共享选中的任务不会出现在详情面板', async () => {
    const controller = fakeController({
      tasks: [task('t-1', '本工作区的任务', 'ws-1'), task('t-2', '别的工作区的任务', 'ws-2')],
      selectedId: 't-2',
    })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await screen.findByText('本工作区的任务')
    expect(container.querySelector('.dsh-atb-detailpanel')).toBeNull()
    expect(screen.queryByText('别的工作区的任务')).toBeNull()
  })

  it('关闭详情面板只清本地选中态，不动侧栏的共享选中态', async () => {
    const controller = fakeController({ tasks: [task('t-1', '本工作区的任务', 'ws-1')] })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    fireEvent.click(await screen.findByText('本工作区的任务'))
    await waitFor(() => { expect(container.querySelector('.dsh-atb-detailpanel')).not.toBeNull() })
    const close = container.querySelector('.dsh-atb-detail-close')
    expect(close).not.toBeNull()
    fireEvent.click(close as Element)
    await waitFor(() => { expect(container.querySelector('.dsh-atb-detailpanel')).toBeNull() })
    expect(controller.select).not.toHaveBeenCalled()
  })

  it('解析失败时展示失败原因原文', async () => {
    const controller = fakeController({ resolve: async () => { throw new Error('taskboard: boom') } })
    const { container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(container.querySelector('[data-dsh-atb-error-detail]')).not.toBeNull() })
    expect(container.querySelector('[data-dsh-atb-error-detail]')?.textContent).toContain('taskboard: boom')
  })

  it('切换会话时不残留上一个会话的错误条', async () => {
    const controller = fakeController({ resolve: async () => { throw new Error('taskboard: boom') } })
    const { rerender, container } = render(<SessionBoardView controller={controller} sessionId="session-a" />)
    await waitFor(() => { expect(container.querySelector('[data-dsh-atb-error]')).not.toBeNull() })
    rerender(<SessionBoardView controller={controller} sessionId="session-b" />)
    await waitFor(() => { expect(container.querySelector('[data-dsh-atb-error]')).toBeNull() })
  })
})
