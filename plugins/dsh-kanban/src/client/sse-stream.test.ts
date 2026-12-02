// @vitest-environment jsdom
/**
 * fetch-backed change stream (leak-surface series 2/2).
 *
 * The stream must carry the boot key in a request header — never in the URL —
 * parse the SSE frames, reconcile revision gaps, boundedly reconnect, and
 * surface a rotated key as the canonical unauthorized callback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEY_HEADER, KEY_META_NAME } from '../shared/http-key-contract.ts'
import type { ChangeEvent } from '../shared/api.ts'
import { openSseStream } from './sse-stream.ts'

const KEY = 'a'.repeat(64)

function injectMeta(content: string = KEY): void {
  const meta = document.createElement('meta')
  meta.setAttribute('name', KEY_META_NAME)
  meta.setAttribute('content', content)
  document.head.appendChild(meta)
}

/** Build a Response whose body emits SSE frames then closes. */
function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** A Response whose body stays open and emits nothing (EOF-free reconnect). */
function hangingResponse(): Response {
  const body = new ReadableStream<Uint8Array>({ start() {} })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** Emit frames on the first connection only; later reconnections hang. */
function framesOnce(frames: string[]): () => Promise<Response> {
  let first = true
  return async () => {
    if (first) { first = false; return sseResponse(frames) }
    return hangingResponse()
  }
}

const hello = (revision: number): string => `event: hello\ndata: ${JSON.stringify({ revision })}\n\n`
const change = (event: ChangeEvent): string => `event: change\ndata: ${JSON.stringify(event)}\n\n`
const sampleChange = (revision: number): ChangeEvent => ({
  revision,
  kind: 'task-updated',
  tasks: [],
})

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('dsh-kanban fetch 事件流（泄露面 2/2）', () => {
  it('用 header 带密钥连接，URL 不含任何凭据', async () => {
    injectMeta()
    let url = ''
    let init: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn(async (...args: [string, RequestInit?]) => {
      url = args[0]
      init = args[1]
      return sseResponse([hello(1)])
    }))
    const dispose = openSseStream({ onChange: () => {}, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(url).not.toBe('') })
    expect(url).toBe('/dsh-kanban/events')
    expect(url).not.toContain('key')
    expect(url).not.toContain(KEY)
    expect((init?.headers as Record<string, string>)[KEY_HEADER]).toBe(KEY)
    dispose()
  })

  it('解析 hello/change 帧并回调 onChange', async () => {
    injectMeta()
    vi.stubGlobal('fetch', vi.fn(framesOnce([hello(5), change(sampleChange(6))])))
    const onChange = vi.fn()
    const dispose = openSseStream({ onChange, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(onChange).toHaveBeenCalledTimes(1) })
    expect(onChange.mock.calls[0]![0]).toEqual(sampleChange(6))
    dispose()
  })

  it('revision 不连续时回调 onGap', async () => {
    injectMeta()
    // hello=5, then a change at 7 (skipped 6) → gap.
    vi.stubGlobal('fetch', vi.fn(framesOnce([hello(5), change(sampleChange(7))])))
    const onGap = vi.fn()
    const dispose = openSseStream({ onChange: () => {}, onGap }, 1)
    await vi.waitFor(() => { expect(onGap).toHaveBeenCalledTimes(1) })
    dispose()
  })

  it('畸形帧被忽略，后续合法帧仍正常派发', async () => {
    injectMeta()
    vi.stubGlobal('fetch', vi.fn(framesOnce([
      'event: change\ndata: not-json\n\n',
      'retry: 2000\n\n',
      ': ping\n\n',
      hello(5),
      change(sampleChange(6)),
    ])))
    const onChange = vi.fn()
    const dispose = openSseStream({ onChange, onGap: () => {} }, 1)
    // A non-empty assertion: the malformed frames must not swallow the good one.
    await vi.waitFor(() => { expect(onChange).toHaveBeenCalledTimes(1) })
    expect(onChange.mock.calls[0]![0]).toEqual(sampleChange(6))
    dispose()
  })

  it('跨 chunk 拆帧：一帧被切成多段仍能正确解析（buffer 累积）', async () => {
    injectMeta()
    const encoder = new TextEncoder()
    const full = hello(5) + change(sampleChange(6))
    // Split inside the JSON payload, not on a frame boundary.
    const cut = full.indexOf('"revision"') + 4
    const chunks = [full.slice(0, cut), full.slice(cut, cut + 7), full.slice(cut + 7)]
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        controller.close()
      },
    })
    const fetcher = vi.fn(async () => new Response(body, { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    const onChange = vi.fn()
    const dispose = openSseStream({ onChange, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(onChange).toHaveBeenCalledTimes(1) })
    expect(onChange.mock.calls[0]![0]).toEqual(sampleChange(6))
    dispose()
  })

  it('一个 chunk 内连续两帧都能解析', async () => {
    injectMeta()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(hello(5) + change(sampleChange(6)) + change(sampleChange(7))))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
    const onChange = vi.fn()
    const dispose = openSseStream({ onChange, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(onChange).toHaveBeenCalledTimes(2) })
    expect(onChange.mock.calls[0]![0]).toEqual(sampleChange(6))
    expect(onChange.mock.calls[1]![0]).toEqual(sampleChange(7))
    dispose()
  })

  it('dispose 后挂起 read 返回旧 chunk 也不派发回调（V2 中危竞态）', async () => {
    injectMeta()
    let settleRead: ((v: ReadableStreamReadResult<Uint8Array>) => void) | null = null
    // Custom reader: first read() hangs; resolve it with a queued chunk AFTER
    // dispose — the `if (disposed) break` guard must swallow it. Build the
    // response as a plain object because `new Response(body)` normalizes a
    // non-standard body into a string stream and bypasses our fake reader.
    const fakeBody = {
      getReader: () => ({
        read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => { settleRead = resolve }),
        cancel: () => Promise.resolve(),
      }),
    } as unknown as ReadableStream<Uint8Array>
    const fakeResponse = { status: 200, ok: true, body: fakeBody } as Response
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse))
    const onChange = vi.fn()
    const dispose = openSseStream({ onChange, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(settleRead).not.toBeNull() })
    dispose()
    settleRead!({ done: false, value: new TextEncoder().encode(change(sampleChange(9))) })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('401 响应立即回调 onUnauthorized', async () => {
    injectMeta()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
    const onUnauthorized = vi.fn()
    const dispose = openSseStream({ onChange: () => {}, onGap: () => {}, onUnauthorized }, 1)
    await vi.waitFor(() => { expect(onUnauthorized).toHaveBeenCalledTimes(1) })
    dispose()
  })

  it('无 meta 时不发请求，直接回调 onUnauthorized', async () => {
    const fetcher = vi.fn(async () => sseResponse([hello(1)]))
    vi.stubGlobal('fetch', fetcher)
    const onUnauthorized = vi.fn()
    const dispose = openSseStream({ onChange: () => {}, onGap: () => {}, onUnauthorized }, 1)
    await vi.waitFor(() => { expect(onUnauthorized).toHaveBeenCalledTimes(1) })
    expect(fetcher).not.toHaveBeenCalled()
    dispose()
  })

  it('断线后续期重连；连续失败达上限才提示刷新', async () => {
    injectMeta()
    // Every response closes immediately with no frames → repeated reconnects
    // until the failure counter reaches MAX_STREAM_FAILURES (5).
    const fetcher = vi.fn(async (..._args: [string, RequestInit?]) => sseResponse([]))
    vi.stubGlobal('fetch', fetcher)
    const onUnauthorized = vi.fn()
    const dispose = openSseStream({ onChange: () => {}, onGap: () => {}, onUnauthorized }, 1)
    await vi.waitFor(() => { expect(onUnauthorized).toHaveBeenCalledTimes(1) })
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(5)
    // URL stays credential-free across every reconnect.
    for (const [url] of fetcher.mock.calls) expect(url).toBe('/dsh-kanban/events')
    dispose()
  })

  it('dispose 中止进行中的请求', async () => {
    injectMeta()
    let signal: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn(async (...args: [string, RequestInit?]) => {
      signal = args[1]?.signal ?? undefined
      return sseResponse([hello(1)])
    }))
    const dispose = openSseStream({ onChange: () => {}, onGap: () => {} }, 1)
    await vi.waitFor(() => { expect(signal).toBeDefined() })
    dispose()
    expect(signal?.aborted).toBe(true)
  })
})
