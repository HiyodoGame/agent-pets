// Regression for the "unknown cost became $0.000" defect (audit report §3):
// adapters that cannot report a price leave cost_usd NULL; usage totals only add
// costs that were actually reported as finite non-negative numbers; and the usage
// card renders unreported cost as an em dash while a genuinely reported $0 stays visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeService } from './service.mjs';
import { formatUsageCost } from '../../src/flows/console/usage-format.ts';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 5000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await sleep(20);
  }
  throw new Error('timeout waiting for ' + label);
}

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'petdeck-usage-' + tag + '-'));
}

function makeAdapter(id) {
  return {
    id, name: id, form: 'cli', command: process.execPath,
    capabilities: { host: true, stream: true, resume: true, suspend: true, decisions: true, permissionModes: { acceptEdits: 'autoEdits' }, permissionModeSemantics: { acceptEdits: 'autoEdits' } },
    normalizePermissionMode: () => 'acceptEdits',
    buildArgs: () => ['--fake'],
    parseLine: () => ({ events: [] }),
  };
}

// Same deterministic supervisor shape as the other runtime tests: the test decides
// exactly which events a run emits, so nothing depends on timing or a real CLI.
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
            runId, taskId, pid: 9000 + record.starts.length, paused: false,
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

async function setup(t, agentIds = ['claude-code']) {
  const dataDir = tempDir('data');
  const worktreesRoot = tempDir('wt');
  const projectDir = tempDir('proj');
  const supervisor = createScriptedSupervisor();
  const service = createRuntimeService({
    dataDir, worktreesRoot,
    adapters: new Map(agentIds.map((id) => [id, makeAdapter(id)])),
    supervisor: supervisor.factory,
    env: {},
    logger: { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } },
  });
  t.after(async () => {
    await service.shutdown();
    for (const dir of [dataDir, worktreesRoot, projectDir]) fs.rmSync(dir, { recursive: true, force: true });
  });
  const { project } = await service.registerProject({ projectPath: projectDir });
  let seq = 0;

  // Start one fake run, emit the given terminal event, exit cleanly and wait for idle.
  async function run(agent, { type = 'run.completed', payload = {} } = {}) {
    seq += 1;
    const task = service.createTask({ projectId: project.id, title: 'usage ' + seq, prompt: 'x', agent });
    await service.startTask(task.id, { allowUnisolated: true });
    const handle = supervisor.record.runs.at(-1);
    assert.ok(handle, 'scripted supervisor recorded a run');
    const sessionId = 'sess-usage-' + seq;
    handle.emit('run.started', { sessionId });
    handle.emit(type, { sessionId, result: 'done', ...payload });
    handle.exit({ code: 0, stopped: false });
    await waitFor(() => service.activeCount === 0, 5000, 'run ' + seq + ' exits');
    const row = service.db.getRun(handle.runId);
    assert.ok(row, 'run row exists');
    return { task, row, handle };
  }

  return { service, supervisor, project, run };
}

test('unknown cost (missing, undefined, null, empty string) is stored as NULL, never 0', async (t) => {
  const { service, run } = await setup(t);
  const unknownPayloads = [
    ['key omitted', {}],
    ['undefined', { totalCostUsd: undefined }],
    ['null', { totalCostUsd: null }],
    ['empty string', { totalCostUsd: '' }],
    ['whitespace string', { totalCostUsd: '   ' }],
  ];
  for (const [label, payload] of unknownPayloads) {
    const { row } = await run('claude-code', { payload });
    assert.equal(row.cost_usd, null, label + ': unknown cost must stay NULL');
  }

  const usage = service.usageSummary({ days: 7 });
  assert.equal(usage.totals.runs, unknownPayloads.length);
  assert.equal(usage.totals.costUsd, 0);
  assert.equal(usage.costReported, false);
  assert.equal(usage.byAgent.length, 1);
  assert.equal(usage.byAgent[0].costReported, false);
  assert.equal(usage.byAgent[0].costUsd, 0);
  assert.equal(usage.byAgent[0].runs, unknownPayloads.length);
});

test('unknown cost still keeps reported token counts', async (t) => {
  const { service, run } = await setup(t);
  const { row } = await run('claude-code', {
    payload: { totalCostUsd: null, usage: { input_tokens: 100, output_tokens: 25, cache_read_input_tokens: 7 } },
  });
  assert.equal(row.cost_usd, null);
  assert.equal(row.tokens_in, 100);
  assert.equal(row.tokens_out, 25);
  assert.equal(row.tokens_cache, 7);
  const usage = service.usageSummary({ days: 7 });
  assert.equal(usage.totals.tokensIn, 100);
  assert.equal(usage.totals.tokensOut, 25);
  assert.equal(usage.totals.tokensCache, 7);
  assert.equal(usage.costReported, false);
  assert.equal(usage.totals.costUsd, 0);
});

test('failed runs also keep an unknown cost NULL', async (t) => {
  const { service, run } = await setup(t);
  const { row } = await run('claude-code', { type: 'run.failed', payload: { error: 'boom', totalCostUsd: null } });
  assert.equal(row.status, 'failed');
  assert.equal(row.cost_usd, null);
  const usage = service.usageSummary({ days: 7 });
  assert.equal(usage.costReported, false);
  assert.equal(usage.totals.costUsd, 0);
  assert.equal(usage.byAgent[0].costReported, false);
});

