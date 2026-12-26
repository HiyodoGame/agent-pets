// RED tests for server adapter pure logic (parsers / tiers / bus / bridge).
// Run: node --test server/pure.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseRollout, inject as codexInject } from './adapters/codex.mjs';
import { parseClaude, inject as claudeInject } from './adapters/claude.mjs';
import { parseRun, mapServeStatus, parseServePayload, observe as opencodeObserve, inject as opencodeInject, applyExecutionEvent, resetOpenCodeRuntime, startEventWatcher, stopEventWatcher } from './adapters/opencode.mjs';
import { TIER, canInject, injectDecision, handoffPackage } from './tiers.mjs';
import { createBus, toPetEventType } from './bus.mjs';
import { createApp, writeSseFrame } from './bridge.mjs';
import { RUNNING_STALE_MS, settleStaleStatus } from './adapters/shared.mjs';

const J = (o) => JSON.stringify(o);

test('shared stale settling: unfinished states expire after 60 minutes; settled and unknown rows stay untouched', () => {
  const now = 1_000_000_000;
  for (const status of ['running', 'waiting', 'stuck']) {
    assert.equal(settleStaleStatus(status, now - 59 * 60_000, now), status);
    assert.equal(settleStaleStatus(status, now - RUNNING_STALE_MS, now), status, 'the exact threshold is still fresh');
    assert.equal(settleStaleStatus(status, now - 61 * 60_000, now), 'unknown');
    assert.equal(settleStaleStatus(status, 0, now), status, 'missing time is not proof of staleness');
  }
  for (const status of ['done', 'idle', 'error', 'unknown']) {
    assert.equal(settleStaleStatus(status, now - 61 * 60_000, now), status);
  }
});

test('SSE slow consumers are disconnected at the bounded response queue', () => {
  const response = {
    writableLength: 0,
    writableEnded: false,
    destroyed: false,
    writes: 0,
    write() { this.writes++; this.writableLength += 128; return true; },
    destroy() { this.destroyed = true; },
  };
  assert.equal(writeSseFrame(response, 'data: ok\n\n', 64), false);
  assert.equal(response.destroyed, true);
  assert.equal(response.writes, 1);

  const healthy = { writableLength: 0, writableEnded: false, destroyed: false, write() { return false; }, destroy() { this.destroyed = true; } };
  assert.equal(writeSseFrame(healthy, ': keep-alive\n\n', 1024), true, 'write backpressure alone is not an error while the queue remains bounded');
  assert.equal(healthy.destroyed, false);
});

// 真实 rollout 形状（2026-11-20 本机实测）：用户提问不是 {type:'user_message'}，
// 而是 event_msg/item_completed/item.type==='UserMessage'；旧的 fixture 按想象写，
// 于是测试全绿而线上标题全空。这里按真实形状断言。
test('codex parseRollout: task_complete wins status + lastMessage', () => {
  const lines = [
    J({ type: 'session_meta', payload: { id: 's1', cwd: 'F:/proj' } }),
    J({ type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } }),
    J({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Fix login' }] } } }),
    J({ type: 'event_msg', payload: { type: 'agent_message', message: 'working' } }),
    J({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: 'done pack' }] } } }),
    J({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'done pack', turn_id: 't1' } }),
  ];
  const r = parseRollout(lines);
  assert.equal(r.status, 'done');
  assert.equal(r.lastMessage, 'done pack');
  assert.equal(r.cwd, 'F:/proj');
  assert.equal(r.title, 'Fix login');
  assert.equal(r.turn, 't1');
});

test('codex parseRollout: AGENTS.md injection is never the title', () => {
  const r = parseRollout([
    J({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for F:/proj' }] } }),
    J({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '帮我看下登录' }] } } }),
  ]);
  assert.equal(r.title, '帮我看下登录');
});

test('codex parseRollout: turn_aborted => stuck', () => {
  const r = parseRollout([J({ payload: { type: 'turn_aborted' } })]);
  assert.equal(r.status, 'stuck');
});

test('codex parseRollout: empty => unknown', () => {
  const r = parseRollout([]);
  assert.equal(r.status, 'unknown');
  assert.equal(r.lastMessage, '');
});

