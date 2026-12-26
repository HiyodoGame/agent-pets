// Connection state machine (pure): bridge health + SSE liveness -> display state.
// Demo mode is an independent switch and never enters this machine.

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'offline'
export type ConnEvent = { type: 'health'; ok: boolean } | { type: 'sse'; open: boolean }
export interface ConnSnapshot { state: ConnState; fails: number }

export const FAILS_TO_OFFLINE = 2
/**
 * Before the first successful health check the bridge may still be starting up
 * (its first observe poll can take seconds on a machine with many sessions), so a
 * cold start must read as "connecting", not "offline". It still falls back to
 * offline after this many failed checks, so a genuinely missing bridge is reported.
 */
export const CONNECTING_FAILS_TO_OFFLINE = 3

export function nextConnState(prev: ConnSnapshot, ev: ConnEvent): ConnSnapshot {
  if (ev.type === 'health') {
    if (ev.ok) return { state: 'live', fails: 0 }
    if (prev.state === 'connecting') {
      const fails = Math.min(prev.fails + 1, CONNECTING_FAILS_TO_OFFLINE)
      return { state: fails >= CONNECTING_FAILS_TO_OFFLINE ? 'offline' : 'connecting', fails }
    }
    const fails = Math.min(prev.fails + 1, FAILS_TO_OFFLINE)
    return { state: fails >= FAILS_TO_OFFLINE ? 'offline' : 'reconnecting', fails }
  }
  if (ev.open) return { state: 'live', fails: 0 }
  if (prev.state === 'offline' || prev.state === 'connecting') return prev
  return { state: 'reconnecting', fails: prev.fails }
}

/** Demo data is self-contained and must not inherit an unrelated offline bridge state. */
export function visibleConnState(demo: boolean, state: ConnState): ConnState {
  return demo ? 'live' : state
}