test('a genuinely reported zero or positive cost is stored and marked as reported', async (t) => {
  const { service, run } = await setup(t);
  const zero = await run('claude-code', { payload: { totalCostUsd: 0 } });
  assert.equal(zero.row.cost_usd, 0, 'reported 0 is a real value, not unknown');
  let usage = service.usageSummary({ days: 7 });
  assert.equal(usage.costReported, true);
  assert.equal(usage.totals.costUsd, 0);
  assert.equal(usage.byAgent[0].costReported, true);
  assert.equal(usage.byAgent[0].costUsd, 0);

  const paid = await run('claude-code', { payload: { totalCostUsd: 0.12 } });
  assert.equal(paid.row.cost_usd, 0.12);
  usage = service.usageSummary({ days: 7 });
  assert.equal(usage.totals.runs, 2);
  assert.equal(usage.totals.costUsd, 0.12);
  assert.equal(usage.costReported, true);
  assert.equal(usage.byAgent[0].runs, 2);
  assert.equal(usage.byAgent[0].costUsd, 0.12);
  assert.equal(usage.byAgent[0].costReported, true);
});

test('mixed reported and unknown costs: totals add only reported runs and per-agent flags stay honest', async (t) => {
  const { service, run } = await setup(t, ['agent-a', 'agent-b']);
  await run('agent-a', { payload: { totalCostUsd: 0.12, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 30 } } });
  await run('agent-a', { payload: { totalCostUsd: undefined, usage: { input_tokens: 10, output_tokens: 5 } } });
  await run('agent-b', { payload: { totalCostUsd: null, usage: { input_tokens: 7, output_tokens: 3 } } });
  await run('agent-b', { payload: { totalCostUsd: '' } });
  await run('agent-a', { payload: { totalCostUsd: 0.25 } });

  const usage = service.usageSummary({ days: 7 });
  assert.equal(usage.costReported, true);
  assert.equal(usage.totals.runs, 5);
  assert.equal(usage.totals.costUsd, 0.37);
  assert.equal(usage.totals.tokensIn, 117);
  assert.equal(usage.totals.tokensOut, 58);
  assert.equal(usage.totals.tokensCache, 30);

  const a = usage.byAgent.find((row) => row.agent === 'agent-a');
  const b = usage.byAgent.find((row) => row.agent === 'agent-b');
  assert.ok(a, 'agent-a row exists');
  assert.ok(b, 'agent-b row exists');
  assert.equal(a.runs, 3);
  assert.equal(a.costUsd, 0.37);
  assert.equal(a.costReported, true);
  assert.equal(b.runs, 2);
  assert.equal(b.costUsd, 0);
  assert.equal(b.costReported, false);

  // byDay is a cost total too: unknown runs must not be counted as zero-dollar days.
  assert.equal(usage.byDay.reduce((sum, row) => sum + row.runs, 0), 5);
  const byDayCost = usage.byDay.reduce((sum, row) => sum + row.costUsd, 0);
  assert.ok(Math.abs(byDayCost - 0.37) < 1e-9, 'byDay cost total is ' + byDayCost);
});

test('negative, non-finite, non-numeric and boolean costs are never stored or counted', async (t) => {
  const { service, run } = await setup(t);
  const invalidPayloads = [
    ['negative number', -0.01],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['non-numeric string', 'not-a-number'],
    ['negative numeric string', '-1'],
    ['boolean', true],
    ['object', { usd: 1 }],
    ['array', [1]],
  ];
  for (const [label, totalCostUsd] of invalidPayloads) {
    const { row } = await run('claude-code', { payload: { totalCostUsd } });
    assert.equal(row.cost_usd, null, label + ': invalid cost must not be stored');
  }
  let usage = service.usageSummary({ days: 7 });
  assert.equal(usage.totals.runs, invalidPayloads.length);
  assert.equal(usage.totals.costUsd, 0);
  assert.equal(usage.costReported, false);
  assert.equal(usage.byAgent[0].costReported, false);

  // Rows written by older builds (or a damaged DB) may still hold a negative or
  // non-numeric cost: the summary must ignore them and not claim cost was reported.
  const legacy = await run('claude-code', { payload: { totalCostUsd: null } });
  service.db.updateRun(legacy.row.id, { cost_usd: -2.5 });
  service.usageSummary({ days: 7 });
  const paid = await run('claude-code', { payload: { totalCostUsd: 0.5 } });
  assert.equal(paid.row.cost_usd, 0.5);
  usage = service.usageSummary({ days: 7 });
  assert.equal(usage.costReported, true);
  assert.equal(usage.totals.costUsd, 0.5, 'a negative legacy row must not reduce the total');
  assert.equal(usage.byAgent[0].costUsd, 0.5);
  assert.equal(usage.byAgent[0].costReported, true);
  assert.equal(usage.byDay.reduce((sum, row) => sum + row.costUsd, 0), 0.5);

  service.db.updateRun(paid.row.id, { cost_usd: 'not-a-number' });
  usage = service.usageSummary({ days: 7 });
  assert.equal(usage.costReported, false, 'no row has a valid reported cost anymore');
  assert.equal(usage.totals.costUsd, 0);
  assert.equal(usage.byAgent[0].costUsd, 0);
  assert.equal(usage.byAgent[0].costReported, false);
  assert.equal(usage.byDay.reduce((sum, row) => sum + row.costUsd, 0), 0);
});

test('usage card cost text: unreported shows an em dash, a reported $0 still shows $0.000', () => {
  assert.equal(formatUsageCost(0, false), '—');
  assert.equal(formatUsageCost(0.12, false), '—');
  assert.equal(formatUsageCost(0, true), '$0.000');
  assert.equal(formatUsageCost(0.12, true), '$0.120');
  assert.equal(formatUsageCost(0.999, true), '$0.999');
  assert.equal(formatUsageCost(1, true), '$1.00');
  assert.equal(formatUsageCost(1.2, true), '$1.20');
  assert.equal(formatUsageCost(Number.NaN, true), '—');
  assert.equal(formatUsageCost(-1, true), '—');
});
