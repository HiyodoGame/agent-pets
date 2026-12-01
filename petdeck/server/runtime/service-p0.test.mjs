// P0 hardening: permission honesty / unisolated consent, dependency auto-start,
// first-class acceptance, lifecycle deletion and database backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeService } from './service.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 5000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(25);
  }
  throw new Error('timeout waiting for ' + label);
}

function tempDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'petdeck-p0-' + tag + '-')); }

function createScriptedSupervisor() {
  const record = { starts: [], runs: [] };
  return {
    record,
    factory({ onEvent, onExit }) {
      return {
        start({ runId, taskId, command, args, cwd }) {
          record.starts.push({ runId, taskId, command, args, cwd });
          let alive = true;
          const handle = {
            runId, taskId, pid: 7000 + record.starts.length, paused: false,
            emit: (type, payload) => { if (alive) onEvent(type, payload, { taskId, runId }); },
            exit: (payload) => {
              if (!alive) return;
              alive = false;
              onEvent('run.exited', payload, { taskId, runId });
              onExit({ runId, taskId });
            },
            stop: async () => handle.exit({ code: null, stopped: true }),
            suspend: async () => ({ ok: true }),
            resume: async () => ({ ok: true }),
          };
          record.runs.push(handle);
          return handle;
        },
        async stopAll() {},
      };
    },
  };
}

function makeAdapter(id, semantics) {
  return {
    id, name: id, form: 'cli', command: process.execPath,
    capabilities: { host: true, stream: true, resume: true, suspend: true, decisions: true, permissionModes: Object.keys(semantics), permissionModeSemantics: semantics },
    normalizePermissionMode: (value) => (semantics[value] ? value : Object.keys(semantics)[0]),
    buildArgs: ({ prompt }) => ['--fake', prompt],
    parseLine: () => ({ events: [] }),
  };
}

function makeService(t, adapters) {
  const dataDir = tempDir('data');
  const worktreesRoot = tempDir('wt');
  const supervisor = createScriptedSupervisor();
  const service = createRuntimeService({
    dataDir,
    worktreesRoot,
    adapters: new Map(adapters.map((adapter) => [adapter.id, adapter])),
    supervisor: supervisor.factory,
    env: {},
    logger: { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } },
  });
  t.after(async () => { await service.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(worktreesRoot, { recursive: true, force: true }); });
  return { service, supervisor };
}

