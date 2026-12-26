// Shared read-only fs helpers for observe adapters.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Read the last n lines of a file with BOUNDED memory: only the tail window
 * (up to maxBytes) is read, never the whole file — jsonl rollouts can be large
 * and observe runs every 5s. ENOENT (file vanished) => []; other errors throw so
 * the source is marked stale. A partial leading line (when starting mid-file) is dropped.
 */
export function tailLines(file, n = 400, maxBytes = 512 * 1024) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let lines = buf.toString('utf8').split('\n');
    if (start > 0) lines = lines.slice(1); // first chunk may be a partial line
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) return [];
    return lines.slice(-n);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}


/**
 * Read the FIRST n lines of a file with BOUNDED memory.
 * Rollout-style jsonl files carry a header record on line 1 (codex session_meta
 * with the session cwd) and the record is never repeated later, so a tail-only
 * window loses it on long sessions.
 *
 * Reads in chunks and stops as soon as n complete lines (newlines) were seen, so a
 * single huge line (codex writes the whole AGENTS.md system prompt as one ~100 KB
 * jsonl record) no longer eats the whole budget and truncates the window to 2 lines.
 * maxBytes is a hard ceiling; a line cut by it is dropped, never returned partial.
 * ENOENT (file vanished) => []; other errors throw (freshness marks the source stale).
 */
export function headLines(file, n = 8, maxBytes = 1024 * 1024) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const cap = Math.max(1, Math.min(size, maxBytes));
    const CHUNK = 64 * 1024;
    const chunks = [];
    let offset = 0;
    let newlines = 0;
    while (offset < cap && newlines < n) {
      const want = Math.min(CHUNK, cap - offset);
      const buf = Buffer.alloc(want);
      const got = fs.readSync(fd, buf, 0, want, offset);
      if (got <= 0) break;
      chunks.push(buf.subarray(0, got));
      for (let i = 0; i < got; i += 1) if (buf[i] === 10) newlines += 1;
      offset += got;
    }
    let lines = Buffer.concat(chunks).toString('utf8').split('\n');
    if (offset < size) lines = lines.slice(0, -1); // trailing line cut by the byte cap
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(0, n);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

/**
 * Directory-entry cache: dir path -> { mtimeMs, files, subdirs, checkedAt }.
 * Unchanged mtime skips readdir only inside a short 2s coalescing window. NTFS can
 * leave directory mtime in the same time slice after file creation, so an immortal
 * mtime-only cache would hide a new session forever; the next 5s poll revalidates.
 * Cached subdirs still drive descent inside that short window. Candidate files
 * are ALWAYS stat-ed below, so content/mtime changes and vanishes remain visible
 * even when no directory mtime moved. Bounded: cleared wholesale past the cap.
 */
const dirCache = new Map();
const DIR_CACHE_MAX = 2000;
const DIR_CACHE_TTL_MS = 2000;
const SOURCE_READ_FAULTS = new Set(['EACCES', 'EPERM', 'EIO', 'EBUSY', 'EMFILE', 'ENFILE']);

/** Corrupt session content may be skipped; real filesystem/I/O failures must reach
 *  freshness.mjs so last-good is marked stale instead of replaced by an empty list. */
export function rethrowReadFault(error) {
  if (SOURCE_READ_FAULTS.has(error?.code)) throw error;
}

/**
 * Walk dir, collect files matching pred, newest-first, up to limit.
 * Base dir missing (ENOENT) => [] (adapter source not installed — legit empty);
 * a real fault (EACCES/ENOTDIR/...) => throw so the source is marked stale, not empty.
 */
export function latestFiles(dir, pred, limit = 20, now = Date.now()) {
  if (dirCache.size > DIR_CACHE_MAX) dirCache.clear();
  const candidates = [];
  const walk = (d) => {
    let st;
    try {
      st = fs.statSync(d);
    } catch (e) {
      dirCache.delete(d);
      if (e.code === 'ENOENT') return; // absent at this level: skip (root absent => [])
      throw e; // EACCES/ENOTDIR/etc => genuine failure, must surface
    }
    const cached = dirCache.get(d);
    const cacheAge = cached ? now - cached.checkedAt : Infinity;
    if (cached && cached.mtimeMs === st.mtimeMs && cacheAge >= 0 && cacheAge < DIR_CACHE_TTL_MS) {
      candidates.push(...cached.files);
      for (const sub of cached.subdirs) walk(sub);
      return;
    }
    let ents;
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    const files = [];
    const subdirs = [];
    for (const en of ents) {
      const p = path.join(d, en.name);
      if (en.isDirectory()) { subdirs.push(p); walk(p); }
      else if (pred(en.name)) { files.push(p); candidates.push(p); }
    }
    dirCache.set(d, { mtimeMs: st.mtimeMs, files, subdirs, checkedAt: now });
  };
  walk(dir);
  const found = [];
  for (const p of candidates) {
    try { found.push({ p, mtime: fs.statSync(p).mtimeMs }); }
    catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
      // Vanished mid-walk: a normal filesystem race, not a fresh empty source.
    }
  }
  // newest-first；mtime 打平时按路径升序 tiebreak——排序必须跨平台确定（CI 的 ext4
  // 与本地 NTFS 的 mtime 粒度不同，靠「恰好打平 + 稳定排序」的断言会抖）。
  return found.sort((a, b) => b.mtime - a.mtime || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0)).slice(0, limit).map((x) => x.p);
}

export function safeJson(line) {
  try { return JSON.parse(line); } catch { return null; }
}

