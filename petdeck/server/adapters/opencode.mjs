// opencode adapter — observe: v2 via `opencode api session.list` (CLI discovers the
// background service port + password); v1 fallback: local serve HTTP on 4096.
// Throws when unreachable (freshness contract).
// inject: opencode run --format json (validated in spike; stable).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli, resolveExecutable } from './exec.mjs';
import { safeJson, settleStaleStatus, OBSERVE_ROW_LIMIT } from './shared.mjs';
import { handoffPackage } from '../tiers.mjs';

export const id = 'opencode';
export const name = 'opencode';
export const tier = 'full';

// ---------------------------------------------------------- CLI discovery ----
// 2026-12-26 本机核查：PATH 里没有 `opencode`。Rune / OpenCode 桌面版把 CLI 装成
// `opencode-cli.exe`，放在 %APPDATA%\rune-opencode.stable\cli\<版本>\ 下，后台服务在
// 动态端口（不是 4096）且 /api/* 需要认证。命令名写死 `opencode` 既看不到会话，也让
// 托管运行无法启动；这里按候选解析真实可执行文件。
export const OPENCODE_CLI_NAMES = ['opencode', 'opencode-cli'];

/** Rune 桌面版 CLI 的已知安装位置，按版本目录 mtime 取最新（目录名不是纯 semver）。 */
export function knownOpenCodeCliPaths({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (platform !== 'win32') return [];
  const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const root = path.join(appdata, 'rune-opencode.stable', 'cli');
  let dirs;
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name));
  } catch { return []; }
  const found = [];
  for (const dir of dirs) {
    const exe = path.join(dir, 'opencode-cli.exe');
    try { found.push({ exe, at: fs.statSync(dir).mtimeMs }); } catch { /* raced with an uninstall */ }
  }
  return found
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.exe)
    .filter((exe) => { try { return fs.statSync(exe).isFile(); } catch { return false; } });
}

