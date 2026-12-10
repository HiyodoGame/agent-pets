import { expect, test, type Page } from '@playwright/test'
import axe from 'axe-core'

// axe-core scan of the demo console in both themes. Demo mode keeps the scan
// deterministic and offline; it runs in Chromium, not in the Tauri WebView2 window.
// The gate fails on critical and serious findings (WCAG-relevant); moderate and
// minor findings are recorded in the attached JSON report for review.

type State = { name: string; path: string; pet?: boolean; act?: (page: Page) => Promise<void> }

type AxeNode = { target: string; summary: string }
type AxeViolation = { id: string; impact: string | null; help: string; nodes: AxeNode[] }

const STATES: State[] = [
  { name: 'today', path: '/today' },
  { name: 'board', path: '/tasks' },
  { name: 'task-review', path: '/tasks/demo-t2' },
  { name: 'task-pr', path: '/tasks/demo-t3' },
  { name: 'projects', path: '/projects' },
  { name: 'project-detail', path: '/projects/demo-p1' },
  { name: 'agents', path: '/agents' },
  { name: 'reports', path: '/reports' },
  { name: 'settings', path: '/settings' },
  {
    name: 'today:new-task-dialog',
    path: '/today',
    act: async (page) => {
      await page.getByRole('button', { name: '新建任务' }).first().click()
      await page.getByRole('dialog', { name: '新建任务' }).waitFor()
    },
  },
  {
    name: 'today:observe-drawer',
    path: '/today',
    act: async (page) => {
      await page.getByRole('button', { name: '查看全部' }).first().click()
      await page.waitForTimeout(600)
    },
  },
  {
    name: 'task-pr:pr-form',
    path: '/tasks/demo-t3',
    act: async (page) => {
      await page.getByRole('button', { name: '创建 Pull Request' }).click()
      await page.waitForTimeout(300)
    },
  },
  { name: 'pet', path: '/pet.html', pet: true },
]

// Scroll containers that can hold no focusable child (so they must be focusable
// themselves). They are forced to overflow before the scan.
const SCROLL_CONTAINERS = [
  '.task-stream', '.meta-prompt', '.preview-prompt', '.task-meta-pane',
  '.report-list', '.board', '.manager-messages', '.task-list',
]
const SCROLL_PAGES = ['/tasks/demo-t2', '/reports', '/today', '/tasks']

async function open(page: Page, state: State, theme: 'dark' | 'light'): Promise<void> {
  await page.goto(state.path)
  if (state.pet) {
    await expect(page.locator('.pet-stage')).toBeVisible()
    return
  }
  await expect(page.locator('.app-shell')).toBeVisible()
  await expect(page.locator('.app-loading')).toHaveCount(0, { timeout: 20_000 })
  await page.waitForTimeout(500)
  if (state.act) await state.act(page)
}

async function scan(page: Page, runOnly?: string[]): Promise<AxeViolation[]> {
  await page.addScriptTag({ content: axe.source })
  return page.evaluate(async (only) => {
    const runner = (window as unknown as {
      axe: { run: (context: Document, options?: unknown) => Promise<{ violations: Array<{
        id: string
        impact: string | null
        help: string
        nodes: Array<{ target: string[]; failureSummary?: string }>
      }> }> }
    }).axe
    const results = await runner.run(document, only ? { runOnly: only, resultTypes: ['violations'] } : { resultTypes: ['violations'] })
    return results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target.map(String).join(' '),
        summary: node.failureSummary ?? '',
      })),
    }))
  }, runOnly)
}

for (const theme of ['dark', 'light'] as const) {
  test(`a11y: no critical or serious axe violations (${theme})`, async ({ page }, testInfo) => {
    test.setTimeout(240_000)
    await page.addInitScript((value) => {
      localStorage.setItem('petdeck.demo', 'true')
      localStorage.setItem('petdeck.locale', 'zh')
      localStorage.setItem('petdeck.appearance', value)
    }, theme)

    const report: Record<string, AxeViolation[]> = {}
    const blocking: string[] = []
    for (const state of STATES) {
      await open(page, state, theme)
      const violations = await scan(page)
      report[state.name] = violations
      for (const violation of violations) {
        if (violation.impact !== 'critical' && violation.impact !== 'serious') continue
        blocking.push(`${state.name}: [${violation.impact}] ${violation.id} — ${violation.help} (${violation.nodes.length} 处，例如 ${violation.nodes[0]?.target ?? '?'})`)
      }
    }

    await testInfo.attach(`axe-${theme}.json`, { body: JSON.stringify(report, null, 2), contentType: 'application/json' })
    expect(blocking, 'critical/serious axe violations').toEqual([])
  })
}

test('a11y: scrollable regions stay keyboard reachable when their content overflows', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    localStorage.setItem('petdeck.demo', 'true')
    localStorage.setItem('petdeck.locale', 'zh')
    localStorage.setItem('petdeck.appearance', 'light')
  })

  const unreachable: string[] = []
  for (const path of SCROLL_PAGES) {
    await open(page, { name: path, path }, 'light')
    await page.evaluate((selectors) => {
      const style = document.createElement('style')
      style.textContent = selectors
        .map((selector) => `${selector} { max-block-size: 3rem !important; max-inline-size: 12rem !important; }`)
        .join('\n')
      document.head.append(style)
      for (const selector of selectors) {
        for (const element of document.querySelectorAll(selector)) {
          const spacer = document.createElement('div')
          spacer.style.height = '1500px'
          element.append(spacer)
        }
      }
    }, SCROLL_CONTAINERS)
    const violations = await scan(page, ['scrollable-region-focusable'])
    for (const violation of violations) {
      for (const node of violation.nodes) unreachable.push(`${path}: ${node.target}`)
    }
  }

  expect(unreachable, 'scroll containers without keyboard access').toEqual([])
})