/** 一个 turn 静默超过这么久就当作已中断。长任务（大构建、长命令）通常仍会
 *  周期性写日志；实测 4 天前被杀的 kimi 会话会因为「最后事件是 turn.prompt」
 *  被永久当成 running，必须用真实写入时间兜底。 */
export const RUNNING_STALE_MS = 60 * 60 * 1000;

/** 每个本地来源单轮最多返回的会话数。上限留在共享常量里，避免各适配器再各自写死 5。 */
export const OBSERVE_ROW_LIMIT = 50;

/**
 * 未结算的状态（running / waiting / stuck）只有在最近有写入时才成立。
 * updatedAt 缺失时不做推断（宁可按原状态），
 * 因为「没有时间证据」和「证据表明已中断」是两件事。
 */
export function settleStaleStatus(status, updatedAt, now = Date.now(), staleMs = RUNNING_STALE_MS) {
  if (status !== 'running' && status !== 'waiting' && status !== 'stuck') return status;
  const at = Number(updatedAt);
  if (!Number.isFinite(at) || at <= 0) return status;
  return now - at > staleMs ? 'unknown' : status;
}

export function settleRunningStatus(status, updatedAt, now = Date.now(), staleMs = RUNNING_STALE_MS) {
  return status === 'running' ? settleStaleStatus(status, updatedAt, now, staleMs) : status;
}

/** 文件 mtime（毫秒）；读不到返回 0。观察适配器用它作为会话的最后写入时间。 */
export function mtimeOf(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/** Basename that understands both Windows and POSIX separators. Adapter records can
 *  carry a Windows cwd while the test/CI process runs on POSIX (and vice versa), so
 *  path.basename alone would return the whole string instead of the last segment. */
export function basenameAny(value) {
  return path.posix.basename(String(value ?? '').replace(/\\/g, '/'));
}

// ------------------------------------------------------------ parse memo ----
// Observe runs every 5s over the same files. Reading and parsing an unchanged
// session file again is pure waste, and with the shared row cap at 50 it blocked
// the bridge event loop for seconds per poll (measured 2026-12-25: ~3.1s per poll
// on a real machine, which made the UI time out and show "offline").
// The memo is keyed by file signature (mtime + size), so a changed file is always
// re-read. Values MUST be time-independent: anything derived from `now` (staleness
// settling, freshness fallbacks) has to be applied by the caller outside the memo.
// Callers must not mutate a memoized value — copy small objects into their rows.
const PARSE_CACHE_MAX = 4000;
const parseCache = new Map(); // key -> { signature, value }

/** mtime+size per file; a missing file contributes a stable token so the memo still
 *  applies and is invalidated the moment the file appears. Real stat faults throw
 *  (the caller's source must be marked stale, not silently emptied). */
export function statSignature(files) {
  const parts = [];
  for (const file of files) {
    try {
      const st = fs.statSync(file);
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
      parts.push('missing');
    }
  }
  return parts.join('|');
}

/** Memoize a synchronous, time-independent parse. A throwing compute caches nothing. */
export function memoParse(key, signature, compute) {
  const hit = parseCache.get(key);
  if (hit && hit.signature === signature) return hit.value;
  const value = compute();
  if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
  parseCache.set(key, { signature, value });
  return value;
}

/** Async variant for the sqlite adapters (temp copy + queries). No in-flight dedupe:
 *  the bridge never runs two polls at once. */
export async function memoParseAsync(key, signature, compute) {
  const hit = parseCache.get(key);
  if (hit && hit.signature === signature) return hit.value;
  const value = await compute();
  if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
  parseCache.set(key, { signature, value });
  return value;
}

/** Memoize a parse of one file. */
export function cachedParse(file, compute) {
  return memoParse(file, statSignature([file]), compute);
}

/** Test/lifecycle hook: forget every memoized parse. */
export function clearParseCache() {
  parseCache.clear();
  walkCache.clear();
}

// ------------------------------------------------------- activity time ----
// Adapters used the file mtime as "last activity". Backup/sync tools rewrite mtime
// (measured 2026-12-26: 39 Claude session files shared two identical mtimes), which
// made a live turn look stale (running downgraded to unknown) or a dead turn look
// fresh. Session records carry their own timestamps, so those win when present.

/** One record's own timestamp in ms: ISO string or epoch number; 0 when absent or unparseable. */
export function recordTime(record) {
  const raw = record?.timestamp ?? record?.time;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === 'string' && raw) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/**
 * Last activity of one session file: the newest record timestamp when the records
 * carry one, otherwise the file mtime. A record timestamp more than a minute in the
 * future is treated as bogus (clock skew) so it can never freeze a session as running.
 */
export function activityTime(recordTs, mtimeMs, now = Date.now()) {
  const ts = Number(recordTs);
  if (Number.isFinite(ts) && ts > 0 && ts <= now + 60_000) return ts;
  return Number(mtimeMs) || 0;
}

// ------------------------------------------------------- walk throttle ----
// latestFiles stats every candidate to sort by mtime. On a large session tree that
// walk alone can cost most of a poll (kimi-code v2 on this machine: ~640 state.json
// across 68 directories, ~0.8s of stats per walk), so the file list is reused for
// minIntervalMs. Trade-off: a new session can appear up to minIntervalMs late
// instead of one poll late. Per-file parsing still revalidates on every poll.
const walkCache = new Map(); // dir -> { at, files }

/** latestFiles with a per-directory minimum interval between full walks. */
export function latestFilesThrottled(dir, pred, limit = 20, now = Date.now(), minIntervalMs = 10_000) {
  const hit = walkCache.get(dir);
  if (hit && now - hit.at < minIntervalMs) return hit.files;
  const files = latestFiles(dir, pred, limit, now);
  walkCache.set(dir, { at: now, files });
  return files;
}
