/**
 * Wire contract for the plugin HTTP key gate (credential series) and the
 * read-only ticket channel (leak-surface series 1/2).
 *
 * The host side (src/local/http-key-auth.ts, series 1/3) enforces the gate;
 * the browser side (src/client/http-key.ts, series 2/3) presents the key.
 * Both must agree on these names, so they live here — a shared module
 * importable from both bundles with zero runtime dependencies (no node
 * builtins: this file is packed into the client bundle too).
 *
 * - header: `x-dsh-kanban-key`   — fetch/XHR requests
 * - query:  `?key=`              — legacy / 0.2.0 compatibility transport:
 *   the panel itself no longer puts the key in a URL, but hosts still
 *   accept it (and it would leak into history and logs — do not use it)
 * - meta:   `<meta name="dsh-kanban-key" content="<64 hex chars>">` — the
 *   only key source in the browser, injected by the host `tapIndex`
 * - ticket: `?ticket=`           — short-lived READ-ONLY credential used by
 *   the header-less SSE channel, so the long-lived key never travels in a
 *   URL (leak-surface series 1/2)
 *
 * @module dsh-kanban/shared/http-key-contract
 */

/** Request header carrying the plugin HTTP key (fetch/XHR channels). */
export const KEY_HEADER = 'x-dsh-kanban-key'

/** Query parameter carrying the key on the legacy transport (0.2.0 compat). */
export const KEY_QUERY_PARAM = 'key'

/** `<meta name>` under which the host index exposes the key to the GUI. */
export const KEY_META_NAME = 'dsh-kanban-key'

/**
 * Query parameter carrying a short-lived, read-only ticket. A ticket grants
 * GET/HEAD only; every mutating channel still needs the full key header.
 */
export const TICKET_QUERY_PARAM = 'ticket'
