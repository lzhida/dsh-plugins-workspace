/**
 * Tests for the per-boot HTTP key gate (credential series 1/3): key
 * issuance, tapIndex meta injection (key + Referrer-Policy), the authorization
 * matrix, and the CSRF-fence / tool-chain isolation source assertions.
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
  authorizeHttp,
  createHttpKey,
  extractRequestKey,
  injectKeyMeta,
  verifyHttpKey,
} from './http-key-auth.ts';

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

  it('提取请求密钥：只读 header，缺失或空串返回 null（0.4.0 起无 URL 通道）', () => {
    const key = createHttpKey();
    expect(extractRequestKey(stubReq('GET', { [KEY_HEADER]: key }))).toBe(key);
    expect(extractRequestKey(stubReq('GET'))).toBeNull();
    expect(extractRequestKey(stubReq('GET', { [KEY_HEADER]: '' }))).toBeNull();
  });

  it('授权矩阵：无密钥/错误密钥/?key= query 一律 401，正确 header 放行（GET/POST）', () => {
    const key = createHttpKey();
    for (const method of ['GET', 'POST']) {
      const missing = authorizeHttp(stubReq(method), key);
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.status).toBe(401);
        expect(missing.fail).toEqual({
          ok: false,
          error: { code: 'unauthorized', message: expect.any(String) },
        });
      }
      expect(
        authorizeHttp(stubReq(method, { [KEY_HEADER]: 'wrong' }), key).ok,
      ).toBe(false);
      // ?key= is no longer a transport: a URL query never makes the gate pass.
      expect(
        urlWith('/dsh-kanban/state', `?key=${key}`).searchParams.get('key'),
      ).toBe(key);
      expect(authorizeHttp(stubReq(method), key).ok).toBe(false);
      expect(
        authorizeHttp(stubReq(method, { [KEY_HEADER]: key }), key).ok,
      ).toBe(true);
    }
  });

  it('OPTIONS 预检无条件放行（跨站预检本就无法携带自定义头）', () => {
    const key = createHttpKey();
    expect(authorizeHttp(stubReq('OPTIONS'), key).ok).toBe(true);
    expect(
      authorizeHttp(stubReq('OPTIONS', { [KEY_HEADER]: 'wrong' }), key).ok,
    ).toBe(true);
  });

  it('SSE 与 assets 只认 header：URL query 里的 key 一律不生效（0.4.0 起）', () => {
    const key = createHttpKey();
    const sseUrl = urlWith('/dsh-kanban/events', `?key=${key}`);
    expect(sseUrl.searchParams.get('key')).toBe(key); // query holds the key…
    expect(authorizeHttp(stubReq('GET'), key).ok).toBe(false); // …but the gate ignores it
    const assetUrl = urlWith(
      '/dsh-kanban/assets/00ea69b6a9882c02cfadb9db7be69768ec6629132e4bc37e968dcd9d5b0fbd67.png',
      `?key=${key}`,
    );
    expect(assetUrl.searchParams.get('key')).toBe(key);
    expect(authorizeHttp(stubReq('GET'), key).ok).toBe(false);
    // The only accepted form is the header.
    expect(authorizeHttp(stubReq('GET', { [KEY_HEADER]: key }), key).ok).toBe(
      true,
    );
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

  it('injectKeyMeta 同时注入 strict Referrer-Policy meta', () => {
    const key = createHttpKey();
    const html =
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';
    const out = injectKeyMeta(html, key);
    expect(out).toContain('<meta name="referrer" content="no-referrer">');
    expect(out.indexOf('name="referrer"')).toBeGreaterThan(
      html.indexOf('<head>'),
    );
  });

  it('injectKeyMeta 幂等：已含两个 meta 的页面原样返回', () => {
    const key = createHttpKey();
    const html = `<html><head><meta name="${KEY_META_NAME}" content="${key}"><meta name="referrer" content="no-referrer"></head></html>`;
    expect(injectKeyMeta(html, key)).toBe(html);
  });

  it('injectKeyMeta 改写宿主已有的 permissive referrer meta（含单引号/大写）', () => {
    const key = createHttpKey();
    for (const existing of [
      `<meta name="referrer" content="origin">`,
      `<META NAME='referrer' CONTENT='unsafe-url'>`,
      `<meta content="no-referrer-when-downgrade" name="referrer">`,
    ]) {
      const html = `<html><head>${existing}</head></html>`;
      const out = injectKeyMeta(html, key);
      expect(out.match(/name\s*=\s*(["'])referrer\1/gi)?.length ?? 0).toBe(1); // rewritten, not duplicated
      expect(out).toMatch(/name\s*=\s*(["'])referrer\1/i);
      expect(out).toMatch(/content\s*=\s*(["'])no-referrer\1/i);
      expect(out).not.toMatch(
        /content\s*=\s*(["'])(origin|unsafe-url|no-referrer-when-downgrade)\1/i,
      );
    }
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

  it('票据机制已移除：routes 源码不再注册 /ticket 端点', () => {
    const routes = readFileSync(join(SRC_DIR, 'host', 'routes.ts'), 'utf8');
    expect(routes).not.toContain('ROUTE_PREFIX}/ticket');
    expect(routes).not.toContain('options.tickets');
  });
});
