/**
 * Client-side source of the plugin HTTP key (credential series 2/3).
 *
 * The host injects `<meta name="dsh-kanban-key">` into every authenticated
 * index render (series 1/3, via `ctx.webServer.tapIndex`). This module is
 * the ONLY place the GUI reads that meta, plus the helpers every request
 * channel uses to present the key:
 *
 * - every request, including the change stream (sse-stream.ts) and attachment
 *   images (SecureImage.tsx): `withKeyHeaders()` — the key rides a request
 *   header. Since 0.4.0 there is NO URL transport at all: the old query-string
 *   key helpers and the `?key=` / `?ticket=` channels were removed entirely.
 *
 * Missing-meta policy (series 2/3 boundary decision): a page without the
 * meta was not served by a key-issuing host. Every request FAILS LOUDLY
 * with the same `taskboard: unauthorized:` prefix the host envelope uses,
 * so the board renders its single auth-expired banner; we never fall back
 * to keyless requests.
 *
 * @module dsh-kanban/client/http-key
 */
import { KEY_HEADER, KEY_META_NAME } from '../shared/http-key-contract.ts'

export { KEY_HEADER, KEY_META_NAME }

/** Prefix every unauthorized failure carries (host envelope + client guard). */
export const UNAUTHORIZED_PREFIX = 'taskboard: unauthorized:'

/** Read the key from the host-injected meta; null when absent/blank. */
export function readHttpKey(): string | null {
  if (typeof document === 'undefined') return null
  const content = document.querySelector(`meta[name="${KEY_META_NAME}"]`)?.getAttribute('content')?.trim() ?? ''
  return content.length > 0 ? content : null
}

/** The key, or a canonical unauthorized failure (no request is sent). */
export function requireHttpKey(): string {
  const key = readHttpKey()
  if (key === null) {
    throw new Error(`${UNAUTHORIZED_PREFIX}missing ${KEY_META_NAME} meta — reload the page from the DSH host`)
  }
  return key
}

/**
 * Whether a URL points at the current origin. Absolute http(s) URLs,
 * `data:` URLs and protocol-relative URLs (`//evil.example/x.png`, or the
 * backslash variant `/\evil.example/x.png` that browsers normalize to an
 * authority) are NOT same-origin, so nothing credentialed may follow them.
 */
export function isSameOriginUrl(url: string): boolean {
  if (typeof location === 'undefined') return false
  try {
    return new URL(url, location.origin).origin === location.origin
  } catch {
    return false
  }
}

/**
 * Merge the key header into fetch/XHR headers. Throws the canonical
 * unauthorized failure when no meta is present — callers using this helper
 * never emit a keyless request.
 */
export function withKeyHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return { ...headers, [KEY_HEADER]: requireHttpKey() }
}

/** The string form, for surfaces that only hold a message (state.error). */
export function isUnauthorizedText(text: string): boolean {
  return text.startsWith(UNAUTHORIZED_PREFIX)
}

/** Error form of {@link isUnauthorizedText}. */
export function isUnauthorizedFailure(error: unknown): boolean {
  return error instanceof Error && isUnauthorizedText(error.message)
}
