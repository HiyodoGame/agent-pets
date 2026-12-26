// Cursor adapter — observe: ~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl
// (read-only). Each line is {role:'user'|'assistant', message:{content:[...]}} and the last
// line of a turn is {type:'turn_ended', status:'success'|'error'}. inject: Cursor 3.29.15
// exposes no wired headless subcommand (agent/desktop are not dispatched to the CLI entry
// and no standalone cursor-agent binary is installed) => tier observe-only (clipboard).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latestFiles, rethrowReadFault, safeJson, settleStaleStatus, cachedParse, recordTime, activityTime, OBSERVE_ROW_LIMIT } from './shared.mjs';

export const id = 'cursor';
export const name = 'Cursor';
export const tier = 'observe-only';

/** A transcript without a terminal line is only "running" while it is freshly written;
 *  older incomplete files stay unknown (a crashed session must not look active). */
const RUNNING_FRESH_MS = 120000;

/** 真实首条 user 文本是 <timestamp>…</timestamp> + <user_query>…</user_query> 包装（实测 5/5），
 *  直接当标题会变成「<timestamp>Friday, Oct 2, 2026, 9:07 PM …」。拆掉包装只留用户问题。 */
export function cleanUserText(text) {
  let t = String(text ?? '')
  t = t.replace(/<timestamp>[\s\S]*?<\/timestamp>/g, '')
  const m = t.match(/<user_query>([\s\S]*?)<\/user_query>/)
  if (m) t = m[1]
  return t.replace(/<[^>]+>/g, ' ').trim()
}

/** Cursor 把工程目录压成 <盘符小写>-a-b-c（'\\' ':' '_' 全变 '-'），无法无损还原；
 *  显示名取尾部两段（AIAPPPlan/TalkProject），分组键仍用原始 slug 保持稳定。 */
export function humanizeProject(slug) {
  const raw = String(slug ?? '').trim()
  if (!raw) return ''
  const parts = raw.replace(/^[a-z]-/, '').split('-').filter(Boolean)
  return parts.slice(-2).join('/') || raw
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('');
  }
  return '';
}

/** Time-independent scan of a Cursor transcript: raw turn signals only. Status needs
 *  `now` (freshness), so it is derived separately — see cursorStatus. */
export function scanCursorTranscript(lines) {
  let terminal = null;
  let lastRole = '';
  let firstUser = '';
  let lastAssistant = '';
  let lastTs = 0;
  for (const ln of lines) {
    const j = safeJson(ln);
    if (!j) continue;
    // 记录自带时间戳时优先于文件 mtime（mtime 会被备份/同步工具改写）；没有则回退 mtime。
    const ts = recordTime(j);
    if (ts > lastTs) lastTs = ts;
    if (j.type === 'turn_ended') { terminal = j.status ?? 'unknown'; continue; }
    if (j.role === 'user') {
      terminal = null; // a new turn is in progress
      lastRole = 'user';
      const text = extractText(j.message?.content ?? j.message);
      if (text && !firstUser) firstUser = cleanUserText(text);
    } else if (j.role === 'assistant') {
      lastRole = 'assistant';
      const text = extractText(j.message?.content ?? j.message);
      if (text) lastAssistant = text;
    }
  }
  return { terminal, lastRole, lastMessage: lastAssistant, firstUserMessage: firstUser, lastTs };
}

/** Status from raw signals: turn_ended.status=success => done; error/aborted/interrupted
 *  => stuck; no terminal + fresh mtime => running; otherwise unknown. */
export function cursorStatus(raw, mtimeMs, now = Date.now()) {
  if (raw.terminal === 'success') return 'done';
  if (raw.terminal === 'error' || raw.terminal === 'aborted' || raw.terminal === 'interrupted') return 'stuck';
  if (raw.terminal == null && raw.lastRole && now - mtimeMs < RUNNING_FRESH_MS) return 'running';
  return 'unknown';
}

/** Pure: parse a Cursor agent transcript JSONL (scan + status in one call). */
export function parseCursorTranscript(lines, { mtimeMs = Date.now(), now = Date.now() } = {}) {
  const raw = scanCursorTranscript(lines);
  return { status: cursorStatus(raw, mtimeMs, now), lastMessage: raw.lastMessage, firstUserMessage: raw.firstUserMessage };
}

/** Observe the newest top-level agent transcripts (shared row cap). Subagent transcripts are
 *  implementation details and are skipped. Missing root => [] (source simply absent). */
export async function observe({ home = process.env.PETDECK_OBSERVE_HOME || os.homedir(), now = Date.now() } = {}) {
  const root = path.join(home, '.cursor', 'projects');
  const files = latestFiles(root, (n) => n.endsWith('.jsonl'), 500);
  const out = [];
  for (const f of files) {
    const parts = f.split(path.sep);
    const at = parts.lastIndexOf('agent-transcripts');
    // Keep only <project>/agent-transcripts/<id>/<id>.jsonl (excludes .../subagents/...).
    if (at === -1 || at !== parts.length - 3) continue;
    const session = parts[at + 1];
    if (session !== path.basename(f, '.jsonl')) continue;
    // 未变化的文件复用上轮扫描结果（mtime+size 签名）；状态在 memo 外按 now 判定。
    const parsed = cachedParse(f, () => {
      let lines, st;
      try {
        st = fs.statSync(f);
        lines = fs.readFileSync(f, 'utf8').split('\n');
      } catch (error) { rethrowReadFault(error); return null; }
      return { raw: scanCursorTranscript(lines), mtimeMs: st.mtimeMs };
    });
    if (!parsed) continue;
    const { raw, mtimeMs } = parsed;
    const updatedAt = activityTime(raw.lastTs, mtimeMs, now);
    const status = cursorStatus(raw, updatedAt, now);
    if (status === 'unknown' && !raw.lastMessage) continue;
    const project = parts[at - 1] ?? '';
    out.push({
      agent: id, source: 'cursor-transcript-jsonl', session,
      title: raw.firstUserMessage, projectId: project, projectName: humanizeProject(project),
      // 失败/中断的回合同样会过期：60 分钟无写入的 stuck 不再永久挂着待处理。
      status: settleStaleStatus(status, updatedAt, now), lastMessage: raw.lastMessage.slice(0, 200), turn: '',
      path: f, updatedAt,
    });
    if (out.length >= OBSERVE_ROW_LIMIT) break;
  }
  return out;
}

export function inject() {
  // No verified headless inject syntax for Cursor => never pretend; always clipboard.
  return { ok: false, response: '' };
}

export default { id, name, tier, observe, inject };
