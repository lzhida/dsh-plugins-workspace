/**
 * Browser client for the /dsh-kanban host routes: typed fetch wrappers
 * (same origin as the GUI) and the SSE subscription with revision-gap
 * reconciliation (a gap or a reconnect triggers one full state refetch).
 *
 * @module dsh-kanban/client/api
 */
import type {
  ApiResult,
  AttachmentUpload,
  ChangeEvent,
  CommentRunResponse,
  CreateTaskBody,
  DeleteTaskBody,
  DiagnosticsResponse,
  QueueClearResponse,
  DiffResponse,
  ImportCommitResponse,
  ImportPreviewResponse,
  MergeBranchResponse,
  ModelCatalogResponse,
  MoveTaskBody,
  MoveTaskResponse,
  SessionArchiveResult,
  PromptCompletionsResponse,
  ProjectSessionView,
  RejectTaskBody,
  RunTaskBody,
  SessionWorkspaceResponse,
  SettingsResponse,
  StorageMigrationResult,
  StorageStatus,
  StateResponse,
  TaskRecord,
  TaskTemplate,
  TemplatesResponse,
  UpdateSettingsBody,
  UpdateTaskBody,
  WorktreeCleanupBody,
  WorktreeRemoveBody,
  WorkspaceView,
} from '../shared/api.ts'
import type { CommentRecord, TaskSummary } from '../shared/protocol.ts'
import { UNAUTHORIZED_PREFIX, withKeyHeaders } from './http-key.ts'
import { openSseStream } from './sse-stream.ts'

/**
 * An API failure that carries the server error code (e.g. 'not_found').
 *
 * The message keeps the canonical `taskboard: <code>: <message>` shape so
 * existing string checks keep working, but callers that need to branch on
 * the code (e.g. "this session has no workspace") read `code` instead of
 * matching a substring of the human text.
 */
export class TaskboardApiError extends Error {
  /** The server error code (envelope `error.code`). */
  readonly code: string

  constructor(code: string, message: string) {
    super(`taskboard: ${code}: ${message}`)
    this.name = 'TaskboardApiError'
    this.code = code
  }
}

/** Unwrap the envelope while keeping transport and payload failures distinct. */
async function unwrap<T>(pending: Response | Promise<Response>, path: string, signal?: AbortSignal): Promise<T> {
  const hasTimeoutName = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && 'name' in value && value.name === 'TimeoutError'
  const timedOut = (error: unknown): boolean =>
    hasTimeoutName(error) || (signal?.aborted === true && hasTimeoutName(signal.reason))
  const aborted = (error: unknown): boolean =>
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  let res: Response
  try {
    res = await pending
  } catch (error) {
    // An external abort is a cancellation, not a broken request: rethrow the
    // AbortError untouched so callers can tell "canceled" from "failed"
    // instead of seeing a generic network error.
    if (aborted(error)) throw error
    throw new Error(`taskboard: ${path}: ${timedOut(error) ? 'request timed out' : 'network request failed'}`, { cause: error })
  }
  let raw: string
  try {
    raw = await res.text()
  } catch (error) {
    throw new Error(`taskboard: ${path}: ${timedOut(error) ? 'response body timed out' : 'response body read failed'} (HTTP ${res.status})`, { cause: error })
  }
  if (res.status === 401) {
    // The key gate answers 401 with our JSON envelope; a 401 from another
    // layer (proxy, host auth) carries HTML or an empty body. Normalize every
    // 401 into the canonical prefix, or the board shows a raw error instead of
    // the refresh banner. Checked BEFORE the empty-body guard on purpose: a
    // 401 with no body must still read as a credential failure.
    let message = `HTTP 401 from ${path}`
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown } }
      if (typeof parsed.error?.message === 'string') message = parsed.error.message
    } catch { /* not JSON: keep the plain message */ }
    throw new Error(`${UNAUTHORIZED_PREFIX}${message}`)
  }
  if (raw.trim().length === 0) throw new Error(`taskboard: ${path}: empty response body (HTTP ${res.status})`)
  let body: unknown
  try {
    body = JSON.parse(raw) as unknown
  } catch (error) {
    const contentType = res.headers.get('content-type') ?? ''
    const kind = contentType.toLowerCase().includes('json') ? 'invalid JSON response' : 'non-JSON response'
    throw new Error(`taskboard: ${path}: ${kind} (HTTP ${res.status})`, { cause: error })
  }
  if (typeof body !== 'object' || body === null || !('ok' in body) || typeof body.ok !== 'boolean') {
    throw new Error(`taskboard: ${path}: invalid API response (HTTP ${res.status})`)
  }
  if (!body.ok) {
    const failure = body as Partial<ApiResult<T>>
    if (!('error' in failure) || typeof failure.error?.code !== 'string' || typeof failure.error.message !== 'string') {
      throw new Error(`taskboard: ${path}: invalid API error response (HTTP ${res.status})`)
    }
    throw new TaskboardApiError(failure.error.code, failure.error.message)
  }
  if (!('value' in body)) throw new Error(`taskboard: ${path}: invalid API response (HTTP ${res.status})`)
  if (!res.ok) throw new Error(`taskboard: ${path}: HTTP ${res.status} with success body`)
  return body.value as T
}