/** 同步解析：托管运行适配器的 `command` 在 spawn 时被读取，不能等异步探测。 */
export function resolveOpenCodeCliSync({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') return 'opencode';
  for (const name of OPENCODE_CLI_NAMES) {
    const { file } = resolveExecutable(name, { platform, env });
    if (file && file !== name) return file; // resolveExecutable echoes the name back when nothing was found
  }
  return knownOpenCodeCliPaths({ env, platform })[0] ?? null;
}

// 按 run 实现缓存：注入的假 run 之间互不影响，默认 runCli 只探测一次。
let resolvedByRun = new WeakMap();

/** 异步解析：逐个候选跑 `--version`，都不通再退回已知安装位置。 */
export async function resolveOpenCodeCli(run = runCli, { env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (resolvedByRun.has(run)) return resolvedByRun.get(run);
  let resolved = null;
  for (const name of OPENCODE_CLI_NAMES) {
    let r = null;
    try { r = await run(name, ['--version'], { timeout: 3000 }); } catch { r = null; }
    if (r && !r.error && (r.status === 0 || String(r.stdout || '').trim())) { resolved = name; break; }
  }
  if (!resolved) resolved = knownOpenCodeCliPaths({ env, platform, home })[0] ?? null;
  resolvedByRun.set(run, resolved);
  return resolved;
}

/** Pure: parse `opencode run --format json` stdout -> {response,sessionID}. */
export function parseRun(stdout) {
  let response = '', sessionID = '';
  for (const ln of (stdout || '').split('\n')) {
    const j = safeJson(ln);
    if (j && j.type === 'text' && j.part?.text) { response = j.part.text; sessionID = j.sessionID ?? sessionID; }
  }
  return { response, sessionID };
}

const SERVE_STATUS = {
  // v1 serve session.status
  running: 'running', busy: 'running', idle: 'unknown', done: 'done', completed: 'done', waiting: 'waiting',
  // v2 list rows use idle_outcome instead of status
  succeeded: 'done', interrupted: 'stuck', failed: 'stuck',
};
const RUNNING_FRESH_MS = 120000;

/** Live execution signal from the v2 SSE stream (session.execution.*). The bridge
 *  starts the watcher; observe() only reads this set. */
const runningSessions = new Set();
let watcher = null;
let watcherLive = false;

/** Pure-ish: apply one v2 execution event. started => running; terminal => not running. */
export function applyExecutionEvent(evt) {
  const sid = evt?.data?.sessionID;
  if (!sid) return;
  if (evt.type === 'session.execution.started') runningSessions.add(sid);
  else if (
    evt.type === 'session.execution.succeeded' ||
    evt.type === 'session.execution.failed' ||
    evt.type === 'session.execution.interrupted'
  ) runningSessions.delete(sid);
}

/** Stop only the long-lived watcher; observed execution state is retained for tests
 *  that intentionally inspect it after disconnect. */
export function stopEventWatcher() {
  watcherLive = false;
  if (watcher) watcher.stop();
}

/** Test/lifecycle helper: clear runtime state and stop the watcher. */
export function resetOpenCodeRuntime() {
  runningSessions.clear();
  resolvedByRun = new WeakMap();
  stopEventWatcher();
}

/** Pure: map a serve/API session row to a normalized status.
 *  Priority: live execution (busy > idle / SSE set) > explicit status > last outcome
 *  > fresh-update fallback > unknown (never fabricate running/done).
 *
 *  v2 的 `outcome` 是「上一轮 turn 的结果」，不是当前状态：一个正在跑的长任务
 *  仍然带着 `outcome: "succeeded"`，旧实现因此把所有活跃会话都标成 done（真机
 *  2026-11-25：桌宠看不到正在使用的 opencode 会话）。 */
export function mapServeStatus(s = {}, now = Date.now()) {
  const time = s.time ?? {};
  const busy = typeof time.busy === 'number' ? time.busy : null;
  const idle = typeof time.idle === 'number' ? time.idle : null;
  const updated = typeof time.updated === 'number' ? time.updated : null;
  const activityAt = updated ?? busy ?? idle;
  // v2 只在 turn 开始时写 busy、turn 结束时写 idle：busy 比 idle 新即「执行中」。
  const executing = busy != null && (idle == null || busy > idle);
  if (executing || (s.id && runningSessions.has(s.id))) {
    return settleStaleStatus('running', activityAt, now);
  }
  // waiting/stuck 也是未结算状态：同样的 60 分钟静默期后不再当活动状态展示。
  if (typeof s.status === 'string' && SERVE_STATUS[s.status]) return settleStaleStatus(SERVE_STATUS[s.status], activityAt, now);
  const outcome = s.outcome ?? s.idle_outcome;
  if (typeof outcome === 'string' && SERVE_STATUS[outcome]) return settleStaleStatus(SERVE_STATUS[outcome], activityAt, now);
  if (s.time?.completed || s.completed) return 'done';
  // Fallback only when the SSE watcher is unavailable: a null-outcome row updated
  // recently is *probably* running. With a live watcher, absence from the execution
  // set means not running (no freshness guessing).
  if (!watcherLive && s.outcome == null && updated != null && now - updated < RUNNING_FRESH_MS) return 'running';
  return 'unknown';
}

/** Pure: v2 returns `{data:[...]}`; older versions return a bare array. */
export function parseServePayload(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(rows)) throw new Error('opencode serve: non-array session payload');
  return rows;
}

/** v2 rows nest the working directory under location.directory (real payload:
 *  {"location":{"directory":"F:\\…\\Workflow"}}); older serve rows put it flat.
 *  Reading only s.directory left every opencode session with an empty cwd. */
export function directoryOf(s = {}) {
  const d = s.location?.directory ?? s.directory ?? s.path ?? '';
  return typeof d === 'string' ? d : '';
}

const toRow = (source, now) => (s) => ({
  agent: id, source, session: s.id ?? '', status: mapServeStatus(s, now),
  title: (s.title ?? '').slice(0, 200), lastMessage: '', cwd: directoryOf(s) || undefined,
  // 真实更新时间用于「近 24h 活跃」判定和观察页的相对时间；缺失时由观察层回填轮询时刻。
  updatedAt: typeof s.time?.updated === 'number' ? s.time.updated
    : typeof s.time?.created === 'number' ? s.time.created : null,
});

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

/** Discover the CLI-managed v2 service (dynamic port + password). */
async function discoverService(run) {
  const cmd = await resolveOpenCodeCli(run);
  if (!cmd) return null;
  const url = await run(cmd, ['service', 'status'], { timeout: 5000 });
  if (url.status !== 0) return null;
  const base = (String(url.stdout).match(/https?:\/\/\S+/) || [])[0];
  const pw = await run(cmd, ['service', 'get', 'password'], { timeout: 5000 });
  if (!base || pw.status !== 0) return null;
  const password = String(pw.stdout).trim();
  return password ? { base, password } : null;
}

async function consumeSse(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try { onEvent(JSON.parse(raw)); } catch { /* skip malformed event */ }
    }
  }
}

