// Gemini CLI adapter — observe: ~/.gemini/tmp/<projectShortId>/chats/session-*.jsonl
// (read-only, plus legacy single-object .json sessions).
// Format verified against google-gemini/gemini-cli source (chatRecordingTypes.ts /
// chatRecordingService.ts / storage.ts, 2026-11-16):
//   - metadata line: {sessionId, projectHash, startTime, lastUpdated, kind?, summary?}
//   - message line:  {id, timestamp, content, type: user|gemini|info|error|warning, tokens?}
//   - patch/rewind records: {$set|$patch|$rewindTo}
// There is no explicit turn-end record => infer from the last conversational message
// (user => running, gemini => done, error => stuck), ignoring info/warning.
// inject: no verified headless syntax => tier observe-only (clipboard).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latestFiles, rethrowReadFault, safeJson, settleStaleStatus, cachedParse, recordTime, activityTime, OBSERVE_ROW_LIMIT } from './shared.mjs';

export const id = 'gemini';
export const name = 'Gemini CLI';
export const tier = 'observe-only';

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && typeof p === 'object' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('');
  }
  return '';
}

/** Legacy sessions are one JSON object with a `messages` array; JSONL is one record
 *  per line. Accept both. */
function readRecords(text) {
  try {
    const whole = JSON.parse(text);
    if (whole && typeof whole === 'object' && Array.isArray(whole.messages)) return [whole, ...whole.messages];
  } catch { /* not a single JSON document */ }
  return text.split('\n').map(safeJson).filter(Boolean);
}

/** Pure: parse a Gemini CLI session file. Returns status/title/lastMessage/tokens. */
export function parseGeminiSession(text) {
  const meta = {};
  const messages = [];
  let lastTs = 0;
  for (const j of readRecords(text)) {
    // 消息记录自带 timestamp：比文件 mtime 更可信（mtime 会被备份/同步工具改写）。
    const ts = recordTime(j);
    if (ts > lastTs) lastTs = ts;
    if (j.$set && typeof j.$set === 'object') { Object.assign(meta, j.$set); continue; }
    if (j.$patch || j.$rewindTo) continue;
    if (j.id && !j.$patch) messages.push(j);
    else if (j.sessionId) Object.assign(meta, j); // initial metadata line
  }

  let status = 'unknown';
  let lastMessage = '';
  let firstUser = '';
  let tokens = null;
  for (const m of messages) {
    const text = extractText(m.content);
    if (m.type === 'user') {
      status = 'running';
      if (text && !firstUser) firstUser = text;
    } else if (m.type === 'gemini') {
      status = 'done';
      if (text) lastMessage = text;
      if (m.tokens) tokens = {
        input: m.tokens.input ?? 0,
        output: m.tokens.output ?? 0,
        cacheRead: m.tokens.cached ?? 0,
        total: m.tokens.total ?? 0,
      };
    } else if (m.type === 'error') {
      status = 'stuck';
    }
    // info / warning don't change the conversational state.
  }

  const title = (typeof meta.summary === 'string' && meta.summary.trim()) || firstUser;
  return { status, title, lastMessage, tokens, session: meta.sessionId ?? '', kind: meta.kind ?? '', lastTs };
}

/** Observe the newest main-agent sessions (shared row cap). Missing root => [] (source absent). */
export async function observe({ home = process.env.PETDECK_OBSERVE_HOME || os.homedir(), now = Date.now() } = {}) {
  const root = path.join(home, '.gemini', 'tmp');
  const files = latestFiles(root, (n) => n.startsWith('session-') && (n.endsWith('.jsonl') || n.endsWith('.json')), 500);
  const out = [];
  for (const f of files) {
    if (path.basename(path.dirname(f)) !== 'chats') continue; // only <project>/chats/<file>
    // 未变化的文件复用上轮解析结果（mtime+size 签名）；状态在 memo 外按 now 判定。
    const parsed = cachedParse(f, () => {
      let text, st;
      try { text = fs.readFileSync(f, 'utf8'); st = fs.statSync(f); }
      catch (error) { rethrowReadFault(error); return null; }
      return { r: parseGeminiSession(text), mtimeMs: st.mtimeMs };
    });
    if (!parsed) continue;
    const { r, mtimeMs } = parsed;
    if (r.kind === 'subagent') continue;
    if (r.status === 'unknown' && !r.lastMessage && !r.title) continue;
    const project = path.basename(path.dirname(path.dirname(f)));
    const updatedAt = activityTime(r.lastTs, mtimeMs, now);
    // 没有显式回合结束事件，running 只能靠最近写入证明；静默超时后不再冒称运行中。
    const row = {
      agent: id, source: 'gemini-session-jsonl',
      session: r.session || path.basename(f).replace(/\.jsonl?$/, ''),
      title: r.title.slice(0, 200), projectId: project, projectName: project,
      status: settleStaleStatus(r.status, updatedAt, now), lastMessage: r.lastMessage.slice(0, 200), turn: '',
      path: f, updatedAt,
    };
    if (r.tokens) row.tokens = { ...r.tokens };
    out.push(row);
    if (out.length >= OBSERVE_ROW_LIMIT) break;
  }
  return out;
}

export function inject() {
  // No verified headless inject syntax for Gemini CLI => never pretend; always clipboard.
  return { ok: false, response: '' };
}

export default { id, name, tier, observe, inject };
