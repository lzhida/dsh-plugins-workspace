// @vitest-environment jsdom
/**
 * HTTP key transport on the client side (credential series 2/3).
 *
 * The host gate (series 1/3) rejects every request without the boot key.
 * These tests pin the transport contract: the key travels in one header for
 * every request (including the fetch-backed change stream and attachment
 * images), and a rejected request surfaces as the canonical unauthorized
 * prefix the board banner recognizes. Since 0.4.0 there is no URL transport
 * at all — `withKeyQuery` / `?key=` / `?ticket=` were removed entirely.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createClient } from './api.ts'
import { externalRequest } from './external-api.ts'
import type { CreateTaskBody } from '../shared/api.ts'
import { KEY_HEADER, KEY_META_NAME } from '../shared/http-key-contract.ts'
import { isUnauthorizedFailure, isUnauthorizedText, readHttpKey, withKeyHeaders } from './http-key.ts'

const KEY = 'a'.repeat(64)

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

  it('请求矩阵：无 key 不发请求、错 key 归一 401、对 key 的 GET/POST 都带 header', async () => {
    const noKeyFetch = vi.fn(async () => jsonResponse({ ok: true, value: {} }))
    vi.stubGlobal('fetch', noKeyFetch)
    await expect(createClient().state()).rejects.toThrowError(/unauthorized/)
    expect(noKeyFetch).not.toHaveBeenCalled()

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

  it('URL 通道彻底移除：共享契约与 client helper 都不再暴露 key query 参数（源码断言）', () => {
    const target = 'src/client/http-key.ts'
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
    const helper = readFileSync(resolve(root, target), 'utf8')
    expect(helper).not.toContain('withKeyQuery')
    expect(helper).not.toContain('appendQueryParam')
    expect(helper).not.toContain('KEY_QUERY_PARAM')
    const contract = readFileSync(resolve(root, 'src/shared/http-key-contract.ts'), 'utf8')
    expect(contract).not.toContain('KEY_QUERY_PARAM')
  })

  it('看板图片不再把密钥写进 URL（改为 fetch+blob 通道，源码断言）', () => {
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
    const boardDir = resolve(root, 'src/client/board')
    const files = readdirSync(boardDir).filter(name => name.endsWith('.tsx'))
    expect(files.length).toBeGreaterThan(0)
    for (const name of files) {
      const source = readFileSync(resolve(boardDir, name), 'utf8')
      expect(`${name}: ${source.includes('withKeyQuery(')}`).toBe(`${name}: false`)
    }
    const detail = readFileSync(resolve(boardDir, 'TaskDetail.tsx'), 'utf8')
    expect(detail).toContain("import { SecureImage } from './SecureImage.tsx'")
    const secureImage = readFileSync(resolve(boardDir, 'SecureImage.tsx'), 'utf8')
    expect(secureImage).toContain('export function SecureImage')
    expect(secureImage).toContain('URL.createObjectURL')
    expect(secureImage).toContain('withKeyHeaders()')
  })
})
