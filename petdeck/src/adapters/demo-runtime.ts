// Demo-mode runtime fixtures. Mutations update this in-memory state so the console
// can be explored without a bridge; nothing is persisted and no agent is launched.
import type {
  AgentInfo,
  Artifact,
  DailyReport,
  Decision,
  ManagerMessage,
  ManagerSettings,
  MergePreview,
  ObserveSnapshot,
  ObservedSession,
  Project,
  Proposal,
  RuntimeEvent,
  RuntimeSettings,
  RuntimeStatusSnapshot,
  Run,
  StorageUsage,
  Task,
  TaskDetail,
} from './runtime-client.ts'

const now = () => Date.now()
let seq = 100

function id(prefix: string): string {
  seq += 1
  return prefix + '-' + seq
}

const projects: Project[] = [
  { id: 'demo-p1', name: 'aurora-site', path: 'F:\\WorkSpace\\demo\\aurora-site', kind: 'git', base_branch: 'main', created_at: now() - 86400000 * 12 },
  { id: 'demo-p2', name: 'card-album', path: 'F:\\WorkSpace\\demo\\card-album', kind: 'dir', base_branch: null, created_at: now() - 86400000 * 4 },
]

const tasks: Task[] = [
  {
    id: 'demo-t1', project_id: 'demo-p1', title: '把首页改成暗色主题',
    prompt: '把首页的配色切到暗色，保留现有布局和品牌紫。不要改组件结构。',
    acceptance: '首页在 1280 宽下不横向滚动；浅色主题仍可切换；构建通过。',
    agent: 'claude-code', status: 'running', worktree_path: 'C:\\Users\\demo\\AppData\\Local\\PetDeck\\worktrees\\aurora-site-demo-t1', branch: 'petdeck/dark-hero',
    session_id: 'demo-session-1', permission_mode: 'acceptEdits', allow_unisolated: 0, depends_on: [], priority: 0,
    created_at: now() - 3600_000, updated_at: now() - 60_000, project_name: 'aurora-site', project_kind: 'git',
    summary: null, last_feedback: null, reviewed_at: null, merged_at: null, reject_count: 0, active: true,
  },
  {
    id: 'demo-t2', project_id: 'demo-p1', title: '重写商店页文案',
    prompt: '把商店页首屏文案改成面向独立开发者的语气，保留三段结构。',
    acceptance: '首屏标题不超过 18 字；三处行动按钮文案一致；英文版同步更新。',
    agent: 'opencode', status: 'review', worktree_path: null, branch: 'petdeck/store-copy',
    session_id: 'demo-session-2', permission_mode: 'default', allow_unisolated: 0, depends_on: [], priority: 0,
    created_at: now() - 7200_000, updated_at: now() - 120_000, project_name: 'aurora-site', project_kind: 'git',
    summary: '已重写首屏与两处按钮文案，英文版同步；构建通过。', last_feedback: null, reviewed_at: null, merged_at: null, reject_count: 1, active: false,
  },
  {
    id: 'demo-t3', project_id: 'demo-p1', title: '整理素材包命名',
    prompt: '把 assets 下的素材按「页面-区块-用途」重命名，并更新引用。',
    acceptance: '没有重复文件名；所有引用可解析；构建通过。',
    agent: 'kimi-code', status: 'pending_merge', worktree_path: null, branch: 'petdeck/asset-names',
    session_id: 'demo-session-3', permission_mode: 'default', allow_unisolated: 0, depends_on: [], priority: 0,
    created_at: now() - 10800_000, updated_at: now() - 300_000, project_name: 'aurora-site', project_kind: 'git',
    summary: '完成 42 个素材重命名并更新引用。', last_feedback: null, reviewed_at: now() - 400_000, merged_at: null, reject_count: 0, active: false,
  },
  {
    id: 'demo-t4', project_id: 'demo-p1', title: '选择发布节奏',
    prompt: '评估本周是否适合发布 beta，给出选项与影响。',
    acceptance: '明确发布时间、风险和回滚方案。',
    agent: 'claude-code', status: 'waiting', worktree_path: null, branch: null,
    session_id: 'demo-session-4', permission_mode: 'acceptEdits', allow_unisolated: 0, depends_on: [], priority: 0,
    created_at: now() - 5400_000, updated_at: now() - 180_000, project_name: 'aurora-site', project_kind: 'git',
    summary: null, last_feedback: null, reviewed_at: null, merged_at: null, reject_count: 0, active: false,
  },
  {
    id: 'demo-t5', project_id: 'demo-p2', title: '导出卡册封面',
    prompt: '按现有模板导出 20 张封面，尺寸 1080x1440。',
    acceptance: '20 张全部导出；尺寸正确；文件名带序号。',
    agent: 'claude-code', status: 'completed', worktree_path: null, branch: null,
    session_id: 'demo-session-5', permission_mode: 'acceptEdits', allow_unisolated: 1, depends_on: [], priority: 0,
    created_at: now() - 86400000, updated_at: now() - 7200_000, project_name: 'card-album', project_kind: 'dir',
    summary: '已导出 20 张封面并核对尺寸。', last_feedback: null, reviewed_at: now() - 7200_000, merged_at: null, reject_count: 0, active: false,
  },
  {
    id: 'demo-t6', project_id: 'demo-p1', title: '重做落地页首屏',
    prompt: '根据新的品牌色重做落地页首屏，保留现有 CTA。',
    acceptance: '首屏在 720 宽下不溢出；CTA 可点击；对比度达标。',
    agent: 'claude-code', status: 'ready', worktree_path: null, branch: null,
    session_id: null, permission_mode: 'acceptEdits', allow_unisolated: 0, depends_on: [], priority: 0,
    created_at: now() - 1800_000, updated_at: now() - 1800_000, project_name: 'aurora-site', project_kind: 'git',
    summary: null, last_feedback: null, reviewed_at: null, merged_at: null, reject_count: 0, active: false,
  },
]

