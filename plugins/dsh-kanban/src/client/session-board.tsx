/**
 * The board rendered INSIDE a conversation view tab.
 *
 * Same ledger as the sidebar panel, but scoped: only the tasks of the
 * workspace the session belongs to. The scope is fixed — the view never
 * offers a workspace switcher, so the panel filter state stays untouched.
 *
 * The session → workspace binding is resolved by the host (the workspace
 * registry owns that mapping); the client asks for it once per session and
 * then filters the shared snapshot locally. A session that is not bound to a
 * workspace (plain chat, archived session) renders an empty state instead of
 * an error.
 *
 * Selection is LOCAL to this view: the sidebar panel keeps its own
 * selection, so opening a card here never opens a detail panel over there
 * (and the shared controller's selection never leaks a task of another
 * workspace into this view).
 *
 * @module dsh-kanban/client/session-board
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from 'react'
import type { BoardController } from './controller.ts'
import { TaskCard } from './board/TaskCard.tsx'
import { TaskDetail } from './board/TaskDetail.tsx'
import { COLUMN_KEYS } from './board/labels.ts'
import { MAIN_STATUSES } from '../shared/protocol.ts'
import { useT } from './i18n/runtime.ts'

/** View id of the session board tab (unique across the shell's view tabs). */
export const SESSION_BOARD_VIEW_ID = 'dsh-kanban-board'

/** Tab order among the conversation view tabs. */
export const SESSION_BOARD_VIEW_ORDER = 30

/** Props the host hands to a conversation view (sessionId comes from the slot inject). */
export interface SessionBoardProps {
  /** The session this view belongs to. */
  sessionId?: string
}

/** Workspace binding of a session (as resolved by the host). */
interface SessionWorkspace {
  workspaceId: string
  title: string
}

/** The session-scoped board view. */
export function SessionBoardView({ controller, sessionId }: { controller: BoardController; sessionId?: string }) {
  const t = useT()
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller])
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller])
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  // Resolution state, tagged with the session it belongs to: switching
  // sessions never shows the previous session's board for a frame.
  const [resolution, setResolution] = useState<{ sessionId: string; workspace: SessionWorkspace | null } | undefined>(undefined)
  // Error state carries the session it belongs to, so switching sessions never
  // shows the previous session's failure for a frame.
  const [error, setError] = useState<{ sessionId: string; message: string } | undefined>(undefined)
  const [retryNonce, setRetryNonce] = useState(0)
  // Local selection — the sidebar panel keeps its own.
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (sessionId === undefined || sessionId === '') {
      setResolution(undefined)
      setError(undefined)
      return
    }
    const abort = new AbortController()
    setError(undefined)
    controller.fetchSessionWorkspace(sessionId, abort.signal)
      .then(resolved => {
        if (abort.signal.aborted) return
        setResolution({ sessionId, workspace: resolved ?? null })
      })
      .catch((reason: unknown) => {
        if (abort.signal.aborted) return
        setError({ sessionId, message: reason instanceof Error ? reason.message : String(reason) })
      })
    return () => { abort.abort() }
  }, [controller, sessionId, retryNonce])

  // A session switch starts with no selection.
  useEffect(() => { setSelectedId(undefined) }, [sessionId])

  const workspace = resolution !== undefined && resolution.sessionId === sessionId ? resolution.workspace : undefined
  const workspaceId = workspace?.workspaceId
  const tasks = useMemo(
    () => state.ledger.tasks.filter(task => task.workspaceId === workspaceId && task.trashedAt === undefined),
    [state.ledger.tasks, workspaceId],
  )
  // Only tasks of THIS workspace can be selected here — the list is already
  // filtered, so a task of another workspace can never reach the detail panel.
  const selected = selectedId === undefined ? undefined : tasks.find(task => task.id === selectedId)

  if (state.authExpired === true) {
    return (
      <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="auth-expired">
        <div className="dsh-atb-error" role="alert">
          {t('auth.expired')}
          <button type="button" className="dsh-atb-btn" onClick={() => window.location.reload()}>{t('auth.reload')}</button>
        </div>
      </div>
    )
  }

  if (workspace === undefined) {
    // Resolution failed: show the error (with a retry) instead of spinning
    // forever on the loading state. The failure reason is shown verbatim —
    // "加载工作区失败" alone cannot tell a timeout from a host error.
    if (error !== undefined && error.sessionId === sessionId) {
      return (
        <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="error">
          <div className="dsh-atb-error" role="alert" data-dsh-atb-error="">
            <span>{t('session.board.error')}</span>
            <span className="dsh-atb-error-detail" data-dsh-atb-error-detail="">{error.message}</span>
            <button type="button" className="dsh-atb-btn" onClick={() => setRetryNonce(nonce => nonce + 1)}>{t('session.board.retry')}</button>
          </div>
        </div>
      )
    }
    // No session id at all: nothing to resolve — read as "not bound".
    if (sessionId === undefined || sessionId === '') {
      return (
        <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="unbound">
          <div className="dsh-atb-empty">{t('session.board.unbound')}</div>
        </div>
      )
    }
    return (
      <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="loading">
        <div className="dsh-atb-empty">{t('session.board.loading')}</div>
      </div>
    )
  }

  if (workspace === null) {
    return (
      <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="unbound">
        <div className="dsh-atb-empty">{t('session.board.unbound')}</div>
      </div>
    )
  }

  return (
    <div className="dsh-atb-panel-root" data-dsh-atb-session-board="" data-dsh-atb-state="ready">
      <div className="dsh-atb-toolbar dsh-atb-session-toolbar">
        <strong>{t('session.board.title')}</strong>
        <span className="dsh-atb-scope">{t('session.board.scope', { name: workspace.title })}</span>
      </div>
      <div className="dsh-atb-columns">
        {MAIN_STATUSES.map(status => {
          const columnTasks = tasks.filter(task => task.status === status)
          return (
            <div className="dsh-atb-column" key={status}>
              <div className="dsh-atb-colhead">
                <span className="dsh-atb-dot" data-status={status} />
                {t(COLUMN_KEYS[status])}
                <span className="dsh-atb-colcount">{columnTasks.length}</span>
              </div>
              <div className="dsh-atb-cards">
                {columnTasks.map(task => (
                  <TaskCard key={task.id} task={task} controller={controller} onSelect={setSelectedId} />
                ))}
                {columnTasks.length === 0 && <div className="dsh-atb-empty">{t('board.empty')}</div>}
              </div>
            </div>
          )
        })}
      </div>
      {selected !== undefined && (
        <div className="dsh-atb-detailpanel">
          {/* key: remount per task — confirm states and comment drafts must
              not leak across task switches. onClose keeps the close button
              local to this view: it must not clear the sidebar selection. */}
          <TaskDetail key={selected.id} task={selected} controller={controller} onClose={() => setSelectedId(undefined)} />
        </div>
      )}
    </div>
  )
}

/** Build the view component for a slot registration (the host owns rendering). */
export function makeSessionBoardView(controller: BoardController): (props: SessionBoardProps) => ReactElement {
  return function SessionBoard(props: SessionBoardProps): ReactElement {
    return <SessionBoardView controller={controller} sessionId={props.sessionId} />
  }
}
