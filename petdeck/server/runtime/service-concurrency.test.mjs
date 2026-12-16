// Concurrency and transaction-boundary regression tests for the runtime service.
// All interleavings are forced by calling the second operation inside the first
// operation's awaited suspension point (or by a DB read/write fault seam), not by
// timer-based sleeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRuntimeService } from './service.mjs';
import { createWorktree } from './worktree.mjs';

function tempDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'petdeck-concurrency-' + tag + '-')); }

function gitSync(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + (r.stderr || r.stdout));
  return r.stdout;
}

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

const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };

function makeService(t, adapters, { commandRunner } = {}) {
  const dataDir = tempDir('data');
  const worktreesRoot = tempDir('wt');
  const supervisor = createScriptedSupervisor();
  const service = createRuntimeService({
    dataDir,
    worktreesRoot,
    adapters: new Map(adapters.map((adapter) => [adapter.id, adapter])),
    supervisor: supervisor.factory,
    commandRunner,
    env: {},
    logger: silentLogger,
  });
  t.after(async () => {
    await service.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(worktreesRoot, { recursive: true, force: true });
  });
  return { service, supervisor, worktreesRoot };
}

function makeGitRepo(t, { commit = true } = {}) {
  const root = tempDir('repo');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  gitSync(['init', '-b', 'main'], repo);
  if (commit) {
    gitSync(['config', 'user.email', 'test@example.com'], repo);
    gitSync(['config', 'user.name', 'petdeck-test'], repo);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    gitSync(['add', '.'], repo);
    gitSync(['commit', '-m', 'init'], repo);
  }
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
  return { root, repo };
}

function makeTempProject(t, tag) {
  const dir = tempDir(tag);
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('createPullRequest holds the task operation before its first await', async (t) => {
  const { repo } = makeGitRepo(t, { commit: false });
  gitSync(['remote', 'add', 'origin', 'https://github.com/demo/repo.git'], repo);
  const commands = [];
  const commandRunner = async (command, args) => {
    commands.push({ command, args: [...args] });
    if (command === 'git') return { status: 0, stdout: '', stderr: '', error: false, summary: '' };
    if (args.includes('create')) return { status: 0, stdout: 'https://github.com/demo/repo/pull/42\n', stderr: '', error: false, summary: '' };
    if (args.includes('view')) return { status: 0, stdout: JSON.stringify({ url: 'https://github.com/demo/repo/pull/42', number: 42, state: 'OPEN', mergeable: 'MERGEABLE', title: 'First PR', statusCheckRollup: [] }), stderr: '', error: false, summary: '' };
    throw new Error('unexpected command: ' + command + ' ' + args.join(' '));
  };
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })], { commandRunner });
  const { project } = await service.registerProject({ projectPath: repo });
  const task = service.createTask({ projectId: project.id, title: 'Concurrent PR', prompt: 'ship it', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'pending_merge', branch: 'petdeck/pr-task' });

  // The second call is dispatched synchronously while the first awaits its preflight.
  const first = service.createPullRequest(task.id, { title: 'First PR', body: 'body' });
  const second = service.createPullRequest(task.id, { title: 'Second PR', body: 'body' });
  const [firstResult, secondResult] = await Promise.allSettled([first, second]);

  assert.equal(firstResult.status, 'fulfilled');
  if (firstResult.status === 'fulfilled') assert.equal(firstResult.value.pr.number, 42);
  assert.equal(secondResult.status, 'rejected');
  if (secondResult.status === 'rejected') assert.equal(secondResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  const creates = commands.filter((call) => call.command === 'gh' && call.args.includes('create'));
  assert.equal(creates.length, 1);
  assert.equal(service.db.getTask(task.id).pr_number, 42);
});