test('claude parseClaude: assistant text + cwd', () => {
  const lines = [
    J({ type: 'user', cwd: 'F:/proj', message: { content: 'hi' } }),
    J({ type: 'assistant', message: { content: [{ type: 'text', text: 'reply' }] } }),
  ];
  const r = parseClaude(lines);
  assert.equal(r.status, 'running');
  assert.equal(r.lastMessage, 'reply');
  assert.equal(r.cwd, 'F:/proj');
  assert.equal(r.title, 'hi');
});

// 真实 CLI 2.1.312 会写 {type:'ai-title',aiTitle}；而 user 行里混着图片占位与
// stop-hook 反馈（实测 2/4 条标题曾被这些噪声占据）。
test('claude parseClaude: ai-title wins over noisy user lines', () => {
  const lines = [
    J({ type: 'user', message: { content: '[Image: original 1260x2720, displayed at 926x2000]' } }),
    J({ type: 'user', message: { content: 'Stop hook feedback:\n[node "C:\\x"]' } }),
    J({ type: 'user', message: { content: '真实提问' } }),
    J({ type: 'ai-title', aiTitle: '小爪邮局素材接入' }),
  ];
  assert.equal(parseClaude(lines).title, '小爪邮局素材接入');
});

test('claude parseClaude: noise-only user lines never become the title', () => {
  const r = parseClaude([
    J({ type: 'user', message: { content: '[Image: original 1x1]' } }),
    J({ type: 'user', message: { content: 'Caveat: system text' } }),
  ]);
  assert.equal(r.title, '');
});

test('claude parseClaude: trailing ordinary user text stays running, never waiting', () => {
  const r = parseClaude([J({ type: 'user', message: { content: 'q' } })]);
  assert.equal(r.status, 'running');
  assert.notEqual(r.status, 'waiting');
});

test('opencode parseRun: extracts text + sessionID', () => {
  const stdout = [J({ type: 'step' }), J({ type: 'text', part: { text: 'ok' }, sessionID: 'ses_1' })].join('\n');
  const r = parseRun(stdout);
  assert.equal(r.response, 'ok');
  assert.equal(r.sessionID, 'ses_1');
});

test('claude parseClaude: end_turn stop_reason => done', () => {
  const r = parseClaude([J({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'final' }] } })]);
  assert.equal(r.status, 'done');
});

test('claude parseClaude: aggregates usage over the window (input/output/cacheRead)', () => {
  const lines = [
    J({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'a' }], usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5000, cache_creation_input_tokens: 10 } } }),
    J({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'b' }], usage: { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
  ];
  const r = parseClaude(lines);
  assert.deepEqual(r.tokens, { input: 150, output: 25, cacheRead: 5000 },
    'usage sums over the observe window; cache read is separate from input');
});

test('claude parseClaude: no usage lines => zero tokens (no fabrication)', () => {
  assert.deepEqual(parseClaude([J({ type: 'result', is_error: false })]).tokens, { input: 0, output: 0, cacheRead: 0 });
});

test('claude parseClaude: result is_error => stuck', () => {
  const r = parseClaude([J({ type: 'result', is_error: true })]);
  assert.equal(r.status, 'stuck');
});

test('claude parseClaude: mid-turn tool_use stays running', () => {
  const r = parseClaude([J({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'hmm' }] } })]);
  assert.equal(r.status, 'running');
});

// ---- Task 5: 状态生命周期 —— tool_result 不是用户输入，不得置 waiting / 覆盖 assistant 文本 ----

const ASSISTANT_LINE = J({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'checking the file' }] } });

test('claude parseClaude: tool_result array content does not set waiting or clobber status', () => {
  const toolResult = J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file contents here' }] } });
  const r = parseClaude([ASSISTANT_LINE, toolResult]);
  assert.equal(r.status, 'running');
  assert.equal(r.lastMessage, 'checking the file');
});

test('claude parseClaude: real string user prompt stays running, never waiting', () => {
  const r = parseClaude([J({ type: 'user', message: { content: 'please refactor this' } })]);
  assert.equal(r.status, 'running');
});

