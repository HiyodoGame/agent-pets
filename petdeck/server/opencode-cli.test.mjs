// opencode CLI discovery: the desktop build ships `opencode-cli.exe` outside PATH
// (2026-12-26 real-machine check: no `opencode` on PATH, service on a dynamic port,
// /api/* requires auth), so a hardcoded `opencode` saw nothing and could not host runs.
// Run: node --test server/opencode-cli.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import opencode, { knownOpenCodeCliPaths, resolveOpenCodeCli, resolveOpenCodeCliSync } from './adapters/opencode.mjs';

function runeHome(prefix, versions) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const root = path.join(home, 'rune-opencode.stable', 'cli');
  fs.mkdirSync(root, { recursive: true });
  versions.forEach((version, index) => {
    const dir = path.join(root, version);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'opencode-cli.exe'), 'x');
    const at = new Date(1_700_000_000_000 + index * 60_000);
    fs.utimesSync(dir, at, at);
  });
  return home;
}

test('knownOpenCodeCliPaths: newest version directory first; missing root or non-Windows => []', (t) => {
  const home = runeHome('petdeck-rune-', ['2.6.6-x64-aaa', '2.6.7-x64-bbb']);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const paths = knownOpenCodeCliPaths({ env: { APPDATA: home }, platform: 'win32' });
  assert.equal(paths.length, 2);
  assert.match(paths[0], /2\.6\.7-x64-bbb[\\/]opencode-cli\.exe$/);
  assert.deepEqual(knownOpenCodeCliPaths({ env: { APPDATA: path.join(home, 'nope') }, platform: 'win32' }), []);
  assert.deepEqual(knownOpenCodeCliPaths({ env: { APPDATA: home }, platform: 'linux' }), []);
});

test('resolveOpenCodeCliSync: known install path when no name is on PATH; null when nothing exists', (t) => {
  const home = runeHome('petdeck-rune-sync-', ['2.6.7-x64-bbb']);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = (appdata) => ({ APPDATA: appdata, PATH: '', PATHEXT: '.EXE' });
  assert.match(resolveOpenCodeCliSync({ env: env(home), platform: 'win32' }), /opencode-cli\.exe$/);
  assert.equal(resolveOpenCodeCliSync({ env: env(path.join(home, 'nope')), platform: 'win32' }), null);
  assert.equal(resolveOpenCodeCliSync({ platform: 'linux' }), 'opencode', 'POSIX keeps the plain command name');
});

test('resolveOpenCodeCli: prefers opencode, falls back to opencode-cli, caches per run', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (cmd === 'opencode') return { status: 1, stdout: '', stderr: '', error: true, summary: 'spawn-error:ENOENT' };
    return { status: 0, stdout: 'opencode 2.6.7', stderr: '', error: false };
  };
  assert.equal(await resolveOpenCodeCli(run), 'opencode-cli');
  assert.deepEqual(calls, ['opencode --version', 'opencode-cli --version']);
  await resolveOpenCodeCli(run);
  assert.equal(calls.length, 2, 'resolution is cached per run implementation');
});

test('resolveOpenCodeCli: null when no candidate responds and no known install exists', async () => {
  const run = async () => ({ status: 1, stdout: '', stderr: '', error: true, summary: 'spawn-error:ENOENT' });
  const resolved = await resolveOpenCodeCli(run, { env: { APPDATA: path.join(os.tmpdir(), 'petdeck-no-rune') }, platform: 'win32' });
  assert.equal(resolved, null);
});

test('observe: uses the resolved CLI command for api session.list', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args[0] === '--version') {
      return cmd === 'opencode'
        ? { status: 1, stdout: '', stderr: '', error: true, summary: 'spawn-error:ENOENT' }
        : { status: 0, stdout: 'opencode 2.6.7', stderr: '', error: false };
    }
    return {
      status: 0,
      stdout: JSON.stringify({
        data: [{ id: 'ses_1', title: 't', time: { updated: 1000, busy: 900, idle: 800 }, location: { directory: 'F:\\p' } }],
      }),
      stderr: '',
      error: false,
    };
  };
  const rows = await opencode.observe({ run, now: 2000 });
  assert.ok(calls.includes('opencode-cli api session.list'), 'the resolved command must be used, not the bare name');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'serve-api');
  assert.equal(rows[0].session, 'ses_1');
  assert.equal(rows[0].status, 'running', 'busy newer than idle means the turn is executing');
  assert.equal(rows[0].cwd, 'F:\\p');
});
