// DeepSeek Harness adapter — observe: ~/.dsh/sessions/<workspaceSlug>/<sessionId>/session.v4.jsonl.zstd
// (multi-frame zstd, one event per frame). inject: dsh CLI exists but headless syntax is
// UNVERIFIED => tier observe-only (clipboard relay), see docs/agent-会话存储勘察.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { latestFiles, rethrowReadFault, settleStaleStatus, cachedParse, recordTime, activityTime, OBSERVE_ROW_LIMIT } from './shared.mjs';

export const id = 'dsh';
export const name = 'DeepSeek Harness';
export const tier = 'observe-only';

/** Zstd frame magic (little-endian 0xFD2FB528). */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** Decode a multi-frame session.v4.jsonl.zstd: every frame is one JSON event line.
 *
 *  Node's zstd decompressor stops after the first frame when a whole concatenated
 *  buffer is fed at once (verified on Node 24.18: both `zstdDecompressSync(buf)` and
 *  `createZstdDecompress().end(buf)` silently drop later frames), so split on the
 *  frame magic and decompress each frame separately. If a magic sequence occurs
 *  inside a compressed payload, that candidate segment fails to decode and is
 *  folded into the next one; a bogus leading magic is skipped. Corrupt frames are
 *  ignored without failing the whole file (freshness contract). */
export function decodeDshEvents(buf) {
  const offsets = [];
  for (let i = buf.indexOf(ZSTD_MAGIC); i !== -1; i = buf.indexOf(ZSTD_MAGIC, i + ZSTD_MAGIC.length)) offsets.push(i);

  const events = [];
  let i = 0;
  while (i < offsets.length) {
    let text = null;
    let consumedTo = i;
    for (let j = i + 1; j <= offsets.length; j++) {
      const end = j < offsets.length ? offsets[j] : buf.length;
      try { text = zlib.zstdDecompressSync(buf.subarray(offsets[i], end)).toString('utf8'); consumedTo = j; break; }
      catch { /* truncated by a bogus boundary — extend and retry */ }
    }
    if (text === null) { i++; continue; } // no frame starts here (bogus magic)
    for (const ln of text.split('\n')) {
      if (!ln.trim()) continue;
      try { events.push(JSON.parse(ln)); } catch { /* skip malformed line */ }
    }
    i = consumedTo;
  }
  return events;
}

/**
 * Pure: derive status/title/lastMessage from the ordered event list.
 * Contract (勘察实测): turn/start 未闭合 => running；turn/end reason.kind=completed => done、
 * interrupted => stuck；未决 approval/asked => waiting（优先级最高，等拍板）；
 * 无任何回合信号 => unknown（绝不编造）。
 */
export function parseDshEvents(events, _now = Date.now()) {
  let status = 'unknown', lastMessage = '', title = '', turn = '', session = '', cwd = '';
  let pendingApproval = false;
  let approval = null;
  let lastTs = 0;
  for (const e of events) {
    // 每个事件自带 time（epoch ms）：比文件 mtime 更可信（mtime 会被备份/同步工具改写）。
    const ts = recordTime(e);
    if (ts > lastTs) lastTs = ts;
    const t = e?.type;
    if (t === 'session/title') title = e.data?.title ?? title;
    // session 头事件是扁平的 {"type":"session","version":4,"id","cwd"}（不是 data 包裹）；
    // 曾按 e.data 取值，线上 5/5 会话 cwd 全空。仍兼容旧的 data 结构。
    else if (t === 'session') { session = e.id ?? e.data?.id ?? session; cwd = e.cwd ?? e.data?.cwd ?? cwd; }
    else if (t === 'turn/start') { turn = e.data?.turn ?? turn; status = 'running'; }
    else if (t === 'turn/end') {
      const kind = e.data?.reason?.kind;
      status = kind === 'completed' ? 'done' : (kind === 'interrupted' ? 'stuck' : 'unknown');
    }
    else if (t === 'approval/asked') { pendingApproval = true; approval = { id: String(e.data?.id ?? ''), toolName: String(e.data?.toolName ?? '') }; }
    else if (t === 'approval/decided') { pendingApproval = false; approval = null; }
    else if (t === 'assistant/message') {
      const c = e.data?.message?.content;
      if (Array.isArray(c)) { const txt = c.find((x) => x.type === 'text'); if (txt?.text) lastMessage = txt.text; }
    }
  }
  if (pendingApproval) status = 'waiting';
  return { status, lastMessage, title, turn, session, cwd, approval: pendingApproval ? approval : null, lastTs };
}

/** Observe newest sessions (shared row cap). Injectable home for tests. Throws on real faults. */
export async function observe({ home = process.env.PETDECK_OBSERVE_HOME || os.homedir(), now = Date.now() } = {}) {
  const dir = path.join(home, '.dsh', 'sessions');
  const files = latestFiles(dir, (n) => n === 'session.v4.jsonl.zstd', OBSERVE_ROW_LIMIT);
  const out = [];
  for (const f of files) {
    // zstd 整文件解码是本机最贵的单个来源（实测 50 个文件约 1.4s/轮）。未变化的文件
    // 复用上轮解析结果（mtime+size 签名），只保留派生后的小对象，不缓存解码事件。
    const parsed = cachedParse(f, () => {
      let buf, st;
      try { buf = fs.readFileSync(f); st = fs.statSync(f); }
      catch (error) { rethrowReadFault(error); return null; }
      let events;
      try { events = decodeDshEvents(buf); }
      catch { return null; } // 单文件损坏只跳过该会话，不让整个适配器故障（freshness 契约保留）
      return { r: parseDshEvents(events, now), mtimeMs: st.mtimeMs };
    });
    if (!parsed) continue;
    const { r, mtimeMs } = parsed;
    if (r.status === 'unknown' && !r.lastMessage && !r.title) continue;
    // 事件自带时间优先于文件 mtime（备份/同步工具会改写 mtime）。
    const updatedAt = activityTime(r.lastTs, mtimeMs, now);
    // approval/asked 是 dsh 的真实等待证据；桥接层只认带证据的 waiting。
    const status = settleStaleStatus(r.status, updatedAt, now);
    const notify = status === 'waiting' && r.approval
      ? { message: `等待批准：${r.approval.toolName || '工具调用'}`, type: 'approval', at: updatedAt }
      : undefined;
    out.push({ agent: id, source: 'dsh-zstd', session: r.session || path.basename(path.dirname(f)), title: r.title, status, lastMessage: r.lastMessage.slice(0, 200), turn: r.turn, cwd: r.cwd, path: f, updatedAt, notify });
  }
  return out;
}

export function inject() {
  // Headless inject syntax unverified on real CLI => never pretend; always clipboard.
  return { ok: false, response: '' };
}

export default { id, name, tier, observe, inject };
