// v1 -> v2 migration and restart recovery for the new scheduling/decision state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRuntimeDb, SCHEMA_VERSION } from './db.mjs';

function tempDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'petdeck-' + tag + '-')); }

test('migrates a v1 database without losing tasks and adds v2 defaults', () => {
  const dir = tempDir('db-v1');
  const file = path.join(dir, 'petdeck.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'git', created_at INTEGER NOT NULL
    );
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      title TEXT NOT NULL, prompt TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL,
      worktree_path TEXT, branch TEXT, session_id TEXT,
      permission_mode TEXT NOT NULL DEFAULT 'acceptEdits',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE runs (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), session_id TEXT,
      pid INTEGER, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
      exit_code INTEGER, error TEXT
    );
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id TEXT,
      type TEXT NOT NULL, ts INTEGER NOT NULL, payload_json TEXT NOT NULL
    );
    INSERT INTO projects (id, name, path, kind, created_at) VALUES ('p1', 'Legacy', 'C:/legacy', 'git', 1);
    INSERT INTO tasks (id, project_id, title, prompt, agent, status, created_at, updated_at)
      VALUES ('t1', 'p1', 'Old task', 'old prompt', 'claude-code', 'ready', 2, 2);
    PRAGMA user_version = 1;
  `);
  legacy.close();

  const store = openRuntimeDb({ dataDir: dir });
  const task = store.getTask('t1');
  assert.equal(task.title, 'Old task');
  assert.equal(task.depends_on, '[]');
  assert.equal(task.priority, 0);
  assert.equal(task.queued_prompt, null);
  const decision = store.createDecision({ taskId: 't1', question: 'Which one?', options: ['A', 'B'] });
  assert.equal(decision.status, 'pending');
  assert.equal(store.listPendingDecisions().length, 1);
  store.setSetting('maxConcurrent', 3);
  assert.equal(store.getSetting('maxConcurrent'), 3);
  store.close();
  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  check.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('restart recovery: queued tasks stay queued for the startup drain, paused runs/tasks are stopped', () => {
  const dir = tempDir('db-recover');
  const store = openRuntimeDb({ dataDir: dir });
  const project = store.addProject({ name: 'P', projectPath: 'C:/recover', kind: 'git' });
  const queued = store.createTask({ projectId: project.id, title: 'Queued', prompt: 'x', agent: 'claude-code' });
  store.updateTask(queued.id, { status: 'queued' });
  const paused = store.createTask({ projectId: project.id, title: 'Paused', prompt: 'y', agent: 'claude-code' });
  const run = store.createRun({ taskId: paused.id, status: 'paused' });
  store.updateTask(paused.id, { status: 'paused' });

  const recovery = store.recoverInterrupted();

  assert.equal(store.getTask(queued.id).status, 'queued');
  assert.equal(store.getTask(paused.id).status, 'stopped');
  const recovered = store.getRun(run.id);
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.error, 'bridge-restarted');
  assert.equal(typeof recovery.at, 'number');
  assert.equal(recovery.runsFailed, 1);
  assert.equal(recovery.tasksStopped, 1);
  assert.equal(recovery.queued, 1);
  assert.deepEqual(recovery.interruptedRuns, [{ runId: run.id, taskId: paused.id, status: 'paused' }]);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a healthy database reports integrity ok and keeps its rows', () => {
  const dir = tempDir('db-integrity-ok');
  const store = openRuntimeDb({ dataDir: dir });
  assert.deepEqual(store.integrity, { ok: true });
  const project = store.addProject({ name: 'P', projectPath: 'C:/ok', kind: 'git' });
  const task = store.createTask({ projectId: project.id, title: 'Keep', prompt: 'x', agent: 'claude-code' });
  store.close();

  const reopened = openRuntimeDb({ dataDir: dir });
  assert.deepEqual(reopened.integrity, { ok: true });
  assert.equal(reopened.getTask(task.id).title, 'Keep');
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a corrupt database is moved aside and a fresh one starts', () => {
  const dir = tempDir('db-integrity-bad');
  const file = path.join(dir, 'petdeck.sqlite');
  fs.writeFileSync(file, 'this is definitely not a sqlite database\n'.repeat(200));

  const store = openRuntimeDb({ dataDir: dir });
  assert.equal(store.integrity.ok, false);
  assert.equal(typeof store.integrity.backupPath, 'string');
  assert.ok(fs.existsSync(store.integrity.backupPath));
  assert.match(fs.readFileSync(store.integrity.backupPath, 'utf8'), /definitely not a sqlite/);
  assert.ok(store.integrity.reason.length > 0);
  const project = store.addProject({ name: 'P', projectPath: 'C:/fresh', kind: 'git' });
  const task = store.createTask({ projectId: project.id, title: 'Fresh', prompt: 'x', agent: 'claude-code' });
  assert.equal(store.getTask(task.id).title, 'Fresh');
  assert.equal(store.getSchemaVersion(), SCHEMA_VERSION);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});


// ---------------------------------------------------------------------------
// Atomic migration regressions (docs/2026-12-15-全面检查报告.md §3).
// The old migrate() stamped PRAGMA user_version = 8 before its last ALTERs and ran
// without a transaction, so a failure there left a database that called itself v8
// while missing columns; the next start then skipped migration for good. The tests
// below build real legacy databases, inject a failure after every migration step
// (including each ALTER), and prove rollback + retry. They also cover databases
// damaged by the old code and the "newer schema" guard.
// ---------------------------------------------------------------------------

const V1_SCHEMA_SQL = `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'git', created_at INTEGER NOT NULL
  );
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL, prompt TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL,
    worktree_path TEXT, branch TEXT, session_id TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'acceptEdits',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), session_id TEXT,
    pid INTEGER, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
    exit_code INTEGER, error TEXT
  );
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id TEXT,
    type TEXT NOT NULL, ts INTEGER NOT NULL, payload_json TEXT NOT NULL
  );