test('createPullRequest releases the task operation when the push fails', async (t) => {
  const { repo } = makeGitRepo(t, { commit: false });
  gitSync(['remote', 'add', 'origin', 'https://github.com/demo/repo.git'], repo);
  const commandRunner = async (command, args) => {
    if (command === 'git') return { status: 1, stdout: '', stderr: 'push rejected', error: false, summary: '' };
    if (args.includes('view')) return { status: 0, stdout: '{}', stderr: '', error: false, summary: '' };
    throw new Error('unexpected command: ' + command + ' ' + args.join(' '));
  };
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })], { commandRunner });
  const { project } = await service.registerProject({ projectPath: repo });
  const task = service.createTask({ projectId: project.id, title: 'Failed push', prompt: 'ship it', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'pending_merge', branch: 'petdeck/pr-task' });

  await assert.rejects(() => service.createPullRequest(task.id, { title: 'PR' }), (error) => error.code === 'PR_PUSH_FAILED');
  // A retry must reach the push again rather than fail with a leaked task lock.
  await assert.rejects(() => service.createPullRequest(task.id, { title: 'PR' }), (error) => error.code === 'PR_PUSH_FAILED');
});

test('acceptTask is exclusive so a concurrent acceptance cannot overwrite the merge token', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const { repo } = makeGitRepo(t, { commit: false });
  const { project } = await service.registerProject({ projectPath: repo });
  const task = service.createTask({ projectId: project.id, title: 'Review', prompt: 'work', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'review' });

  const first = service.acceptTask(task.id);
  const second = service.acceptTask(task.id);
  const [firstResult, secondResult] = await Promise.allSettled([first, second]);

  assert.equal(firstResult.status, 'fulfilled');
  assert.equal(secondResult.status, 'rejected');
  if (secondResult.status === 'rejected') assert.equal(secondResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  const row = service.db.getTask(task.id);
  assert.equal(row.status, 'pending_merge');
  if (firstResult.status === 'fulfilled') {
    assert.equal(firstResult.value.merge_required, true);
    assert.equal(row.merge_token, firstResult.value.merge_token);
  }
  const acceptedEvents = service.listEvents(task.id).filter((event) => event.type === 'task.accepted');
  assert.equal(acceptedEvents.length, 1);
});

test('acceptTask excludes rejectTask while acceptance is in flight', async (t) => {
  const { service, supervisor } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const { repo } = makeGitRepo(t, { commit: true });
  const { project } = await service.registerProject({ projectPath: repo });
  const task = service.createTask({ projectId: project.id, title: 'Review', prompt: 'work', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'review' });

  const accepting = service.acceptTask(task.id);
  const rejecting = service.rejectTask(task.id, { feedback: 'needs another pass' });
  const [acceptResult, rejectResult] = await Promise.allSettled([accepting, rejecting]);

  assert.equal(acceptResult.status, 'fulfilled');
  assert.equal(rejectResult.status, 'rejected');
  if (rejectResult.status === 'rejected') assert.equal(rejectResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  const row = service.db.getTask(task.id);
  assert.equal(row.status, 'pending_merge');
  assert.equal(supervisor.record.starts.length, 0);
  const rejectedEvents = service.listEvents(task.id).filter((event) => event.type === 'task.rejected');
  assert.equal(rejectedEvents.length, 0);
});

test('confirmProposal rolls back every write when a later write fails, so retry does not duplicate tasks', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const projectPath = makeTempProject(t, 'proposal');
  const { project } = await service.registerProject({ projectPath });
  const proposal = service.db.createProposal({
    projectId: project.id,
    title: '依赖提案',
    items: [
      { ref: 'a', title: 'A', prompt: 'do A', acceptance: 'A done', agent: 'claude-code', dependsOn: [], priority: 0 },
      { ref: 'b', title: 'B', prompt: 'do B', acceptance: 'B done', agent: 'claude-code', dependsOn: ['a'], priority: 0 },
    ],
  });

  const originalUpdateTask = service.db.updateTask;
  let injected = false;
  service.db.updateTask = function patchedUpdateTask(id, patch) {
    if (!injected && patch && Object.prototype.hasOwnProperty.call(patch, 'depends_on')) {
      injected = true;
      throw new Error('injected dependency write failure');
    }
    return originalUpdateTask.call(this, id, patch);
  };
  let failure;
  try {
    failure = await service.confirmProposal(proposal.id, { start: false }).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );
  } finally {
    service.db.updateTask = originalUpdateTask;
  }

  assert.equal(injected, true);
  assert.equal(failure.status, 'rejected');
  assert.match(String(failure.error?.message), /injected dependency write failure/);
  // The failed unit must leave no half-confirmed proposal or orphan task rows.
  assert.equal(service.db.getProposal(proposal.id).status, 'pending');
  assert.equal(service.listTasks().length, 0);
  assert.equal(service.listManagerMessages({ limit: 100 }).length, 0);

  const confirmed = await service.confirmProposal(proposal.id, { start: false });
  assert.equal(confirmed.proposal.status, 'confirmed');
  assert.equal(confirmed.tasks.length, 2);
  assert.equal(service.listTasks().length, 2);
  const proposalRow = service.db.getProposal(proposal.id);
  const taskIds = JSON.parse(proposalRow.task_ids_json);
  assert.equal(taskIds.length, 2);
  const taskA = confirmed.tasks.find((task) => task.title === 'A');
  const taskB = confirmed.tasks.find((task) => task.title === 'B');
  assert.ok(taskA && taskB);
  assert.deepEqual(JSON.parse(service.db.getTask(taskB.id).depends_on), [taskA.id]);
  assert.equal(service.listManagerMessages({ limit: 100 }).length, 1);
});

