// @vitest-environment jsdom
/**
 * HTTP key transport on the client side (credential series 2/3).
 *
 * The host gate (series 1/3) rejects every request without the boot key.
 * These tests pin the transport contract: the key travels in one header for
 * fetches, in the query string for the two transports that cannot carry
 * headers (EventSource, <img>), and a rejected request surfaces as the
 * canonical unauthorized prefix the board banner recognizes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createClient } from './api.ts'
import { externalRequest } from './external-api.ts'
import type { CreateTaskBody } from '../shared/api.ts'
import { KEY_HEADER, KEY_META_NAME, KEY_QUERY_PARAM } from '../shared/http-key-contract.ts'
import { isUnauthorizedFailure, isUnauthorizedText, readHttpKey, withKeyHeaders, withKeyQuery } from './http-key.ts'

const KEY = 'a'.repeat(64)

function injectMeta(content?: string): void {
  const meta = document.createElement('meta')
  meta.setAttribute('name', KEY_META_NAME)
  if (content !== undefined) meta.setAttribute('content', content)
  document.head.appendChild(meta)
}

/** Minimal EventSource double: the real one is absent in jsdom. */
class FakeEventSource {
  static readonly CLOSED = 2
  static readonly CONNECTING = 0
  static instances: FakeEventSource[] = []
  readonly url: string
  readyState = FakeEventSource.CONNECTING
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(): void {}
  close(): void { this.readyState = FakeEventSource.CLOSED }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  FakeEventSource.instances = []
})

