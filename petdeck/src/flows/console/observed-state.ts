// Pure presentation rules for the read-only observe snapshot states.
import type { ObservedSession, ObservedState } from '../../adapters/runtime-client.ts'
import type { MessageKey } from '../../i18n/messages.ts'
import { t } from '../../i18n/index.ts'

const STATE_LABEL_KEY: Record<ObservedState, MessageKey> = {
  running: 'console.observe.stateRunning',
  waiting: 'console.observe.stateWaiting',
  done: 'console.observe.stateDone',
  idle: 'console.observe.stateIdle',
  error: 'console.observe.stateError',
  unknown: 'console.observe.stateUnknown',
}

export function observedStateLabel(state: ObservedSession['state']): string {
  return t(STATE_LABEL_KEY[state] ?? 'console.observe.stateUnknown')
}

/** Waiting, running and error stay prominent; settled/neutral rows only earn a
 *  strip slot while their last observed write is inside the 24h window. */
export function isRecentlyActiveObserved(
  session: Pick<ObservedSession, 'state' | 'updatedAt'>,
  now: number,
): boolean {
  if (session.state === 'running' || session.state === 'waiting' || session.state === 'error') return true
  return now > 0 && session.updatedAt !== null && now - session.updatedAt < 24 * 60 * 60_000
}
