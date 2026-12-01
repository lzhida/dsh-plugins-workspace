/**
 * HTTP key authentication for the /dsh-kanban routes (credential series 1/3).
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
 *    the key via the `x-dsh-kanban-key` header or the `?key=` query
 *    parameter (the query form exists for EventSource and `<img>` URLs,
 *    which cannot set custom headers).
 *
 * Wire contract (credential series 2/3 consumes these names):
 * - header: `x-dsh-kanban-key`
 * - query:  `?key=`
 * - meta:   `<meta name="dsh-kanban-key" content="<64 hex chars>">`
 * - failure: HTTP 401 + `{ ok: false, error: { code: 'unauthorized', message } }`
 *
 * @module dsh-kanban/local/http-key-auth
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ApiFail } from '../shared/api.ts';
import {
  KEY_HEADER,
  KEY_META_NAME,
  KEY_QUERY_PARAM,
  TICKET_QUERY_PARAM,
} from '../shared/http-key-contract.ts';
import type { TicketStore } from './http-ticket.ts';

// Wire-contract names live in shared/http-key-contract.ts (the client bundle
// imports the same constants); re-exported here so existing local imports
// (and the 1/3 test suite) keep working unchanged.
export { KEY_HEADER, KEY_META_NAME, KEY_QUERY_PARAM };

/** Key length: 32 random bytes as 64 lowercase hex characters. */
const KEY_HEX_LENGTH = 64;

/** Draw a fresh per-boot HTTP key (64 hex chars). Memory only; never persisted. */
export function createHttpKey(): string {
  return randomBytes(32).toString('hex');
}

/** Extract the presented key: header first, then the `?key=` query form. */
export function extractRequestKey(
  req: IncomingMessage,
  url: URL,
): string | null {
  const header = req.headers[KEY_HEADER];
  if (typeof header === 'string' && header.length > 0) return header;
  const query = url.searchParams.get(KEY_QUERY_PARAM);
  return query !== null && query.length > 0 ? query : null;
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
 * Two credentials are accepted (leak-surface series 1/2):
 * - the full key (header `x-dsh-kanban-key` or `?key=`) authorizes everything;
 * - a read-only ticket (`?ticket=`) authorizes GET/HEAD only, so the
 *   header-less SSE channel never has to carry the long-lived key in a URL.
 *   (The route layer answers HEAD with 405 like every other non-GET/POST
 *   method, so in practice a ticket opens the GET read endpoints only.)
 */
export function authorizeHttp(
  req: IncomingMessage,
  url: URL,
  expected: string,
  options?: { tickets?: TicketStore },
): HttpAuthorization {
  if (req.method === 'OPTIONS') return { ok: true };
  const provided = extractRequestKey(req, url);
  if (verifyHttpKey(expected, provided)) return { ok: true };
  const tickets = options?.tickets;
  if (tickets !== undefined) {
    const ticket = url.searchParams.get(TICKET_QUERY_PARAM);
    if (ticket !== null && ticket.length > 0 && tickets.verify(ticket)) {
      const method = (req.method ?? 'GET').toUpperCase();
      if (method === 'GET' || method === 'HEAD') return { ok: true };
      return {
        ok: false,
        status: 401,
        fail: {
          ok: false,
          error: {
            code: 'unauthorized',
            message: 'ticket is read-only',
          },
        },
      };
    }
  }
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
 * Inject the key meta tag into an index.html body (a `tapIndex` transform).
 * Idempotent — the tap runs on every index render, so a body that already
 * carries the meta passes through unchanged. Bodies without `<head>` are
 * returned untouched (defensive: the shipped index always has one).
 */
export function injectKeyMeta(html: string, key: string): string {
  if (html.includes(`name="${KEY_META_NAME}"`)) return html;
  const headIndex = html.indexOf('<head>');
  if (headIndex === -1) return html;
  const insertAt = headIndex + '<head>'.length;
  return `${html.slice(0, insertAt)}\n    <meta name="${KEY_META_NAME}" content="${key}">${html.slice(insertAt)}`;
}
