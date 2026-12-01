import type { AgentInfo, PermissionModeSemantic, ProjectKind } from '../../adapters/runtime-client.ts'
import { t } from '../../i18n/index.ts'

const LABEL_KEYS: Record<PermissionModeSemantic, Parameters<typeof t>[0]> = {
  ask: 'console.mode.semAsk',
  autoEdits: 'console.mode.semAutoEdits',
  autoAll: 'console.mode.semAutoAll',
  bypass: 'console.mode.semBypass',
  plan: 'console.mode.semPlan',
}

export function permissionSemantic(agent: AgentInfo | null | undefined, mode: string): PermissionModeSemantic {
  return agent?.capabilities.permissionModeSemantics?.[mode] ?? 'ask'
}

export function permissionModeLabel(agent: AgentInfo | null | undefined, mode: string): ReturnType<typeof t> {
  return t(LABEL_KEYS[permissionSemantic(agent, mode)])
}

export function isAutoApproveMode(agent: AgentInfo | null | undefined, mode: string): boolean {
  const semantic = permissionSemantic(agent, mode)
  return semantic === 'autoAll' || semantic === 'bypass'
}

/** Modes that write without asking. acceptEdits applies file edits automatically even
 *  though it does not run every tool, so it also needs unisolated consent. */
export function isAutoWriteMode(agent: AgentInfo | null | undefined, mode: string): boolean {
  return isAutoApproveMode(agent, mode) || permissionSemantic(agent, mode) === 'autoEdits'
}

/** Non-git projects have no worktree isolation; an auto-writing agent needs consent. */
export function needsUnisolatedConsent(projectKind: ProjectKind | null | undefined, agent: AgentInfo | null | undefined, mode: string): boolean {
  return projectKind === 'dir' && isAutoWriteMode(agent, mode)
}

export function modeOptions(agent: AgentInfo | null | undefined): string[] {
  const modes = agent?.capabilities.permissionModes
  return modes && modes.length > 0 ? modes : ['default']
}