const runs: Record<string, Run[]> = {
  'demo-t1': [{ id: 'demo-run-1', task_id: 'demo-t1', session_id: 'demo-session-1', pid: 8842, status: 'running', started_at: now() - 300_000, ended_at: null, exit_code: null, error: null, active: true }],
  'demo-t2': [{ id: 'demo-run-2', task_id: 'demo-t2', session_id: 'demo-session-2', pid: null, status: 'completed', started_at: now() - 1800_000, ended_at: now() - 1200_000, exit_code: 0, error: null, active: false }],
  'demo-t4': [{ id: 'demo-run-4', task_id: 'demo-t4', session_id: 'demo-session-4', pid: null, status: 'completed', started_at: now() - 700_000, ended_at: now() - 200_000, exit_code: 0, error: null, active: false }],
  'demo-t5': [{ id: 'demo-run-5', task_id: 'demo-t5', session_id: 'demo-session-5', pid: null, status: 'completed', started_at: now() - 8000_000, ended_at: now() - 7200_000, exit_code: 0, error: null, active: false }],
}

let eventSeq = 0
function event(taskId: string, runId: string | null, type: string, payload: Record<string, unknown>, minutesAgo: number): RuntimeEvent {
  eventSeq += 1
  return { id: eventSeq, taskId, runId, type, ts: now() - minutesAgo * 60_000, payload }
}

const events: Record<string, RuntimeEvent[]> = {
  'demo-t1': [
    event('demo-t1', 'demo-run-1', 'run.starting', { agent: 'claude-code', model: 'sonnet' }, 5),
    event('demo-t1', 'demo-run-1', 'message.assistant', { text: '先检查当前的令牌和首页结构，然后替换配色。' }, 4),
    event('demo-t1', 'demo-run-1', 'tool.started', { name: 'Read', input: { path: 'src/styles/tokens.css' } }, 4),
    event('demo-t1', 'demo-run-1', 'tool.completed', { content: '已读取 339 行' }, 3),
    event('demo-t1', 'demo-run-1', 'message.assistant', { text: '已经改完表面色与文字色，接下来检查对比度。' }, 1),
  ],
  'demo-t2': [
    event('demo-t2', 'demo-run-2', 'run.starting', { agent: 'opencode' }, 30),
    event('demo-t2', 'demo-run-2', 'message.assistant', { text: '已重写首屏标题和三处按钮文案。' }, 25),
    event('demo-t2', 'demo-run-2', 'run.completed', { numTurns: 4, durationMs: 600_000 }, 20),
    event('demo-t2', null, 'task.review_requested', { summary: '已重写首屏与两处按钮文案，英文版同步；构建通过。' }, 2),
  ],
  'demo-t4': [
    event('demo-t4', 'demo-run-4', 'message.assistant', { text: '建议今晚发 beta，回滚方案是把 latest.json 指回上一版。' }, 6),
    event('demo-t4', 'demo-run-4', 'decision.requested', { question: '今晚发 beta、明天发，还是再等一轮？', options: ['今晚发 beta', '明天发', '再等一轮'] }, 3),
  ],
  'demo-t5': [
    event('demo-t5', 'demo-run-5', 'run.starting', { agent: 'claude-code' }, 140),
    event('demo-t5', 'demo-run-5', 'message.assistant', { text: '20 张封面已导出并核对尺寸。' }, 125),
    event('demo-t5', 'demo-run-5', 'run.completed', { numTurns: 6, durationMs: 780_000 }, 120),
    event('demo-t5', null, 'task.review_requested', { summary: '已导出 20 张封面并核对尺寸。' }, 120),
  ],
}

