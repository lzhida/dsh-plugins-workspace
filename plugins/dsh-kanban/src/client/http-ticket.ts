/**
 * Client side of the read-only ticket channel (leak-surface series 1/2).
 *
 * The SSE channel cannot set request headers, so before this module it
 * carried the long-lived HTTP key in `?key=` — the key then ended up in
 * browser history, proxy logs and the host's access log. The browser now
 * exchanges the key (through a header, where it cannot leak into a URL) for
 * a short-lived, read-only ticket, and the ticket travels in `?ticket=`.
 *
 * A leaked ticket grants at most read access to the change stream, and only
 * until it expires (the host issues tickets with a one-hour lifetime).
 *
 * @module dsh-kanban/client/http-ticket
 */
import { TICKET_QUERY_PARAM } from '../shared/http-key-contract.ts'
import { UNAUTHORIZED_PREFIX, appendQueryParam, withKeyHeaders } from './http-key.ts';

/** A ticket the host issued, with the instant it stops being valid. */
export interface HttpTicket {
  /** The opaque ticket value. */
  ticket: string;
  /** Epoch milliseconds after which the host refuses the ticket. */
  expiresAt: number;
}

/** Renew this long before the ticket actually expires. */
const RENEW_MARGIN_MS = 10_000;

/**
 * Raised when the host does not know the ticket endpoint — a host older than
 * 0.3.0. The stream falls back to the legacy `?key=` transport in that case,
 * so a version mismatch degrades instead of breaking the board.
 */
export class TicketEndpointMissingError extends Error {
  constructor() {
    super('taskboard: ticket endpoint missing on this host')
    this.name = 'TicketEndpointMissingError'
  }
}

let cached: HttpTicket | null = null;
let inflight: Promise<HttpTicket> | null = null;

/**
 * Fetch a ticket from the host, reusing the cached one while it is safely
 * valid. Concurrent callers share one request. `force` renews unconditionally
 * (used when the host refused a ticket that we believed to be valid).
 *
 * Throws the canonical unauthorized failure when the page carries no key or
 * the host refuses the exchange — callers treat that as "the board needs a
 * reload", exactly like a rejected key. A host without the ticket endpoint
 * raises {@link TicketEndpointMissingError} instead.
 */
export async function fetchHttpTicket(force = false): Promise<HttpTicket> {
  const now = Date.now()
  if (!force && cached !== null && now < cached.expiresAt - RENEW_MARGIN_MS) return cached
  if (!force && inflight !== null) return inflight
  const request = (async (): Promise<HttpTicket> => {
    const response = await fetch('/dsh-kanban/ticket', {
      method: 'POST',
      headers: withKeyHeaders({ 'content-type': 'application/json' }),
      body: '{}',
    })
    if (response.status === 404) throw new TicketEndpointMissingError()
    if (!response.ok) {
      // The host refused the key: drop the cached ticket so the next attempt
      // asks for a fresh one.
      if (response.status === 401) resetHttpTicketCache()
      throw new Error(`${UNAUTHORIZED_PREFIX}ticket request failed (${response.status})`)
    }
    const payload = (await response.json()) as {
      ok?: boolean
      value?: { ticket?: unknown; expiresAt?: unknown }
    }
    const ticket = payload.value?.ticket
    const expiresAt = payload.value?.expiresAt
    if (payload.ok !== true || typeof ticket !== 'string' || typeof expiresAt !== 'number') {
      throw new Error(`${UNAUTHORIZED_PREFIX}ticket response malformed`)
    }
    cached = { ticket, expiresAt }
    return cached
  })()
  inflight = request
  try {
    return await request
  } finally {
    // Only the request that owns the slot may clear it — a forced renewal
    // that lands later must not drop a newer in-flight request.
    if (inflight === request) inflight = null
  }
}

/** Append a ticket to a same-origin URL (off-origin URLs pass through). */
export function withTicketQuery(url: string, ticket: string): string {
  return appendQueryParam(url, TICKET_QUERY_PARAM, ticket)
}

/** Drop the cached ticket (tests, and after an unauthorized failure). */
export function resetHttpTicketCache(): void {
  cached = null
}
