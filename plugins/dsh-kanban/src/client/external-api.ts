/** Same-origin external-provider routes; credentials remain host-owned after saving. */
import { UNAUTHORIZED_PREFIX, withKeyHeaders } from './http-key.ts'

export function externalTypeLabel(type: string, translate: (key: string) => string): string {
  const key = `ext.type.${type}`
  const label = translate(key)
  return label === key ? type : label
}

export async function externalRequest<T>(path: string, body?: unknown): Promise<T> {
  const base = body === undefined
    ? { signal: AbortSignal.timeout(15_000) }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(330_000) }
  // withKeyHeaders() throws the canonical unauthorized failure before any
  // request leaves the page when the key meta is missing (stale page).
  const response = await fetch(`/dsh-kanban/external${path}`, {
    ...base,
    headers: { ...('headers' in base ? (base.headers as Record<string, string>) : {}), ...withKeyHeaders() },
  })
  // Check the status BEFORE parsing: a 401 from a layer outside our envelope
  // (proxy, host auth) carries an empty or HTML body, and `json()` would
  // throw a SyntaxError that hides the credential failure. The board banner
  // and the polling stop both key off the normalized prefix.
  if (response.status === 401) {
    throw new Error(`${UNAUTHORIZED_PREFIX}HTTP 401 from /dsh-kanban/external${path}`)
  }
  const result = await response.json() as { ok: boolean; value: T; error?: { code?: string; message: string } }
  if (!response.ok || !result.ok) {
    const message = result.error?.message ?? 'External sync request failed'
    // Normalize the key gate's 401 into the shared prefix so the board's
    // single auth banner recognizes it.
    if (result.error?.code === 'unauthorized' || response.status === 401) {
      throw new Error(`${UNAUTHORIZED_PREFIX}${message}`)
    }
    throw new Error(message)
  }
  return result.value
}
