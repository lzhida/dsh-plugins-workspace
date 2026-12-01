// @vitest-environment jsdom
/**
 * SecureImage (leak-surface series 1/2): images must never carry a
 * credential in their URL — same-origin images go through fetch + object
 * URL, off-origin images load directly without any credential.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { SecureImage } from './SecureImage.tsx'
import { KEY_HEADER, KEY_META_NAME } from '../../shared/http-key-contract.ts'

const KEY = 'a'.repeat(64)

function injectMeta(content?: string): void {
  const meta = document.createElement('meta')
  meta.setAttribute('name', KEY_META_NAME)
  if (content !== undefined) meta.setAttribute('content', content)
  document.head.appendChild(meta)
}

beforeEach(() => {
  injectMeta(KEY)
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:fake-object-url'),
    revokeObjectURL: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('dsh-kanban SecureImage（泄露面系列 1/2）', () => {
  it('跨源图片直连加载，且不发起任何带凭据的请求', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['x']), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<SecureImage url="https://evil.example/x.png" alt="remote" />)
    const image = await screen.findByAltText('remote')
    expect(image.getAttribute('src')).toBe('https://evil.example/x.png')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('同源图片走 fetch + blob：请求带密钥头，渲染的是 object URL', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['x']), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<SecureImage url="/dsh-kanban/assets/a.png" alt="local" />)
    const image = await screen.findByAltText('local')
    expect(image.getAttribute('src')).toBe('blob:fake-object-url')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(url)).toBe('/dsh-kanban/assets/a.png')
    expect(String(url)).not.toContain('key=')
    expect((init.headers as Record<string, string>)[KEY_HEADER]).toBe(KEY)
  })

  it('加载失败时显示 alt 占位，不渲染图片', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })))
    render(<SecureImage url="/dsh-kanban/assets/missing.png" alt="gone" />)
    await waitFor(() => { expect(screen.getByText('gone')).toBeTruthy() })
    expect(screen.queryByAltText('gone')).toBeNull()
  })

  it('换 URL 后失败状态复位（H1 回归护栏）', async () => {
    let status = 404
    vi.stubGlobal('fetch', vi.fn(async () => new Response(status === 404 ? 'nope' : new Blob(['x']), { status })))
    const view = render(<SecureImage url="/dsh-kanban/assets/a.png" alt="first" />)
    await waitFor(() => { expect(screen.getByText('first')).toBeTruthy() })
    status = 200
    view.rerender(<SecureImage url="/dsh-kanban/assets/b.png" alt="second" />)
    await waitFor(() => { expect(screen.getByAltText('second')).toBeTruthy() })
  })

  it('卸载时回收 object URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x']), { status: 200 })))
    const view = render(<SecureImage url="/dsh-kanban/assets/a.png" alt="local" />)
    await screen.findByAltText('local')
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake-object-url')
  })
})