`;

const V5_SCHEMA_SQL = `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'git', base_branch TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL, prompt TEXT NOT NULL, acceptance TEXT,
    agent TEXT NOT NULL, status TEXT NOT NULL,
    worktree_path TEXT, branch TEXT, session_id TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'acceptEdits',
    allow_unisolated INTEGER NOT NULL DEFAULT 0,
    depends_on TEXT NOT NULL DEFAULT '[]', priority INTEGER NOT NULL DEFAULT 0,
    queued_prompt TEXT, queued_resume INTEGER NOT NULL DEFAULT 0,
    summary TEXT, last_feedback TEXT, reviewed_at INTEGER, merged_at INTEGER,
    merge_token TEXT, merge_token_expires INTEGER,
    reject_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), session_id TEXT,
    pid INTEGER, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
    exit_code INTEGER, error TEXT
  );
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id TEXT,
    type TEXT NOT NULL, ts INTEGER NOT NULL, payload_json TEXT NOT NULL
  );
  CREATE TABLE decisions (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), run_id TEXT,
    question TEXT NOT NULL, options_json TEXT NOT NULL DEFAULT '[]',
    allow_freeform INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending',
    answer TEXT, created_at INTEGER NOT NULL, answered_at INTEGER, expires_at INTEGER
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), run_id TEXT,
    name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0, stored_path TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'auto', created_at INTEGER NOT NULL
  );
  CREATE TABLE manager_messages (
    id TEXT PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL,
    proposal_id TEXT, meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
  );
  CREATE TABLE proposals (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, summary TEXT,
    status TEXT NOT NULL DEFAULT 'pending', items_json TEXT NOT NULL DEFAULT '[]',
    task_ids_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, confirmed_at INTEGER
  );
  CREATE TABLE reports (
    id TEXT PRIMARY KEY, report_date TEXT NOT NULL, project_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL, body TEXT NOT NULL, stats_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'local', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE(report_date, project_id)
  );