const artifacts: Record<string, Artifact[]> = {
  'demo-t2': [{ id: 'demo-a1', task_id: 'demo-t2', run_id: 'demo-run-2', name: 'store-copy.md', kind: 'file', mime: 'text/markdown', bytes: 12_480, source: 'auto', created_at: now() - 1200_000 }],
  'demo-t5': [{ id: 'demo-a2', task_id: 'demo-t5', run_id: 'demo-run-5', name: 'cover-final.zip', kind: 'archive', mime: 'application/zip', bytes: 8_912_000, source: 'auto', created_at: now() - 7200_000 }],
}

const decisions: Decision[] = [
  {
    id: 'demo-d1', task_id: 'demo-t4', run_id: 'demo-run-4',
    question: '今晚发 beta、明天发，还是再等一轮？',
    options: ['今晚发 beta', '明天发', '再等一轮'], allow_freeform: true, status: 'pending', answer: null,
    created_at: now() - 180_000, answered_at: null, expires_at: now() + 600_000,
    task_title: '选择发布节奏', task_status: 'waiting', agent: 'claude-code', project_name: 'aurora-site',
  },
]

const managerMessages: ManagerMessage[] = [
  { id: 'demo-m1', role: 'user', content: '把 aurora-site 的首页改成暗色，再把商店页文案收紧一点，今晚想发 beta。', proposal_id: null, meta: {}, created_at: now() - 900_000 },
  { id: 'demo-m2', role: 'assistant', content: '我拆成 3 个任务：改暗色、重写文案、整理素材命名。确认后才会派发。', proposal_id: 'demo-prop-1', meta: {}, created_at: now() - 880_000 },
]

let proposals: Proposal[] = [
  {
    id: 'demo-prop-1', project_id: 'demo-p1', project_name: 'aurora-site', title: '今晚 beta 的发布准备',
    summary: '三个任务可并行；素材命名不阻塞发布。', status: 'pending',
    items: [
      { ref: 't1', title: '把首页改成暗色主题', prompt: '把首页配色切到暗色，保留布局和品牌紫，不改组件结构。', acceptance: '1280 宽不横向滚动；浅色仍可切换；构建通过。', agent: 'claude-code', dependsOn: [], priority: 0 },
      { ref: 't2', title: '重写商店页文案', prompt: '把商店页首屏文案改成面向独立开发者的语气，保留三段结构。', acceptance: '首屏标题不超过 18 字；英文版同步。', agent: 'opencode', dependsOn: [], priority: 0 },
      { ref: 't3', title: '整理素材包命名', prompt: '按「页面-区块-用途」重命名 assets 素材并更新引用。', acceptance: '无重复文件名；引用可解析；构建通过。', agent: 'kimi-code', dependsOn: [], priority: 0 },
    ],
    task_ids: [], created_at: now() - 880_000, updated_at: now() - 880_000, confirmed_at: null,
  },
]

const reports: DailyReport[] = [
  {
    id: 'demo-r1', date: new Date().toISOString().slice(0, 10), project_id: 'demo-p1', project_name: 'aurora-site', title: '今日日报 · aurora-site',
    body: '## 今日产出\n- **商店页文案重写** — 已进入验收\n\n## 进行中\n- **首页暗色主题** — 运行中\n\n## 等你处理\n- 发布节奏决策\n\n## 明天建议\n- 先验收文案，再合并素材命名。',
    stats: { total: 3, running: 1, review: 1, waiting: 1 }, source: 'local', created_at: now() - 60_000, updated_at: now() - 60_000,
  },
]

