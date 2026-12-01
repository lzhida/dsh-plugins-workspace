/**
 * Tests for the per-boot HTTP key gate (credential series 1/3): key
 * issuance, tapIndex meta injection, the authorization matrix, and the
 * CSRF-fence / tool-chain isolation source assertions.
 *
 * @module dsh-kanban/local/http-key-auth
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import {
  KEY_HEADER,
  KEY_META_NAME,
  KEY_QUERY_PARAM,
  authorizeHttp,
  createHttpKey,
  extractRequestKey,
  injectKeyMeta,
  verifyHttpKey,
} from './http-key-auth.ts';
import { TICKET_QUERY_PARAM } from '../shared/http-key-contract.ts';
import { createTicketStore } from './http-ticket.ts';

const SRC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** Minimal IncomingMessage stub: the gate only reads method + headers. */
function stubReq(
  method: string,
  headers: Record<string, string> = {},
): IncomingMessage {
  return { method, headers } as unknown as IncomingMessage;
}

function urlWith(path: string, search = ''): URL {
  return new URL(`http://x${path}${search}`);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dsh-kanban http-key-auth', () => {
  it('签发的密钥是 64 位小写十六进制', () => {
    const key = createHttpKey();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('每次签发的密钥都不同（重启即轮换）', () => {
    const keys = new Set(Array.from({ length: 16 }, () => createHttpKey()));
    expect(keys.size).toBe(16);
  });

  it('校验密钥：正确通过、缺失/错误/长度不符拒绝', () => {
    const key = createHttpKey();
    expect(verifyHttpKey(key, key)).toBe(true);
    expect(verifyHttpKey(key, null)).toBe(false);
    const wrong = key.endsWith('0')
      ? `${key.slice(0, -1)}1`
      : `${key.slice(0, -1)}0`;
    expect(verifyHttpKey(key, wrong)).toBe(false);
    expect(verifyHttpKey(key, 'short')).toBe(false);
    expect(verifyHttpKey(key, `${key}${key}`)).toBe(false);
  });

  it('提取请求密钥：header 优先，query 兜底，两者皆缺返回 null', () => {
    const key = createHttpKey();
    const header = { [KEY_HEADER]: key };
    expect(
      extractRequestKey(
        stubReq('GET', header),
        urlWith('/dsh-kanban/state', `?${KEY_QUERY_PARAM}=wrong`),
      ),
    ).toBe(key);
    expect(
      extractRequestKey(
        stubReq('GET'),
        urlWith('/dsh-kanban/state', `?${KEY_QUERY_PARAM}=${key}`),
      ),
    ).toBe(key);
    expect(
      extractRequestKey(stubReq('GET'), urlWith('/dsh-kanban/state')),
    ).toBeNull();
    // An empty header value must not shadow the query.
    expect(
      extractRequestKey(
        stubReq('GET', { [KEY_HEADER]: '' }),
        urlWith('/dsh-kanban/state', `?${KEY_QUERY_PARAM}=${key}`),
      ),
    ).toBe(key);
  });

  it('授权矩阵：无密钥与错误密钥一律 401 envelope，正确密钥放行（GET/POST × header/query）', () => {
    const key = createHttpKey();
    for (const method of ['GET', 'POST']) {
      // No key.
      const missing = authorizeHttp(
        stubReq(method),
        urlWith('/dsh-kanban/state'),
        key,
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.status).toBe(401);
        expect(missing.fail).toEqual({
          ok: false,
          error: { code: 'unauthorized', message: expect.any(String) },
        });
      }
      // Wrong key (header) and wrong key (query).
      expect(
        authorizeHttp(
          stubReq(method, { [KEY_HEADER]: 'wrong' }),
          urlWith('/dsh-kanban/state'),
          key,
        ).ok,
      ).toBe(false);
      expect(
        authorizeHttp(
          stubReq(method),
          urlWith('/dsh-kanban/state', '?key=wrong'),
          key,
        ).ok,
      ).toBe(false);
      // Correct key via header and via query.
      expect(
        authorizeHttp(
          stubReq(method, { [KEY_HEADER]: key }),
          urlWith('/dsh-kanban/state'),
          key,
        ).ok,
      ).toBe(true);
      expect(
        authorizeHttp(
          stubReq(method),
          urlWith('/dsh-kanban/state', `?${KEY_QUERY_PARAM}=${key}`),
          key,
        ).ok,
      ).toBe(true);
    }
  });

  it('OPTIONS 预检无条件放行（跨站预检本就无法携带自定义头）', () => {
    const key = createHttpKey();
    expect(
      authorizeHttp(stubReq('OPTIONS'), urlWith('/dsh-kanban/state'), key).ok,
    ).toBe(true);
    expect(
      authorizeHttp(
        stubReq('OPTIONS', { [KEY_HEADER]: 'wrong' }),
        urlWith('/dsh-kanban/state'),
        key,
      ).ok,
    ).toBe(true);
    expect(
      authorizeHttp(stubReq('OPTIONS'), urlWith('/dsh-kanban/state'), key).ok,
    ).toBe(true);
  });

  it('SSE 与 assets 的 ?key= 形态可用（EventSource 与 <img> 无法带自定义 header）', () => {
    const key = createHttpKey();
    const sseUrl = urlWith('/dsh-kanban/events', `?${KEY_QUERY_PARAM}=${key}`);
    expect(authorizeHttp(stubReq('GET'), sseUrl, key).ok).toBe(true);
    const assetUrl = urlWith(
      '/dsh-kanban/assets/00ea69b6a9882c02cfadb9db7be69768ec6629132e4bc37e968dcd9d5b0fbd67.png',
      `?${KEY_QUERY_PARAM}=${key}`,
    );
    expect(authorizeHttp(stubReq('GET'), assetUrl, key).ok).toBe(true);
    // Without the query the SSE URL is rejected like any other request.
    expect(
      authorizeHttp(stubReq('GET'), urlWith('/dsh-kanban/events'), key).ok,
    ).toBe(false);
  });

  it('injectKeyMeta 把密钥 meta 插进 <head> 开标签之后', () => {
    const key = createHttpKey();
    const html =
      '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body></body></html>';
    const out = injectKeyMeta(html, key);
    expect(out).toContain(`name="${KEY_META_NAME}" content="${key}"`);
    expect(out.indexOf(`<meta name="${KEY_META_NAME}"`)).toBeGreaterThan(
      html.indexOf('<head>'),
    );
    expect(out.indexOf('charset')).toBeGreaterThan(out.indexOf(KEY_META_NAME));
  });

  it('injectKeyMeta 幂等：已含 meta 的页面原样返回', () => {
    const key = createHttpKey();
    const html = `<html><head><meta name="${KEY_META_NAME}" content="${key}"></head></html>`;
    expect(injectKeyMeta(html, key)).toBe(html);
  });

  it('injectKeyMeta 对无 <head> 的输入原样返回（防御）', () => {
    const key = createHttpKey();
    expect(injectKeyMeta('<html><body>no head</body></html>', key)).toBe(
      '<html><body>no head</body></html>',
    );
  });

  it('CSRF fence 原样保留（content-type 栅栏与上传头栅栏仍在 routes 源码中）', () => {
    const routes = readFileSync(join(SRC_DIR, 'host', 'routes.ts'), 'utf8');
    expect(routes).toContain('content-type must be application/json');
    expect(routes).toContain("req.headers['x-dsh-kanban-upload'] !== '1'");
  });

  it('kanban_* 工具链路不经过 HTTP 密钥校验（tools 源码不引用 http-key-auth）', () => {
    const tools = readFileSync(join(SRC_DIR, 'host', 'tools.ts'), 'utf8');
    expect(tools).not.toContain('http-key-auth');
    expect(tools).not.toContain('KEY_HEADER');
  });

  it('只读票据：GET/HEAD 放行，其他方法被拒（read-only）', () => {
    const key = createHttpKey();
    const tickets = createTicketStore();
    const urlFor = (): URL =>
      urlWith(
        '/dsh-kanban/events',
        `?${TICKET_QUERY_PARAM}=${tickets.issue().ticket}`,
      );
    // Each ticket is single-use: issue a fresh one per request.
    expect(authorizeHttp(stubReq('GET'), urlFor(), key, { tickets }).ok).toBe(
      true,
    );
    expect(authorizeHttp(stubReq('HEAD'), urlFor(), key, { tickets }).ok).toBe(
      true,
    );
    const write = authorizeHttp(stubReq('POST'), urlFor(), key, { tickets });
    expect(write.ok).toBe(false);
    expect(write.ok === false ? write.fail.error.message : '').toBe(
      'ticket is read-only',
    );
  });

  it('只读票据：无效票据按无凭据处理；主密钥仍然全权限', () => {
    const key = createHttpKey();
    const tickets = createTicketStore();
    const badUrl = urlWith(
      '/dsh-kanban/events',
      `?${TICKET_QUERY_PARAM}=${'f'.repeat(64)}`,
    );
    expect(authorizeHttp(stubReq('GET'), badUrl, key, { tickets }).ok).toBe(
      false,
    );
    expect(authorizeHttp(stubReq('GET'), badUrl, key).ok).toBe(false);
    const keyUrl = urlWith('/dsh-kanban/tasks', `?${KEY_QUERY_PARAM}=${key}`);
    expect(authorizeHttp(stubReq('POST'), keyUrl, key, { tickets }).ok).toBe(
      true,
    );
  });

  it('过期票据被拒绝（时钟可注入，无需等待）', () => {
    const key = createHttpKey();
    let clock = 1_000;
    const tickets = createTicketStore({ ttlMs: 100, now: () => clock });
    const issued = tickets.issue();
    const ticketUrl = urlWith(
      '/dsh-kanban/events',
      `?${TICKET_QUERY_PARAM}=${issued.ticket}`,
    );
    // Advance past expiry before the ticket is ever used: it must be refused.
    clock = 1_100;
    expect(authorizeHttp(stubReq('GET'), ticketUrl, key, { tickets }).ok).toBe(
      false,
    );
  });

  it('票据签发端点在 routes 中注册', () => {
    const routes = readFileSync(join(SRC_DIR, 'host', 'routes.ts'), 'utf8');
    expect(routes).toContain('ROUTE_PREFIX}/ticket');
    expect(routes).toContain('options.tickets.issue()');
  });
});