test('claude parseClaude: tool_result neither sets waiting nor blocks assistant lines from driving status', () => {
  const toolResult = J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_2', content: 'ok' }] } });
  const userPrompt = J({ type: 'user', message: { content: 'please refactor this' } });
  // 真实用户输入后的 tool_result：仍是等待回复的 running，不是等待用户决策。
  assert.equal(parseClaude([userPrompt, toolResult]).status, 'running');
  // tool_result 也不得挡住后续 assistant 行对状态的驱动。
  assert.equal(parseClaude([userPrompt, toolResult, ASSISTANT_LINE]).status, 'running');
  assert.equal(parseClaude([userPrompt, toolResult, ASSISTANT_LINE]).lastMessage, 'checking the file');
});

test('claude parseClaude: lastMessage takes assistant text only, never user string content', () => {
  const lines = [
    ASSISTANT_LINE,
    J({ type: 'user', message: { content: 'my question' } }),
  ];
  const r = parseClaude(lines);
  assert.equal(r.status, 'running');
  assert.equal(r.lastMessage, 'checking the file');
});

// ---- Task 5: bridge —— 只有带真实 ask/notify 证据的 waiting 才产生 decision（petType=decision） ----

test('bridge: evidence-backed waiting status transition emits a decision event', async () => {
  let status = 'running';
  const adapters = [{
    id: 'claude', name: 'Claude', tier: 'full',
    observe: () => [{ agent: 'claude', session: 's1.jsonl', status, lastMessage: 'which one?', cwd: '', ...(status === 'waiting' ? { ask: { toolUseId: 'ask-1', questions: [{ question: 'pick one' }] } } : {}) }],
    inject: () => Promise.resolve({ ok: true, response: '' }),
  }];
  const bus = createBus();
  const app = createApp({ adapters, security: {}, bus });
  await app.poll();
  status = 'waiting';
  await app.poll();
  const ev = bus.snapshot().filter((e) => e.agentId === 'claude').at(-1);
  assert.ok(ev, 'a status-change event must be emitted');
  assert.equal(ev.type, 'decision');
  assert.equal(ev.petType, 'decision');
  assert.equal(ev.payload.session.lastMessage, 'which one?');
});

test('opencode mapServeStatus: only real signals, else unknown', () => {
  assert.equal(mapServeStatus({ status: 'busy' }), 'running');
  assert.equal(mapServeStatus({ status: 'idle' }), 'unknown');
  assert.equal(mapServeStatus({ outcome: 'succeeded' }), 'done');
  assert.equal(mapServeStatus({ outcome: 'interrupted' }), 'stuck');
  assert.equal(mapServeStatus({ outcome: 'failed' }), 'stuck');
  assert.equal(mapServeStatus({ outcome: null }), 'unknown');
  assert.equal(mapServeStatus({}), 'unknown');
});

test('opencode mapServeStatus: fresh null-outcome fallback => running, stale => unknown', () => {
  const now = 1_000_000;
  assert.equal(mapServeStatus({ outcome: null, time: { updated: now - 1000 } }, now), 'running');
  assert.equal(mapServeStatus({ outcome: null, time: { updated: now - 300000 } }, now), 'unknown');
  // Explicit terminal outcome always wins over freshness.
  assert.equal(mapServeStatus({ outcome: 'succeeded', time: { updated: now - 1000 } }, now), 'done');
});

test('opencode execution events drive live running status', () => {
  resetOpenCodeRuntime();
  applyExecutionEvent({ type: 'session.execution.started', data: { sessionID: 'ses_run' } });
  assert.equal(mapServeStatus({ id: 'ses_run', outcome: null }), 'running');
  assert.equal(mapServeStatus({ id: 'ses_other', outcome: null }), 'unknown');
  applyExecutionEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_run' } });
  assert.equal(mapServeStatus({ id: 'ses_run', outcome: null }), 'unknown');
  applyExecutionEvent({ type: 'session.execution.started', data: { sessionID: 'ses_run' } });
  applyExecutionEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_run' } });
  assert.equal(mapServeStatus({ id: 'ses_run', outcome: null }), 'unknown', 'interrupted clears running');
  resetOpenCodeRuntime();
});