/** Request timeout (S15: a hung fetch must never pin refreshInFlight forever). */
const TIMEOUT_MS = 10_000

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const combined = signal === undefined ? timeout : AbortSignal.any([timeout, signal])
  return unwrap<T>(fetch(path, { headers: withKeyHeaders(), signal: combined }), path, combined)
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  return unwrap<T>(fetch(path, {
    method: 'POST',
    headers: withKeyHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal,
  }), path, signal)
}

/** Upload raw image bytes; a custom header keeps the route outside simple CSRF requests. */
async function uploadImage(file: Blob): Promise<AttachmentUpload> {
  const path = '/dsh-kanban/assets'
  const signal = AbortSignal.timeout(30_000)
  return unwrap<AttachmentUpload>(fetch(path, {
    method: 'POST',
    headers: withKeyHeaders({ 'content-type': file.type, 'x-dsh-kanban-upload': '1' }),
    body: file,
    signal,
  }), path, signal)
}

/** Route client face (the controller consumes this narrow surface). */
export interface TaskboardClient {
  state(options?: { excludeDone?: boolean }): Promise<StateResponse>
  workspaces(): Promise<WorkspaceView[]>
  projectSessions(workspaceId: string): Promise<{ sessions: ProjectSessionView[] }>
  create(body: CreateTaskBody): Promise<TaskSummary>
  get(id: string): Promise<TaskRecord>
  update(id: string, body: UpdateTaskBody): Promise<TaskSummary>
  move(id: string, body: MoveTaskBody): Promise<MoveTaskResponse>
  archiveSessions?(id: string): Promise<SessionArchiveResult>
  /** Quick-reject (card ✗): back to todo + optional comment, one mutation. */
  reject(id: string, body: RejectTaskBody): Promise<TaskSummary>
  comment(id: string, bodyText: string): Promise<CommentRecord>
  /** Issue #51: deliver pending user comments to the task's conversation (optionally posting one first). */
  commentRun(id: string, bodyText: string): Promise<CommentRunResponse>
  /** Persist an image and return the short Markdown-safe URL. */
  uploadImage(file: Blob): Promise<AttachmentUpload>
  remove(id: string, body: DeleteTaskBody): Promise<{ trashed?: boolean; purged?: boolean }>
  /** Trigger a manual run (fresh in-project session); `reuse: true` = 续跑. */
  run(id: string, body?: RunTaskBody): Promise<{ executionId: string; sessionId: string }>
  /** Cancel the running execution (stops the agent session; task returns to todo). */
  cancel(id: string): Promise<{ cancelled: true; executionId: string }>
  /** Merge the task branch into the main worktree (--no-ff, user-only). */
  mergeBranch(id: string): Promise<MergeBranchResponse>
  /** Remove the task's worktree checkout(s); optionally delete its branch. */
  worktreeRemove(id: string, body: WorktreeRemoveBody): Promise<{ removed: true; branchDeleted: boolean; branchError?: string }>
  /** Health diagnostics (⚙ panel). */
  diagnostics(): Promise<DiagnosticsResponse>
  /** Drop every durable queue entry (board queue panel). */
  clearQueue(): Promise<QueueClearResponse>
  /** Clean up one orphan worktree checkout directory (official pool, path-based). */
  worktreeCleanup(body: WorktreeCleanupBody): Promise<{ cleaned: true; path: string }>
  /** Diff view: one execution's commit or changed path (read-only, capped). */
  diff(taskId: string, query: { execution: string; commit?: string; path?: string; repo?: string }): Promise<DiffResponse>
  /** Import dry-run: classify the uploaded ledger against the live one. */
  importPreview(file: unknown): Promise<ImportPreviewResponse>
  /** Commit an import (merge upserts; replace swaps the whole ledger, backing it up first). */
  importCommit(mode: 'merge' | 'replace', ledger: unknown): Promise<ImportCommitResponse>
  /** List task templates. */
  templates(): Promise<TemplatesResponse>
  /** Create or replace a template. */
  templateUpsert(body: { id?: string; name: string; category?: string; task: TaskTemplate['task'] }): Promise<TaskTemplate>
  /** Delete a template by id. */
  templateDelete(id: string): Promise<{ deleted: boolean }>
  /** Board settings (0.5.0; absent fields = factory defaults). */
  settings(): Promise<SettingsResponse>
  /** Replace board settings (whole-object semantics; affects new tasks only). */
  updateSettings(body: UpdateSettingsBody): Promise<SettingsResponse>
  /** Inspect and validate the host-side data directory. */
  storage(): Promise<StorageStatus>
  checkStorage(directory: string): Promise<StorageStatus>
  /** Move ledger, templates, and attachments together. */
  migrateStorage(directory: string): Promise<StorageMigrationResult>
  /** Prompt completions for skills and slash commands (0.5.5). */
  promptCompletions(): Promise<PromptCompletionsResponse>
  /** Model catalog and agent preset roster (0.5.5). */
  modelCatalog(): Promise<ModelCatalogResponse>
  /** Resolve the workspace a session belongs to (session view board). */
  sessionWorkspace(sessionId: string, signal?: AbortSignal): Promise<SessionWorkspaceResponse>
  /** Subscribe to change frames; the disposer stops the stream. */
  stream(onChange: (event: ChangeEvent) => void, onGap: () => void, onUnauthorized?: () => void): () => void
}

