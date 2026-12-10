import { useEffect, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Loader2, Plus, Send, ShieldCheck, Trash2, TriangleAlert, Video } from 'lucide-react'
import {
  abandonMerge,
  acceptTask,
  addArtifact,
  artifactContentUrl,
  authorizeMerge,
  createPullRequest,
  getMergePreview,
  getPullRequest,
  mergeTask,
  rejectTask,
  removeArtifact,
  RuntimeClientError,
  syncPullRequest,
  type AcceptResult,
  type AgentInfo,
  type Artifact,
  type MergePreview,
  type PullRequestInfo,
  type Task,
  type TaskDetail,
} from '../../adapters/runtime-client.ts'
import { t, useLocale } from '../../i18n/index.ts'
import { runtimeErrorText } from './runtime-error.ts'
import { formatBytes, formatClock } from './format.ts'
import { shouldCommitTaskRequest, type TaskRequestStamp } from './task-request.ts'

function messageOf(cause: unknown): string {
  return runtimeErrorText(cause)
}

function detailsOf(cause: unknown): Record<string, unknown> | null {
  return cause instanceof RuntimeClientError ? cause.details : null
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function ArtifactGallery({ artifacts, compact = false }: { artifacts: Artifact[]; compact?: boolean }) {
  if (artifacts.length === 0) return <p className="preview-muted">{t('console.artifacts.empty')}</p>
  return (
    <div className={`artifact-grid${compact ? ' compact' : ''}`}>
      {artifacts.map((artifact) => <ArtifactCard key={artifact.id} artifact={artifact} />)}
    </div>
  )
}

export function ArtifactCard({ artifact }: { artifact: Artifact }) {
  const { locale } = useLocale()
  const url = artifactContentUrl(artifact.id)
  const meta = `${formatBytes(artifact.bytes)} · ${artifact.source === 'auto' ? t('console.artifacts.sourceAuto') : t('console.artifacts.sourceManual')}`
  return (
    <figure className="artifact-card" data-kind={artifact.kind}>
      <div className="artifact-preview">
        {artifact.kind === 'image' ? (
          <a href={url} target="_blank" rel="noreferrer" title={artifact.name}><img src={url} alt={artifact.name} loading="lazy" /></a>
        ) : artifact.kind === 'video' ? (
          <video src={url} controls preload="metadata" />
        ) : artifact.kind === 'audio' ? (
          <audio src={url} controls preload="metadata" />
        ) : (
          <a className="artifact-file" href={url} target="_blank" rel="noreferrer">
            {artifact.kind === 'pdf' ? <FileText aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
            <span>{artifact.name}</span>
          </a>
        )}
      </div>
      <figcaption>
        <span className="artifact-name" title={artifact.name}>{artifact.name}</span>
        <span className="artifact-meta">{meta} · {formatClock(artifact.created_at, locale)}</span>
        <a className="artifact-link" href={url} download={artifact.name}>{t('console.artifacts.download')}</a>
      </figcaption>
    </figure>
  )
}

export function AcceptancePanel({
  task,
  artifacts,
  agents,
  onAccepted,
  onRejected,
}: {
  task: Task
  artifacts: Artifact[]
  agents: AgentInfo[]
  onAccepted: (result: AcceptResult) => void
  onRejected: () => void
}) {
  const [rejecting, setRejecting] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [agent, setAgent] = useState(task.agent)
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setAgent(task.agent)
  }, [task.agent])

  async function accept() {
    if (busy) return
    setBusy('accept')
    setError(null)
    try {
      onAccepted(await acceptTask(task.id))
    } catch (cause) {
      setError(t('console.review.acceptFailed', { message: messageOf(cause) }))
    } finally {
      setBusy(null)
    }
  }

  async function reject() {
    if (busy) return
    if (!feedback.trim()) {
      setError(t('console.review.feedbackRequired'))
      return
    }
    setBusy('reject')
    setError(null)
    try {
      await rejectTask(task.id, feedback.trim(), agent)
      setRejecting(false)
      setFeedback('')
      onRejected()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const optionAgents = agents.length > 0 ? agents : [{ id: task.agent, name: task.agent } as AgentInfo]

  return (
    <section className="panel-card review-panel" aria-label={t('console.review.title')}>
      <header className="review-head">
        <div>
          <span className="review-kicker"><ShieldCheck aria-hidden="true" />{t('console.review.title')}</span>
          <h2>{t('console.review.summaryTitle')}</h2>
        </div>
        <div className="review-head-meta">
          {Number(task.reject_count ?? 0) > 0 ? <span>{t('console.review.rejectCount', { n: String(task.reject_count) })}</span> : null}
        </div>
      </header>
      <p className="review-summary">{task.summary?.trim() || t('console.review.summaryFallback')}</p>
      <section className="review-acceptance">
        <h3>{t('console.review.acceptanceTitle')}</h3>
        {task.acceptance?.trim()
          ? <p className="review-acceptance-text">{task.acceptance}</p>
          : <p className="preview-muted">{t('console.review.acceptanceEmpty')}</p>}
      </section>
      {task.last_feedback ? (
        <div className="review-feedback-history">
          <span>{t('console.review.lastFeedback')}</span>
          <p>{task.last_feedback}</p>
        </div>
      ) : null}
      <ArtifactGallery artifacts={artifacts} compact />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {rejecting ? (
        <div className="review-reject-form">
          <label className="field">
            <span>{t('console.review.feedback')}</span>
            <textarea rows={4} value={feedback} onChange={(event) => setFeedback(event.target.value)} placeholder={t('console.review.feedbackPlaceholder')} autoFocus />
          </label>
          <label className="field">
            <span>{t('console.review.agent')}</span>
            <select value={agent} onChange={(event) => setAgent(event.target.value)}>
              {optionAgents.map((item) => <option key={item.id} value={item.id}>{item.name}{item.id === task.agent ? ' · ' + t('console.review.currentAgent') : ''}</option>)}
            </select>
          </label>
          <p className="field-hint">{t('console.review.rejectHint')}</p>
          <div className="review-actions">
            <button type="button" className="button ghost" disabled={busy !== null} onClick={() => { setRejecting(false); setError(null) }}>{t('console.review.cancel')}</button>
            <button type="button" className="button danger" disabled={busy !== null} onClick={() => void reject()}>
              {busy === 'reject' ? <Loader2 className="spin" aria-hidden="true" /> : <Send aria-hidden="true" />}{t('console.review.submitReject')}
            </button>
          </div>
        </div>
      ) : (
        <div className="review-actions">
          <button type="button" className="button ghost" disabled={busy !== null} onClick={() => setRejecting(true)}>{t('console.review.reject')}</button>
          <button type="button" className="button primary" disabled={busy !== null} onClick={() => void accept()}>
            {busy === 'accept' ? <Loader2 className="spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}{t('console.review.accept')}
          </button>
        </div>
      )}
    </section>
  )
}

export function MergePanel({
  task,
  token,
  expiresAt,
  onToken,
  onChanged,
  onPrChanged,
}: {
  task: Task
  token: string | null
  expiresAt: number | null
  onToken: (result: AcceptResult) => void
  onChanged: (detail: TaskDetail) => void
  onPrChanged?: () => void
}) {
  const [preview, setPreview] = useState<MergePreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'authorize' | 'merge' | 'abandon' | 'pr' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<string[]>([])
  const [expired, setExpired] = useState(false)
  const [pr, setPr] = useState<PullRequestInfo | null>(null)
  const [prFormOpen, setPrFormOpen] = useState(false)
  const [prTitle, setPrTitle] = useState(task.title)
  const [prBody, setPrBody] = useState(task.summary ?? '')
  const [prDraft, setPrDraft] = useState(false)
  const revisionRef = useRef(0)
  const currentTaskRef = useRef<string | null>(null)

  function currentRequest(request: TaskRequestStamp): boolean {
    return shouldCommitTaskRequest(request, currentTaskRef.current, revisionRef.current)
  }

  useEffect(() => {
    const revision = ++revisionRef.current
    currentTaskRef.current = task.id
    setPreview(null)
    setBusy(null)
    setExpired(false)
    setLoading(true)
    setError(null)
    setConflicts([])
    getMergePreview(task.id)
      .then((next) => {
        if (shouldCommitTaskRequest({ taskId: task.id, revision }, currentTaskRef.current, revisionRef.current)) setPreview(next)
      })
      .catch((cause) => {
        if (shouldCommitTaskRequest({ taskId: task.id, revision }, currentTaskRef.current, revisionRef.current)) setError(t('console.merge.previewFailed', { message: messageOf(cause) }))
      })
      .finally(() => {
        if (shouldCommitTaskRequest({ taskId: task.id, revision }, currentTaskRef.current, revisionRef.current)) setLoading(false)
      })
    return () => {
      revisionRef.current++
      currentTaskRef.current = null
    }
  }, [task.id])

  useEffect(() => {
    if (!expiresAt) { setExpired(false); return }
    const remaining = expiresAt - Date.now()
    if (remaining <= 0) { setExpired(true); return }
    setExpired(false)
    const timer = window.setTimeout(() => setExpired(true), remaining)
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  useEffect(() => {
    if (!task.pr_number) { setPr(null); return }
    let disposed = false
    getPullRequest(task.id)
      .then((result) => { if (!disposed) setPr(result.pr) })
      .catch((cause) => { if (!disposed) setError(t('console.merge.prFailed', { message: messageOf(cause) })) })
    return () => { disposed = true }
  }, [task.id, task.pr_number])

  async function createPr() {
    if (busy) return
    setBusy('pr')
    setError(null)
    try {
      const result = await createPullRequest(task.id, { title: prTitle.trim(), body: prBody, draft: prDraft })
      setPr(result.pr)
      setPrFormOpen(false)
      onPrChanged?.()
    } catch (cause) {
      setError(t('console.merge.prFailed', { message: messageOf(cause) }))
    } finally {
      setBusy(null)
    }
  }

  async function syncPr() {
    if (busy) return
    setBusy('pr')
    setError(null)
    try {
      const result = await syncPullRequest(task.id)
      setPr(result.pr)
      onPrChanged?.()
    } catch (cause) {
      setError(t('console.merge.prFailed', { message: messageOf(cause) }))
    } finally {
      setBusy(null)
    }
  }

  const currentPreview = preview?.task_id === task.id ? preview : null
  const previewReady = !loading && currentPreview !== null

  async function authorize() {
    if (busy || !previewReady) return
    const request = { taskId: task.id, revision: revisionRef.current }
    setBusy('authorize')
    setError(null)
    try {
      const result = await authorizeMerge(task.id)
      if (currentRequest(request)) onToken(result)
    } catch (cause) {
      if (currentRequest(request)) setError(messageOf(cause))
    } finally {
      if (currentRequest(request)) setBusy(null)
    }
  }

  async function merge() {
    if (busy || !token || expired || !previewReady || !currentPreview) return
    const request = { taskId: task.id, revision: revisionRef.current }
    const base = currentPreview.base_branch
    if (!window.confirm(t('console.merge.confirmPrompt', { branch: task.branch ?? '—', base }))) return
    setBusy('merge')
    setError(null)
    setConflicts([])
    try {
      const next = await mergeTask(task.id, token)
      if (currentRequest(request)) onChanged(next)
    } catch (cause) {
      if (!currentRequest(request)) return
      setError(t('console.merge.mergeFailed', { message: messageOf(cause) }))
      setConflicts(stringsOf(detailsOf(cause)?.conflicts))
      if (cause instanceof RuntimeClientError && cause.code === 'MERGE_TOKEN_EXPIRED') setExpired(true)
    } finally {
      if (currentRequest(request)) setBusy(null)
    }
  }

  async function abandon() {
    if (busy) return
    if (!window.confirm(t('console.merge.abandonConfirm'))) return
    const request = { taskId: task.id, revision: revisionRef.current }
    setBusy('abandon')
    setError(null)
    try {
      const next = await abandonMerge(task.id)
      if (currentRequest(request)) onChanged(next)
    } catch (cause) {
      if (currentRequest(request)) setError(messageOf(cause))
    } finally {
      if (currentRequest(request)) setBusy(null)
    }
  }

  const blocked = currentPreview ? !currentPreview.merge_clean : false
  const dirty = currentPreview ? !currentPreview.working_tree_clean : false
  const wrongBranch = Boolean(currentPreview && currentPreview.current_branch && currentPreview.current_branch !== currentPreview.base_branch)

  if (task.pr_number) {
    return (
      <section className="panel-card merge-panel" aria-label={t('console.merge.title')}>
        <header className="merge-head">
          <div>
            <span className="review-kicker"><ShieldCheck aria-hidden="true" />{t('console.merge.prTitle')}</span>
            <h2>PR #{pr?.number ?? task.pr_number}</h2>
          </div>
          <span className="merge-token" data-state={pr?.state ?? task.pr_state ?? 'OPEN'}>{pr?.state ?? task.pr_state ?? 'OPEN'}</span>
        </header>
        {!pr ? <p className="preview-muted"><Loader2 className="spin" aria-hidden="true" /> {t('console.merge.prLoading')}</p> : (
          <>
            <p className="review-summary">{pr.title}</p>
            <dl className="merge-facts">
              <div><dt>{t('console.merge.prState')}</dt><dd>{pr.state || '—'}</dd></div>
              <div><dt>{t('console.merge.prMergeable')}</dt><dd>{pr.mergeable || '—'}</dd></div>
              <div><dt>{t('console.merge.prChecks')}</dt><dd>{pr.summary.success}/{pr.summary.total} · {pr.summary.failure} failed · {pr.summary.pending} pending</dd></div>
            </dl>
            {pr.checks.length > 0 ? (
              <ul className="pr-checks">
                {pr.checks.map((check, index) => (
                  <li key={check.name + index} data-conclusion={check.conclusion}>
                    <span>{check.name}</span>
                    <span>{check.conclusion || check.status || '—'}</span>
                    {check.url ? <a href={check.url} target="_blank" rel="noreferrer">{t('console.merge.prCheckOpen')}</a> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="preview-muted">{t('console.merge.prNoChecks')}</p>}
          </>
        )}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="review-actions">
          {pr ? <a className="button ghost" href={pr.url} target="_blank" rel="noreferrer">{t('console.merge.prOpen')}</a> : null}
          <button type="button" className="button primary" disabled={busy !== null} onClick={() => void syncPr()}>
            {busy === 'pr' ? <Loader2 className="spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}{t('console.merge.prSync')}
          </button>
        </div>
        <p className="settings-note">{t('console.merge.prNote')}</p>
      </section>
    )
  }

  return (
    <section className="panel-card merge-panel" aria-label={t('console.merge.title')}>
      <header className="merge-head">
        <div>
          <span className="review-kicker"><ShieldCheck aria-hidden="true" />{t('console.merge.title')}</span>
          <h2>{task.branch ?? '—'}</h2>
        </div>
        {expired ? <span className="merge-token expired">{t('console.merge.expired')}</span> : token ? <span className="merge-token">{t('console.merge.authorized')}</span> : null}
      </header>
      <p className="review-summary">{t('console.merge.description')}</p>
      {loading ? <p className="preview-muted"><Loader2 className="spin" aria-hidden="true" /> {t('console.merge.loading')}</p> : null}
      {currentPreview ? (
        <dl className="merge-facts">
          <div><dt>{t('console.merge.branch')}</dt><dd>{currentPreview.branch}</dd></div>
          <div><dt>{t('console.merge.base')}</dt><dd>{currentPreview.base_branch}</dd></div>
          <div><dt>{t('console.merge.commits')}</dt><dd>{currentPreview.commits.length}</dd></div>
          <div className="merge-diff"><dt>{t('console.merge.diff')}</dt><dd><pre tabIndex={0}>{currentPreview.diff_stat || '—'}</pre></dd></div>
        </dl>
      ) : null}
      {blocked || conflicts.length > 0 ? (
        <div className="merge-warning">
          <strong><TriangleAlert aria-hidden="true" />{t('console.merge.conflictTitle')}</strong>
          <p>{t('console.merge.conflictHint')}</p>
          {(conflicts.length > 0 ? conflicts : currentPreview?.conflicts ?? []).length > 0 ? (
            <ul tabIndex={0}>{(conflicts.length > 0 ? conflicts : currentPreview?.conflicts ?? []).map((file) => <li key={file}>{file}</li>)}</ul>
          ) : null}
        </div>
      ) : null}
      {dirty ? <p className="console-banner">{t('console.merge.dirtyHint')}</p> : null}
      {wrongBranch ? <p className="console-banner">{t('console.merge.wrongBranch')}</p> : null}
      {currentPreview && !blocked && !dirty && !wrongBranch ? <p className="merge-ok">{t('console.merge.cleanHint')}</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="pr-create">
        <button type="button" className="button ghost small" disabled={busy !== null} onClick={() => setPrFormOpen((value) => !value)}>
          {prFormOpen ? t('console.merge.prCancel') : t('console.merge.prCreate')}
        </button>
        {prFormOpen ? (
          <div className="pr-create-form">
            <label className="field">
              <span>{t('console.merge.prFieldTitle')}</span>
              <input value={prTitle} maxLength={200} onChange={(event) => setPrTitle(event.target.value)} />
            </label>
            <label className="field">
              <span>{t('console.merge.prFieldBody')}</span>
              <textarea rows={4} value={prBody} onChange={(event) => setPrBody(event.target.value)} />
            </label>
            <label className="toggle-row">
              <input className="pd-switch" type="checkbox" checked={prDraft} onChange={(event) => setPrDraft(event.target.checked)} />
              <span>{t('console.merge.prDraft')}</span>
            </label>
            <button type="button" className="button primary small" disabled={busy !== null || !prTitle.trim()} onClick={() => void createPr()}>
              {busy === 'pr' ? <Loader2 className="spin" aria-hidden="true" /> : null}{t('console.merge.prSubmit')}
            </button>
          </div>
        ) : null}
      </div>
      <div className="review-actions">
        <button type="button" className="button ghost" disabled={busy !== null} onClick={() => void abandon()}>
          {busy === 'abandon' ? <Loader2 className="spin" aria-hidden="true" /> : null}{t('console.merge.abandon')}
        </button>
        {!token || expired ? (
          <button type="button" className="button primary" disabled={busy !== null || !previewReady} onClick={() => void authorize()}>
            {busy === 'authorize' ? <Loader2 className="spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}{t('console.merge.authorize')}
          </button>
        ) : (
          <button type="button" className="button primary" disabled={busy !== null || !previewReady || blocked || dirty || wrongBranch} onClick={() => void merge()}>
            {busy === 'merge' ? <Loader2 className="spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}{t('console.merge.confirm')}
          </button>
        )}
      </div>
    </section>
  )
}

export function ArtifactPanel({ taskId, artifacts, onChanged }: { taskId: string; artifacts: Artifact[]; onChanged: () => void }) {
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState<'add' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function add() {
    if (busy || !path.trim()) return
    setBusy('add')
    setError(null)
    try {
      await addArtifact(taskId, path.trim())
      setPath('')
      onChanged()
    } catch (cause) {
      setError(t('console.artifacts.addFailed', { message: messageOf(cause) }))
    } finally {
      setBusy(null)
    }
  }

  async function remove(artifact: Artifact) {
    if (busy) return
    if (!window.confirm(t('console.artifacts.removeConfirm', { name: artifact.name }))) return
    setBusy('remove')
    setError(null)
    try { await removeArtifact(taskId, artifact.id); onChanged() }
    catch (cause) { setError(t('console.artifacts.removeFailed', { message: messageOf(cause) })) }
    finally { setBusy(null) }
  }

  return (
    <section className="panel-card artifact-panel">
      <header className="panel-card-head"><h2>{t('console.artifacts.title')}</h2><span className="panel-count">{artifacts.length}</span></header>
      {artifacts.length === 0 ? <p className="preview-muted">{t('console.artifacts.empty')}</p> : (
        <ul className="artifact-list">
          {artifacts.map((artifact) => (
            <li key={artifact.id}>
              <span className="artifact-list-icon" data-kind={artifact.kind}>{artifact.kind === 'video' ? <Video aria-hidden="true" /> : artifact.kind === 'image' ? <ImageIcon aria-hidden="true" /> : <FileText aria-hidden="true" />}</span>
              <a href={artifactContentUrl(artifact.id)} target="_blank" rel="noreferrer" title={artifact.name}>{artifact.name}</a>
              <span className="artifact-list-meta">{formatBytes(artifact.bytes)}</span>
              <button type="button" className="icon-button" aria-label={t('console.artifacts.remove')} disabled={busy !== null} onClick={() => void remove(artifact)}><Trash2 aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="artifact-add">
        <input value={path} onChange={(event) => setPath(event.target.value)} placeholder={t('console.artifacts.placeholder')} aria-label={t('console.artifacts.placeholder')} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void add() } }} />
        <button type="button" className="button ghost small" disabled={busy !== null || !path.trim()} onClick={() => void add()}>
          {busy === 'add' ? <Loader2 className="spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}{busy === 'add' ? t('console.artifacts.adding') : t('console.artifacts.add')}
        </button>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </section>
  )
}