test('opencode execution events: a live execution is not overridden by the previous turn outcome', () => {
  resetOpenCodeRuntime();
  applyExecutionEvent({ type: 'session.execution.started', data: { sessionID: 'ses_x' } });
  // v2 的 outcome 是上一轮 turn 的结果，正在执行时不会被清空；live 状态必须优先，
  // 否则所有活跃会话都会被标成 done（真机 2026-11-25）。
  assert.equal(mapServeStatus({ id: 'ses_x', outcome: 'succeeded' }), 'running');
  resetOpenCodeRuntime();
});

test('opencode mapServeStatus: busy > idle means executing; stale executions are not running', () => {
  const now = Date.parse('2026-11-25T12:00:00.000Z');
  assert.equal(mapServeStatus({
    id: 'ses_busy', outcome: 'succeeded',
    time: { created: now - 60_000, updated: now - 5_000, busy: now - 5_000, idle: now - 60_000 },
  }, now), 'running');
  assert.equal(mapServeStatus({
    id: 'ses_idle', outcome: 'succeeded',
    time: { created: now - 60_000, updated: now - 60_000, busy: now - 60_000, idle: now - 55_000 },
  }, now), 'done');
  // busy 比 idle 新但两小时没写入：进程中途退出，不能永久「运行中」。
  assert.equal(mapServeStatus({
    id: 'ses_dead', outcome: null,
    time: { updated: now - 2 * 60 * 60 * 1000, busy: now - 2 * 60 * 60 * 1000, idle: now - 3 * 60 * 60 * 1000 },
  }, now), 'unknown');
});

test('opencode watcher: stop aborts the active SSE read and leaves no retry pending', async (t) => {
  resetOpenCodeRuntime();
  t.after(resetOpenCodeRuntime);
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let streamSignal;
  const run = async (_cmd, args) => ({
    status: 0,
    stdout: args[1] === 'status' ? 'http://127.0.0.1:4096' : 'password',
  });
  const fetchImpl = async (_url, { signal }) => {
    streamSignal = signal;
    markStarted();
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: () => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
          }),
        }),
      },
    };
  };
  startEventWatcher({ run, fetchImpl, retryMs: 60000 });
  await started;
  stopEventWatcher();
  assert.equal(streamSignal.aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
});

test('opencode v2 observe: unwraps {data}, maps outcome, uses CLI discovery', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status: 0, stdout: JSON.stringify({ data: [
      { id: 'ses_1', outcome: 'succeeded', title: 'done one', directory: '/work/one' },
      { id: 'ses_2', outcome: null, title: 'old one' },
    ] }), stderr: '', error: false, summary: '' };
  };
  const rows = await opencodeObserve({ run });
  // CLI 解析会先跑一次 `--version` 探测；会话列表必须用解析出的命令名去取。
  assert.ok(calls.some((call) => call.join(' ') === 'opencode api session.list'), 'the resolved command must be used');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].session, 'ses_1');
  assert.equal(rows[0].status, 'done');
  assert.equal(rows[0].source, 'serve-api');
  assert.equal(rows[0].title, 'done one');
  assert.equal(rows[0].lastMessage, '');
  assert.equal(rows[0].cwd, '/work/one');
  assert.equal(rows[1].status, 'unknown');
});

test('opencode parseServePayload: accepts bare array (v1) and rejects non-arrays', () => {
  assert.deepEqual(parseServePayload([{ id: 'a' }]), [{ id: 'a' }]);
  assert.deepEqual(parseServePayload({ data: [{ id: 'b' }] }), [{ id: 'b' }]);
  assert.throws(() => parseServePayload({ error: 'x' }));
});

test('tiers: capability gating', () => {
  assert.equal(TIER.codex, 'full');
  assert.equal(TIER.kimi, 'observe-only');
  assert.equal(canInject('full'), true);
  assert.equal(canInject('observe-only'), false);
  assert.equal(canInject('manual'), false);
});

test('tiers: injectDecision falls back to clipboard when not full', () => {
  const d = injectDecision('observe-only', { ok: true, response: 'x' }, { context: 'c', instruction: 'do it' });
  assert.equal(d.mode, 'clipboard');
  assert.ok(d.package.includes('c'));
  assert.ok(d.package.includes('do it'), 'clipboard handoff must preserve the instruction');
});