`;

function writeLegacyV1(dir) {
  const file = path.join(dir, 'petdeck.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(V1_SCHEMA_SQL);
  legacy.exec(`
    INSERT INTO projects (id, name, path, kind, created_at) VALUES ('p1', 'Legacy', 'C:/legacy', 'git', 1);
    INSERT INTO tasks (id, project_id, title, prompt, agent, status, created_at, updated_at)
      VALUES ('t1', 'p1', 'Old task', 'old prompt', 'claude-code', 'ready', 2, 2);
    INSERT INTO tasks (id, project_id, title, prompt, agent, status, created_at, updated_at)
      VALUES ('t2', 'p1', 'Second task', 'another prompt', 'kimi-code', 'ready', 3, 3);
    INSERT INTO runs (id, task_id, session_id, pid, status, started_at, ended_at, exit_code)
      VALUES ('r1', 't1', 'session-1', 456, 'completed', 4, 5, 0);
    INSERT INTO events (task_id, run_id, type, ts, payload_json)
      VALUES ('t1', 'r1', 'run.completed', 6, '{"exitCode":0}');
    PRAGMA user_version = 1;
  `);
  legacy.close();
  return file;
}

function writeLegacyV5(dir) {
  const file = path.join(dir, 'petdeck.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(V5_SCHEMA_SQL);
  legacy.exec(`
    INSERT INTO projects (id, name, path, kind, base_branch, created_at)
      VALUES ('p1', 'Legacy', 'C:/legacy', 'git', 'main', 1);
    INSERT INTO tasks (id, project_id, title, prompt, acceptance, agent, status, depends_on, priority, summary, allow_unisolated, created_at, updated_at)
      VALUES ('t1', 'p1', 'Old task', 'old prompt', 'acceptance text', 'claude-code', 'review', '["t0"]', 2, 'done summary', 1, 2, 3);
    INSERT INTO runs (id, task_id, session_id, pid, status, started_at, ended_at, exit_code)
      VALUES ('r1', 't1', 'session-1', 123, 'completed', 4, 5, 0);
    INSERT INTO events (task_id, run_id, type, ts, payload_json)
      VALUES ('t1', 'r1', 'run.completed', 6, '{"ok":true}');
    INSERT INTO decisions (id, task_id, question, options_json, status, answer, created_at, answered_at)
      VALUES ('d1', 't1', 'Ship it?', '["yes","no"]', 'answered', 'yes', 7, 8);
    INSERT INTO settings (key, value_json) VALUES ('maxConcurrent', '3');
    INSERT INTO artifacts (id, task_id, name, kind, mime, bytes, stored_path, created_at)
      VALUES ('a1', 't1', 'report.txt', 'file', 'text/plain', 12, 'C:/legacy/report.txt', 9);
    INSERT INTO manager_messages (id, role, content, proposal_id, meta_json, created_at)
      VALUES ('m1', 'assistant', 'hello manager', 'pp1', '{"k":1}', 10);
    INSERT INTO proposals (id, project_id, title, summary, items_json, task_ids_json, created_at, updated_at)
      VALUES ('pp1', 'p1', 'Proposal', 'sum', '[]', '[]', 11, 12);
    INSERT INTO reports (id, report_date, project_id, title, body, stats_json, source, created_at, updated_at)
      VALUES ('rep1', '2026-12-01', 'p1', 'Daily', 'body', '{}', 'local', 13, 14);
    PRAGMA user_version = 5;
  `);
  legacy.close();
  return file;
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
}

function columnSignature(db) {
  const out = {};
  for (const table of tableNames(db)) {
    out[table] = db.prepare('PRAGMA table_info(' + table + ')').all()
      .map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt_value: c.dflt_value, pk: c.pk }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  return out;
}

function indexNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
}

test('migrated v1 and v5 schemas match a freshly created schema column-for-column', () => {
  const freshDir = tempDir('db-fresh');
  openRuntimeDb({ dataDir: freshDir }).close();
  const fresh = new DatabaseSync(path.join(freshDir, 'petdeck.sqlite'));
  const freshColumns = columnSignature(fresh);
  const freshIndexes = indexNames(fresh);
  fresh.close();

  for (const [tag, build] of [['v1', writeLegacyV1], ['v5', writeLegacyV5]]) {
    const dir = tempDir('db-cols-' + tag);
    build(dir);
    const store = openRuntimeDb({ dataDir: dir });
    assert.equal(store.getSchemaVersion(), SCHEMA_VERSION, tag);
    store.close();
    const migrated = new DatabaseSync(path.join(dir, 'petdeck.sqlite'));
    assert.deepEqual(columnSignature(migrated), freshColumns, tag + ' columns/defaults differ from a fresh schema');
    assert.deepEqual(indexNames(migrated), freshIndexes, tag + ' indexes differ from a fresh schema');
    migrated.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.rmSync(freshDir, { recursive: true, force: true });
});

test('migrates a populated v5 database to v8 without losing rows and fills the new columns', () => {
  const dir = tempDir('db-v5');
  writeLegacyV5(dir);
  const store = openRuntimeDb({ dataDir: dir });
  assert.equal(store.getSchemaVersion(), SCHEMA_VERSION);

  const task = store.getTask('t1');
  assert.equal(task.title, 'Old task');
  assert.equal(task.acceptance, 'acceptance text');
  assert.equal(task.allow_unisolated, 1);
  assert.equal(task.summary, 'done summary');
  assert.equal(task.depends_on, '["t0"]');
  assert.equal(task.pr_url, null);
  assert.equal(task.pr_number, null);
  assert.equal(task.pr_state, null);
  assert.equal(store.getTask('t1').status, 'review');

  const run = store.getRun('r1');
  assert.equal(run.status, 'completed');
  assert.equal(run.exit_code, 0);
  assert.equal(run.cost_usd, null);
  assert.equal(run.tokens_in, null);
  assert.equal(run.tokens_out, null);
  assert.equal(run.tokens_cache, null);

  assert.equal(store.listEvents('t1').length, 1);
  assert.equal(store.listDecisions('t1')[0].answer, 'yes');
  assert.equal(store.getSetting('maxConcurrent'), 3);
  assert.equal(store.listArtifacts('t1')[0].name, 'report.txt');
  assert.equal(store.listProposals()[0].title, 'Proposal');
  assert.equal(store.listReports({ projectId: 'p1' })[0].title, 'Daily');
  const messages = store.listManagerMessages({ limit: 10 });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].content, 'hello manager');
  assert.equal(messages[0].project_id, null);

  // Columns added by the v5 -> v6, v6 -> v7 and v7 -> v8 ALTERs must be writable.
  const added = store.insertManagerMessage({ role: 'assistant', content: 'after migration', projectId: 'p1' });
  assert.equal(added.project_id, 'p1');
  store.updateRun('r1', { cost_usd: 0.25, tokens_in: 10, tokens_out: 20, tokens_cache: 5 });
  const updatedRun = store.getRun('r1');
  assert.equal(updatedRun.cost_usd, 0.25);
  assert.equal(updatedRun.tokens_out, 20);
  store.updateTask('t1', { pr_url: 'https://example.test/pr/1', pr_number: 1, pr_state: 'open' });
  const updatedTask = store.getTask('t1');
  assert.equal(updatedTask.pr_url, 'https://example.test/pr/1');
  assert.equal(updatedTask.pr_number, 1);
  assert.equal(updatedTask.pr_state, 'open');

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function assertEveryStepRollsBack({ tag, build, legacyVersion, taskCount, alters }) {
  // Observe one successful run: its steps are the injection points, and its schema
  // is what a retry must converge to.
  const probeDir = tempDir('db-probe-' + tag);
  build(probeDir);
  const steps = [];
  openRuntimeDb({ dataDir: probeDir, migrationHooks: { afterStep(step) { steps.push(step); } } }).close();
  assert.equal(steps[0].kind, 'create-tables');
  assert.equal(steps[0].group, 'base');
  assert.equal(steps[1].kind, 'create-tables');
  assert.equal(steps[1].group, 'extended');
  assert.equal(steps.at(-1).kind, 'set-version', tag + ': the version stamp must be the last step before COMMIT');
  const alterSteps = steps.slice(2, -1);
  assert.ok(alterSteps.every((s) => s.kind === 'add-column'), tag + ': only ALTERs may sit between table creation and the version stamp');
  assert.equal(alterSteps.length, alters, tag + ': unexpected ALTER step count');
  const probe = new DatabaseSync(path.join(probeDir, 'petdeck.sqlite'));
  const expectedColumns = columnSignature(probe);
  probe.close();
  fs.rmSync(probeDir, { recursive: true, force: true });

  // Snapshot the untouched legacy database. A failed migration must leave exactly this.
  const baseDir = tempDir('db-base-' + tag);
  const baseFile = build(baseDir);
  const base = new DatabaseSync(baseFile);
  assert.equal(base.prepare('PRAGMA user_version').get().user_version, legacyVersion);
  const originalColumns = columnSignature(base);
  const originalIndexes = indexNames(base);
  base.close();
  fs.rmSync(baseDir, { recursive: true, force: true });

  for (const [index, step] of steps.entries()) {
    const label = step.kind === 'add-column' ? 'ALTER ' + step.table + '.' + step.column
      : step.kind === 'create-tables' ? 'CREATE ' + step.group
        : 'PRAGMA user_version';
    const dir = tempDir('db-fault-' + tag);
    const file = build(dir);
    let seen = 0;
    let caught = null;
    try {
      openRuntimeDb({
        dataDir: dir,
        migrationHooks: {
          afterStep() {
            if (seen++ === index) throw new Error('injected failure after ' + label);
          },
        },
      });
    } catch (error) { caught = error; }
    assert.ok(caught, tag + ': open must fail when the step after ' + label + ' fails');
    assert.equal(caught.message, 'injected failure after ' + label);
    assert.equal(seen, index + 1, tag + ': hook should stop at the injected step for ' + label);

    // Nothing from the aborted transaction may have survived: same version, same
    // columns, same indexes, same rows, and no tables created halfway.
    const raw = new DatabaseSync(file);
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, legacyVersion, tag + ': failure after ' + label + ' must not raise user_version');
    assert.deepEqual(columnSignature(raw), originalColumns, tag + ': failure after ' + label + ' leaked schema changes');
    assert.deepEqual(indexNames(raw), originalIndexes, tag + ': failure after ' + label + ' leaked indexes');
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, taskCount, tag + ': rows lost after ' + label);
    assert.equal(raw.prepare("SELECT title FROM tasks WHERE id = 't1'").get().title, 'Old task');
    if (legacyVersion < 5) {
      const leaked = raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('decisions', 'settings', 'artifacts', 'manager_messages', 'proposals', 'reports')").get().n;
      assert.equal(leaked, 0, tag + ': tables created before failure after ' + label + ' should have rolled back');
    }
    raw.close();

    // Retry without the fault: the very next open finishes the migration on old data.
    const store = openRuntimeDb({ dataDir: dir });
    assert.equal(store.getSchemaVersion(), SCHEMA_VERSION, tag + ': retry after ' + label + ' did not finish');
    assert.equal(store.getTask('t1').title, 'Old task');
    store.close();
    const after = new DatabaseSync(file);
    assert.deepEqual(columnSignature(after), expectedColumns, tag + ': retry after ' + label + ' produced a different schema');
    after.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a failure after any v1 -> v8 migration step rolls everything back and a retry succeeds', () => {
  assertEveryStepRollsBack({ tag: 'v1', build: writeLegacyV1, legacyVersion: 1, taskCount: 2, alters: 21 });
});

test('a failure after any v5 -> v8 ALTER (including manager_messages.project_id) rolls back and retries', () => {
  assertEveryStepRollsBack({ tag: 'v5', build: writeLegacyV5, legacyVersion: 5, taskCount: 1, alters: 8 });
});

test('a database stamped v8 by the old migration but missing columns/tables is repaired on open', () => {
  const dir = tempDir('db-v8-damaged');
  const file = path.join(dir, 'petdeck.sqlite');
  const first = openRuntimeDb({ dataDir: dir });
  const project = first.addProject({ name: 'P', projectPath: 'C:/damaged', kind: 'git' });
  const task = first.createTask({ projectId: project.id, title: 'Keep me', prompt: 'x', agent: 'claude-code' });
  const run = first.createRun({ taskId: task.id });
  first.insertManagerMessage({ role: 'assistant', content: 'before damage', projectId: project.id });
  first.upsertReport({ date: '2026-12-15', title: 'Daily', body: 'body' });
  first.close();

  // Emulate the window the old code left open: user_version is already v8 but the
  // v5 -> v6, v6 -> v7 and v7 -> v8 ALTERs never ran, and a v5 table is missing too.
  const wounded = new DatabaseSync(file);
  assert.equal(wounded.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  wounded.exec(`
    ALTER TABLE manager_messages DROP COLUMN project_id;
    ALTER TABLE runs DROP COLUMN cost_usd;
    ALTER TABLE runs DROP COLUMN tokens_cache;
    ALTER TABLE tasks DROP COLUMN acceptance;
    ALTER TABLE tasks DROP COLUMN pr_state;
    DROP TABLE reports;
  `);
  wounded.close();

  const store = openRuntimeDb({ dataDir: dir });
  assert.equal(store.integrity.ok, true);
  assert.equal(store.getSchemaVersion(), SCHEMA_VERSION);
  const restored = store.getTask(task.id);
  assert.equal(restored.title, 'Keep me');
  assert.equal(restored.acceptance, null);
  assert.equal(restored.pr_state, null);
  assert.equal(restored.pr_number, null);
  const restoredRun = store.getRun(run.id);
  assert.equal(restoredRun.cost_usd, null);
  assert.equal(restoredRun.tokens_cache, null);
  assert.deepEqual(store.listReports(), []);
  const oldMessage = store.listManagerMessages({ limit: 10 })[0];
  assert.equal(oldMessage.content, 'before damage');
  assert.equal(oldMessage.project_id, null);

  // The repaired columns are writable again, and a fresh manager message is scoped.
  store.updateTask(task.id, { pr_state: 'open', acceptance: 'crisp' });
  assert.equal(store.getTask(task.id).pr_state, 'open');
  assert.equal(store.getTask(task.id).acceptance, 'crisp');
  store.updateRun(run.id, { tokens_cache: 42, cost_usd: 0.5 });
  assert.equal(store.getRun(run.id).tokens_cache, 42);
  assert.equal(store.getRun(run.id).cost_usd, 0.5);
  const newMessage = store.insertManagerMessage({ role: 'assistant', content: 'after repair', projectId: project.id });
  assert.equal(newMessage.project_id, project.id);
  assert.equal(store.upsertReport({ date: '2026-12-15', title: 'Daily again', body: 'body' }).title, 'Daily again');
  store.close();

  // A repaired database is identical to one created fresh with this build.
  const freshDir = tempDir('db-v8-fresh');
  openRuntimeDb({ dataDir: freshDir }).close();
  const fresh = new DatabaseSync(path.join(freshDir, 'petdeck.sqlite'));
  const repaired = new DatabaseSync(file);
  assert.deepEqual(columnSignature(repaired), columnSignature(fresh));
  assert.deepEqual(indexNames(repaired), indexNames(fresh));
  fresh.close();
  repaired.close();
  fs.rmSync(freshDir, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a database from a newer schema version is rejected and left for a newer build', () => {
  const dir = tempDir('db-newer');
  const file = writeLegacyV1(dir);
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA user_version = ' + (SCHEMA_VERSION + 1));
  raw.close();

  assert.throws(() => openRuntimeDb({ dataDir: dir }), /database schema is newer than this build/);

  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION + 1);
  assert.deepEqual(check.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name), [
    'id', 'project_id', 'title', 'prompt', 'agent', 'status', 'worktree_path', 'branch', 'session_id', 'permission_mode', 'created_at', 'updated_at',
  ]);
  check.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
