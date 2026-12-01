import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, FolderGit2, Loader2, Plus, Trash2 } from 'lucide-react'
import {
  deleteProject,
  listProjects,
  listTasks,
  type Project,
  type Task,
} from '../../adapters/runtime-client.ts'
import { t, useLocale } from '../../i18n/index.ts'
import { runtimeErrorText } from './runtime-error.ts'
import { formatRelative, groupTasks } from './format.ts'
import { EmptyState, TaskStatusBadge } from './task-bits.tsx'
import { NewTaskDialog } from './new-task-dialog.tsx'

/** Project detail: the project-scoped slice of the task board plus its metadata.
 *  This is the drill-down the console previously lacked. */
export function ProjectPage() {
  const { projectId = '' } = useParams()
  const navigate = useNavigate()
  const { locale } = useLocale()
  const [project, setProject] = useState<Project | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [allTasks, setAllTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [removing, setRemoving] = useState(false)

  useEffect(() => {
    let disposed = false
    async function load() {
      try {
        const [projects, scoped, every] = await Promise.all([listProjects(), listTasks(projectId), listTasks()])
        if (disposed) return
        setProject(projects.find((item) => item.id === projectId) ?? null)
        setTasks(scoped)
        setAllTasks(every)
        setError(null)
      } catch (cause) {
        if (!disposed) setError(runtimeErrorText(cause))
      } finally {
        if (!disposed) setLoading(false)
      }
    }
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 5000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [projectId])

  const grouped = useMemo(() => groupTasks(tasks), [tasks])
  const counts = useMemo(() => ({
    running: tasks.filter((task) => task.status === 'running').length,
    queued: tasks.filter((task) => task.status === 'ready' || task.status === 'queued').length,
    attention: tasks.filter((task) => task.status === 'waiting' || task.status === 'failed').length,
    review: tasks.filter((task) => task.status === 'review').length,
    merge: tasks.filter((task) => task.status === 'pending_merge').length,
    done: tasks.filter((task) => task.status === 'completed' || task.status === 'merged').length,
  }), [tasks])
  const recent = useMemo(() => [...tasks].sort((a, b) => b.updated_at - a.updated_at).slice(0, 6), [tasks])

  async function remove() {
    if (!project || removing) return
    if (!window.confirm(t('console.projects.removeConfirm', { name: project.name }))) return
    setRemoving(true)
    setError(null)
    try {
      await deleteProject(project.id)
      navigate('/projects')
    } catch (cause) {
      setError(runtimeErrorText(cause))
    } finally {
      setRemoving(false)
    }
  }

  if (loading && !project) {
    return <section className="console-page"><div className="page-loading"><Loader2 className="spin" aria-hidden="true" />{t('common.loading')}</div></section>
  }

  if (!project) {
    return (
      <section className="console-page">
        <Link className="console-back" to="/projects"><ArrowLeft aria-hidden="true" />{t('console.projects.back')}</Link>
        <EmptyState icon={<FolderGit2 aria-hidden="true" />} title={t('console.projects.missingTitle')} body={error ?? t('console.projects.missingBody')}>
          <Link className="button primary" to="/projects">{t('console.projects.back')}</Link>
        </EmptyState>
      </section>
    )
  }

  const groups = [
    { key: 'active', label: t('console.today.groupRunning'), items: grouped.active },
    { key: 'queued', label: t('console.today.groupQueue'), items: grouped.queued },
    { key: 'attention', label: t('console.today.groupAttention'), items: grouped.attention },
    { key: 'finished', label: t('console.today.groupFinished'), items: grouped.finished },
  ]

  return (
    <section className="console-page project-page">
      <header className="console-head">
        <div>
          <Link className="console-back" to="/projects"><ArrowLeft aria-hidden="true" />{t('console.projects.back')}</Link>
          <span className="console-kicker">{project.kind === 'git' ? t('console.projects.git') : t('console.projects.dir')}</span>
          <h1 className="console-title">{project.name}</h1>
          <p className="console-subtitle">{project.path}</p>
        </div>
        <div className="console-actions">
          <button type="button" className="button danger" disabled={removing} onClick={() => void remove()}>
            {removing ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{t('console.projects.remove')}
          </button>
          <button type="button" className="button primary" onClick={() => setNewTaskOpen(true)}><Plus aria-hidden="true" />{t('console.newTask.title')}</button>
        </div>
      </header>

      {error ? <p className="console-banner error" role="alert">{error}</p> : null}

      <div className="project-stats" role="list">
        <div role="listitem"><strong className="tabular-nums">{counts.running}</strong><span>{t('console.status.running')}</span></div>
        <div role="listitem"><strong className="tabular-nums">{counts.queued}</strong><span>{t('console.status.queued')}</span></div>
        <div role="listitem" data-attention={counts.attention > 0}><strong className="tabular-nums">{counts.attention}</strong><span>{t('console.today.attention')}</span></div>
        <div role="listitem"><strong className="tabular-nums">{counts.review}</strong><span>{t('console.status.review')}</span></div>
        <div role="listitem"><strong className="tabular-nums">{counts.merge}</strong><span>{t('console.status.pending_merge')}</span></div>
        <div role="listitem"><strong className="tabular-nums">{counts.done}</strong><span>{t('console.status.completed')}</span></div>
      </div>

      <div className="project-layout">
        <section className="panel-card project-task-card">
          <header className="panel-card-head">
            <h2>{t('console.projects.tasksTitle')}</h2>
            <span className="panel-count">{tasks.length}</span>
          </header>
          {tasks.length === 0 ? (
            <div className="project-empty">
              <p>{t('console.projects.noTasks')}</p>
              <button type="button" className="button primary small" onClick={() => setNewTaskOpen(true)}><Plus aria-hidden="true" />{t('console.newTask.title')}</button>
            </div>
          ) : (
            groups.filter((group) => group.items.length > 0).map((group) => (
              <section className="project-task-group" key={group.key} aria-label={group.label}>
                <h3>{group.label}<span>{group.items.length}</span></h3>
                <ul>
                  {group.items.map((task) => (
                    <li key={task.id}>
                      <button type="button" className="project-task-row" onClick={() => navigate('/tasks/' + task.id)}>
                        <span className="project-task-main">
                          <strong>{task.title}</strong>
                          <span>{task.agent} · {t('console.task.updated')} {formatRelative(task.updated_at, locale)}</span>
                        </span>
                        <TaskStatusBadge status={task.status} active={task.active} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </section>

        <aside className="project-side">
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.projects.metaTitle')}</h2></header>
            <dl className="meta-grid">
              <div><dt>{t('console.projects.kind')}</dt><dd>{project.kind === 'git' ? t('console.projects.git') : t('console.projects.dir')}</dd></div>
              <div><dt>{t('console.projects.baseBranch')}</dt><dd>{project.base_branch ?? '—'}</dd></div>
              <div><dt>{t('console.projects.added')}</dt><dd>{formatRelative(project.created_at, locale)}</dd></div>
              <div><dt>{t('console.projects.path')}</dt><dd title={project.path}>{project.path}</dd></div>
            </dl>
          </section>
          <section className="panel-card">
            <header className="panel-card-head"><h2>{t('console.projects.recentTitle')}</h2></header>
            {recent.length === 0 ? <p className="preview-muted">{t('console.projects.noTasks')}</p> : (
              <ul className="project-recent">
                {recent.map((task) => (
                  <li key={task.id}>
                    <button type="button" onClick={() => navigate('/tasks/' + task.id)}>
                      <span>{task.title}</span>
                      <span>{formatRelative(task.updated_at, locale)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {newTaskOpen ? (
        <NewTaskDialog
          projects={[project]}
          tasks={allTasks}
          defaultProjectId={project.id}
          onClose={() => setNewTaskOpen(false)}
          onCreated={(task) => { setNewTaskOpen(false); navigate('/tasks/' + task.id) }}
        />
      ) : null}
    </section>
  )
}

export default ProjectPage