/** Build the change stream over fetch (header-carried key, no URL credential). */
export function createClient(): TaskboardClient {
  return {
    state: (options) => {
      const query = options?.excludeDone === true ? '?excludeDone=true' : ''
      return get<StateResponse>(`/dsh-kanban/state${query}`)
    },
    workspaces: () => get<WorkspaceView[]>('/dsh-kanban/workspaces'),
    projectSessions: workspaceId => get<{ sessions: ProjectSessionView[] }>(`/dsh-kanban/project-sessions?workspaceId=${encodeURIComponent(workspaceId)}`),
    create: body => post('/dsh-kanban/tasks', body),
    get: id => get<TaskRecord>(`/dsh-kanban/tasks/${encodeURIComponent(id)}`),
    update: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/update`, body),
    move: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/move`, body),
    archiveSessions: id => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/archive-sessions`, {}),
    reject: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/reject`, body),
    comment: (id, bodyText) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/comment`, { body: bodyText }),
    commentRun: (id, bodyText) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/comment-run`, { body: bodyText }),
    uploadImage,
    remove: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/delete`, body),
    run: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/run`, body ?? {}),
    cancel: id => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/cancel`, {}),
    mergeBranch: id => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/merge`, {}),
    worktreeRemove: (id, body) => post(`/dsh-kanban/tasks/${encodeURIComponent(id)}/worktree-remove`, body),
    diagnostics: () => get<DiagnosticsResponse>('/dsh-kanban/diagnostics'),
    clearQueue: () => post<QueueClearResponse>('/dsh-kanban/queue/clear', {}),
    worktreeCleanup: body => post('/dsh-kanban/worktree-cleanup', body),
    diff: (taskId, query) => {
      const params = new URLSearchParams({ execution: query.execution })
      if (query.commit !== undefined) params.set('commit', query.commit)
      if (query.path !== undefined) params.set('path', query.path)
      if (query.repo !== undefined) params.set('repo', query.repo)
      return get<DiffResponse>(`/dsh-kanban/tasks/${encodeURIComponent(taskId)}/diff?${params.toString()}`)
    },
    importPreview: file => post('/dsh-kanban/import/preview', file),
    importCommit: (mode, ledger) => post('/dsh-kanban/import', { mode, ledger }),
    templates: () => get<TemplatesResponse>('/dsh-kanban/templates'),
    templateUpsert: body => post('/dsh-kanban/templates', body),
    templateDelete: id => post('/dsh-kanban/templates/delete', { id }),
    settings: () => get<SettingsResponse>('/dsh-kanban/settings'),
    updateSettings: body => post('/dsh-kanban/settings/update', body),
    storage: () => get<StorageStatus>('/dsh-kanban/storage'),
    checkStorage: directory => post<StorageStatus>('/dsh-kanban/storage/check', { directory }),
    migrateStorage: directory => {
      const path = '/dsh-kanban/storage/migrate'
      const signal = AbortSignal.timeout(120_000)
      return unwrap<StorageMigrationResult>(fetch(path, {
        method: 'POST',
        headers: withKeyHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ directory }),
        signal,
      }), path, signal)
    },
    promptCompletions: () => get<PromptCompletionsResponse>('/dsh-kanban/prompt-completions'),
    modelCatalog: () => get<ModelCatalogResponse>('/dsh-kanban/model-catalog'),
    sessionWorkspace: (sessionId, signal) => get<SessionWorkspaceResponse>(`/dsh-kanban/session-workspace?sessionId=${encodeURIComponent(sessionId)}`, signal),
    // The stream is a fetch-backed reader (not EventSource): the key rides a
    // request header, so the URL stays free of credentials. See sse-stream.ts.
    stream(onChange, onGap, onUnauthorized) {
      return openSseStream({ onChange, onGap, onUnauthorized })
    },
  }
}
