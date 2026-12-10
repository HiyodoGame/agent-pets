import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ChevronDown, Loader2, Pause, Play, RotateCcw, Send, Square, TerminalSquare, Trash2, Wrench } from 'lucide-react'
import {
  cleanupTask,
  continueTask,
  deleteTask,
  followUpTask,
  listAgents,
  listEvents,
  pauseTask,
  resumeTask,
  RuntimeClientError,
  startTask,
  stopTask,
  subscribeTask,
  type AcceptResult,
  type AgentInfo,
  type RuntimeEvent,
  type TaskDetail,
} from '../../adapters/runtime-client.ts'
import { t, useLocale } from '../../i18n/index.ts'
import { runtimeErrorText } from './runtime-error.ts'
import { useTaskDetail } from './runtime-hooks.ts'
import { eventText, formatClock, formatDuration, formatMs, formatRelative, shortPath, summarizeToolInput } from './format.ts'
import { DecisionCard } from './decision-card.tsx'
import { AcceptancePanel, ArtifactPanel, MergePanel } from './review-panels.tsx'
import { EmptyState, TaskStatusBadge, statusLabel } from './task-bits.tsx'
import { InterruptBanner } from './interrupt-banner.tsx'
import { shouldCommitTaskRequest, type TaskRequestStamp } from './task-request.ts'
import { withUnisolatedConsent } from './unisolated.ts'
import { isAutoWriteMode, permissionModeLabel } from './permission-modes.ts'

type TaskAction = 'start' | 'stop' | 'resume' | 'pause' | 'continue'

/** Memory window for the transcript; older history is fetched on demand. */
const EVENTS_WINDOW = 2000
const EVENTS_PAGE = 200
const EVENT_FLUSH_MS = 50

