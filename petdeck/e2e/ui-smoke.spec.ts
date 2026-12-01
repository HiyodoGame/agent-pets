import { expect, test, type Page } from '@playwright/test'

async function openDemo(page: Page, path: string): Promise<string[]> {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem('petdeck.demo', 'true')
    localStorage.setItem('petdeck.locale', 'zh')
  })
  await page.goto(path)
  await expect(page.locator('.app-shell')).toBeVisible()
  await expect(page.locator('.app-loading')).toHaveCount(0, { timeout: 20_000 })
  return errors
}

test('demo console: today, project detail, task review, settings and reports render', async ({ page }) => {
  const errors = await openDemo(page, '/today')
  await expect(page.getByRole('heading', { name: '今天' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('外部会话', { exact: true })).toBeVisible()
  await expect(page.getByText('等你拍板', { exact: false }).first()).toBeVisible()

  await page.goto('/projects')
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible()
  await page.getByRole('link', { name: /aurora-site/ }).click()
  await expect(page.getByRole('heading', { name: 'aurora-site' })).toBeVisible()
  await expect(page.getByText('项目任务', { exact: true })).toBeVisible()
  await expect(page.getByText('最近活动', { exact: true })).toBeVisible()

  await page.goto('/tasks/demo-t2')
  await expect(page.getByText('验收标准', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('重写商店页文案', { exact: true }).first()).toBeVisible()

  await page.goto('/settings')
  await expect(page.getByText('每 Agent 并发与模型', { exact: true })).toBeVisible()
  await expect(page.getByText('远程 SSH 主机', { exact: true })).toBeVisible()

  await page.goto('/reports')
  await expect(page.getByText('用量与成本', { exact: true })).toBeVisible()
  await expect(page.getByText('claude-code', { exact: true }).first()).toBeVisible()

  expect(errors, 'console errors on demo pages').toEqual([])
})

test('pull request panel: create and sync a demo PR', async ({ page }) => {
  await openDemo(page, '/tasks/demo-t3')
  await page.getByRole('button', { name: '创建 Pull Request' }).click()
  await page.getByRole('button', { name: '推送并创建 PR' }).click()
  await expect(page.getByText('PR #42', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '同步 PR 状态' })).toBeVisible()
  await expect(page.getByText('build', { exact: true })).toBeVisible()
})

test('new task dialog: an unisolated auto-writing agent requires explicit consent', async ({ page }) => {
  const errors = await openDemo(page, '/today')
  await page.getByRole('button', { name: '新建任务' }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建任务' })
  await expect(dialog).toBeVisible()

  await dialog.locator('select').nth(0).selectOption('demo-p2')
  await dialog.locator('select').nth(1).selectOption('kimi-code')
  await expect(dialog.locator('select').nth(2)).toHaveValue('default')
  await expect(dialog.getByText('该 Agent 在当前模式下会自动执行工具', { exact: false })).toBeVisible()
  await expect(dialog.getByText('这不是 git 项目，没有 worktree 隔离', { exact: false })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '创建' })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await expect(dialog.getByRole('button', { name: '创建' })).toBeEnabled()

  expect(errors, 'console errors on the dialog').toEqual([])
})
