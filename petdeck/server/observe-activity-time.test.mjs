// Last-activity time must come from the session records, not the file mtime.
// 2026-12-26 real-machine finding: 39 Claude session files shared two identical
// mtimes (a backup/sync tool rewrote them), so a live turn looked stale and was
// downgraded to unknown, and a dead turn could look fresh.
// Run: node --test server/observe-activity-time.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { activityTime, clearParseCache, recordTime } from './adapters/shared.mjs';
import { observe as claudeObserve } from './adapters/claude.mjs';
import { observe as codexObserve } from './adapters/codex.mjs';
import { observe as dshObserve } from './adapters/dsh.mjs';
import { observe as kimiObserve } from './adapters/kimi-code.mjs';
import { observe as geminiObserve } from './adapters/gemini.mjs';
import { observe as cursorObserve } from './adapters/cursor.mjs';

const HOUR = 3600_000;
const NOW = Date.now();
const FRESH = NOW - 60_000; // one minute ago
const STALE = NOW - 4 * 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

function tmp(prefix) {
  clearParseCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

function write(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}

function touch(file, ms) {
  const sec = ms / 1000;
  fs.utimesSync(file, sec, sec);
}

function withHome(home, fn) {
  const previous = process.env.PETDECK_OBSERVE_HOME;
  process.env.PETDECK_OBSERVE_HOME = home;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.PETDECK_OBSERVE_HOME;
    else process.env.PETDECK_OBSERVE_HOME = previous;
  }
}

test('recordTime: ISO string, epoch number, absent and garbage', () => {
  assert.equal(recordTime({ timestamp: iso(FRESH) }), FRESH);
  assert.equal(recordTime({ time: FRESH }), FRESH);
  assert.equal(recordTime({ timestamp: 'not a date' }), 0);
  assert.equal(recordTime({}), 0);
  assert.equal(recordTime(null), 0);
  assert.equal(recordTime({ timestamp: Number.NaN }), 0);
});

test('activityTime: record time wins; bogus future time and missing record fall back to mtime', () => {
  assert.equal(activityTime(FRESH, STALE, NOW), FRESH, 'a rewritten mtime must not hide recent activity');
  assert.equal(activityTime(STALE, FRESH, NOW), STALE, 'a rewritten mtime must not keep a dead turn alive');
  assert.equal(activityTime(NOW + 10 * 60_000, STALE, NOW), STALE, 'a future timestamp is bogus');
  assert.equal(activityTime(0, STALE, NOW), STALE);
  assert.equal(activityTime(undefined, 0, NOW), 0);
});

// --- claude ------------------------------------------------------------------
function claudeHome(prefix, { recordAt, mtimeAt }) {
  const home = tmp(prefix);
  const file = path.join(home, '.claude', 'projects', 'proj', 'a.jsonl');
  write(file, [
    { type: 'user', cwd: 'F:/Work', timestamp: iso(recordAt), message: { content: '修一下登录页' } },
  ]);
  touch(file, mtimeAt);
  return home;
}

test('claude: a live turn survives a rewritten (old) mtime', (t) => {
  const home = claudeHome('petdeck-act-claude-live-', { recordAt: FRESH, mtimeAt: STALE });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const rows = withHome(home, () => claudeObserve(NOW));
  assert.equal(rows[0].status, 'running');
  assert.equal(rows[0].updatedAt, FRESH);
});

test('claude: a dead turn is not resurrected by a rewritten (fresh) mtime', (t) => {
  const home = claudeHome('petdeck-act-claude-dead-', { recordAt: STALE, mtimeAt: FRESH });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const rows = withHome(home, () => claudeObserve(NOW));
  assert.equal(rows[0].status, 'unknown');
  assert.equal(rows[0].updatedAt, STALE);
});

test('claude: records without timestamps still fall back to mtime', (t) => {
  const home = tmp('petdeck-act-claude-nomtime-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.claude', 'projects', 'proj', 'a.jsonl');
  write(file, [{ type: 'user', cwd: 'F:/Work', message: { content: '继续' } }]);
  touch(file, STALE);
  assert.equal(withHome(home, () => claudeObserve(NOW))[0].status, 'unknown');
  touch(file, FRESH);
  clearParseCache();
  assert.equal(withHome(home, () => claudeObserve(NOW))[0].status, 'running');
});

