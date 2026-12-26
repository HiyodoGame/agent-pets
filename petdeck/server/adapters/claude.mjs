// Claude adapter — observe: ~/.claude/projects/<slug>/*.jsonl (read-only).
// inject: claude -p --output-format stream-json (headless).
import os from 'node:os';
import path from 'node:path';
import { runCli, guardDash } from './exec.mjs';
import { tailLines, latestFiles, safeJson, mtimeOf, settleStaleStatus, cachedParse, recordTime, activityTime, OBSERVE_ROW_LIMIT } from './shared.mjs';
import { handoffPackage } from '../tiers.mjs';
import { computeUsageWindow } from '../usage-window.mjs';

export const id = 'claude';
export const name = 'Claude';
export const tier = 'full';

/** Pure: parse claude project jsonl lines -> {status,lastMessage,cwd,tokens,usageMarks}.
 *  Status is derived from an explicit terminal signal; absence never claims 'done'.
 *  tokens = 观察窗口内 assistant usage 的聚合（input/output/cacheRead），非会话全历史。
 *  usageMarks = 带时间戳的逐条 usage（供账户级 5h 窗口计算）；缺 timestamp 的 usage 不产生 mark。 */
/** 非用户提问的 user 行（实测出现的噪声来源）：图片占位、hook 反馈、命令回显、
 *  以及 Claude 跨会话消息（`Another Claude session sent a message: <cross-session-message…`）。
 *  后者曾是弹窗标题：桌宠卡片把整段 XML 协议文本当成会话名显示。 */
const NON_PROMPT_PREFIXES = [
  '[Image:', 'Stop hook feedback:', '<command-', '<local-command', '<system-reminder', 'Caveat:', 'API Error',
  'Another Claude session sent a message:', '<cross-session-message',
];

function looksLikePrompt(text) {
  const t = String(text ?? '').trimStart();
  return t.length > 0 && !NON_PROMPT_PREFIXES.some((p) => t.startsWith(p));
}

export function parseClaude(lines) {
  let status = 'unknown', lastMessage = '', cwd = '', title = '';
  let lastTs = 0;
  const tokens = { input: 0, output: 0, cacheRead: 0 };
  const usageMarks = [];
  for (const ln of lines) {
    const j = safeJson(ln);
    if (!j) continue;
    // 记录自带时间戳优先于文件 mtime（备份/同步工具会改写 mtime）。
    const ts = recordTime(j);
    if (ts > lastTs) lastTs = ts;
    cwd = j.cwd ?? cwd;
    if (j.type === 'assistant') {
      const stop = j.message?.stop_reason;
      status = (stop === 'end_turn' || stop === 'stop_sequence') ? 'done' : 'running';
      const c = j.message?.content;
      if (Array.isArray(c)) { const txt = c.find((x) => x.type === 'text'); if (txt) lastMessage = txt.text; }
      const u = j.message?.usage;
      if (u) {
        tokens.input += u.input_tokens ?? 0;
        tokens.output += u.output_tokens ?? 0;
        tokens.cacheRead += u.cache_read_input_tokens ?? 0;
        if (typeof j.timestamp === 'string' && !Number.isNaN(Date.parse(j.timestamp))) {
          usageMarks.push({ ts: j.timestamp, tokens: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 } });
        }
      }
    } else if (j.type === 'ai-title') {
      // CLI 自己生成的会话标题（真机 2.1.312 存在，实测每会话数条、后者更准）。
      if (typeof j.aiTitle === 'string' && j.aiTitle.trim()) title = j.aiTitle.trim();
    } else if (j.type === 'user') {
      // 只有 string content 才是真实用户输入；tool_result 等数组内容不改变状态。
      // 用户发消息只说明对方在等回复，不是「等用户拍板」；等待必须由真实未配对 ask
      // 或显式 notify 证明（observe 层负责）。
      if (typeof j.message?.content === 'string') {
        status = 'running';
        // 首个像样的用户提问才是兜底标题（图片占位/hook 反馈不是提问）。
        if (!title && looksLikePrompt(j.message.content)) title = j.message.content;
      }
    } else if (j.type === 'result') {
      status = j.is_error ? 'stuck' : 'done';
    }
  }
  return { status, lastMessage, cwd, title, tokens, usageMarks, lastTs };
}

/** Pure: the newest AskUserQuestion tool_use that has no tool_result yet.
 *  Claude 的「询问」是终端里的一个工具调用，jsonl 里留有完整的问题与选项；
 *  用户答复后才会出现对应 tool_result。未配对 = 正在等用户回答。
 *  只解析 AskUserQuestion（ExitPlanMode 的 input.plan 是长文本，不是选择题）。 */
export function parsePendingAsk(lines) {
  const uses = [];
  const answered = new Set();
  for (const ln of lines) {
    const j = safeJson(ln);
    const content = j?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'tool_use' && part.name === 'AskUserQuestion' && part.id) uses.push(part);
      else if (part?.type === 'tool_result' && part.tool_use_id) answered.add(part.tool_use_id);
    }
  }
  for (let i = uses.length - 1; i >= 0; i -= 1) {
    const use = uses[i];
    if (answered.has(use.id)) continue;
    const questions = Array.isArray(use.input?.questions) ? use.input.questions : [];
    const parsed = questions
      .filter((q) => q && typeof q.question === 'string')
      .map((q) => ({
        question: q.question,
        header: typeof q.header === 'string' ? q.header : '',
        multiSelect: q.multiSelect === true,
        options: Array.isArray(q.options)
          ? q.options.filter((o) => o && typeof o.label === 'string')
            .map((o) => ({ label: o.label, description: typeof o.description === 'string' ? o.description : '' }))
          : [],
      }));
    if (!parsed.length) continue;
    return { toolUseId: use.id, questions: parsed };
  }
  return null;
}