export function TaskPage() {
  const { taskId = '' } = useParams()
  const navigate = useNavigate()
  const { locale } = useLocale()
  const { detail: storedDetail, loading, error, applyDetail, refresh } = useTaskDetail(taskId)
  // Route changes render before effects run. Never show the previous task during
  // that frame, even though its stored snapshot has not been cleared yet.
  const detail = storedDetail?.task.id === taskId ? storedDetail : null
  const routeChanged = Boolean(storedDetail && storedDetail.task.id !== taskId)
  const [events, setEvents] = useState<RuntimeEvent[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [unread, setUnread] = useState(0)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<TaskAction | null>(null)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [followup, setFollowup] = useState('')
  const [followupBusy, setFollowupBusy] = useState(false)
  const [followupError, setFollowupError] = useState<string | null>(null)
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [mergeAuthorization, setMergeAuthorization] = useState<{ taskId: string; token: string | null; expiresAt: number | null } | null>(null)
  const [follow, setFollow] = useState(true)
  const streamRef = useRef<HTMLDivElement>(null)
  const lastIdRef = useRef(0)
  const followRef = useRef(true)
  const flushRef = useRef<() => void>(() => {})
  const loadingOlderRef = useRef(false)
  const actionBusyRef = useRef<TaskAction | null>(null)
  const taskRevisionRef = useRef(0)
  const currentTaskIdRef = useRef<string | null>(null)

  function currentRequest(request: TaskRequestStamp): boolean {
    return shouldCommitTaskRequest(request, currentTaskIdRef.current, taskRevisionRef.current)
  }

  useEffect(() => {
    taskRevisionRef.current++
    currentTaskIdRef.current = taskId || null
    setMergeAuthorization(null)
    setActionError(null)
    setStreamError(null)
    setBusy(null)
    actionBusyRef.current = null
    setCleanupBusy(false)
    setEvents([])
    setHasOlder(false)
    setUnread(0)
    setLoadingOlder(false)
    loadingOlderRef.current = false
    lastIdRef.current = 0
    if (!taskId) return
    let disposed = false
    let close: (() => void) | null = null
    let flushTimer: number | null = null
    const pending: RuntimeEvent[] = []

    function flushNow() {
      if (disposed || pending.length === 0) return
      const batch = pending.splice(0, pending.length)
      setEvents((current) => {
        const seen = new Set(current.map((event) => event.id))
        const next = current.concat(batch.filter((event) => !seen.has(event.id)))
        return next.length > EVENTS_WINDOW ? next.slice(next.length - EVENTS_WINDOW) : next
      })
      setUnread(0)
    }
    flushRef.current = flushNow

    function schedule() {
      if (flushTimer !== null) return
      flushTimer = window.setTimeout(() => {
        flushTimer = null
        if (disposed) return
        if (!followRef.current) { setUnread(pending.length); return }
        flushNow()
      }, EVENT_FLUSH_MS)
    }

    async function attach() {
      try {
        // Latest window first: finished long transcripts open at the end, and
        // older pages arrive through ?before=<id> as the user scrolls up.
        const initial = await listEvents(taskId, { before: Number.MAX_SAFE_INTEGER, limit: 500 })
        if (disposed) return
        const synced = dedupe(initial)
        setEvents(synced.length > EVENTS_WINDOW ? synced.slice(-EVENTS_WINDOW) : synced)
        setHasOlder(initial.length >= 500)
        lastIdRef.current = synced.reduce((max, event) => Math.max(max, event.id), 0)
        close = subscribeTask(taskId, lastIdRef.current, {
          onEvent: (event) => {
            if (event.id <= lastIdRef.current) return
            lastIdRef.current = event.id
            pending.push(event)
            schedule()
            if (event.type === 'decision.requested' || event.type === 'decision.answered') refresh()
          },
          onOpen: () => { if (!disposed) setStreamError(null) },
          onError: () => { if (!disposed) setStreamError(t('console.task.streamLost')) },
        })
      } catch (cause) {
        if (!disposed) setStreamError(runtimeErrorText(cause))
      }
    }
    void attach()
    return () => {
      disposed = true
      taskRevisionRef.current++
      currentTaskIdRef.current = null
      flushRef.current = () => {}
      if (flushTimer !== null) window.clearTimeout(flushTimer)
      close?.()
    }
  }, [taskId, refresh])

  useEffect(() => {
    if (!follow) return
    flushRef.current()
    setUnread(0)
    const node = streamRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [events, follow])

  async function loadOlder() {
    if (!taskId || loadingOlderRef.current || !hasOlder) return
    const oldest = events[0]?.id
    if (!oldest) return
    const request = { taskId, revision: taskRevisionRef.current }
    loadingOlderRef.current = true
    setLoadingOlder(true)
    setFollow(false)
    followRef.current = false
    const node = streamRef.current
    const prevHeight = node?.scrollHeight ?? 0
    const prevTop = node?.scrollTop ?? 0
    try {
      const older = await listEvents(taskId, { before: oldest, limit: EVENTS_PAGE })
      if (!currentRequest(request)) return
      setHasOlder(older.length >= EVENTS_PAGE)
      if (older.length === 0) return
      setEvents((current) => {
        const seen = new Set(current.map((event) => event.id))
        const merged = older.filter((event) => !seen.has(event.id)).concat(current)
        // Browsing backwards keeps the oldest edge of the window; the newest
        // events stay buffered until the user jumps back to the bottom.
        return merged.length > EVENTS_WINDOW ? merged.slice(0, EVENTS_WINDOW) : merged
      })
      window.requestAnimationFrame(() => {
        if (!currentRequest(request)) return
        const view = streamRef.current
        if (view) view.scrollTop = prevTop + (view.scrollHeight - prevHeight)
      })
    } catch (cause) {
      if (currentRequest(request)) setStreamError(runtimeErrorText(cause))
    } finally {
      if (currentRequest(request)) {
        loadingOlderRef.current = false
        setLoadingOlder(false)
      }
    }
  }

  useEffect(() => {
    let disposed = false
    listAgents().then((list) => { if (!disposed) setAgents(list) }).catch(() => { /* agent cards fall back to the current agent */ })
    return () => { disposed = true }
  }, [])

  async function runAction(kind: TaskAction) {
    if (!detail || actionBusyRef.current) return
    if (kind === 'stop' && !window.confirm(t('console.task.stopConfirm'))) return
    if (kind === 'pause' && !window.confirm(t('console.task.pauseConfirm'))) return
    const actionTaskId = taskId
    const request = { taskId: actionTaskId, revision: taskRevisionRef.current }
    actionBusyRef.current = kind
    setBusy(kind)
    setActionError(null)
    try {
      let next: TaskDetail | null = null
      if (kind === 'start') await withUnisolatedConsent((allow) => startTask(actionTaskId, { allowUnisolated: allow }), t('console.task.unisolatedConfirm'))
      else if (kind === 'resume') await withUnisolatedConsent((allow) => resumeTask(actionTaskId, { allowUnisolated: allow }), t('console.task.unisolatedConfirm'))
      else if (kind === 'stop') next = await stopTask(actionTaskId)
      else if (kind === 'pause') next = await pauseTask(actionTaskId)
      else next = await continueTask(actionTaskId)
      if (!currentRequest(request)) return
      if (next) applyDetail(next)
      refresh()
    } catch (cause) {
      if (currentRequest(request)) setActionError(runtimeErrorText(cause))
    } finally {
      if (currentRequest(request)) {
        actionBusyRef.current = null
        setBusy(null)
      }
    }
  }

  function handleAccepted(result: AcceptResult) {
    if (result.task.id !== currentTaskIdRef.current) return
    setActionError(null)
    setMergeAuthorization({ taskId: result.task.id, token: result.merge_token, expiresAt: result.merge_token_expires })
    refresh()
  }

  function handleDetail(next: TaskDetail) {
    if (next.task.id !== currentTaskIdRef.current) return
    applyDetail(next)
    setMergeAuthorization(null)
  }

  async function runCleanup(discard: boolean, request: TaskRequestStamp) {
    try {
      const next = await cleanupTask(taskId, { discard })
      if (currentRequest(request)) applyDetail(next)
    } catch (cause) {
      if (!currentRequest(request)) return
      // The runtime refuses to delete a branch that still owns unmerged commits.
      // Show what would be lost and retry only after a second, explicit confirmation.
      if (!discard && cause instanceof RuntimeClientError && cause.code === 'TASK_BRANCH_UNMERGED') {
        const details = cause.details as { branch?: string; base?: string | null; commits?: string[] } | null
        const commits = Array.isArray(details?.commits) ? details.commits : []
        const proceed = window.confirm(t('console.cleanup.unmergedConfirm', {
          branch: details?.branch ?? '',
          base: details?.base ?? '—',
          n: commits.length,
          commits: commits.slice(0, 5).join('\n') || '—',
        }))
        if (proceed) return runCleanup(true, request)
        return // cancelled: keep the worktree, branch and commits, report nothing
      }
      setActionError(t('console.cleanup.failed', { message: runtimeErrorText(cause) }))
    }
  }

  async function submitFollowUp() {
    const message = followup.trim()
    if (!detail || !message || followupBusy) return
    if (detail.task.active && !window.confirm(t('console.task.followupStopConfirm'))) return
    setFollowupBusy(true)
    setFollowupError(null)
    try {
      await withUnisolatedConsent(
        (allow) => followUpTask(detail.task.id, message, { allowUnisolated: allow }),
        t('console.task.unisolatedConfirm'),
      )
      setFollowup('')
      refresh()
    } catch (cause) {
      setFollowupError(runtimeErrorText(cause))
    } finally {
      setFollowupBusy(false)
    }
  }

  async function removeTask(discard = false) {
    if (deleteBusy && !discard) return
    if (!discard && !window.confirm(t('console.task.deleteConfirm'))) return
    setDeleteBusy(true)
    setActionError(null)
    try {
      await deleteTask(taskId, { discard })
      navigate('/tasks')
    } catch (cause) {
      if (cause instanceof RuntimeClientError && cause.code === 'TASK_BRANCH_UNMERGED' && !discard) {
        const details = cause.details as { branch?: string; base?: string | null; commits?: string[] } | null
        const commits = Array.isArray(details?.commits) ? details.commits : []
        const proceed = window.confirm(t('console.cleanup.unmergedConfirm', {
          branch: details?.branch ?? '',
          base: details?.base ?? '—',
          n: commits.length,
          commits: commits.slice(0, 5).join('\n') || '—',
        }))
        if (proceed) return removeTask(true)
        return
      }
      setActionError(t('console.task.deleteFailed', { message: runtimeErrorText(cause) }))
    } finally {
      setDeleteBusy(false)
    }
  }

  async function cleanup() {
    if (cleanupBusy || !canCleanup) return
    if (!window.confirm(t('console.cleanup.confirm'))) return
    const request = { taskId, revision: taskRevisionRef.current }
    setCleanupBusy(true)
    setActionError(null)
    try {
      await runCleanup(false, request)
    } finally {
      if (currentRequest(request)) setCleanupBusy(false)
    }
  }

  const task = detail?.task
  const runs = detail?.runs ?? []
  const decisions = detail?.decisions ?? []
  const pendingDecision = decisions.find((decision) => decision.status === 'pending' || decision.status === 'expired') ?? null
  const taskAgent = agents.find((item) => item.id === task?.agent) ?? null
  const canStart = task ? task.status === 'ready' || task.status === 'stopped' || task.status === 'failed' : false
  const canResume = Boolean(task?.session_id) && !task?.active && (task?.status === 'stopped' || task?.status === 'failed')
  const canCleanup = Boolean(task && (task.status === 'merged' || task.status === 'completed' || task.status === 'stopped' || task.status === 'failed') && (task.branch || task.worktree_path))
  const canDelete = Boolean(task && !['running', 'waiting', 'paused', 'review', 'pending_merge'].includes(task.status))
  const currentMergeAuthorization = task && mergeAuthorization?.taskId === task.id ? mergeAuthorization : null
  const meta = useMemo(() => {
    if (!detail) return [] as [string, string][]
    const run = detail.runs.find((item) => item.active) ?? detail.runs[0] ?? null
    const item = detail.task
    return [
      [t('console.meta.project'), detail.project?.name ?? '—'],
      [t('console.meta.path'), detail.project?.path ?? '—'],
      [t('console.meta.branch'), item?.branch ?? '—'],
      [t('console.meta.worktree'), item?.worktree_path ?? '—'],
      [t('console.meta.agent'), item?.agent ?? '—'],
      [t('console.meta.permission'), item ? permissionModeLabel(taskAgent, item.permission_mode) : '—'],
      [t('console.meta.session'), item?.session_id ?? '—'],
      [t('console.meta.depends'), item?.depends_on?.length ? String(item.depends_on.length) : '—'],
      [t('console.meta.decisions'), String(detail.decisions.length)],
      [t('console.meta.created'), item ? formatClock(item.created_at, locale) : '—'],
      [t('console.meta.duration'), run ? formatDuration(run.started_at, run.ended_at) : '—'],
      [t('console.meta.runs'), String(detail.runs.length)],
    ] as [string, string][]
  }, [detail, locale, taskAgent])

  if ((loading || routeChanged) && !detail) {
    return <section className="console-page"><div className="page-loading"><Loader2 className="spin" aria-hidden="true" />{t('common.loading')}</div></section>
  }

  if (!detail || !task) {
    return (
      <section className="console-page">
        <button type="button" className="console-back" onClick={() => navigate('/today')}><ArrowLeft aria-hidden="true" />{t('console.task.back')}</button>
        <EmptyState icon={<TerminalSquare aria-hidden="true" />} title={t('console.task.missingTitle')} body={error ?? t('console.task.missingBody')}>
          <Link className="button primary" to="/today">{t('console.task.back')}</Link>
        </EmptyState>
      </section>
    )
  }

  return (
    <section className="console-page task-page">
      <header className="task-page-head">
        <div className="task-page-heading">
          <button type="button" className="console-back" onClick={() => navigate('/today')}><ArrowLeft aria-hidden="true" />{t('console.task.back')}</button>
          <div className="task-title-row">
            <h1 className="console-title">{task.title}</h1>
            <TaskStatusBadge status={task.status} active={task.active} />
          </div>
          <p className="console-subtitle">{task.project_name ?? task.project_id} · {task.agent} · {t('console.task.updated')} {formatRelative(task.updated_at, locale)}</p>
        </div>
        <div className="console-actions">
          {task.status === 'running' ? (
            <>
              <button type="button" className="button ghost" disabled={busy !== null} onClick={() => void runAction('pause')} title={t('console.task.pause')}>
                {busy === 'pause' ? <Loader2 className="spin" aria-hidden="true" /> : <Pause aria-hidden="true" />}{t('console.task.pause')}
              </button>
              <button type="button" className="button danger" disabled={busy !== null} onClick={() => void runAction('stop')}>
                {busy === 'stop' ? <Loader2 className="spin" aria-hidden="true" /> : <Square aria-hidden="true" />}{t('console.task.stop')}
              </button>
            </>
          ) : task.status === 'paused' ? (
            <>
              <button type="button" className="button primary" disabled={busy !== null} onClick={() => void runAction('continue')}>
                {busy === 'continue' ? <Loader2 className="spin" aria-hidden="true" /> : <Play aria-hidden="true" />}{t('console.task.continue')}
              </button>
              <button type="button" className="button danger" disabled={busy !== null} onClick={() => void runAction('stop')}>
                {busy === 'stop' ? <Loader2 className="spin" aria-hidden="true" /> : <Square aria-hidden="true" />}{t('console.task.stop')}
              </button>
            </>
          ) : task.status === 'queued' ? (
            <button type="button" className="button danger" disabled={busy !== null} onClick={() => void runAction('stop')}>
              {busy === 'stop' ? <Loader2 className="spin" aria-hidden="true" /> : <Square aria-hidden="true" />}{t('console.task.stop')}
            </button>
          ) : task.status === 'review' || task.status === 'pending_merge' ? null : task.status === 'merged' || task.status === 'completed' ? (
            canCleanup ? (
              <button type="button" className="button ghost" disabled={cleanupBusy} onClick={() => void cleanup()}>
                {cleanupBusy ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{t('console.cleanup.action')}
              </button>
            ) : null
          ) : (
            <>
              {canStart ? (
                <button type="button" className="button primary" disabled={busy !== null} onClick={() => void runAction('start')}>
                  {busy === 'start' ? <Loader2 className="spin" aria-hidden="true" /> : <Play aria-hidden="true" />}{task.status === 'ready' ? t('console.task.start') : t('console.task.retry')}
                </button>
              ) : null}
              <button type="button" className="button ghost" disabled={busy !== null || !canResume} onClick={() => void runAction('resume')} title={canResume ? undefined : t('console.task.noSession')}>
                {busy === 'resume' ? <Loader2 className="spin" aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}{t('console.task.resume')}
              </button>
              {canCleanup ? (
                <button type="button" className="button ghost" disabled={cleanupBusy} onClick={() => void cleanup()}>
                  {cleanupBusy ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{t('console.cleanup.action')}
                </button>
              ) : null}
            </>
          )}
          {canDelete ? (
            <button type="button" className="button danger" disabled={deleteBusy} onClick={() => void removeTask()}>
              {deleteBusy ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{t('console.task.deleteTask')}
            </button>
          ) : null}
        </div>
      </header>

      {(error || actionError || streamError) && <p className="console-banner error" role="alert">{actionError ?? error ?? streamError}</p>}
      {task.project_kind === 'dir' && isAutoWriteMode(taskAgent, task.permission_mode) ? (
        <p className="console-banner" role="note">{t('console.task.unisolatedHint')}</p>
      ) : null}
      {task.status === 'queued' ? <p className="console-banner">{t('console.task.queuedNotice')}</p> : null}
      <InterruptBanner task={task} busy={busy === 'resume'} canResume={canResume} onResume={() => void runAction('resume')} />

      {task.status === 'review' ? (
        <AcceptancePanel
          task={task}
          artifacts={detail.artifacts}
          agents={agents}
          onAccepted={handleAccepted}
          onRejected={() => refresh()}
        />
      ) : null}

      <p className="visually-hidden" role="status" aria-live="polite">
        {t('console.task.statusAnnounce', { status: statusLabel(task.status) })}
      </p>

      {task.status === 'pending_merge' ? (
        <MergePanel
          task={task}
          token={currentMergeAuthorization?.token ?? null}
          expiresAt={currentMergeAuthorization?.expiresAt ?? null}
          onToken={handleAccepted}
          onChanged={handleDetail}
          onPrChanged={() => refresh()}
        />
      ) : null}

      {pendingDecision ? (
        <section className="task-decision-strip">
          <DecisionCard decision={pendingDecision} onAnswered={() => refresh()} />
        </section>
      ) : null}

      <div className="task-layout">
        <div className="task-stream-pane">
          <header className="pane-head">
            <div>
              <h2>{t('console.task.streamTitle')}</h2>
              <span>{events.length} {t('console.task.events')}</span>
            </div>
            {!follow && events.length > 0 && (
              <button type="button" className="button ghost small" onClick={() => { flushRef.current(); followRef.current = true; setFollow(true); const node = streamRef.current; if (node) node.scrollTop = node.scrollHeight }}>
                <ChevronDown aria-hidden="true" />{t('console.task.jumpLatest')}
                {unread > 0 ? <span className="stream-unread">{t('console.task.newEvents', { n: String(unread) })}</span> : null}
              </button>
            )}
          </header>
          <div
            ref={streamRef}
            className="task-stream"
            // The event stream scrolls on its own and may hold no focusable rows,
            // so it is a focusable region: keyboard users can scroll and page history.
            tabIndex={0}
            role="region"
            aria-label={t('console.task.streamTitle')}
            onScroll={(event) => {
              const node = event.currentTarget
              const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 80
              followRef.current = atBottom
              setFollow(atBottom)
              if (node.scrollTop < 48 && hasOlder && !loadingOlderRef.current) void loadOlder()
            }}
          >
            {hasOlder || loadingOlder ? (
              <div className="stream-older">
                <button type="button" className="button ghost small" disabled={loadingOlder} onClick={() => void loadOlder()}>
                  {loadingOlder ? <Loader2 className="spin" aria-hidden="true" /> : null}
                  {loadingOlder ? t('console.task.olderLoading') : t('console.task.olderLoad')}
                </button>
              </div>
            ) : null}
            {events.length === 0
              ? <div className="stream-empty"><TerminalSquare aria-hidden="true" /><p>{t('console.task.waiting')}</p></div>
              : events.map((event) => <EventItem key={event.id} event={event} />)}
          </div>
          {task.session_id && !['review', 'pending_merge', 'merged', 'completed'].includes(task.status) ? (
            <form className="task-composer" onSubmit={(event) => { event.preventDefault(); void submitFollowUp() }}>
              <label className="field">
                <span>{t('console.task.followupTitle')}</span>
                <textarea
                  rows={2}
                  value={followup}
                  maxLength={4000}
                  placeholder={t('console.task.followupPlaceholder')}
                  onChange={(event) => setFollowup(event.target.value)}
                />
              </label>
              <div className="task-composer-foot">
                <span className="field-hint">{task.active ? t('console.task.followupStopHint') : t('console.task.followupHint')}</span>
                <button type="submit" className="button primary" disabled={followupBusy || !followup.trim()}>
                  {followupBusy ? <Loader2 className="spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
                  {followupBusy ? t('console.task.followupSending') : t('console.task.followupSend')}
                </button>
              </div>
              {followupError ? <p className="form-error" role="alert">{followupError}</p> : null}
            </form>
          ) : null}
        </div>

        <aside className="task-meta-pane">
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.task.promptTitle')}</h2></header>
            <p className="meta-prompt" tabIndex={0}>{task.prompt}</p>
          </section>
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.task.acceptanceTitle')}</h2></header>
            <p className="meta-prompt" tabIndex={0}>{task.acceptance?.trim() || t('console.task.acceptanceEmpty')}</p>
          </section>
          <ArtifactPanel taskId={task.id} artifacts={detail.artifacts} onChanged={() => refresh()} />
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.task.metaTitle')}</h2></header>
            <dl className="meta-grid">
              {meta.map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd title={value}>{label === t('console.meta.path') || label === t('console.meta.worktree') ? shortPath(value, 52) : value}</dd></div>
              ))}
            </dl>
          </section>
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.task.runsTitle')}</h2></header>
            {runs.length === 0 ? <p className="preview-muted">{t('console.task.noRuns')}</p> : (
              <ul className="run-list">
                {runs.map((run) => (
                  <li key={run.id}>
                    <div><strong>{run.status}</strong><span>{formatClock(run.started_at, locale)}</span></div>
                    <div><span>{t('console.task.exit')} {run.exit_code ?? '—'}</span><span>{formatDuration(run.started_at, run.ended_at)}</span></div>
                    {run.error && <p className="form-error">{run.error}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </section>
  )
}

function dedupe(events: RuntimeEvent[]): RuntimeEvent[] {
  const seen = new Set<number>()
  return events.filter((event) => {
    if (seen.has(event.id)) return false
    seen.add(event.id)
    return true
  })
}

const EventItem = memo(function EventItem({ event }: { event: RuntimeEvent }) {
  const { locale } = useLocale()
  const { payload } = event
  if (event.type === 'message.assistant') {
    return <article className="stream-item assistant"><header><span className="stream-dot" />{t('console.event.assistant')}<time>{formatClock(event.ts, locale)}</time></header><p>{eventText(payload, 'text')}</p></article>
  }
  if (event.type === 'message.thinking') {
    return <details className="stream-item thinking"><summary><ChevronDown aria-hidden="true" />{t('console.event.thinking')}</summary><p>{eventText(payload, 'text')}</p></details>
  }
  if (event.type === 'message.user') {
    return <article className="stream-item user"><header>{t('console.event.user')}</header><p>{eventText(payload, 'text')}</p></article>
  }
  if (event.type === 'tool.started') {
    return (
      <article className="stream-item tool">
        <header><Wrench aria-hidden="true" />{t('console.event.tool')}<strong>{eventText(payload, 'name')}</strong></header>
        <pre tabIndex={0}>{summarizeToolInput(payload.input)}</pre>
      </article>
    )
  }
  if (event.type === 'tool.completed') {
    const content = summarizeToolInput(payload.content)
    return (
      <details className={`stream-item tool-result${payload.isError ? ' is-error' : ''}`}>
        <summary>{payload.isError ? t('console.event.toolFailed') : t('console.event.toolDone')}{content ? <span className="tool-result-preview">{content.slice(0, 120)}</span> : null}</summary>
        <pre tabIndex={0}>{content}</pre>
      </details>
    )
  }
  if (event.type === 'run.starting') {
    return <p className="stream-system"><Play aria-hidden="true" />{t('console.event.running', { model: eventText(payload, 'agent') || eventText(payload, 'model') || '—' })}</p>
  }
  if (event.type === 'run.completed') {
    const turns = Number(payload.numTurns)
    return <p className="stream-system done"><span className="stream-dot" />{t('console.event.doneDetail', { turns: Number.isFinite(turns) ? String(turns) : '—', duration: formatMs(Number(payload.durationMs)) })}</p>
  }
  if (event.type === 'run.failed') {
    return <p className="stream-system failed"><span className="stream-dot" />{t('console.event.failDetail')} {eventText(payload, 'result')}</p>
  }
  if (event.type === 'run.paused') {
    return <p className="stream-system paused"><Pause aria-hidden="true" />{t('console.event.paused')}</p>
  }
  if (event.type === 'run.resumed') {
    return <p className="stream-system"><Play aria-hidden="true" />{t('console.event.resumed')}</p>
  }
  if (event.type === 'task.queued') {
    return <p className="stream-system queued"><span className="stream-dot" />{t('console.event.queued')}</p>
  }
  if (event.type === 'decision.requested') {
    return <p className="stream-system decision"><span className="stream-dot" />{t('console.event.decision')}<strong>{eventText(payload, 'question')}</strong></p>
  }
  if (event.type === 'decision.answered') {
    return <p className="stream-system done"><span className="stream-dot" />{t('console.event.decisionAnswered')}</p>
  }
  if (event.type === 'task.review_requested') {
    return <p className="stream-system review"><span className="stream-dot" />{t('console.event.review')}</p>
  }
  if (event.type === 'task.accepted') {
    return <p className="stream-system done"><span className="stream-dot" />{t('console.event.accepted')}</p>
  }
  if (event.type === 'task.rejected') {
    return <p className="stream-system queued"><span className="stream-dot" />{t('console.event.rejected')}</p>
  }
  if (event.type === 'task.merged') {
    return <p className="stream-system done"><span className="stream-dot" />{t('console.event.merged')}</p>
  }
  if (event.type === 'task.merge_authorized') {
    return <p className="stream-system"><span className="stream-dot" />{t('console.event.mergeAuthorized')}</p>
  }
  if (event.type === 'task.merge_abandoned') {
    return <p className="stream-system"><span className="stream-dot" />{t('console.event.mergeAbandoned')}</p>
  }
  if (event.type === 'task.cleaned') {
    return <p className="stream-system"><span className="stream-dot" />{t('console.event.cleaned')}</p>
  }
  if (event.type === 'artifacts.collected') {
    return <p className="stream-system"><span className="stream-dot" />{t('console.event.artifacts', { n: String(payload.count ?? 0) })}</p>
  }
  if (event.type === 'artifact.added' || event.type === 'artifact.removed') {
    return <p className="stream-system"><span className="stream-dot" />{t(event.type === 'artifact.added' ? 'console.event.artifactAdded' : 'console.event.artifactRemoved', { name: eventText(payload, 'name') })}</p>
  }
  if (event.type === 'log.stderr' || event.type === 'log.stdout') {
    // Supervisor stderr chunks use `text`; adapters use `line`. Accept both.
    const text = eventText(payload, 'line') || eventText(payload, 'text')
    if (!text.trim()) return null
    return <pre className={'stream-log' + (event.type === 'log.stderr' ? ' error' : '')}>{text}</pre>
  }
  return null
})
