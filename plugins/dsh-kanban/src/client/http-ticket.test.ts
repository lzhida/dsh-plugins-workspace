// @vitest-environment jsdom
/**
 * Client side of the read-only ticket channel (leak-surface series 1/2).
 *
 * The browser exchanges the boot key (header only) for a short-lived ticket;
 * the ticket then travels in `?ticket=`, so the long-lived credential never
 * enters a URL.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEY_META_NAME, TICKET_QUERY_PARAM } from '../shared/http-key-contract.ts'
import { fetchHttpTicket, resetHttpTicketCache, withTicketQuery } from './http-ticket.ts'
import { TicketEndpointMissingError } from './http-ticket.ts'

const KEY = 'a'.repeat(64)
const TICKET = 't'.repeat(64)

function injectMeta(content?: string): void {
  const meta = document.createElement('meta')
  meta.setAttribute('name', KEY_META_NAME)
  if (content !== undefined) meta.setAttribute('content', content)
  document.head.appendChild(meta)
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetHttpTicketCache()
})

describe('dsh-kanban 只读票据客户端（泄露面系列 1/2）', () => {
  it('用密钥换票据：返回票据与过期时刻', async () => {
    injectMeta(KEY)
    const expiresAt = Date.now() + 3_600_000
    const fetchMock = vi.fn(async (...args: [string, RequestInit?]) => jsonResponse({ ok: true, value: { ticket: TICKET, expiresAt } }))
    vi.stubGlobal('fetch', fetchMock)
    const issued = await fetchHttpTicket()
    expect(issued.ticket).toBe(TICKET)
    expect(issued.expiresAt).toBe(expiresAt)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // The key travels in the header, never in the URL.
    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).not.toContain(KEY)
    expect(url).not.toContain('key=')
  })

  it('票据在有效期内复用缓存，不重复请求', async () => {
    injectMeta(KEY)
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, value: { ticket: TICKET, expiresAt: Date.now() + 3_600_000 } }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchHttpTicket()
    await fetchHttpTicket()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('force 强制续期，重新请求一次', async () => {
    injectMeta(KEY)
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, value: { ticket: TICKET, expiresAt: Date.now() + 3_600_000 } }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchHttpTicket()
    await fetchHttpTicket(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('并发调用共享同一次请求', async () => {
    injectMeta(KEY)
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, value: { ticket: TICKET, expiresAt: Date.now() + 3_600_000 } }))
    vi.stubGlobal('fetch', fetchMock)
    const [first, second] = await Promise.all([fetchHttpTicket(), fetchHttpTicket()])
    expect(first.ticket).toBe(TICKET)
    expect(second.ticket).toBe(TICKET)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('页面没有密钥时不发请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, value: {} }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchHttpTicket()).rejects.toThrowError(/unauthorized/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('宿主拒绝签发时抛出归一的 unauthorized 前缀', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'bad key' } }, 401)))
    await expect(fetchHttpTicket()).rejects.toThrowError(/taskboard: unauthorized:/)
  })

  it('响应畸形时抛出归一的 unauthorized 前缀', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: true, value: { ticket: 42 } })))
    await expect(fetchHttpTicket()).rejects.toThrowError(/taskboard: unauthorized:/)
  })

  it('宿主没有票据端点（旧版本）时抛出可识别的降级错误', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: false, error: { code: 'not_found', message: 'unknown workspace' } }, 404)))
    await expect(fetchHttpTicket()).rejects.toThrowError(TicketEndpointMissingError)
  })

  it('票据只追加到同源 URL，跨源原样返回', () => {
    const sameOrigin = withTicketQuery('/dsh-kanban/events', TICKET)
    expect(sameOrigin).toContain(`${TICKET_QUERY_PARAM}=${TICKET}`)
    const withQuery = withTicketQuery('/dsh-kanban/events?a=1', TICKET)
    expect(withQuery).toContain('a=1')
    expect(withQuery).toContain(`${TICKET_QUERY_PARAM}=${TICKET}`)
    expect(withTicketQuery('https://evil.example/x.png', TICKET)).toBe('https://evil.example/x.png')
    expect(withTicketQuery('//evil.example/x.png', TICKET)).toBe('//evil.example/x.png')
  })
})
