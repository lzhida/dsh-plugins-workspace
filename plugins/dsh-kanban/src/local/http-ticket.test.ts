/**
 * Short-lived read-only tickets (leak-surface series 1/2).
 *
 * The tickets are the narrow credential that replaces the boot key on the
 * header-less SSE channel: random, expiring, read-only and memory only.
 */
import { describe, expect, it } from 'vitest';
import {
  createTicketStore,
  DEFAULT_TICKET_TTL_MS,
  MAX_TICKETS,
} from './http-ticket.ts';

describe('dsh-kanban 只读票据（泄露面系列 1/2）', () => {
  it('签发的票据是 64 位十六进制，且带上过期时刻', () => {
    const store = createTicketStore({ now: () => 1_000 });
    const issued = store.issue();
    expect(issued.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.expiresAt).toBe(1_000 + DEFAULT_TICKET_TTL_MS);
  });

  it('连续签发的票据互不相同', () => {
    const store = createTicketStore();
    const seen = new Set<string>();
    for (let index = 0; index < 16; index++) seen.add(store.issue().ticket);
    expect(seen.size).toBe(16);
  });

  it('校验通过：未过期且存在；一次性即焚，重复使用失败', () => {
    const store = createTicketStore({ now: () => 1_000 });
    const issued = store.issue();
    expect(store.size()).toBe(1);
    expect(store.verify(issued.ticket)).toBe(true);
    expect(store.size()).toBe(0);
    // Replay (e.g. from an access log) is worthless: burned on first use.
    expect(store.verify(issued.ticket)).toBe(false);
  });

  it('校验失败：未知票据与长度不对的票据', () => {
    const store = createTicketStore();
    expect(store.verify('f'.repeat(64))).toBe(false);
    expect(store.verify('short')).toBe(false);
    expect(store.verify('')).toBe(false);
  });

  it('票据过期后失效，并从存储中清除', () => {
    let clock = 1_000;
    const store = createTicketStore({ ttlMs: 500, now: () => clock });
    const issued = store.issue();
    clock = 1_499;
    expect(store.verify(issued.ticket)).toBe(true);
    clock = 1_500;
    expect(store.verify(issued.ticket)).toBe(false);
    expect(store.size()).toBe(0);
  });

  it('prune 清理过期票据，未过期的保留', () => {
    let clock = 1_000;
    const store = createTicketStore({ ttlMs: 500, now: () => clock });
    const stale = store.issue();
    clock = 1_400;
    const fresh = store.issue();
    clock = 1_600;
    store.prune();
    expect(store.size()).toBe(1);
    expect(store.verify(fresh.ticket)).toBe(true);
    expect(store.verify(stale.ticket)).toBe(false);
  });

  it('票据数量有上限：超出后丢弃最旧的一张', () => {
    const store = createTicketStore();
    const issued: string[] = [];
    for (let index = 0; index < MAX_TICKETS + 5; index++)
      issued.push(store.issue().ticket);
    expect(store.size()).toBe(MAX_TICKETS);
    // The five oldest tickets were dropped; the newest one still works.
    for (const ticket of issued.slice(0, 5))
      expect(store.verify(ticket)).toBe(false);
    expect(store.verify(issued[issued.length - 1]!)).toBe(true);
  });
});