describe('dsh-kanban HTTP key 传输（凭据校验系列 2/3）', () => {
  it('readHttpKey 从宿主 meta 读取密钥', () => {
    injectMeta(KEY)
    expect(readHttpKey()).toBe(KEY)
  })

  it('readHttpKey：无 meta、空 content、纯空白都返回 null', () => {
    expect(readHttpKey()).toBeNull()
    injectMeta(undefined)
    expect(readHttpKey()).toBeNull()
    injectMeta('   ')
    expect(readHttpKey()).toBeNull()
  })

  it('withKeyQuery 给同源相对路径追加 ?key=', () => {
    injectMeta(KEY)
    const url = withKeyQuery('/dsh-kanban/events')
    expect(url.startsWith('/dsh-kanban/events?')).toBe(true)
    expect(url).toContain(`${KEY_QUERY_PARAM}=${KEY}`)
  })

  it('withKeyQuery 对已有 query 的路径用 &key= 追加', () => {
    injectMeta(KEY)
    expect(withKeyQuery('/dsh-kanban/assets/a.png?download=1'))
      .toBe(`/dsh-kanban/assets/a.png?download=1&${KEY_QUERY_PARAM}=${KEY}`)
  })

  it('withKeyQuery 不动绝对 URL 与 data: URL（防密钥外泄）', () => {
    injectMeta(KEY)
    expect(withKeyQuery('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png')
    expect(withKeyQuery('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
  })

  it('withKeyQuery 在无 meta 时原样返回（降级不崩）', () => {
    expect(withKeyQuery('/dsh-kanban/events')).toBe('/dsh-kanban/events')
  })

  it('withKeyHeaders 注入密钥 header 且保留已有 header', () => {
    injectMeta(KEY)
    const headers = withKeyHeaders({ 'content-type': 'application/json' })
    expect(headers[KEY_HEADER]).toBe(KEY)
    expect(headers['content-type']).toBe('application/json')
  })

  it('withKeyHeaders 在无 meta 时抛 unauthorized 前缀（请求不发出）', () => {
    expect(() => withKeyHeaders()).toThrowError(/unauthorized/)
  })

  it('isUnauthorizedText / isUnauthorizedFailure 只认归一前缀', () => {
    expect(isUnauthorizedText('taskboard: unauthorized: nope')).toBe(true)
    expect(isUnauthorizedText('network boom')).toBe(false)
    expect(isUnauthorizedFailure(new Error('taskboard: unauthorized: nope'))).toBe(true)
    expect(isUnauthorizedFailure(new Error('boom'))).toBe(false)
    expect(isUnauthorizedFailure('raw string')).toBe(false)
  })

  it('createClient().state() 的请求带密钥 header', async () => {
    injectMeta(KEY)
    let captured: RequestInit | undefined
    const fetcher = vi.fn(async (...args: [string, RequestInit?]) => {
      captured = args[1]
      return jsonResponse({ ok: true, value: { revision: 1 } })
    })
    vi.stubGlobal('fetch', fetcher)
    await createClient().state()
    expect((captured?.headers as Record<string, string>)[KEY_HEADER]).toBe(KEY)
  })

  it('401 envelope 抛出归一 unauthorized 前缀', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'bad key' } }, 401)))
    await expect(createClient().state()).rejects.toThrowError(/taskboard: unauthorized:/)
  })

  it('stream 经 EventSource 用 ?key= 连接，dispose 关闭流', () => {
    injectMeta(KEY)
    vi.stubGlobal('EventSource', FakeEventSource)
    const dispose = createClient().stream(() => {}, () => {})
    const source = FakeEventSource.instances[0]
    expect(source).toBeDefined()
    expect(source?.url).toContain(`${KEY_QUERY_PARAM}=${KEY}`)
    dispose()
    expect(source?.readyState).toBe(FakeEventSource.CLOSED)
  })

  it('服务器拒绝后流关闭（CLOSED）→ 触发 onUnauthorized', () => {
    injectMeta(KEY)
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUnauthorized = vi.fn()
    createClient().stream(() => {}, () => {}, onUnauthorized)
    const source = FakeEventSource.instances[0]
    if (source === undefined) throw new Error('EventSource double was not constructed')
    source.readyState = FakeEventSource.CLOSED
    source.onerror?.()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('网络抖动（保持 CONNECTING 由浏览器自动重连）不触发 onUnauthorized', () => {
    injectMeta(KEY)
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUnauthorized = vi.fn()
    createClient().stream(() => {}, () => {}, onUnauthorized)
    const source = FakeEventSource.instances[0]
    if (source === undefined) throw new Error('EventSource double was not constructed')
    source.onerror?.()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('externalRequest 的 401 归一为 unauthorized 前缀', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'stale' } }, 401)))
    await expect(externalRequest('/status')).rejects.toThrowError(/taskboard: unauthorized:/)
  })

  it('401 的非 envelope 形态（空 body / 非 JSON）同样归一为 unauthorized 前缀', async () => {
    injectMeta(KEY)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
    await expect(createClient().state()).rejects.toThrowError(/taskboard: unauthorized:/)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>401</html>', { status: 401, headers: { 'content-type': 'text/html' } })))
    await expect(createClient().state()).rejects.toThrowError(/taskboard: unauthorized:/)
  })

  it('withKeyQuery 不给协议相对 URL 追加 key（防密钥外泄）', () => {
    injectMeta(KEY)
    // A protocol-relative URL resolves to another origin; the backslash
    // variant is normalized to an authority by browsers. Neither may carry
    // the key.
    expect(withKeyQuery('//evil.example/x.png')).toBe('//evil.example/x.png')
    expect(withKeyQuery('/\\evil.example/x.png')).toBe('/\\evil.example/x.png')
    expect(withKeyQuery('https://evil.example/x.png')).toBe('https://evil.example/x.png')
  })

  it('请求矩阵：无 key 不发请求、错 key 归一 401、对 key 的 GET/POST 都带 header', async () => {
    // No key: the guard fails before the request leaves the page.
    const noKeyFetch = vi.fn(async () => jsonResponse({ ok: true, value: {} }))
    vi.stubGlobal('fetch', noKeyFetch)
    await expect(createClient().state()).rejects.toThrowError(/unauthorized/)
    expect(noKeyFetch).not.toHaveBeenCalled()

    // Wrong key: the request goes out with the wrong key and the gate's 401
    // is normalized into the canonical prefix.
    injectMeta('b'.repeat(64))
    let wrongInit: RequestInit | undefined
    const wrongFetch = vi.fn(async (...args: [string, RequestInit?]) => {
      wrongInit = args[1]
      return jsonResponse({ ok: false, error: { code: 'unauthorized', message: 'bad key' } }, 401)
    })
    vi.stubGlobal('fetch', wrongFetch)
    await expect(createClient().state()).rejects.toThrowError(/taskboard: unauthorized:/)
    expect(wrongFetch).toHaveBeenCalledTimes(1)
    expect((wrongInit?.headers as Record<string, string>)[KEY_HEADER]).toBe('b'.repeat(64))

    // Right key: GET and POST both carry the header.
    document.head.innerHTML = ''
    injectMeta(KEY)
    const inits: RequestInit[] = []
    const goodFetch = vi.fn(async (...args: [string, RequestInit?]) => {
      if (args[1] !== undefined) inits.push(args[1])
      return jsonResponse({ ok: true, value: { revision: 1 } })
    })
    vi.stubGlobal('fetch', goodFetch)
    await createClient().state()
    await createClient().create({ title: 't', description: 'd' } as unknown as CreateTaskBody)
    expect(inits.length).toBeGreaterThanOrEqual(2)
    for (const init of inits) {
      expect((init.headers as Record<string, string>)[KEY_HEADER]).toBe(KEY)
    }
  })

  it('SSE 连续失败达到上限 → 停止重连并提示刷新', () => {
    injectMeta(KEY)
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUnauthorized = vi.fn()
    createClient().stream(() => {}, () => {}, onUnauthorized)
    const source = FakeEventSource.instances[0]
    if (source === undefined) throw new Error('EventSource double was not constructed')
    // A rejected key makes the browser reconnect forever; the stream gives up
    // after a run of failures instead of hammering the gate.
    for (let attempt = 0; attempt < 5; attempt++) source.onerror?.()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(source.readyState).toBe(FakeEventSource.CLOSED)
  })

  it('SSE 重连成功后失败计数复位', () => {
    injectMeta(KEY)
    vi.stubGlobal('EventSource', FakeEventSource)
    const onUnauthorized = vi.fn()
    createClient().stream(() => {}, () => {}, onUnauthorized)
    const source = FakeEventSource.instances[0]
    if (source === undefined) throw new Error('EventSource double was not constructed')
    for (let attempt = 0; attempt < 4; attempt++) source.onerror?.()
    source.onopen?.()
    source.onerror?.()
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('看板内所有 <img> 的 src 都经 withKeyQuery 包裹（源码断言）', () => {
    // The test may run from the repo root (pnpm test) or from the package
    // dir (pnpm -C … exec vitest): locate the package root either way.
    const target = 'src/client/board/TaskDetail.tsx'
    let root = ''
    for (let dir = process.cwd(), depth = 0; depth < 6; depth++) {
      if (existsSync(resolve(dir, target))) { root = dir; break }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    if (root === '') {
      const pluginsDir = resolve(process.cwd(), 'plugins')
      if (existsSync(pluginsDir)) {
        for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const candidate = resolve(pluginsDir, entry.name)
          if (existsSync(resolve(candidate, target))) { root = candidate; break }
        }
      }
    }
    expect(root).not.toBe('')
    // Scan every board component: a new <img> anywhere must carry the key.
    const boardDir = resolve(root, 'src/client/board')
    const files = readdirSync(boardDir).filter(name => name.endsWith('.tsx'))
    expect(files.length).toBeGreaterThan(0)
    let checked = 0
    for (const name of files) {
      const source = readFileSync(resolve(boardDir, name), 'utf8')
      const srcs = [...source.matchAll(/<img\b[^>]*\bsrc=\{([^}]*)\}/g)].map(match => match[1] ?? '')
      for (const expression of srcs) {
        checked += 1
        expect(`${name}: ${expression}`).toContain('withKeyQuery(')
      }
    }
    expect(checked).toBeGreaterThanOrEqual(2)
  })
})
