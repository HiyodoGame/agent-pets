import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  Bot,
  FileBarChart,
  FlaskConical,
  FolderGit2,
  LayoutDashboard,
  Link2,
  ListTodo,
  Moon,
  Settings2,
  Sun,
} from 'lucide-react'
import { PetAvatar } from '../shared/pet-avatar'
import { DataSourceProvider, usePetData } from '../../adapters'
import { bridgeConfigError } from '../../adapters/bridge-client.ts'
import { track, EVENT } from '../../telemetry'
import { fmtCount } from '../shared/ui-logic'
import { listenForPanelNavigation } from '../../desktop/window'
import { getDemoPreference, setDemoPreference } from '../../desktop/demo-preference.ts'
import { setRuntimeDemo } from '../../adapters/demo-mode.ts'
import { useGrowth } from '../shared/pet/use-growth.ts'
import { useRuntimeOverview } from '../console/runtime-hooks.ts'
import { t, useLocale } from '../../i18n/index.ts'
import { TitleBar } from './title-bar.tsx'

const ThemedRoutes = lazy(() => import('./themed-routes').then((m) => ({ default: m.ThemedRoutes })))

const NAV_ITEMS = [
  { path: '/today', key: 'nav.today' as const, icon: LayoutDashboard },
  { path: '/tasks', key: 'nav.tasks' as const, icon: ListTodo },
  { path: '/projects', key: 'nav.projects' as const, icon: FolderGit2 },
  { path: '/agents', key: 'nav.agents' as const, icon: Bot },
  { path: '/reports', key: 'nav.reports' as const, icon: FileBarChart },
  { path: '/settings', key: 'nav.settings' as const, icon: Settings2 },
]

type Appearance = 'light' | 'dark'

function initialAppearance(): Appearance {
  const saved = window.localStorage.getItem('petdeck.appearance')
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function Shell({ appearance, onToggleAppearance, demo, onToggleDemo }: {
  appearance: Appearance
  onToggleAppearance: () => void
  demo: boolean
  onToggleDemo: () => void
}) {
  const navigate = useNavigate()
  const { locale } = useLocale()
  const { progress: growth } = useGrowth()
  const { connState, savedAt, reconnect } = usePetData()
  const { tasks } = useRuntimeOverview(4000, true)
  const modeRef = useRef(!demo)
  useEffect(() => { track('shell', EVENT.appSessionStart, { mode: modeRef.current ? 'live' : 'mock' }) }, [])
  useEffect(() => {
    let active = true
    let unlisten: (() => void) | null = null
    listenForPanelNavigation((target) => {
      if (target.taskId) navigate('/tasks/' + encodeURIComponent(target.taskId))
      else if (target.sessionId) navigate('/today?observe=' + encodeURIComponent(target.sessionId))
      else if (target.projectId) navigate('/projects')
      else navigate('/today')
    }).then((fn) => {
      if (active) unlisten = fn
      else fn()
    }).catch(() => {})
    return () => {
      active = false
      unlisten?.()
    }
  }, [navigate])

  const running = tasks.filter((task) => task.status === 'running').length
  const bridgeStartupError = bridgeConfigError()
  const offline = connState === 'offline' && !demo
  // 冷启动（首次健康检查还没回来）不算降级：桌宠与状态点保持正常，只在标题栏显示「正在连接」。
  const degraded = !demo && (connState === 'offline' || connState === 'reconnecting')
  const petStatus = degraded ? 'offline' : running > 0 ? 'running' : 'idle'
  const clock = savedAt !== null
    ? new Date(savedAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' })
    : null
  const connectionLabel = demo
    ? t('shell.demo')
    : connState === 'live'
      ? t('shell.live')
      : connState === 'connecting'
        ? t('shell.connecting')
        : connState === 'reconnecting'
          ? t('shell.reconnecting')
          : clock ? t('shell.offlineAt', { time: clock }) : t('shell.offline')
  const connectionState = demo ? 'live' : offline ? 'offline' : connState === 'live' ? 'live' : 'reconnecting'

  return (
    <div data-theme={appearance} data-style="soft" className="app-shell">
      <a className="app-skip-link" href="#main-content">{t('shell.skipToContent')}</a>
      <TitleBar
        connectionLabel={connectionLabel}
        connectionState={connectionState}
        running={t('common.running', { n: fmtCount(running) })}
      />

      <aside className="app-sidebar">
        <nav className="app-nav" aria-label={t('shell.mainNav')}>
          {NAV_ITEMS.map(({ path, key, icon: Icon }) => (
            <NavLink key={path} to={path} className={({ isActive }) => `app-nav-link${isActive ? ' is-active' : ''}`}>
              <Icon aria-hidden="true" />
              <span>{t(key)}</span>
            </NavLink>
          ))}
        </nav>

        <div className="app-sidebar-bottom">
          <div className="app-companion-summary">
            <PetAvatar status={petStatus} size={42} />
            <div>
              <strong>{t(growth.titleKey)}</strong>
              <span>{t('growth.level', { level: growth.level })}</span>
            </div>
            {/* Decorative: the title bar already announces the connection state (role="status"). */}
            <span className={`app-presence${degraded ? ' is-offline' : ''}`} aria-hidden="true" />
          </div>
          <div className="app-preferences" aria-label={t('shell.preferences')}>
            <button type="button" aria-pressed={demo} onClick={onToggleDemo} className="app-preference-button">
              <FlaskConical aria-hidden="true" />
              <span>{t('shell.demoMode')}</span>
              <span className="app-preference-state">{demo ? t('shell.on') : t('shell.off')}</span>
            </button>
            {/* The visible text names the action ("switch to dark/light"), so it is the accessible name too. */}
            <button type="button" onClick={onToggleAppearance} className="app-preference-button">
              {appearance === 'light' ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
              <span>{appearance === 'light' ? t('shell.darkMode') : t('shell.lightMode')}</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="app-workspace">
        {offline && (
          <div className="app-offline" role="alert">
            <div>
              <strong>{bridgeStartupError ? t('shell.bridgeStartupTitle') : t('shell.offlineTitle')}</strong>
              <span>{bridgeStartupError ?? (clock ? t('shell.offlineCached', { time: clock }) : t('shell.offlineNoBridge'))}</span>
            </div>
            <button type="button" onClick={reconnect}><Link2 aria-hidden="true" />{t('shell.reconnect')}</button>
          </div>
        )}

        <main id="main-content" className="app-content">
          <Suspense fallback={<div className="app-loading" role="status"><span /><span /><span /><p>{t('common.loading')}</p></div>}>
            <ThemedRoutes key={demo ? 'demo' : 'live'} appearance={appearance} />
          </Suspense>
        </main>
      </div>
    </div>
  )
}

export function AppShell() {
  const [appearance, setAppearance] = useState<Appearance>(initialAppearance)
  const [demo, setDemo] = useState(getDemoPreference)
  setRuntimeDemo(demo)
  useEffect(() => {
    window.localStorage.setItem('petdeck.appearance', appearance)
  }, [appearance])
  useEffect(() => { setDemoPreference(demo) }, [demo])
  return (
    <DataSourceProvider demo={demo}>
      <Shell
        appearance={appearance}
        onToggleAppearance={() => setAppearance((value) => (value === 'light' ? 'dark' : 'light'))}
        demo={demo}
        onToggleDemo={() => setDemo((value) => !value)}
      />
    </DataSourceProvider>
  )
}

export default AppShell
