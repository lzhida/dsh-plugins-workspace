/**
 * HTTP key authentication for the /dsh-kanban routes (credential series).
 *
 * The shared DSH webserver authenticates the core routes and the SPA
 * fallback, but plugin prefix routes bypass that gate entirely (upstream
 * design: the routes used to be "local, unauthenticated"). This module
 * restores a credential gate at the plugin layer:
 *
 * 1. The plugin draws a fresh 32-byte key per boot (memory only, never
 *    persisted — a restart rotates it, minimizing any leak window).
 * 2. The key is handed to authenticated GUI pages by injecting a
 *    `<meta name="dsh-kanban-key">` into the host index via
 *    `ctx.webServer.tapIndex` — the index itself sits behind the host
 *    token gate, so an unauthenticated local process cannot read it and
 *    therefore cannot learn the key.
 * 3. Every /dsh-kanban request (except cross-origin preflights) must present
 *    the key via the `x-dsh-kanban-key` header. Since 0.4.0 there is no URL
 *    transport at all — the legacy `?key=` and `?ticket=` query forms are
 *    rejected like any missing key.
 *
 * Wire contract (credential series 2/3 consumes these names):
 * - header: `x-dsh-kanban-key`
 * - meta:   `<meta name="dsh-kanban-key" content="<64 hex chars>">`
 * - failure: HTTP 401 + `{ ok: false, error: { code: 'unauthorized', message } }`
 *
 * @module dsh-kanban/local/http-key-auth
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ApiFail } from '../shared/api.ts';
import { KEY_HEADER, KEY_META_NAME } from '../shared/http-key-contract.ts';

// Wire-contract names live in shared/http-key-contract.ts (the client bundle
// imports the same constants); re-exported here so existing local imports
// (and the 1/3 test suite) keep working unchanged.
export { KEY_HEADER, KEY_META_NAME };

/** Key length: 32 random bytes as 64 lowercase hex characters. */
const KEY_HEX_LENGTH = 64;

/** Draw a fresh per-boot HTTP key (64 hex chars). Memory only; never persisted. */
export function createHttpKey(): string {
  return randomBytes(32).toString('hex');
}

/** Extract the presented key from the header (the only transport since 0.4.0). */
export function extractRequestKey(req: IncomingMessage): string | null {
  const header = req.headers[KEY_HEADER];
  return typeof header === 'string' && header.length > 0 ? header : null;
}

/**
 * Constant-time comparison of the presented key against the expected one.
 * Unequal lengths fail fast — that leaks only the (fixed, public) key
 * length, never key content.
 */
export function verifyHttpKey(
  expected: string,
  provided: string | null,
): boolean {
  if (provided === null || provided.length !== KEY_HEX_LENGTH) return false;
  return timingSafeEqual(
    Buffer.from(provided, 'utf8'),
    Buffer.from(expected, 'utf8'),
  );
}

/** The verdict for one request: pass, or the 401 envelope to write. */
export type HttpAuthorization =
  { ok: true } | { ok: false; status: 401; fail: ApiFail };

/**
 * Authorize one request against the per-boot key. Cross-origin preflights
 * (OPTIONS) pass unconditionally: browsers never attach custom headers to a
 * preflight, and the response carries no CORS grant, so the actual request
 * stays gated behind the key check (plus the CSRF fence on POSTs).
 *
 * Only the full key in the header is accepted. The legacy `?key=` and the
 * short-lived `?ticket=` channels were removed in 0.4.0 — the change stream
 * authenticates with a header too, so no credential travels in a URL.
 */
export function authorizeHttp(
  req: IncomingMessage,
  expected: string,
): HttpAuthorization {
  if (req.method === 'OPTIONS') return { ok: true };
  const provided = extractRequestKey(req);
  if (verifyHttpKey(expected, provided)) return { ok: true };
  return {
    ok: false,
    status: 401,
    fail: {
      ok: false,
      error: {
        code: 'unauthorized',
        message: 'missing or invalid dsh-kanban key',
      },
    },
  };
}

/**
 * Inject both the key meta tag and a strict Referrer-Policy meta into an
 * index.html body (a `tapIndex` transform). Idempotent — the tap runs on every
 * index render, so a body that already carries the metas passes through
 * unchanged. Bodies without `<head>` are returned untouched (defensive: the
 * shipped index always has one).
 *
 * The referrer meta is defence-in-depth: no credential is in a URL anymore,
 * but it guarantees the page never leaks its (still sensitive) full URL to a
 * third party should a future link navigate off-origin.
 */
const REFERRER_META_RE = /<meta\b[^>]*\bname\s*=\s*(["'])referrer\1[^>]*>/i;

/**
 * Ensure the document carries a strict `no-referrer` policy. A pre-existing
 * permissive meta (e.g. `content="origin"`, single quotes, different case)
 * is rewritten in place rather than skipped — otherwise the page would NOT
 * be protected despite claiming so in the README.
 */
function ensureNoReferrer(html: string): string {
  const match = REFERRER_META_RE.exec(html);
  if (match !== null) {
    const tag = match[0];
    if (/\bcontent\s*=\s*(["'])no-referrer\1/i.test(tag)) return html; // already strict
    const strict = /\bcontent\s*=\s*(["'])[^"']*\1/i.test(tag)
      ? tag.replace(/(\bcontent\s*=\s*)(["'])[^"']*\2/i, '$1$2no-referrer$2')
      : tag.replace(/\s*\/?>(?=\s|$)/, ' content="no-referrer">');
    return (
      html.slice(0, match.index) + strict + html.slice(match.index + tag.length)
    );
  }
  const headIndex = html.indexOf('<head>');
  if (headIndex === -1) return html;
  const insertAt = headIndex + '<head>'.length;
  return `${html.slice(0, insertAt)}\n    <meta name="referrer" content="no-referrer">${html.slice(insertAt)}`;
}

export function injectKeyMeta(html: string, key: string): string {
  let out = html;
  if (!out.includes(`name="${KEY_META_NAME}"`)) {
    const headIndex = out.indexOf('<head>');
    if (headIndex !== -1) {
      const insertAt = headIndex + '<head>'.length;
      out = `${out.slice(0, insertAt)}\n    <meta name="${KEY_META_NAME}" content="${key}">${out.slice(insertAt)}`;
    }
  }
  return ensureNoReferrer(out);
}
