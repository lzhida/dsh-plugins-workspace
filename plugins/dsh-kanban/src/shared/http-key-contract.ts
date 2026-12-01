/**
 * Wire contract for the plugin HTTP key gate (credential series).
 *
 * The host side (src/local/http-key-auth.ts, series 1/3) enforces the gate;
 * the browser side (src/client/http-key.ts, series 2/3) presents the key.
 * Both must agree on these three names, so they live here — a shared module
 * importable from both bundles with zero runtime dependencies (no node
 * builtins: this file is packed into the client bundle too).
 *
 * - header: `x-dsh-kanban-key`   — fetch/XHR requests
 * - query:  `?key=`              — EventSource / `<img>` URLs (no headers)
 * - meta:   `<meta name="dsh-kanban-key" content="<64 hex chars>">` — the
 *   only key source in the browser, injected by the host `tapIndex`
 *
 * @module dsh-kanban/shared/http-key-contract
 */

/** Request header carrying the plugin HTTP key (fetch/XHR channels). */
export const KEY_HEADER = 'x-dsh-kanban-key'

/** Query parameter carrying the key for header-less channels (SSE, img). */
export const KEY_QUERY_PARAM = 'key'

/** `<meta name>` under which the host index exposes the key to the GUI. */
export const KEY_META_NAME = 'dsh-kanban-key'