/** Claude 的 Notification hook 事件文件（权限确认/空闲等待）。
 *  路径规则与 runtime/db.mjs 的 resolveDataDir 保持一致；避免 adapter 依赖 sqlite 模块。 */
export function hookEventsFile(env = process.env) {
  if (env.PETDECK_HOOK_EVENTS) return env.PETDECK_HOOK_EVENTS;
  const dir = env.PETDECK_DATA_DIR
    || (process.platform === 'win32'
      ? path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'PetDeck')
      : path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'petdeck'));
  return path.join(dir, 'claude-hook-events.jsonl');
}

/** Pure: newest Notification per session, ignoring events older than maxAgeMs.
 *  同一会话多次通知只保留最后一条，避免旧的权限提示长期挂在桌宠上。 */
export function parseHookEvents(lines, now = Date.now(), maxAgeMs = 30 * 60 * 1000) {
  const bySession = new Map();
  for (const ln of lines) {
    const j = safeJson(ln);
    if (!j || typeof j.session_id !== 'string' || !j.session_id) continue;
    const ts = Number(j.ts) || 0;
    if (!ts || now - ts > maxAgeMs) continue;
    bySession.set(j.session_id, {
      message: String(j.message ?? '').slice(0, 300),
      type: String(j.notification_type ?? ''),
      at: ts,
    });
  }
  return bySession;
}

export function observe(now = Date.now()) {
  const home = process.env.PETDECK_OBSERVE_HOME || os.homedir();
  const dir = path.join(home, '.claude', 'projects');
  const files = latestFiles(dir, (n) => n.endsWith('.jsonl'), OBSERVE_ROW_LIMIT);
  const hooks = parseHookEvents(tailLines(hookEventsFile(), 200), now);
  const out = [];
  const marks = [];
  for (const f of files) {
    // 用量为观察窗口（尾部 N 行）内的聚合值，不是会话全历史——UI 需据此标注。
    // 一个文件只读一次尾部窗口，状态与未配对 ask 从同一批行得出；未变化的文件
    // 直接复用上轮解析结果（mtime+size 签名），不再重复读盘与 JSON.parse。
    const parsed = cachedParse(f, () => {
      const lines = tailLines(f, 600);
      return { r: parseClaude(lines.slice(-400)), ask: parsePendingAsk(lines) };
    });
    const { r, ask } = parsed;
    marks.push(...r.usageMarks);
    if (r.status === 'unknown' && !r.lastMessage) continue;
    // 文件 mtime 只是兜底：备份/同步工具会改写它（本机 39 个会话文件共用两个相同 mtime），
    // 记录自带时间戳才是真实活动时间。
    const updatedAt = activityTime(r.lastTs, mtimeOf(f), now);
    // Notification hook 是权限确认/空闲等待的唯一可靠信号：jsonl 里看不到它。
    const notify = hooks.get(path.basename(f, '.jsonl'));
    // 显式 notify 可能比文件 mtime 新；等待证据的有效期按两者中较新的时间算。
    const waitingAt = Math.max(updatedAt || 0, Number(notify?.at) || 0);
    let status = settleStaleStatus(r.status, updatedAt, now);
    let askRow = ask ?? undefined;
    let notifyRow = notify ?? undefined;
    if (ask || notify) {
      status = settleStaleStatus('waiting', waitingAt, now);
      if (status !== 'waiting') {
        // 过期的等待证据不能再驱动「等拍板」、待处理计数或提问卡片。
        askRow = undefined;
        notifyRow = undefined;
      }
    }
    out.push({
      agent: id, source: 'projects-jsonl', session: path.basename(f),
      status,
      title: r.title.slice(0, 200), lastMessage: r.lastMessage.slice(0, 200), cwd: r.cwd,
      tokens: { ...r.tokens }, updatedAt: updatedAt || null,
      ask: askRow, notify: notifyRow,
    });
  }
  // 5h 窗口是账户级的（订阅限额不分会话）：跨全部扫描文件聚合，同一份结果挂到每行 claude 会话。
  const usageWindow = computeUsageWindow(marks, now);
  for (const row of out) row.usageWindow = usageWindow;
  return out;
}

/** Pure: extract the final assistant text from `claude -p --verbose --output-format stream-json`
 *  stdout (system init / assistant / result events). Falls back to `result.result`. */
export function parseStreamResponse(stdout) {
  let text = '';
  for (const ln of (stdout || '').split('\n')) {
    const j = safeJson(ln);
    if (!j) continue;
    if (j.type === 'assistant') {
      const c = j.message?.content;
      if (Array.isArray(c)) { const t = c.find((x) => x.type === 'text'); if (t?.text) text = t.text; }
    } else if (j.type === 'result' && typeof j.result === 'string' && j.result) {
      text = j.result;
    }
  }
  return text;
}

export async function inject(payload, { run = runCli } = {}) {
  const prompt = `${handoffPackage(payload)}\nDo not use any tools.`;
  // No shell: prompt rides as a literal argv element (leading-dash guarded).
  // Claude CLI ≥2.1 要求 --print 与 --output-format stream-json 同时显式带 --verbose，
  // 否则直接 exit 1（真机 2.1.312 实测）。
  const r = await run('claude', ['-p', '--verbose', '--output-format', 'stream-json', guardDash(prompt)], { timeout: 60000 });
  const response = parseStreamResponse(r.stdout);
  if (r.status === 0 && response) return { ok: true, response: response.slice(0, 400), sessionID: '' };
  return { ok: false, response: '', summary: r.summary ?? '' };
}

export default { id, name, tier, observe, inject };