// --- codex -------------------------------------------------------------------
function codexHome(prefix, { recordAt, mtimeAt }) {
  const home = tmp(prefix);
  const file = path.join(home, '.codex', 'sessions', 'rollout-1.jsonl');
  write(file, [
    { timestamp: iso(recordAt - 1000), type: 'session_meta', payload: { cwd: 'F:/Work' } },
    { timestamp: iso(recordAt), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
  ]);
  touch(file, mtimeAt);
  return home;
}

test('codex: record timestamp decides, not mtime', (t) => {
  const live = codexHome('petdeck-act-codex-live-', { recordAt: FRESH, mtimeAt: STALE });
  const dead = codexHome('petdeck-act-codex-dead-', { recordAt: STALE, mtimeAt: FRESH });
  t.after(() => { fs.rmSync(live, { recursive: true, force: true }); fs.rmSync(dead, { recursive: true, force: true }); });
  assert.equal(withHome(live, () => codexObserve({ now: NOW }))[0].status, 'running');
  assert.equal(withHome(dead, () => codexObserve({ now: NOW }))[0].status, 'unknown');
});

// --- dsh ---------------------------------------------------------------------
function dshHome(prefix, { recordAt, mtimeAt }) {
  const home = tmp(prefix);
  const file = path.join(home, '.dsh', 'sessions', 'ws', 's1', 'session.v4.jsonl.zstd');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const events = [
    { type: 'session', id: 's1', cwd: 'F:/Work', time: recordAt - 1000 },
    { type: 'turn/start', time: recordAt, data: { turn: 't1' } },
  ];
  fs.writeFileSync(file, Buffer.concat(events.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e))))));
  touch(file, mtimeAt);
  return home;
}

test('dsh: event time decides, not mtime', async (t) => {
  const live = dshHome('petdeck-act-dsh-live-', { recordAt: FRESH, mtimeAt: STALE });
  const dead = dshHome('petdeck-act-dsh-dead-', { recordAt: STALE, mtimeAt: FRESH });
  t.after(() => { fs.rmSync(live, { recursive: true, force: true }); fs.rmSync(dead, { recursive: true, force: true }); });
  assert.equal((await dshObserve({ home: live, now: NOW }))[0].status, 'running');
  assert.equal((await dshObserve({ home: dead, now: NOW }))[0].status, 'unknown');
});

// --- kimi-code v2 ------------------------------------------------------------
function kimiHome(prefix, { recordAt, mtimeAt }) {
  const home = tmp(prefix);
  const root = path.join(home, '.kimi-code');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'session_index.jsonl'), JSON.stringify({ sessionId: 's1' }) + '\n');
  const dir = path.join(root, 'sessions', 'wd_proj_0123456789ab', 's1');
  write(path.join(dir, 'state.json'), [{ id: 's1', cwd: 'F:\\Work', title: '检查进度' }]);
  const wire = path.join(dir, 'agents', 'main', 'wire.jsonl');
  write(wire, [{ type: 'turn.prompt', time: recordAt, input: [{ type: 'text', text: '继续' }] }]);
  touch(wire, mtimeAt);
  return home;
}

test('kimi-code v2: wire record time decides, not mtime', async (t) => {
  const live = kimiHome('petdeck-act-kimi-live-', { recordAt: FRESH, mtimeAt: STALE });
  const dead = kimiHome('petdeck-act-kimi-dead-', { recordAt: STALE, mtimeAt: FRESH });
  t.after(() => { fs.rmSync(live, { recursive: true, force: true }); fs.rmSync(dead, { recursive: true, force: true }); });
  assert.equal((await kimiObserve({ home: live, now: NOW }))[0].status, 'running');
  assert.equal((await kimiObserve({ home: dead, now: NOW }))[0].status, 'unknown');
});

// --- gemini ------------------------------------------------------------------
function geminiHome(prefix, { recordAt, mtimeAt }) {
  const home = tmp(prefix);
  const file = path.join(home, '.gemini', 'tmp', 'proj', 'chats', 'session-1.jsonl');
  write(file, [
    { sessionId: 'g1', projectHash: 'p', startTime: iso(recordAt - 1000) },
    { id: 'm1', timestamp: iso(recordAt), type: 'user', content: '继续' },
  ]);
  touch(file, mtimeAt);
  return home;
}

test('gemini: message timestamp decides, not mtime', async (t) => {
  const live = geminiHome('petdeck-act-gemini-live-', { recordAt: FRESH, mtimeAt: STALE });
  const dead = geminiHome('petdeck-act-gemini-dead-', { recordAt: STALE, mtimeAt: FRESH });
  t.after(() => { fs.rmSync(live, { recursive: true, force: true }); fs.rmSync(dead, { recursive: true, force: true }); });
  assert.equal((await geminiObserve({ home: live, now: NOW }))[0].status, 'running');
  assert.equal((await geminiObserve({ home: dead, now: NOW }))[0].status, 'unknown');
});

// --- cursor (records carry no timestamp) -------------------------------------
test('cursor: records without timestamps keep the mtime behaviour', async (t) => {
  const home = tmp('petdeck-act-cursor-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.cursor', 'projects', 'proj', 'agent-transcripts', 's1', 's1.jsonl');
  // 需要一条 assistant 消息，否则 unknown 且没有 lastMessage 的会话会被适配器丢弃。
  write(file, [
    { role: 'user', message: { content: [{ type: 'text', text: '<user_query>修登录</user_query>' }] } },
    { role: 'assistant', message: { content: [{ type: 'text', text: '已修好' }] } },
  ]);
  touch(file, STALE);
  assert.equal((await cursorObserve({ home, now: NOW }))[0].status, 'unknown');
  touch(file, FRESH);
  clearParseCache();
  assert.equal((await cursorObserve({ home, now: NOW }))[0].status, 'running');
});