/** Start a reconnecting SSE watcher for v2 execution events. Returns a stop function.
 *  The bridge calls this; tests and verify-local don't, so short-lived scripts still exit. */
export function startEventWatcher({ run = runCli, fetchImpl = fetch, retryMs = 5000 } = {}) {
  if (watcher) return watcher.stop;
  const state = {
    stopped: false,
    controller: new AbortController(),
  };
  state.stop = () => {
    state.stopped = true;
    state.controller.abort();
    if (watcher === state) watcher = null;
  };
  watcher = state;
  (async () => {
    while (!state.stopped) {
      try {
        const svc = await discoverService(run);
        if (!svc) throw new Error('service discovery failed');
        const auth = 'Basic ' + Buffer.from(`opencode:${svc.password}`).toString('base64');
        const res = await fetchImpl(`${svc.base}/api/event`, {
          headers: { Authorization: auth, Accept: 'text/event-stream' },
          signal: state.controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`event stream ${res.status}`);
        watcherLive = true;
        await consumeSse(res.body, applyExecutionEvent);
      } catch (e) {
        if (state.stopped || e?.name === 'AbortError') break;
      }
      watcherLive = false;
      runningSessions.clear(); // disconnect => don't keep stale "running" until reconnect
      await delay(retryMs, state.controller.signal);
    }
    watcherLive = false;
  })();
  return state.stop;
}

export async function observe({ run = runCli, now = Date.now() } = {}) {
  // v2: the background service uses a dynamic port and a CLI-managed password, so
  // let the CLI perform discovery + auth. ~165ms on a real machine (50 sessions).
  // 命令名按候选解析：桌面版装的是 opencode-cli，且不在 PATH。
  const cmd = await resolveOpenCodeCli(run);
  if (cmd) {
    const r = await run(cmd, ['api', 'session.list'], { timeout: 5000 });
    if (r.status === 0) {
      let payload;
      try { payload = JSON.parse(r.stdout); } catch { throw new Error('opencode api: invalid JSON'); }
      return newestRows('serve-api', payload);
    }
  }
  // v1 fallback: explicit serve on the historical default port, no auth.
  const res = await fetch('http://127.0.0.1:4096/session', { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error(`opencode serve responded ${res.status}`);
  return newestRows('serve-http', await res.json());

  // 先完整映射再按 updatedAt 降序截断：接口给的行并不保证按更新时间排序，旧实现
  // 先 slice(0,5) 会漏掉更新的会话。同一时间戳以 session id 升序作稳定 tiebreak。
  function newestRows(source, payload) {
    return parseServePayload(payload)
      .map(toRow(source, now))
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) || (a.session < b.session ? -1 : a.session > b.session ? 1 : 0))
      .slice(0, OBSERVE_ROW_LIMIT);
  }
}

export async function inject(payload, { run = runCli } = {}) {
  const prompt = `${handoffPackage(payload)}\nDo not use any tools.`;
  const cmd = (await resolveOpenCodeCli(run)) ?? 'opencode';
  // No shell: prompt goes through stdin, never argv/shell.
  const r = await run(cmd, ['run', '--format', 'json'], { input: prompt, timeout: 120000 });
  const p = parseRun(r.stdout || '');
  if (r.status === 0 && p.response) return { ok: true, response: p.response.slice(0, 400), sessionID: p.sessionID };
  return { ok: false, response: '', summary: r.summary ?? '' };
}

export default { id, name, tier, observe, inject, startEventWatcher, stopEventWatcher };