test('tiers: injectDecision uses inject when full + ok', () => {
  const d = injectDecision('full', { ok: true, response: 'x', sessionID: 'ses_1' });
  assert.equal(d.mode, 'inject');
  assert.equal(d.sessionID, 'ses_1');
});

test('tiers: injectDecision falls back when full but failed', () => {
  const d = injectDecision('full', { ok: false, response: '' }, { context: 'c', instruction: 'keep me' });
  assert.equal(d.mode, 'clipboard');
  assert.ok(d.package.includes('keep me'));
});

test('tiers: handoffPackage includes every provided field', () => {
  const p = handoffPackage({ from: 'codex', context: 'CTX', instruction: 'INS', artifacts: ['a.png', 'b.md'] });
  for (const needle of ['codex', 'CTX', 'INS', 'a.png', 'b.md']) assert.ok(p.includes(needle));
});

// Task 4: 线上（adapter prompt / inject 文本）与离线（clipboard 交接包）必须使用
// 同一字段顺序与中文标签 from/context/instruction/artifacts，精确字面量锁死格式。
test('tiers: handoffPackage exact format, fixed field order, artifacts listed by line', () => {
  const full = handoffPackage({ from: 'codex', context: 'CTX', instruction: 'INS', artifacts: ['a.png', 'b.md'] });
  assert.equal(full, 'Relay handoff from codex\n上下文：\nCTX\n指令：\nINS\n产物：\na.png\nb.md');
  const empty = handoffPackage({});
  assert.equal(empty, 'Relay handoff from petdeck');
});

test('tiers: injectDecision clipboard preserves from + artifacts (offline package drops nothing)', () => {
  const d = injectDecision('full', { ok: false, response: '' }, { from: 'codex', context: 'c', instruction: 'i', artifacts: ['a.png'] });
  assert.equal(d.mode, 'clipboard');
  assert.equal(d.package, 'Relay handoff from codex\n上下文：\nc\n指令：\ni\n产物：\na.png');
});

// Adapter prompt inclusion: the CLI prompt must carry the SAME handoff format (with
// artifacts) so an injected handoff never drops what the clipboard fallback would keep.
test('adapters: inject prompt carries from/context/instruction/artifacts in unified format', async () => {
  const captured = [];
  const run = async (cmd, args, opts = {}) => {
    captured.push({ cmd, args, opts });
    return { status: 0, stdout: cmd === 'opencode' ? JSON.stringify({ type: 'text', part: { text: 'ok' } }) : 'ok', stderr: '' };
  };
  const payload = { from: 'codex', to: 'x', context: 'CTX', instruction: 'INS', artifacts: ['a.png', 'b.md'] };
  await codexInject(payload, { run });
  await claudeInject(payload, { run });
  await opencodeInject(payload, { run });
  // opencode 先做一次 `--version` 探测来解析 CLI，注入本身不在其中。
  const injectCalls = captured.filter(({ args }) => args[0] !== '--version');
  assert.equal(injectCalls.length, 3);
  for (const { cmd, args, opts } of injectCalls) {
    const prompt = cmd === 'opencode' ? opts.input : args.at(-1);
    for (const needle of ['Relay handoff from codex', 'CTX', 'INS', 'a.png', 'b.md']) {
      assert.ok(String(prompt).includes(needle), `${cmd} prompt must include ${needle}`);
    }
    const order = ['上下文', '指令', '产物'].map((l) => String(prompt).indexOf(l));
    assert.ok(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], `${cmd} prompt must keep from/context/instruction/artifacts order`);
  }
});

// Bridge forwarding: /api/inject must pass artifacts (and from) straight into the
// clipboard fallback package — a degraded handoff must not silently lose them.
test('bridge: inject forwards artifacts into the decision package on CLI failure', async (t) => {
  const adapters = [{
    id: 'codex', name: 'Codex', tier: 'full',
    observe: () => [],
    inject: () => Promise.resolve({ ok: false, response: '' }),
  }];
  const app = createApp({ adapters, security: {} });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => { app.closeAllConnections?.(); app.close(); });
  const port = app.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/api/inject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'codex', to: 'codex', context: 'c', instruction: 'i', artifacts: ['a.png'] }),
  });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.mode, 'clipboard');
  assert.equal(d.package, 'Relay handoff from codex\n上下文：\nc\n指令：\ni\n产物：\na.png');
});