test('confirmProposal succeeds once for two concurrent confirmations', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const projectPath = makeTempProject(t, 'proposal-concurrent');
  const { project } = await service.registerProject({ projectPath });
  const proposal = service.db.createProposal({
    projectId: project.id,
    title: '并发提案',
    items: [
      { ref: 'a', title: 'A', prompt: 'do A', acceptance: null, agent: 'claude-code', dependsOn: [], priority: 0 },
      { ref: 'b', title: 'B', prompt: 'do B', acceptance: null, agent: 'claude-code', dependsOn: [], priority: 0 },
    ],
  });

  const [first, second] = await Promise.allSettled([
    service.confirmProposal(proposal.id, { start: false }),
    service.confirmProposal(proposal.id, { start: false }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  if (second.status === 'rejected') assert.equal(second.reason.code, 'PROPOSAL_NOT_PENDING');
  assert.equal(service.db.getProposal(proposal.id).status, 'confirmed');
  assert.equal(service.listTasks().length, 2);
  assert.equal(service.listManagerMessages({ limit: 100 }).length, 1);
});

test('answerDecision rejects a stale competing answer and keeps the first stored answer', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const projectPath = makeTempProject(t, 'decision');
  const { project } = await service.registerProject({ projectPath });
  const task = service.createTask({ projectId: project.id, title: 'Decision', prompt: 'work', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'waiting', session_id: 'sess-1' });
  const decision = service.db.createDecision({ taskId: task.id, question: 'Pick one', options: ['A', 'B'] });

  // Seam: while the first caller holds a stale pending snapshot, a second caller
  // answers the same decision in the same tick (no timers involved).
  const realGetDecision = service.db.getDecision;
  let armed = true;
  let secondPromise = null;
  service.db.getDecision = function observedGetDecision(id) {
    const row = realGetDecision.call(this, id);
    if (armed && id === decision.id) {
      armed = false;
      secondPromise = service.answerDecision(decision.id, { answer: 'B' });
    }
    return row;
  };
  const settle = (promise) => promise.then(
    (value) => ({ status: 'fulfilled', value }),
    (error) => ({ status: 'rejected', error }),
  );
  let firstOutcome;
  let secondOutcome;
  try {
    const firstPromise = service.answerDecision(decision.id, { answer: 'A' });
    firstOutcome = await settle(firstPromise);
    assert.ok(secondPromise, 'the competing answer was dispatched');
    secondOutcome = await settle(secondPromise);
  } finally {
    service.db.getDecision = realGetDecision;
  }

  assert.equal(secondOutcome.status, 'fulfilled');
  assert.equal(firstOutcome.status, 'rejected');
  if (firstOutcome.status === 'rejected') assert.equal(firstOutcome.error.code, 'DECISION_ANSWERED');
  const stored = service.db.getDecision(decision.id);
  assert.equal(stored.status, 'answered');
  assert.equal(stored.answer, 'B');
  const answeredEvents = service.listEvents(task.id).filter((event) => event.type === 'decision.answered');
  assert.equal(answeredEvents.length, 1);
  assert.equal(answeredEvents[0].payload.answer, 'B');
});

test('cleanupTask rejects a duplicate concurrent cleanup while the first is in flight', async (t) => {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const projectPath = makeTempProject(t, 'cleanup');
  const { project } = await service.registerProject({ projectPath });
  const task = service.createTask({ projectId: project.id, title: 'Cleanup', prompt: 'work', agent: 'claude-code' });
  service.db.updateTask(task.id, { status: 'failed' });

  const first = service.cleanupTask(task.id);
  const second = service.cleanupTask(task.id);
  const [firstResult, secondResult] = await Promise.allSettled([first, second]);

  assert.equal(firstResult.status, 'fulfilled');
  if (firstResult.status === 'fulfilled') assert.equal(firstResult.value.task.status, 'failed');
  assert.equal(secondResult.status, 'rejected');
  if (secondResult.status === 'rejected') assert.equal(secondResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  const cleanedEvents = service.listEvents(task.id).filter((event) => event.type === 'task.cleaned');
  assert.equal(cleanedEvents.length, 1);
});

async function makeGitTaskWithWorktree(t, tag) {
  const { service } = makeService(t, [makeAdapter('claude-code', { default: 'ask', acceptEdits: 'ask' })]);
  const { repo } = makeGitRepo(t, { commit: true });
  const { project } = await service.registerProject({ projectPath: repo });
  const task = service.createTask({ projectId: project.id, title: tag, prompt: 'work', agent: 'claude-code' });
  const wtRoot = makeTempProject(t, 'worktrees');
  const worktree = await createWorktree({ repoPath: repo, projectName: project.name, taskId: task.id, baseRef: 'main', root: wtRoot });
  service.db.updateTask(task.id, { status: 'completed', branch: worktree.branch, worktree_path: worktree.path });
  return { service, task, worktree };
}

test('deleteTask excludes a concurrent cleanup of the same worktree and branch', async (t) => {
  const { service, task, worktree } = await makeGitTaskWithWorktree(t, 'Delete versus cleanup');

  const deleting = service.deleteTask(task.id);
  const cleaning = service.cleanupTask(task.id);
  const [deleteResult, cleanupResult] = await Promise.allSettled([deleting, cleaning]);

  assert.equal(deleteResult.status, 'fulfilled');
  assert.equal(cleanupResult.status, 'rejected');
  if (cleanupResult.status === 'rejected') assert.equal(cleanupResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  assert.equal(service.db.getTask(task.id), null);
  assert.equal(fs.existsSync(worktree.path), false);
});

test('deleteTask rejects a concurrent delete while cleanup is in flight', async (t) => {
  const { service, task, worktree } = await makeGitTaskWithWorktree(t, 'Delete versus delete');

  const first = service.deleteTask(task.id);
  const second = service.deleteTask(task.id);
  const [firstResult, secondResult] = await Promise.allSettled([first, second]);

  assert.equal(firstResult.status, 'fulfilled');
  assert.equal(secondResult.status, 'rejected');
  if (secondResult.status === 'rejected') assert.equal(secondResult.reason.code, 'TASK_OPERATION_IN_PROGRESS');
  assert.equal(service.db.getTask(task.id), null);
  assert.equal(fs.existsSync(worktree.path), false);
});