const agents: AgentInfo[] = [
  { id: 'claude-code', name: 'Claude Code', form: 'cli', command: 'claude', capabilities: { host: true, stream: true, resume: true, suspend: true, decisions: true, modelConfig: true, permissionModes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'], permissionModeSemantics: { default: 'ask', acceptEdits: 'autoEdits', plan: 'plan', bypassPermissions: 'bypass' } } },
  { id: 'kimi-code', name: 'Kimi Code', form: 'cli', command: 'kimi', capabilities: { host: true, stream: true, resume: true, suspend: true, decisions: true, permissionModes: ['default'], permissionModeSemantics: { default: 'autoAll' } } },
  { id: 'opencode', name: 'opencode', form: 'cli', command: 'opencode', capabilities: { host: true, stream: true, resume: true, suspend: true, decisions: true, permissionModes: ['default'], permissionModeSemantics: { default: 'autoAll' } } },
]

const settings: RuntimeSettings = { maxConcurrent: 2, decisionTimeoutMinutes: 10, decisionSound: true, agentLimits: { 'claude-code': 1 }, agentModels: { 'claude-code': 'sonnet-4' }, remoteHosts: ['demo@build-box'] }

const managerSettings: ManagerSettings = {
  provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'demo-model', temperature: 0.3, timeoutMs: 60_000,
  apiKeySet: true, apiKeySource: 'settings', ready: true,
  providers: [
    { id: 'openai', label: 'OpenAI 兼容', baseUrl: 'https://api.openai.com/v1', requiresKey: true, kind: 'http' },
    { id: 'claude-cli', label: 'Claude Code CLI（订阅）', baseUrl: '', requiresKey: false, kind: 'cli' },
  ],
}

const observed: ObservedSession[] = [
  { agent: 'claude', agentName: 'Claude Code', session: 'demo-ext-1', title: '给卡册加一个分享卡片', project: 'card-album', cwd: 'F:\\WorkSpace\\demo\\card-album', host: '', status: 'running', state: 'running', lastMessage: '正在生成分享卡片组件', updatedAt: now() - 60_000, lastSeen: now(), path: null, stale: false },
  { agent: 'cursor', agentName: 'Cursor', session: 'demo-ext-2', title: '检查落地页动效', project: 'aurora-site', cwd: 'F:\\WorkSpace\\demo\\aurora-site', host: '', status: 'done', state: 'idle', lastMessage: '动效已收敛到 200ms', updatedAt: now() - 3600_000, lastSeen: now(), path: null, stale: false },
]

const storage: StorageUsage = {
  dataDir: 'C:\\Users\\demo\\AppData\\Roaming\\PetDeck', logsBytes: 320_000, runsBytes: 1_800_000, artifactsBytes: 9_200_000,
  dbBytes: 640_000, totalBytes: 11_960_000, runCount: 6, oldestRunMs: now() - 86400000 * 12, runKeepDays: 30,
}

const usage = {
  days: 7,
  since: now() - 7 * 86400000,
  totals: { runs: 9, costUsd: 1.84, tokensIn: 182_000, tokensOut: 42_000, tokensCache: 96_000 },
  byAgent: [
    { agent: 'claude-code', runs: 6, costUsd: 1.52, tokensIn: 140_000, tokensOut: 31_000, tokensCache: 80_000, costReported: true },
    { agent: 'opencode', runs: 2, costUsd: 0.32, tokensIn: 32_000, tokensOut: 8_000, tokensCache: 16_000, costReported: true },
    { agent: 'kimi-code', runs: 1, costUsd: 0, tokensIn: 10_000, tokensOut: 3_000, tokensCache: 0, costReported: false },
  ],
  byDay: [
    { date: new Date(now() - 86400000).toISOString().slice(0, 10), runs: 4, costUsd: 0.72, tokensIn: 80_000, tokensOut: 18_000, tokensCache: 40_000 },
    { date: new Date(now()).toISOString().slice(0, 10), runs: 5, costUsd: 1.12, tokensIn: 102_000, tokensOut: 24_000, tokensCache: 56_000 },
  ],
  costReported: true,
}

function taskDetail(taskId: string): TaskDetail {
  const task = tasks.find((item) => item.id === taskId) ?? tasks[0]
  const project = projects.find((item) => item.id === task.project_id) ?? projects[0]
  return {
    task,
    project,
    runs: runs[task.id] ?? [],
    active_run_id: (runs[task.id] ?? []).find((run) => run.active)?.id ?? null,
    decisions: decisions.filter((decision) => decision.task_id === task.id),
    artifacts: artifacts[task.id] ?? [],
  }
}

function taskWithProject(task: Task): Task {
  const project = projects.find((item) => item.id === task.project_id)
  return { ...task, project_name: project?.name ?? null, project_kind: project?.kind ?? null }
}

function mergePreview(taskId: string): MergePreview {
  return {
    task_id: taskId, base_branch: 'main', branch: tasks.find((task) => task.id === taskId)?.branch ?? 'petdeck/demo',
    clean: true, working_tree_clean: true, merge_clean: true, current_branch: 'main',
    commits: ['demo: update store copy', 'demo: sync english copy'], diff_stat: ' 3 files changed, 42 insertions(+), 18 deletions(-)', conflicts: [],
  }
}

function setTaskStatus(taskId: string, status: Task['status']): TaskDetail {
  const task = tasks.find((item) => item.id === taskId)
  if (task) { task.status = status; task.updated_at = now() }
  return taskDetail(taskId)
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  try { return init.body ? JSON.parse(String(init.body)) : {} } catch { return {} }
}

/** Route a runtime-client request to the in-memory demo state. */
export function demoRequest<T>(path: string, init: RequestInit = {}): T {
  const method = (init.method ?? 'GET').toUpperCase()
  const url = new URL(path, 'http://demo.local')
  const parts = url.pathname.split('/').filter(Boolean)
  const body = bodyOf(init)

  if (url.pathname === '/api/runtime/projects') {
    if (method === 'POST') {
      const project: Project = { id: id('demo-p'), name: String(body.name || 'demo-project'), path: String(body.path || 'F:\\demo'), kind: 'git', base_branch: 'main', created_at: now() }
      projects.push(project)
      return { ok: true, project, created: true } as T
    }
    return { ok: true, projects } as T
  }
  if (parts[2] === 'projects' && parts[3] && method === 'DELETE') {
    const index = projects.findIndex((project) => project.id === parts[3])
    if (index >= 0) projects.splice(index, 1)
    return { ok: true, projectId: parts[3] } as T
  }
  if (url.pathname === '/api/runtime/tasks') {
    if (method === 'POST') {
      const task: Task = {
        id: id('demo-t'), project_id: String(body.projectId), title: String(body.title), prompt: String(body.prompt),
        acceptance: body.acceptance ? String(body.acceptance) : null, agent: String(body.agent || 'claude-code'),
        status: 'ready', worktree_path: null, branch: null, session_id: null,
        permission_mode: String(body.permissionMode || 'acceptEdits'), allow_unisolated: body.allowUnisolated ? 1 : 0,
        depends_on: Array.isArray(body.dependsOn) ? body.dependsOn as string[] : [], priority: Number(body.priority) || 0,
        created_at: now(), updated_at: now(), project_name: null, project_kind: null,
      }
      tasks.unshift(taskWithProject(task))
      return { ok: true, task: taskWithProject(task) } as T
    }
    return { ok: true, tasks: tasks.map(taskWithProject) } as T
  }
  if (parts[2] === 'tasks' && parts[3]) {
    const taskId = decodeURIComponent(parts[3])
    const action = parts[4] ?? null
    if (method === 'DELETE') {
      const index = tasks.findIndex((task) => task.id === taskId)
      if (index >= 0) tasks.splice(index, 1)
      return { ok: true, taskId } as T
    }
    if (action === 'events') return { ok: true, events: events[taskId] ?? [] } as T
    if (action === 'artifacts') return { ok: true, artifacts: artifacts[taskId] ?? [] } as T
    if (action === 'merge-preview') return { ok: true, preview: mergePreview(taskId) } as T
    if (action === 'pull-request') {
      const task = tasks.find((item) => item.id === taskId)
      if (method === 'POST') {
        if (task) { task.pr_url = 'https://github.com/demo/aurora-site/pull/42'; task.pr_number = 42; task.pr_state = 'OPEN' }
      }
      const pr = {
        url: task?.pr_url ?? 'https://github.com/demo/aurora-site/pull/42',
        number: task?.pr_number ?? 42,
        state: task?.pr_state ?? 'OPEN',
        mergeable: 'MERGEABLE',
        title: task?.title ?? 'Demo PR',
        checks: [
          { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', url: null },
          { name: 'e2e', status: 'IN_PROGRESS', conclusion: '', url: null },
        ],
        summary: { total: 2, success: 1, failure: 0, pending: 1 },
      }
      return { ok: true, task: taskDetail(taskId).task, pr } as T
    }
    if (!action && method === 'GET') return { ok: true, ...taskDetail(taskId) } as T
    if (action === 'start') { setTaskStatus(taskId, 'running'); return { ok: true, run: { taskId, runId: id('demo-run'), status: 'running' } } as T }
    if (action === 'resume') { setTaskStatus(taskId, 'running'); return { ok: true, run: { taskId, runId: id('demo-run'), status: 'running' } } as T }
    if (action === 'followup') {
      setTaskStatus(taskId, 'running')
      if (events[taskId]) events[taskId].push(event(taskId, 'demo-run', 'message.user', { text: String(body.message ?? '') }, 0))
      return { ok: true, task: taskDetail(taskId).task, status: 'running' } as T
    }
    if (action === 'pause') return { ok: true, ...setTaskStatus(taskId, 'paused') } as T
    if (action === 'continue') return { ok: true, ...setTaskStatus(taskId, 'running') } as T
    if (action === 'stop') return { ok: true, ...setTaskStatus(taskId, 'stopped') } as T
    if (action === 'accept') return { ok: true, task: setTaskStatus(taskId, 'pending_merge').task, merge_required: true, merge_token: 'demo-token', merge_token_expires: now() + 600_000 } as T
    if (action === 'reject') return { ok: true, ...setTaskStatus(taskId, 'ready') } as T
    if (action === 'authorize-merge') return { ok: true, task: taskDetail(taskId).task, merge_required: true, merge_token: 'demo-token', merge_token_expires: now() + 600_000 } as T
    if (action === 'merge' || action === 'abandon-merge') return { ok: true, ...setTaskStatus(taskId, action === 'merge' ? 'merged' : 'completed') } as T
    if (action === 'cleanup') return { ok: true, ...taskDetail(taskId) } as T
  }
  if (url.pathname === '/api/runtime/agents') return { ok: true, agents } as T
  if (url.pathname === '/api/runtime/decisions') return { ok: true, decisions: decisions.filter((decision) => decision.status === 'pending' || decision.status === 'expired') } as T
  if (parts[2] === 'decisions' && parts[4] === 'answer') {
    const decision = decisions.find((item) => item.id === parts[3])
    if (decision) {
      decision.status = 'answered'
      decision.answer = body.optionIndex != null ? decision.options[Number(body.optionIndex)] ?? null : String(body.answer ?? '')
      decision.answered_at = now()
      const task = tasks.find((item) => item.id === decision.task_id)
      if (task) { task.status = 'running'; task.updated_at = now() }
    }
    return { ok: true, decision, task: decision ? taskWithProject(tasks.find((item) => item.id === decision.task_id) ?? tasks[0]) : null, status: 'running' } as T
  }
  if (url.pathname === '/api/runtime/settings') {
    if (method === 'PUT') Object.assign(settings, body)
    return { ok: true, settings } as T
  }
  if (url.pathname === '/api/runtime/manager/settings') {
    if (method === 'PUT') Object.assign(managerSettings, body)
    return { ok: true, manager: managerSettings } as T
  }
  if (url.pathname === '/api/runtime/manager/test') return { ok: true, model: managerSettings.model, reply: 'OK（演示）' } as T
  if (url.pathname === '/api/runtime/manager/messages') {
    const projectId = url.searchParams.get('projectId')
    if (method === 'POST') {
      const content = String(body.content ?? '')
      const project = String(body.projectId || 'demo-p1')
      managerMessages.push({ id: id('demo-m'), role: 'user', content, proposal_id: null, project_id: project, meta: {}, created_at: now() })
      const proposal: Proposal = {
        id: id('demo-prop'), project_id: project, project_name: 'aurora-site',
        title: '演示提案', summary: '这是演示模式生成的提案，确认后会在本地内存中创建任务。', status: 'pending',
        items: [{ ref: 't1', title: content.slice(0, 40) || '演示任务', prompt: content || '演示任务说明', acceptance: '演示验收标准', agent: 'claude-code', dependsOn: [], priority: 0 }],
        task_ids: [], created_at: now(), updated_at: now(), confirmed_at: null,
      }
      proposals.unshift(proposal)
      const reply: ManagerMessage = { id: id('demo-m'), role: 'assistant', content: '演示模式：我生成了一份提案，确认后即可看到任务。', proposal_id: proposal.id, project_id: project, meta: {}, created_at: now() }
      managerMessages.push(reply)
      return { ok: true, message: reply, proposal } as T
    }
    return { ok: true, messages: managerMessages.filter((message) => !projectId || !message.project_id || message.project_id === projectId) } as T
  }
  if (url.pathname === '/api/runtime/proposals') {
    const status = url.searchParams.get('status') || 'pending'
    const projectId = url.searchParams.get('projectId')
    return {
      ok: true,
      proposals: (status === 'all' ? proposals : proposals.filter((proposal) => proposal.status === status))
        .filter((proposal) => !projectId || !proposal.project_id || proposal.project_id === projectId),
    } as T
  }
  if (parts[2] === 'proposals' && parts[3] && parts[4] === 'confirm') {
    const proposal = proposals.find((item) => item.id === parts[3])
    if (proposal) {
      proposal.status = 'confirmed'
      const created = proposal.items.map((item) => {
        const task: Task = {
          id: id('demo-t'), project_id: proposal.project_id || 'demo-p1', title: item.title, prompt: item.prompt,
          acceptance: item.acceptance, agent: item.agent, status: 'ready', worktree_path: null, branch: null, session_id: null,
          permission_mode: 'acceptEdits', allow_unisolated: 0, depends_on: [], priority: item.priority,
          created_at: now(), updated_at: now(), project_name: proposal.project_name, project_kind: 'git',
        }
        tasks.unshift(task)
        return task
      })
      proposal.task_ids = created.map((task) => task.id)
    }
    return { ok: true, proposal, tasks: proposal?.task_ids.map((taskId) => taskDetail(taskId).task) ?? [], started: [] } as T
  }
  if (parts[2] === 'proposals' && parts[3] && parts[4] === 'reject') {
    const proposal = proposals.find((item) => item.id === parts[3])
    if (proposal) proposal.status = 'rejected'
    return { ok: true, proposal } as T
  }
  if (parts[2] === 'proposals' && parts[3] && parts[4] === 'update') {
    const proposal = proposals.find((item) => item.id === parts[3])
    if (proposal && body.title) proposal.title = String(body.title)
    if (proposal && Array.isArray(body.items)) proposal.items = body.items as Proposal['items']
    return { ok: true, proposal } as T
  }
  if (url.pathname === '/api/runtime/reports/generate') {
    const report = reports[0]
    return { ok: true, report } as T
  }
  if (url.pathname === '/api/runtime/reports') return { ok: true, reports } as T
  if (parts[2] === 'reports' && parts[3]) return { ok: true, report: reports[0] } as T
  if (url.pathname === '/api/runtime/status') {
    const status: RuntimeStatusSnapshot = {
      ok: true, version: '1.0.0-rc.1-demo', node: 'v24.18.0', startedAt: new Date(now() - 3600_000).toISOString(), port: 5199, authRequired: true,
      dataDir: storage.dataDir, logDir: storage.dataDir + '\\logs', dbVersion: 5,
      runtime: { startedAt: new Date(now() - 3600_000).toISOString(), uptimeSec: 3600, dataDir: storage.dataDir, dbVersion: 5, maxConcurrent: 2, active: 1,
        counts: { total: tasks.length, running: 1, queued: 1, review: 1, pending_merge: 1, needs_decision: 1 } },
      adapters: agents.map((agent) => ({ id: agent.id, name: agent.name, tier: 'full', command: agent.command, detected: true, version: 'demo' })),
    }
    return status as T
  }
  if (url.pathname === '/api/storage') return { ok: true, storage } as T
  if (url.pathname === '/api/runtime/usage') return { ok: true, usage } as T
  if (url.pathname === '/api/storage/cleanup') return { ok: true, days: 30, removed: 0, bytes: 0, kept: 6 } as T
  if (url.pathname === '/api/observe/sessions') {
    const snapshot: ObserveSnapshot = { generatedAt: now(), limit: 20, sessions: observed, total: observed.length, agents: [] }
    return snapshot as T
  }
  if (url.pathname.startsWith('/api/observe/sessions/') && url.pathname.endsWith('/transcript')) {
    return { ok: true, agent: parts[3], session: parts[4], path: null, lines: [{ role: 'assistant', text: '这是演示模式下的只读转录。' }] } as T
  }
  return { ok: true } as T
}
