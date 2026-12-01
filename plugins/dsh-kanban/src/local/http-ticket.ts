/**
 * Short-lived, read-only tickets for the header-less channels (leak-surface
 * series 1/2).
 *
 * The per-boot HTTP key is a long-lived credential: it authorizes every
 * mutating operation (create / update / run / delete). The SSE channel
 * cannot set request headers (the EventSource API has no header support), so
 * before this module it had to carry the key itself in `?key=`, which leaks
 * the full credential into browser history, proxy logs and the host's access
 * log.
 *
 * A ticket is the narrow replacement: the browser exchanges the key (via a
 * header, never a URL) for a random ticket, and the ticket travels in
 * `?ticket=`. A leaked ticket therefore grants at most read access to the
 * change stream, and only until it expires.
 *
 * Properties:
 * - memory only — tickets die with the process, never persisted;
 * - read-only — the host refuses tickets on mutating methods;
 * - expiring — `ttlMs` (default one minute) bounds the leak window;
 * - single-use — a ticket is burned on verification, so a replayed ticket
 *   (e.g. from an access log) is worthless;
 * - random — 32 bytes, hex encoded, same strength as the key itself.
 *
 * @module dsh-kanban/local/http-ticket
 */
import { randomBytes } from 'node:crypto';

/** Default ticket lifetime: one minute — short enough to bound any leak. */
export const DEFAULT_TICKET_TTL_MS = 60 * 1000;

/** Ticket length: 32 random bytes as 64 lowercase hex characters. */
const TICKET_HEX_LENGTH = 64;

/**
 * Upper bound on the stored tickets (leak-surface series 1/2). Every
 * renewal mints a new one, so a long-lived instance would otherwise
 * accumulate them forever. When the bound is reached expired tickets go
 * first, then the oldest one (the map keeps insertion order) — a live client
 * holds at most a couple of tickets, so the oldest one is always stale by
 * then.
 */
export const MAX_TICKETS = 64;

/** A freshly issued ticket and the instant it stops being valid. */
export interface IssuedTicket {
  /** The opaque ticket value (64 hex characters). */
  ticket: string;
  /** Epoch milliseconds after which the ticket is refused. */
  expiresAt: number;
}

/** The ticket store the host keeps for one boot. */
export interface TicketStore {
  /** Issue a ticket valid for `ttlMs` from `at`. */
  issue(at?: number): IssuedTicket;
  /** Whether the ticket exists and has not expired; expired ones are dropped. */
  verify(ticket: string, at?: number): boolean;
  /** Drop every expired ticket (housekeeping; the map self-prunes on verify). */
  prune(at?: number): void;
  /** How many tickets are currently held (expired ones may still be present). */
  size(): number;
}

/**
 * Create an in-memory ticket store. `now` is injectable so the tests can
 * drive expiry without sleeping.
 */
export function createTicketStore(options?: {
  ttlMs?: number;
  now?: () => number;
}): TicketStore {
  const ttlMs = options?.ttlMs ?? DEFAULT_TICKET_TTL_MS;
  const now = options?.now ?? Date.now;
  const tickets = new Map<string, number>();

  const prune = (at: number): void => {
    for (const [ticket, expiresAt] of tickets) {
      if (expiresAt <= at) tickets.delete(ticket);
    }
  };

  return {
    issue(at = now()): IssuedTicket {
      // Housekeeping on every issue: expired tickets go, and the store
      // never grows past its bound.
      prune(at);
      while (tickets.size >= MAX_TICKETS) {
        const oldest = tickets.keys().next();
        if (oldest.done === true) break;
        tickets.delete(oldest.value);
      }
      const ticket = randomBytes(32).toString('hex');
      const expiresAt = at + ttlMs;
      tickets.set(ticket, expiresAt);
      return { ticket, expiresAt };
    },
    verify(ticket: string, at = now()): boolean {
      if (ticket.length !== TICKET_HEX_LENGTH) return false;
      const expiresAt = tickets.get(ticket);
      if (expiresAt === undefined) return false;
      // Burn on use: a ticket authorizes exactly one request (the SSE
      // handshake). A leaked or replayed ticket is therefore worthless.
      tickets.delete(ticket);
      return expiresAt > at;
    },
    prune(at = now()): void {
      prune(at);
    },
    size(): number {
      return tickets.size;
    },
  };
}
