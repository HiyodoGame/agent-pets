// Observe polling must stay cheap and must not starve the bridge event loop.
// 2026-12-25 real-machine measurement: one poll blocked the loop for ~3.1s every 5s,
// /api/health p50 was 4.2s and the real-mode UI showed "offline" permanently.
// These tests pin the two mechanisms that fixed it (parse memo + macrotask yield)
// and the correctness rules they must not break (invalidation, time-dependent settle).
// Run: node --test server/observe-incremental.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedParse, clearParseCache, latestFilesThrottled, memoParse, statSignature } from './adapters/shared.mjs';
import { pollOnce } from './freshness.mjs';
import { observe as claudeObserve } from './adapters/claude.mjs';

function tmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

test('cachedParse: an unchanged file is parsed once; a changed file is re-parsed', (t) => {
  const dir = tmp('petdeck-memo-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  clearParseCache();
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, 'one\n');
  let calls = 0;
  const compute = () => { calls += 1; return fs.readFileSync(file, 'utf8').trim(); };

  assert.equal(cachedParse(file, compute), 'one');
  assert.equal(cachedParse(file, compute), 'one');
  assert.equal(calls, 1, 'same mtime + size must not re-read or re-parse');

  fs.appendFileSync(file, 'two\n');
  assert.equal(cachedParse(file, compute), 'one\ntwo');
  assert.equal(calls, 2, 'a size/mtime change must invalidate the memo');
});

test('memoParse: a throwing compute caches nothing', () => {
  clearParseCache();
  let calls = 0;
  const boom = () => { calls += 1; throw new Error('read fault'); };
  assert.throws(() => memoParse('k', 'sig', boom), /read fault/);
  assert.throws(() => memoParse('k', 'sig', boom), /read fault/);
  assert.equal(calls, 2, 'a fault must be retried, never remembered as a value');
});

test('statSignature: a missing file is a stable token that changes when the file appears', (t) => {
  const dir = tmp('petdeck-sig-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'db.sqlite');
  const missing = statSignature([file]);
  assert.equal(missing, 'missing');
  assert.equal(statSignature([file]), missing, 'still missing => same signature');
  fs.writeFileSync(file, 'x');
  assert.notEqual(statSignature([file]), missing, 'appearing file must invalidate');
});

test('latestFilesThrottled: reuses the list inside the interval, re-walks after it', (t) => {
  const dir = tmp('petdeck-walk-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  clearParseCache();
  fs.writeFileSync(path.join(dir, 'a.json'), '{}');
  const pred = (n) => n.endsWith('.json');
  const first = latestFilesThrottled(dir, pred, 20, 1000, 10_000);
  fs.writeFileSync(path.join(dir, 'b.json'), '{}');
  assert.deepEqual(latestFilesThrottled(dir, pred, 20, 5000, 10_000), first, 'inside the interval the previous list is reused');
  const later = latestFilesThrottled(dir, pred, 20, 12_000, 10_000);
  assert.equal(later.length, 2, 'after the interval the tree is walked again');
});

test('latestFilesThrottled: two roots never share a cached list', (t) => {
  const a = tmp('petdeck-walk-a-');
  const b = tmp('petdeck-walk-b-');
  t.after(() => { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); });
  clearParseCache();
  fs.writeFileSync(path.join(a, 'a.json'), '{}');
  fs.writeFileSync(path.join(b, 'b.json'), '{}');
  const pred = (n) => n.endsWith('.json');
  latestFilesThrottled(a, pred, 20, 1000, 10_000);
  const other = latestFilesThrottled(b, pred, 20, 1000, 10_000);
  assert.deepEqual(other.map((f) => path.basename(f)), ['b.json']);
});

test('pollOnce: yields to the macrotask queue between adapters', async () => {
  const order = [];
  const adapters = [
    { id: 'a', observe: () => { order.push('a'); setImmediate(() => order.push('turn')); return []; } },
    { id: 'b', observe: () => { order.push('b'); return []; } },
  ];
  await pollOnce(adapters, new Map(), Date.now());
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['a', 'turn', 'b'],
    'a pending HTTP/SSE callback must get a turn between two synchronous adapters');
});

function claudeProject(home, lines) {
  const dir = path.join(home, '.claude', 'projects', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function withHome(home, fn) {
  const previous = process.env.PETDECK_OBSERVE_HOME;
  process.env.PETDECK_OBSERVE_HOME = home;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.PETDECK_OBSERVE_HOME;
    else process.env.PETDECK_OBSERVE_HOME = previous;
  }
}

const userTurn = JSON.stringify({ type: 'user', cwd: 'F:/Work', message: { content: '修一下登录页' } });

test('claude observe: memoized parse still settles staleness against the current time', (t) => {
  const home = tmp('petdeck-claude-memo-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  clearParseCache();
  claudeProject(home, [userTurn]);
  const now = Date.now();

  assert.equal(withHome(home, () => claudeObserve(now))[0].status, 'running');
  const later = withHome(home, () => claudeObserve(now + 61 * 60_000));
  assert.equal(later[0].status, 'unknown',
    'the parse may be memoized, but the 60-minute settle must still be evaluated per poll');
});

test('claude observe: a file appended between polls is re-parsed', (t) => {
  const home = tmp('petdeck-claude-memo-2-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  clearParseCache();
  const file = claudeProject(home, [userTurn]);
  assert.equal(withHome(home, () => claudeObserve(Date.now()))[0].status, 'running');

  fs.appendFileSync(file, JSON.stringify({ type: 'result', is_error: false }) + '\n');
  assert.equal(withHome(home, () => claudeObserve(Date.now()))[0].status, 'done');
});

test('claude observe: repeated polls over unchanged files return the same rows', (t) => {
  const home = tmp('petdeck-claude-memo-3-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  clearParseCache();
  claudeProject(home, [userTurn]);
  const now = Date.now();
  const first = withHome(home, () => claudeObserve(now));
  const second = withHome(home, () => claudeObserve(now));
  assert.deepEqual(second, first);
});
