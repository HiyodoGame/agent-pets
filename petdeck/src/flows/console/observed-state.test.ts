import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isRecentlyActiveObserved, observedStateLabel } from './observed-state.ts'
import { t } from '../../i18n/index.ts'

test('observed state labels: waiting has its own actionable label, not idle or unknown', () => {
  for (const state of ['running', 'waiting', 'done', 'idle', 'error', 'unknown'] as const) {
    assert.equal(observedStateLabel(state), t(`console.observe.state${state[0].toUpperCase()}${state.slice(1)}` as never))
  }
  assert.equal(observedStateLabel('waiting'), t('console.observe.stateWaiting'))
  assert.equal(observedStateLabel('waiting') === observedStateLabel('idle'), false)
  assert.equal(observedStateLabel('waiting') === observedStateLabel('unknown'), false)
  assert.equal(observedStateLabel('unknown') === observedStateLabel('idle'), false)
})

test('observed recent activity: attention and running stay visible; neutral rows need recent write evidence', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z')
  assert.equal(isRecentlyActiveObserved({ state: 'waiting', updatedAt: null }, now), true)
  assert.equal(isRecentlyActiveObserved({ state: 'running', updatedAt: now - 4 * 24 * 60 * 60_000 }, now), true)
  assert.equal(isRecentlyActiveObserved({ state: 'error', updatedAt: null }, now), true)
  for (const state of ['done', 'idle', 'unknown'] as const) {
    assert.equal(isRecentlyActiveObserved({ state, updatedAt: now - 60_000 }, now), true)
    assert.equal(isRecentlyActiveObserved({ state, updatedAt: now - 24 * 60 * 60_000 }, now), false)
    assert.equal(isRecentlyActiveObserved({ state, updatedAt: null }, now), false)
  }
})