test('bus: normalize + replay + unsubscribe', () => {
  const bus = createBus();
  const seen = [];
  const un = bus.subscribe((e) => seen.push(e));
  bus.emit({ agentId: 'codex', type: 'task_complete', payload: { lastMessage: 'a' } });
  bus.emit({ agentId: 'codex', type: 'turn_aborted', payload: {} });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].agentId, 'codex');
  assert.ok(seen[0].id);
  un();
  bus.emit({ agentId: 'codex', type: 'task_started', payload: {} });
  assert.equal(seen.length, 2);
  // late subscriber gets replay
  const late = [];
  bus.subscribe((e) => late.push(e));
  assert.equal(late.length, 3);
});

test('bus: toPetEventType mapping', () => {
  assert.equal(toPetEventType('task_started'), 'started');
  assert.equal(toPetEventType('task_complete'), 'done');
  assert.equal(toPetEventType('turn_aborted'), 'stuck');
  assert.equal(toPetEventType('decision'), 'decision');
  assert.equal(toPetEventType('relay-ready'), 'relay-ready');
  assert.equal(toPetEventType('status_unknown'), null);
  assert.equal(toPetEventType('unrecognised'), null);
});
// --- Task 7: 降级原因 —— tier（能力分级）/ cli（目标 CLI 拒绝）；bridge-error 在 bridge 层 ---
test('tiers: clipboard fallback carries fallbackReason tier when the tier cannot inject', () => {
  const d = injectDecision('observe-only', { ok: true, response: 'x' }, { context: 'c' });
  assert.equal(d.mode, 'clipboard');
  assert.equal(d.fallbackReason, 'tier');
});

test('tiers: clipboard fallback carries fallbackReason cli when a full-tier CLI refuses', () => {
  const d = injectDecision('full', { ok: false, response: '' }, { context: 'c', instruction: 'i' });
  assert.equal(d.mode, 'clipboard');
  assert.equal(d.fallbackReason, 'cli');
});

test('tiers: a successful inject has no fallbackReason', () => {
  const d = injectDecision('full', { ok: true, response: 'x', sessionID: 'ses_1' });
  assert.equal(d.mode, 'inject');
  assert.equal(d.fallbackReason, undefined);
});

// ---- Claude 用量窗口（P1-7 后半）：带时间戳的 usageMarks，供 5h 窗口计算 ----

test('claude parseClaude: collects timestamped usageMarks for the 5h window', () => {
  const lines = [
    J({ type: 'assistant', timestamp: '2026-11-16T06:00:00.000Z', message: { stop_reason: 'end_turn', content: [], usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30 } } }),
    J({ type: 'assistant', timestamp: '2026-11-16T07:30:00.000Z', message: { stop_reason: 'tool_use', content: [], usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 } } }),
    J({ type: 'user', timestamp: '2026-11-16T08:00:00.000Z', message: { content: 'hi' } }), // user 行无 usage，不产生 mark
  ];
  const r = parseClaude(lines);
  assert.deepEqual(r.usageMarks, [
    { ts: '2026-11-16T06:00:00.000Z', tokens: { input: 10, output: 20, cacheRead: 30 } },
    { ts: '2026-11-16T07:30:00.000Z', tokens: { input: 1, output: 2, cacheRead: 3 } },
  ]);
});

test('claude parseClaude: assistant usage without timestamp yields no mark', () => {
  const r = parseClaude([J({ type: 'assistant', message: { stop_reason: 'end_turn', content: [], usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0 } } })]);
  assert.deepEqual(r.usageMarks, [], '窗口计算依赖时间戳，缺 ts 的 usage 不得伪造 mark');
});

test('claude parseClaude: usageMarks absent on usage-less lines keeps zero tokens intact', () => {
  const r = parseClaude([J({ type: 'result', is_error: false })]);
  assert.deepEqual(r.tokens, { input: 0, output: 0, cacheRead: 0 });
  assert.deepEqual(r.usageMarks, []);
});
