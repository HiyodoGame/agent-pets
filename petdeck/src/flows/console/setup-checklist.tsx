import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, ChevronRight, Circle, FolderPlus, Sparkles, TerminalSquare, X } from 'lucide-react'
import { getManagerSettings, listAgents, type AgentInfo, type ManagerSettings, type Project } from '../../adapters/runtime-client.ts'
import { t } from '../../i18n/index.ts'

/** First-run checklist. It disappears once a project exists, a host agent is
 *  detected and the manager is configured. */
export function SetupChecklist({ projects, onAddProject }: { projects: Project[]; onAddProject: () => void }) {
  const navigate = useNavigate()
  const [agents, setAgents] = useState<AgentInfo[] | null>(null)
  const [manager, setManager] = useState<ManagerSettings | null>(null)
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem('petdeck.setup.dismissed') === '1' } catch { return false }
  })

  useEffect(() => {
    let disposed = false
    Promise.all([listAgents(), getManagerSettings()])
      .then(([nextAgents, nextManager]) => {
        if (!disposed) { setAgents(nextAgents); setManager(nextManager) }
      })
      .catch(() => { /* the checklist is advisory; runtime cards still work */ })
    return () => { disposed = true }
  }, [])

  if (agents === null && manager === null) return null

  const hasProject = projects.length > 0
  const hostAgent = agents?.find((agent) => agent.capabilities.host) ?? null
  const managerReady = Boolean(manager?.ready)
  if (dismissed || (hasProject && hostAgent && managerReady)) return null

  function dismiss() {
    setDismissed(true)
    try { localStorage.setItem('petdeck.setup.dismissed', '1') } catch { /* ignore */ }
  }

  const steps = [
    {
      key: 'project',
      icon: FolderPlus,
      done: hasProject,
      title: t('console.setup.projectTitle'),
      body: hasProject ? t('console.setup.projectDone', { name: projects[0]?.name ?? '' }) : t('console.setup.projectBody'),
      action: hasProject ? null : <button type="button" className="button primary small" onClick={onAddProject}>{t('console.setup.projectAction')}</button>,
    },
    {
      key: 'agent',
      icon: TerminalSquare,
      done: Boolean(hostAgent),
      title: t('console.setup.agentTitle'),
      body: hostAgent ? t('console.setup.agentDone', { name: hostAgent.name }) : t('console.setup.agentBody'),
      action: <button type="button" className="button ghost small" onClick={() => navigate('/agents')}>{t('console.setup.agentAction')}<ChevronRight aria-hidden="true" /></button>,
    },
    {
      key: 'manager',
      icon: Sparkles,
      done: managerReady,
      title: t('console.setup.managerTitle'),
      body: managerReady ? t('console.setup.managerDone', { model: manager?.model ?? '' }) : t('console.setup.managerBody'),
      action: managerReady ? null : <button type="button" className="button ghost small" onClick={() => navigate('/settings')}>{t('console.setup.managerAction')}<ChevronRight aria-hidden="true" /></button>,
    },
  ]

  return (
    <section className="setup-checklist panel-card" aria-label={t('console.setup.title')}>
      <header className="setup-checklist-head">
        <div>
          <span className="console-kicker">{t('console.setup.kicker')}</span>
          <h2>{t('console.setup.title')}</h2>
        </div>
        <span className="setup-progress">{steps.filter((step) => step.done).length} / {steps.length}</span>
        <button type="button" className="icon-button" aria-label={t('console.setup.dismiss')} title={t('console.setup.dismiss')} onClick={dismiss}>
          <X aria-hidden="true" />
        </button>
      </header>
      <ol className="setup-steps">
        {steps.map((step, index) => {
          const Icon = step.icon
          return (
            <li key={step.key} data-done={step.done}>
              <span className="setup-step-icon" aria-hidden="true">
                {step.done ? <Check /> : <Circle />}
              </span>
              <span className="setup-step-index tabular-nums">{index + 1}</span>
              <span className="setup-step-copy">
                <strong><Icon aria-hidden="true" />{step.title}</strong>
                <span>{step.body}</span>
              </span>
              {step.action}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
