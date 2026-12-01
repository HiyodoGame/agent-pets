// Local CLI contract check: verify the flags PetDeck depends on still exist in the
// installed CLIs. This is intentionally NOT part of CI (runners do not install the
// user's agents); run it on a real machine after upgrading an agent CLI.
import { resolveExecutable, runCli } from '../server/adapters/exec.mjs'

const checks = [
  {
    id: 'claude-code',
    command: 'claude',
    versionArgs: ['--version'],
    helpArgs: ['--help'],
    flags: ['--output-format', '--permission-mode', '--resume', '--model'],
  },
  {
    id: 'kimi-code',
    command: 'kimi',
    versionArgs: ['--version'],
    helpArgs: ['--help'],
    flags: ['-p', '--output-format', '-S'],
  },
  {
    id: 'opencode',
    command: 'opencode',
    versionArgs: ['--version'],
    helpArgs: ['run', '--help'],
    flags: ['--format', '--auto', '--session'],
  },
]

const rows = []
let failures = 0

for (const check of checks) {
  let executable = null
  try { executable = resolveExecutable(check.command) } catch { executable = null }
  if (!executable) {
    rows.push({ id: check.id, status: 'not-installed', version: '', missing: '' })
    continue
  }
  const version = await runCli(check.command, check.versionArgs, { timeout: 10_000 })
  const help = await runCli(check.command, check.helpArgs, { timeout: 10_000 })
  const text = String(help.stdout || '') + '\n' + String(help.stderr || '')
  const missing = check.flags.filter((flag) => !text.includes(flag))
  const status = version.status === 0 && help.status === 0 && missing.length === 0 ? 'ok' : 'contract-broken'
  if (status !== 'ok') failures += 1
  rows.push({
    id: check.id,
    status,
    version: String(version.stdout || '').trim().split('\n')[0].slice(0, 80) || version.summary,
    missing: missing.join(', '),
  })
}

if (process.argv.includes('--md')) {
  console.log('| Agent | 状态 | 版本 | 缺失参数 |')
  console.log('| --- | --- | --- | --- |')
  for (const row of rows) console.log('| ' + row.id + ' | ' + row.status + ' | ' + row.version + ' | ' + row.missing + ' |')
} else {
  for (const row of rows) {
    console.log(row.id + ': ' + row.status + (row.version ? ' (' + row.version + ')' : '') + (row.missing ? ' missing: ' + row.missing : ''))
  }
}

if (failures > 0) {
  console.error('\n' + failures + ' installed CLI contract(s) failed; review the flags before dispatching tasks.')
  process.exit(1)
}
