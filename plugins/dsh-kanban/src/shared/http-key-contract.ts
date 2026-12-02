/**
 * Wire contract for the plugin HTTP key gate (credential series).
 *
 * The host side (src/local/http-key-auth.ts) enforces the gate; the browser
 * side (src/client/http-key.ts) presents the key. Both must agree on these
 * names, so they live here — a shared module importable from both bundles
 * with zero runtime dependencies (no node builtins: this file is packed into
 * the client bundle too).
 *
 * - header: `x-dsh-kanban-key`   — every request, including the change stream
 *   (fetch-backed, so it can carry headers — see src/client/sse-stream.ts)
 * - meta:   `<meta name="dsh-kanban-key" content="<64 hex chars>">` — the
 *   only key source in the browser, injected by the host `tapIndex`
 *
 * Since 0.4.0 there is NO URL transport for the key: the legacy `?key=`
 * parameter and the short-lived `?ticket=` parameter were both removed, so
 * no credential ever travels in a URL (history, Referer, access logs).
 *
 * @module dsh-kanban/shared/http-key-contract
 */

/** Request header carrying the plugin HTTP key (all channels). */
export const KEY_HEADER = 'x-dsh-kanban-key'

/** `<meta name>` under which the host index exposes the key to the GUI. */
export const KEY_META_NAME = 'dsh-kanban-key'
