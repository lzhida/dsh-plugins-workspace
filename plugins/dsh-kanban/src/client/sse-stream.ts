/**
 * Server-sent event stream reader for the /dsh-kanban change feed.
 *
 * The panel used to subscribe with `EventSource`, which cannot set request
 * headers — that forced the boot key into the URL (`?key=`, later `?ticket=`),
 * where it leaked into browser history, proxy logs and the host access log.
 * This reader uses `fetch` instead: the key rides the `x-dsh-kanban-key`
 * header and the URL stays completely credential-free. Reconnect, failure
 * counting and revision-gap reconciliation live here so the board's behaviour
 * is unchanged.
 *
 * @module dsh-kanban/client/sse-stream
 */
import type { ChangeEvent } from '../shared/api.ts'
import { isUnauthorizedFailure, withKeyHeaders } from './http-key.ts'

/** Consecutive stream failures before we ask the board to reload. */
const MAX_STREAM_FAILURES = 5
/** Delay between reconnects (matches the host's `retry: 2000` frame). */
const RETRY_DELAY_MS = 2_000

/** Callbacks the board supplies when it opens the stream. */
export interface SseStreamCallbacks {
  onChange: (event: ChangeEvent) => void
  onGap: () => void
  onUnauthorized?: () => void
}

/** A mutable revision slot shared across reconnects. */
interface RevisionSlot {
  value: number | undefined
}

/** Dispatch one parsed frame to the board callbacks. */
function dispatch(eventType: string, data: string, callbacks: SseStreamCallbacks, revision: RevisionSlot): void {
  if (eventType === 'hello') {
    let payload: { revision: number }
    try { payload = JSON.parse(data) as { revision: number } } catch { return } // malformed frame → ignore
    if (revision.value !== undefined && payload.revision !== revision.value) callbacks.onGap()
    revision.value = payload.revision
    return
  }
  if (eventType === 'change') {
    let payload: ChangeEvent
    try { payload = JSON.parse(data) as ChangeEvent } catch { return } // malformed frame → ignore
    // A gap means we missed frames while disconnected: reconcile fully.
    if (revision.value !== undefined && payload.revision !== revision.value + 1) callbacks.onGap()
    revision.value = payload.revision
    callbacks.onChange(payload)
  }
}

/** Dispatch every complete `\n\n`-delimited frame; comments / `retry:` ignored. */
function dispatchFrame(frame: string, callbacks: SseStreamCallbacks, revision: RevisionSlot): void {
  let eventType = ''
  const dataLines: string[] = []
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) eventType = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
    // ':' comments and 'retry:' are intentionally ignored.
  }
  if (dataLines.length > 0) dispatch(eventType, dataLines.join('\n'), callbacks, revision)
}

/**
 * Open the change stream and return a disposer that stops it. `retryDelayMs`
 * is injectable so tests do not wait the full two seconds per reconnect.
 */
export function openSseStream(callbacks: SseStreamCallbacks, retryDelayMs = RETRY_DELAY_MS): () => void {
  let disposed = false
  let controller: AbortController | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let failures = 0
  const revision: RevisionSlot = { value: undefined }

  const connect = async (): Promise<void> => {
    if (disposed) return
    const abort = new AbortController()
    controller = abort
    try {
      // Throws the canonical unauthorized prefix when the page carries no
      // meta — handled below as a credential failure (no request is sent).
      const headers = withKeyHeaders()
      const response = await fetch('/dsh-kanban/events', { headers, signal: abort.signal })
      if (disposed) {
        // Fetch resolved but the stream was disposed while pending: release
        // the response body instead of leaving it unread (V2 low #5).
        void response.body?.cancel().catch(() => {})
        return
      }
      if (response.status === 401) {
        callbacks.onUnauthorized?.()
        return
      }
      if (!response.ok || response.body === null) throw new Error(`SSE HTTP ${response.status}`)
      const current = response.body.getReader()
      reader = current
      const decoder = new TextDecoder()
      let buffer = ''
      while (!disposed) {
        const { done, value } = await current.read()
        // A dispose during the pending read can settle it with a queued chunk;
        // never dispatch callbacks into an unmounted board (V2 medium #2).
        if (disposed) break
        if (done) break
        if (value !== undefined && value.byteLength > 0) {
          // Only real traffic proves the channel healthy — an accepted
          // connection that closes immediately must still count as a failure.
          failures = 0
        }
        buffer += decoder.decode(value, { stream: true })
        let split: number
        while ((split = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, split)
          buffer = buffer.slice(split + 2)
          dispatchFrame(frame, callbacks, revision)
        }
      }
    } catch (error) {
      if (disposed) return
      if (isUnauthorizedFailure(error)) {
        callbacks.onUnauthorized?.()
        return
      }
      // Network error / bad status / broken stream — fall through to the
      // reconnect path and let the failure counter bound the attempts.
    }
    if (disposed) return
    failures += 1
    if (failures >= MAX_STREAM_FAILURES) {
      callbacks.onUnauthorized?.()
      return
    }
    await new Promise<void>(resolve => setTimeout(resolve, retryDelayMs))
    if (!disposed) void connect()
  }

  void connect()
  return () => {
    disposed = true
    controller?.abort()
    // Cancel a pending read so the async loop can settle instead of hanging.
    void reader?.cancel().catch(() => {})
  }
}
