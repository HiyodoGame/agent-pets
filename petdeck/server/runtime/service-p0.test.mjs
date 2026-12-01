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