test('unisolated consent: a non-git auto-approving run is refused until explicitly approved', async (t) => {
  const { service, supervisor } = makeService(t, [makeAdapter('auto-agent', { default: 'autoAll' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const task = service.createTask({ projectId: project.id, title: 'Unisolated', prompt: 'work', agent: 'auto-agent' });

  await assert.rejects(
    () => service.startTask(task.id),
    (error) => error.code === 'UNISOLATED_APPROVAL_REQUIRED' && error.status === 409,
  );
  assert.equal(service.getTaskDetail(task.id).task.allow_unisolated, 0);
  assert.equal(supervisor.record.starts.length, 0);

  const started = await service.startTask(task.id, { allowUnisolated: true });
  assert.equal(started.status, 'starting');
  assert.equal(service.getTaskDetail(task.id).task.allow_unisolated, 1);
  assert.equal(supervisor.record.starts.length, 1);
});

test('unisolated consent: proposal dispatch checks consent before creating any task', async (t) => {
  const { service } = makeService(t, [makeAdapter('auto-agent', { default: 'autoAll' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const proposal = service.db.createProposal({
    projectId: project.id,
    title: 'Unisolated proposal',
    items: [{ ref: 'a', title: 'A', prompt: 'do A', acceptance: 'A done', agent: 'auto-agent', dependsOn: [], priority: 0 }],
  });
  await assert.rejects(
    () => service.confirmProposal(proposal.id, { start: true }),
    (error) => error.code === 'UNISOLATED_APPROVAL_REQUIRED',
  );
  assert.equal(service.db.getProposal(proposal.id).status, 'pending');
  assert.equal(service.listTasks().length, 0, 'no task is created before consent');
  const confirmed = await service.confirmProposal(proposal.id, { start: false, allowUnisolated: true });
  assert.equal(confirmed.tasks[0].allow_unisolated, 1);
});

test('dependencies: a deferred proposal task queues and starts after its parent is accepted', async (t) => {
  const { service, supervisor } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const proposal = service.db.createProposal({
    projectId: project.id,
    title: '依赖提案',
    items: [
      { ref: 'a', title: 'A', prompt: 'do A', acceptance: 'A done', agent: 'claude-code', dependsOn: [], priority: 0 },
      { ref: 'b', title: 'B', prompt: 'do B', acceptance: 'B done', agent: 'claude-code', dependsOn: ['a'], priority: 0 },
    ],
  });
  const confirmed = await service.confirmProposal(proposal.id, { start: true, allowUnisolated: true });
  assert.equal(confirmed.tasks.length, 2);
  const a = confirmed.tasks[0];
  const b = confirmed.tasks[1];
  assert.equal(service.getTaskDetail(b.id).task.status, 'queued', 'dependent task waits in the queue');
  assert.equal(supervisor.record.starts.length, 1);

  const handle = supervisor.record.runs[0];
  handle.emit('run.started', { sessionId: 'sess-a' });
  handle.emit('run.completed', { sessionId: 'sess-a', result: 'A done' });
  handle.exit({ code: 0, stopped: false });
  await waitFor(() => service.getTaskDetail(a.id).task.status === 'review', 3000, 'A review');
  await service.acceptTask(a.id);
  assert.equal(service.getTaskDetail(a.id).task.status, 'completed');
  await waitFor(() => service.getTaskDetail(b.id).task.status === 'running', 3000, 'B auto start');
  assert.equal(supervisor.record.starts.length, 2);
  assert.equal(supervisor.record.starts[1].taskId, b.id);
});

test('acceptance: stored as its own field, not folded into the prompt', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const manual = service.createTask({ projectId: project.id, title: 'Manual', prompt: 'do it', acceptance: 'check A\ncheck B' });
  assert.equal(manual.acceptance, 'check A\ncheck B');
  assert.equal(service.getTaskDetail(manual.id).task.acceptance, 'check A\ncheck B');

  const proposal = service.db.createProposal({
    projectId: project.id,
    title: 'Acceptance proposal',
    items: [{ ref: 'a', title: 'A', prompt: 'do A', acceptance: 'visible in review', agent: 'claude-code', dependsOn: [], priority: 0 }],
  });
  const confirmed = await service.confirmProposal(proposal.id, { start: false });
  const task = confirmed.tasks[0];
  assert.equal(task.acceptance, 'visible in review');
  assert.equal(task.prompt, 'do A');
  assert.equal(task.prompt.includes('验收标准'), false);
});

test('lifecycle: delete task cascades rows/files and project removal is guarded', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const task = service.createTask({ projectId: project.id, title: 'Delete me', prompt: 'x' });
  service.db.appendEvent({ taskId: task.id, type: 'message.assistant', payload: { text: 'hi' } });
  const artifactFile = path.join(tempDir('artifact'), 'out.txt');
  fs.writeFileSync(artifactFile, 'data');
  service.db.createArtifact({ taskId: task.id, name: 'out.txt', kind: 'file', mime: 'text/plain', bytes: 4, storedPath: artifactFile, source: 'manual' });

  assert.throws(() => service.deleteProject(project.id), (error) => error.code === 'PROJECT_HAS_TASKS');
  await service.deleteTask(task.id);
  assert.throws(() => service.getTaskDetail(task.id), (error) => error.code === 'TASK_NOT_FOUND');
  assert.equal(fs.existsSync(artifactFile), false);
  assert.equal(service.listTasks().length, 0);
  assert.deepEqual(service.deleteProject(project.id), { ok: true, projectId: project.id });
});

test('lifecycle: a failed task can be cleaned and a database backup is a readable SQLite file', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const task = service.createTask({ projectId: project.id, title: 'Failed', prompt: 'x' });
  service.db.updateTask(task.id, { status: 'failed' });
  const cleaned = await service.cleanupTask(task.id);
  assert.equal(cleaned.task.status, 'failed');

  const backup = service.createBackup();
  t.after(() => { try { fs.rmSync(backup.path, { force: true }); } catch { /* ignore */ } });
  assert.ok(backup.bytes > 0);
  const header = fs.readFileSync(backup.path).subarray(0, 16).toString('utf8');
  assert.equal(header, 'SQLite format 3\u0000');
});

test('agents: permission semantics are exposed to the console', async (t) => {
  const { service } = makeService(t, [
    makeAdapter('claude-code', { default: 'ask', acceptEdits: 'autoEdits', bypassPermissions: 'bypass' }),
    makeAdapter('auto-agent', { default: 'autoAll' }),
  ]);
  const agents = service.listAgents();
  const auto = agents.find((agent) => agent.id === 'auto-agent');
  assert.equal(auto.capabilities.permissionModeSemantics.default, 'autoAll');
  const claude = agents.find((agent) => agent.id === 'claude-code');
  assert.equal(claude.capabilities.permissionModeSemantics.bypassPermissions, 'bypass');
});

test('follow-up: stops the active run and resumes the same session with the instruction', async (t) => {
  const { service, supervisor } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const task = service.createTask({ projectId: project.id, title: 'Steer', prompt: 'do it' });
  await service.startTask(task.id, { allowUnisolated: true });
  supervisor.record.runs[0].emit('run.started', { sessionId: 'sess-follow' });
  const result = await service.followUpTask(task.id, { message: '只改首页，不要动组件结构' });
  assert.equal(supervisor.record.starts.length, 2);
  assert.match(String(supervisor.record.starts[1].args.join(' ')), /只改首页/);
  assert.equal(result.status, 'starting');
  assert.equal(service.getTaskDetail(task.id).task.status, 'running');
  assert.equal(service.getTaskDetail(task.id).task.session_id, 'sess-follow');
});

test('manager threads: messages are scoped by project and cancel is a no-op when idle', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const p1 = (await service.registerProject({ projectPath: tempDir('p1') })).project;
  const p2 = (await service.registerProject({ projectPath: tempDir('p2') })).project;
  service.db.insertManagerMessage({ role: 'user', content: 'global' });
  service.db.insertManagerMessage({ role: 'user', content: 'one', projectId: p1.id });
  service.db.insertManagerMessage({ role: 'user', content: 'two', projectId: p2.id });
  const scoped = service.listManagerMessages({ projectId: p1.id }).map((message) => message.content).sort();
  assert.deepEqual(scoped, ['global', 'one']);
  assert.equal(service.listManagerMessages({ projectId: p2.id }).some((message) => message.content === 'one'), false);
  assert.deepEqual(service.cancelManagerMessage(), { cancelled: false });
});

test('pull requests: push, create, sync merged state and guard local merge', async (t) => {
  const projectDir = tempDir('pr-proj');
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['-C', projectDir, 'init', '-q']);
  execFileSync('git', ['-C', projectDir, 'remote', 'add', 'origin', 'https://github.com/demo/repo.git']);
  const calls = [];
  const runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === 'git') return { status: 0, stdout: '', stderr: '', error: false, summary: '' };
    if (args.includes('create')) return { status: 0, stdout: 'https://github.com/demo/repo/pull/42\n', stderr: '', error: false, summary: '' };
    if (args.includes('view')) {
      return { status: 0, stdout: JSON.stringify({ url: 'https://github.com/demo/repo/pull/42', number: 42, state: 'MERGED', mergeable: 'MERGEABLE', title: 'Demo', statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://ci/1' }] }), stderr: '', error: false, summary: '' };
    }
    return { status: 0, stdout: '', stderr: '', error: false, summary: '' };
  };
  const dataDir = tempDir('data');
  const worktreesRoot = tempDir('wt');
  const service = createRuntimeService({
    dataDir, worktreesRoot,
    adapters: new Map([['claude-code', makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]]),
    supervisor: createScriptedSupervisor().factory,
    env: {}, commandRunner: runner,
    logger: { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } },
  });
  t.after(async () => { await service.shutdown(); for (const dir of [dataDir, worktreesRoot, projectDir]) fs.rmSync(dir, { recursive: true, force: true }); });
  const { project } = await service.registerProject({ projectPath: projectDir });
  const task = service.createTask({ projectId: project.id, title: 'PR task', prompt: 'x' });
  service.db.updateTask(task.id, { status: 'pending_merge', branch: 'petdeck/pr-task' });

  const created = await service.createPullRequest(task.id, { title: 'PR title', body: 'body' });
  assert.equal(created.pr.number, 42);
  assert.equal(service.getTaskDetail(task.id).task.pr_number, 42);
  assert.ok(calls.some((call) => call.cmd === 'git' && call.args.includes('push')));
  assert.ok(calls.some((call) => call.cmd === 'gh' && call.args.includes('create')));
  await assert.rejects(() => service.mergeTask(task.id, { token: 'x' }), (error) => error.code === 'PR_EXISTS');

  const synced = await service.syncPullRequest(task.id);
  assert.equal(synced.pr.state, 'MERGED');
  assert.equal(synced.pr.summary.success, 1);
  assert.equal(service.getTaskDetail(task.id).task.status, 'merged');
  await assert.rejects(() => service.mergeTask(task.id, { token: 'x' }), (error) => error.code === 'TASK_NOT_PENDING_MERGE' || error.code === 'PR_EXISTS');
});

test('usage: agent-reported cost and tokens are stored per run and aggregated', async (t) => {
  const { service, supervisor } = makeService(t, [makeAdapter('claude-code', { acceptEdits: 'autoEdits' })]);
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const task = service.createTask({ projectId: project.id, title: 'Usage', prompt: 'x' });
  await service.startTask(task.id, { allowUnisolated: true });
  const handle = supervisor.record.runs[0];
  handle.emit('run.started', { sessionId: 'sess-usage' });
  handle.emit('run.completed', {
    sessionId: 'sess-usage',
    result: 'done',
    totalCostUsd: 0.12,
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 30 },
  });
  handle.exit({ code: 0, stopped: false });
  await waitFor(() => service.activeCount === 0, 3000, 'run exits');
  const usage = service.usageSummary({ days: 7 });
  assert.equal(usage.totals.runs, 1);
  assert.equal(usage.totals.costUsd, 0.12);
  assert.equal(usage.totals.tokensIn, 100);
  assert.equal(usage.totals.tokensOut, 50);
  assert.equal(usage.totals.tokensCache, 30);
  assert.equal(usage.byAgent[0].agent, 'claude-code');
  assert.equal(usage.costReported, true);
});

test('per-agent settings: concurrency limits and model overrides reach the adapter', async (t) => {
  const models = [];
  const first = makeAdapter('agent-a', { acceptEdits: 'autoEdits' });
  first.buildArgs = ({ model }) => { models.push(model); return ['--fake']; };
  const second = makeAdapter('agent-b', { acceptEdits: 'autoEdits' });
  const { service, supervisor } = makeService(t, [first, second]);
  service.updateSettings({ maxConcurrent: 2, agentLimits: { 'agent-a': 1 }, agentModels: { 'agent-a': 'sonnet-4' } });
  const { project } = await service.registerProject({ projectPath: tempDir('proj') });
  const a1 = service.createTask({ projectId: project.id, title: 'A1', prompt: 'x', agent: 'agent-a' });
  const a2 = service.createTask({ projectId: project.id, title: 'A2', prompt: 'x', agent: 'agent-a' });
  const b1 = service.createTask({ projectId: project.id, title: 'B1', prompt: 'x', agent: 'agent-b' });

  await service.startTask(a1.id, { allowUnisolated: true });
  const queued = await service.startTask(a2.id, { allowUnisolated: true });
  assert.equal(queued.queued, true);
  assert.equal(service.getTaskDetail(a2.id).task.status, 'queued');
  await service.startTask(b1.id, { allowUnisolated: true });
  assert.equal(supervisor.record.starts.length, 2);
  assert.equal(models[0], 'sonnet-4');

  assert.throws(() => service.updateSettings({ agentLimits: { 'agent-a': 9 } }), (error) => error.code === 'INVALID_INPUT');
  assert.throws(() => service.updateSettings({ agentModels: { 'agent-a': 'bad model!' } }), (error) => error.code === 'INVALID_INPUT');
  assert.deepEqual(service.updateSettings({ remoteHosts: ['me@build-box', 'dev2'] }).remoteHosts, ['me@build-box', 'dev2']);
  assert.throws(() => service.updateSettings({ remoteHosts: ['-oProxyCommand=bad'] }), (error) => error.code === 'INVALID_INPUT');
});
