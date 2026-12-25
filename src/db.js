import Database from 'better-sqlite3';
import { readFileSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DATA_DIR, ROOT, langOverride, ghOwnerEnv, ghRepoEnv } from './config.js';
import { ZONED, stampTime, zonedStamp } from './stamp.js';

export { DATA_DIR };

mkdirSync(DATA_DIR, { recursive: true });

const MIGRATIONS = [
  { v: 1, name: 'legacy-consolidation-2026-07', up: legacyMigrate, ownTx: true },
  { v: 2, name: 'app-errors-resolved', up: () => {
    const cols = db.prepare('PRAGMA table_info(app_errors)').all();
    if (!cols.length) return;
    const has = (col) => cols.some((c) => c.name === col);
    if (!has('op_id')) db.exec('ALTER TABLE app_errors ADD COLUMN op_id INTEGER');
    if (!has('resolved_at')) db.exec('ALTER TABLE app_errors ADD COLUMN resolved_at TEXT');
  } },
  { v: 3, name: 'locked-categories-en', up: () => {
    const cols = db.prepare('PRAGMA table_info(projects)').all();
    if (!cols.some((c) => c.name === 'category')) return;
    db.prepare("UPDATE projects SET category = 'Local' WHERE category = 'Локальные'").run();
    db.prepare("UPDATE projects SET category = 'Other' WHERE category = 'Прочее'").run();
  } },
  { v: 4, name: 'work-truncated-counter', up: () => {
    const cols = db.prepare('PRAGMA table_info(tasks)').all();
    if (!cols.length || cols.some((c) => c.name === 'work_truncated')) return;
    db.exec('ALTER TABLE tasks ADD COLUMN work_truncated INTEGER NOT NULL DEFAULT 0');
  } },
  { v: 5, name: 'app-errors-repeats', up: () => {
    const cols = db.prepare('PRAGMA table_info(app_errors)').all();
    if (!cols.length || cols.some((c) => c.name === 'repeats')) return;
    db.exec('ALTER TABLE app_errors ADD COLUMN repeats INTEGER NOT NULL DEFAULT 0');
  } },
  { v: 6, name: 'sync-queue-started-at', up: () => {
    const cols = db.prepare('PRAGMA table_info(sync_queue)').all();
    if (!cols.length || cols.some((c) => c.name === 'started_at')) return;
    db.exec('ALTER TABLE sync_queue ADD COLUMN started_at TEXT');
  } },
  { v: 7, name: 'task-events-session-id', up: () => {
    const cols = db.prepare('PRAGMA table_info(task_events)').all();
    if (!cols.length || cols.some((c) => c.name === 'session_id')) return;
    db.exec('ALTER TABLE task_events ADD COLUMN session_id TEXT');
  } },
  { v: 8, name: 'task-sessions-host', up: () => {
    const cols = db.prepare('PRAGMA table_info(task_sessions)').all();
    if (!cols.length || cols.some((c) => c.name === 'host_session')) return;
    db.exec('ALTER TABLE task_sessions ADD COLUMN host_session TEXT');
  } },
  { v: 9, name: 'automations-repeat', up: () => {
    const cols = db.prepare('PRAGMA table_info(automations)').all();
    if (!cols.length || cols.some((c) => c.name === 'repeat')) return; // no table yet: schema.sql makes it
    db.exec(`ALTER TABLE automations ADD COLUMN repeat INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE automations ADD COLUMN rearmed_at INTEGER;
      ALTER TABLE automations ADD COLUMN fires TEXT NOT NULL DEFAULT '[]';`);
  } },
  { v: 10, name: 'automations-fix', up: () => {
    const cols = db.prepare('PRAGMA table_info(automations)').all();
    if (!cols.length || cols.some((c) => c.name === 'fix')) return; // no table yet: schema.sql makes it
    db.exec(`ALTER TABLE automations ADD COLUMN fix INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE automations ADD COLUMN rounds TEXT NOT NULL DEFAULT '{}';`);
  } },
  { v: 11, name: 'automations-plan', up: () => {
    const cols = db.prepare('PRAGMA table_info(automations)').all();
    if (!cols.length || cols.some((c) => c.name === 'plan')) return; // no table yet: schema.sql makes it
    db.exec("ALTER TABLE automations ADD COLUMN plan TEXT NOT NULL DEFAULT '{}'");
  } },
  { v: 12, name: 'comment-client-key', up: () => {
    const cols = db.prepare('PRAGMA table_info(task_comments)').all();
    if (!cols.length || cols.some((c) => c.name === 'client_key')) return; // no table yet: schema.sql makes it
    db.exec('ALTER TABLE task_comments ADD COLUMN client_key TEXT');
  } },
  { v: 13, name: 'project-ready-gate', up: () => {
    const cols = db.prepare('PRAGMA table_info(projects)').all();
    if (!cols.length || cols.some((c) => c.name === 'ready_gate')) return; // no table yet: schema.sql makes it
    db.exec('ALTER TABLE projects ADD COLUMN ready_gate INTEGER');
  } },
  // today stays, whatever steps added them
  { v: 14, name: 'status-ready', ownTx: true, up: () => {
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get()?.sql;
    if (!sql || sql.includes("'ready'")) return; // no table yet, or the step already ran
    const made = sql.replace(/^CREATE TABLE\s+"?tasks"?/i, 'CREATE TABLE new_tasks').replace("'doing','deploy'", "'doing','ready','deploy'");
    if (!made.includes("'ready'") || !made.includes('new_tasks')) throw new Error('the table of tasks has an unknown shape');
    const cols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => `"${c.name}"`).join(', ');
    db.pragma('foreign_keys = OFF');
    try {
      db.exec(`BEGIN; ${made}; INSERT INTO new_tasks (${cols}) SELECT ${cols} FROM tasks; DROP TABLE tasks; ALTER TABLE new_tasks RENAME TO tasks; COMMIT;`);
    } catch (e) {
      if (db.inTransaction) db.exec('ROLLBACK');
      throw e;
    } finally { db.pragma('foreign_keys = ON'); }
  } },
  { v: 15, name: 'comment-keys-deleted', up: () => {} },
  // git the copy gets (copy/link lines), the command that prepares it
  { v: 16, name: 'project-worktrees', up: () => {
    const cols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
    if (!cols.length) return; // a fresh install: schema.sql makes the table with them
    if (!cols.includes('worktrees')) db.exec('ALTER TABLE projects ADD COLUMN worktrees INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('worktree_files')) db.exec('ALTER TABLE projects ADD COLUMN worktree_files TEXT');
    if (!cols.includes('worktree_setup')) db.exec('ALTER TABLE projects ADD COLUMN worktree_setup TEXT');
  } },
  { v: 17, name: 'project-profile', up: () => {
    const cols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
    if (cols.length && !cols.includes('profile_id')) db.exec('ALTER TABLE projects ADD COLUMN profile_id INTEGER');
  } },
  // changes, «ahead», conflict and pull request are measured against; and the head a pull request was opened with
  { v: 18, name: 'copy-base', up: () => {
    for (const [table, col] of [['task_worktrees', 'base'], ['task_attempts', 'base'], ['task_prs', 'head']]) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (cols.length && !cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`); // no table yet: schema.sql makes it
    }
  } },
  { v: 19, name: 'epic-through', up: () => {
    const cols = db.prepare('PRAGMA table_info(epics)').all().map((c) => c.name);
    if (cols.length && !cols.includes('through')) db.exec('ALTER TABLE epics ADD COLUMN through INTEGER NOT NULL DEFAULT 0');
  } },
  // The words waiting for a busy Claude outlive a restart of the board. A new table: schema.sql, which runs after the steps, makes it
  { v: 20, name: 'chat-queue', up: () => {} },
  { v: 21, name: 'profile-mcp', up: () => {
    const cols = db.prepare('PRAGMA table_info(launch_profiles)').all().map((c) => c.name);
    if (!cols.length) return; // a fresh install: schema.sql makes the table with them
    if (!cols.includes('mcp')) db.exec('ALTER TABLE launch_profiles ADD COLUMN mcp TEXT');
    if (!cols.includes('plugins_off')) db.exec("ALTER TABLE launch_profiles ADD COLUMN plugins_off TEXT NOT NULL DEFAULT '[]'");
  } },
  { v: 22, name: 'task-create-keys', up: () => {} },
];
export const SCHEMA_VERSION = MIGRATIONS.at(-1).v;

function dieOnBrokenDatabase(e) {
  const dir = join(DATA_DIR, 'backups');
  console.error(`\n  The board could not open its database: ${e.message}\n`);
  console.error(`  The file is ${join(DATA_DIR, 'kanban.db')}`);
  console.error('  What to do:');
  console.error(`    · restore the newest snapshot over it — they are in ${dir}`);
  console.error(`    · a snapshot taken before the last schema change is in ${join(dir, 'pre-migrate')}`);
  console.error('    · stop the board first, then copy the file back and start it again\n');
  process.exit(1);
}

/** The size the WAL file is cut back to once a checkpoint resets it. */
export const WAL_LIMIT_BYTES = 8 * 1024 * 1024;

let db;
try {
  db = new Database(join(DATA_DIR, 'kanban.db'));
  db.pragma('journal_mode = WAL');
  /* The WAL file kept the size of the largest write it ever held (11 MB beside a 35 MB base on the live board), and
     120 MB and more after a reader held it open — sqlite3 in a session next door — for good. With a limit, a checkpoint
     that resets the log cuts the file back to it. */
  db.pragma(`journal_size_limit = ${WAL_LIMIT_BYTES}`);
  db.pragma('foreign_keys = ON');
} catch (e) { dieOnBrokenDatabase(e); }
export { db };

try {
  migrate();
  db.exec(readFileSync(join(ROOT, 'src', 'schema.sql'), 'utf8'));
  backfill();
} catch (e) { dieOnBrokenDatabase(e); }

export const SYNC_MAX_ATTEMPTS = 15;

export const WORK_SEGMENT_MAX_S = 2 * 3600;

export const STATUSES = ['backlog', 'todo', 'prep', 'doing', 'ready', 'deploy', 'review', 'done', 'cancelled'];

function migrate() {
  const from = db.pragma('user_version', { simple: true });
  if (from >= SCHEMA_VERSION) return;
  preMigrateBackup(from);
  for (const m of MIGRATIONS) {
    if (m.v <= from) continue;
    if (m.ownTx) {
      m.up();
      db.pragma(`user_version = ${m.v}`);
    } else {
      db.transaction(() => {
        m.up();
        db.pragma(`user_version = ${m.v}`);
      })();
    }
  }
}

function preMigrateBackup(fromVersion) {
  if (process.env.KB_PREVIEW_TTL_MS) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get()) return;
  const dir = join(DATA_DIR, 'backups', 'pre-migrate');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `kanban-v${fromVersion}-${zonedStamp(new Date())}.db`);
  const tmp = `${target}.part`;
  rmSync(tmp, { force: true });
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const made = basename(target);
  for (const f of preMigrateToDrop(readdirSync(dir))) if (f !== made) dropSnapshot(dir, f);
  for (const f of sidecarOrphans(readdirSync(dir), (base) => preMigrateToDrop([base], 0).length > 0)) rmSync(join(dir, f), { force: true });
}

/* A snapshot someone opened with sqlite3 has its -wal and -shm beside it (the board itself checks a snapshot on a copy in
   a temporary folder, so it never leaves them). The rotation took the .db and left the pair for good. The suffixes are a
   function, not a module constant: the rotation runs while the base opens (`migrate()` above), before a constant down
   here is declared. */
function sidecars() { return ['-wal', '-shm', '-journal']; }
/** Removes the snapshot `name` in `dir` with its -wal, -shm and -journal. */
export function dropSnapshot(dir, name) {
  for (const f of [name, ...sidecars().map((s) => name + s)]) rmSync(join(dir, f), { force: true });
}
/** The -wal, -shm and -journal among `names` whose .db is not there — of snapshots, by `ours(baseName)`. Pure. */
export function sidecarOrphans(names, ours) {
  const have = new Set(names);
  return names.filter((f) => {
    const s = sidecars().find((x) => f.endsWith(x));
    if (!s) return false;
    const base = f.slice(0, -s.length);
    return ours(base) && !have.has(base);
  });
}

export function preMigrateToDrop(names, keep = 5) {
  const re = new RegExp(String.raw`^kanban-v(\d+)-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}|${ZONED})\.db$`);
  const snaps = names.map((f) => [f, re.exec(f)]).filter(([, m]) => m).map(([f, m]) => ({ f, at: stampTime(m[2]), v: Number(m[1]) }))
    .sort((a, b) => a.at - b.at || a.v - b.v);
  return snaps.slice(0, Math.max(0, snaps.length - keep)).map(({ f }) => f);
}

function legacyMigrate() {
  const tasksSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get()?.sql;
  if (tasksSql && !tasksSql.includes('backlog')) {
    db.pragma('foreign_keys = OFF');
    db.exec(`
      BEGIN;
      CREATE TABLE new_tasks (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id       INTEGER NOT NULL REFERENCES projects(id),
        task_no          INTEGER,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        status           TEXT NOT NULL DEFAULT 'backlog'
                           CHECK (status IN ('backlog','todo','doing','deploy','review','done','cancelled')),
        priority         INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
        labels           TEXT NOT NULL DEFAULT '[]',
        blocked          INTEGER NOT NULL DEFAULT 0,
        blocked_reason   TEXT,
        position         REAL NOT NULL DEFAULT 0,
        gh_issue_number  INTEGER,
        gh_issue_url     TEXT,
        gh_item_id       TEXT,
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
        done_at          TEXT
      );
      INSERT INTO new_tasks (id, project_id, title, description, status, priority, blocked, blocked_reason,
                             position, gh_issue_number, gh_issue_url, gh_item_id, created_at, updated_at, done_at)
        SELECT id, project_id, title, description, status, priority, blocked, blocked_reason,
               position, gh_issue_number, gh_issue_url, gh_item_id, created_at, updated_at, done_at
        FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE new_tasks RENAME TO tasks;
      DROP INDEX IF EXISTS idx_tasks_proj_status;
      COMMIT;
    `);
    db.pragma('foreign_keys = ON');
  }
  const projCols = db.prepare("SELECT name FROM pragma_table_info('projects')").all().map((c) => c.name);
  if (projCols.length && !projCols.includes('prefix')) db.exec('ALTER TABLE projects ADD COLUMN prefix TEXT');

  const taskCols = db.prepare("SELECT name FROM pragma_table_info('tasks')").all().map((c) => c.name);
  if (taskCols.length && !taskCols.includes('work_seconds')) {
    db.exec('ALTER TABLE tasks ADD COLUMN work_seconds INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE tasks ADD COLUMN work_started_at TEXT');
  }
  if (projCols.length && !projCols.includes('next_task_no')) db.exec('ALTER TABLE projects ADD COLUMN next_task_no INTEGER');
  if (projCols.length && !projCols.includes('description')) db.exec('ALTER TABLE projects ADD COLUMN description TEXT');
  if (projCols.length && !projCols.includes('pinned')) db.exec('ALTER TABLE projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  if (projCols.length && !projCols.includes('position')) db.exec('ALTER TABLE projects ADD COLUMN position REAL NOT NULL DEFAULT 0');

  const curTasksSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get()?.sql;
  if (curTasksSql && !curTasksSql.includes("'prep'")) {
    db.pragma('foreign_keys = OFF');
    db.exec(`
      BEGIN;
      CREATE TABLE new_tasks (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id       INTEGER NOT NULL REFERENCES projects(id),
        task_no          INTEGER,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        status           TEXT NOT NULL DEFAULT 'backlog'
                           CHECK (status IN ('backlog','todo','prep','doing','deploy','review','done','cancelled')),
        priority         INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
        labels           TEXT NOT NULL DEFAULT '[]',
        blocked          INTEGER NOT NULL DEFAULT 0,
        blocked_reason   TEXT,
        position         REAL NOT NULL DEFAULT 0,
        work_seconds     INTEGER NOT NULL DEFAULT 0,
        work_started_at  TEXT,
        gh_issue_number  INTEGER,
        gh_issue_url     TEXT,
        gh_item_id       TEXT,
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
        done_at          TEXT
      );
      INSERT INTO new_tasks (id, project_id, task_no, title, description, status, priority, labels,
                             blocked, blocked_reason, position, work_seconds, work_started_at,
                             gh_issue_number, gh_issue_url, gh_item_id, created_at, updated_at, done_at)
        SELECT id, project_id, task_no, title, description, status, priority, labels,
               blocked, blocked_reason, position, work_seconds, work_started_at,
               gh_issue_number, gh_issue_url, gh_item_id, created_at, updated_at, done_at
        FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE new_tasks RENAME TO tasks;
      COMMIT;
    `);
    db.pragma('foreign_keys = ON');
  }

  const tCols = db.prepare("SELECT name FROM pragma_table_info('tasks')").all().map((c) => c.name);
  if (tCols.length && !tCols.includes('pinned')) db.exec('ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  const lCols = db.prepare("SELECT name FROM pragma_table_info('task_links')").all().map((c) => c.name);
  if (lCols.length && !lCols.includes('kind')) db.exec("ALTER TABLE task_links ADD COLUMN kind TEXT NOT NULL DEFAULT 'related'");
  const cCols = db.prepare("SELECT name FROM pragma_table_info('task_comments')").all().map((c) => c.name);
  if (cCols.length && !cCols.includes('image')) db.exec('ALTER TABLE task_comments ADD COLUMN image TEXT');
}

export function kvGet(key) {
  return db.prepare('SELECT value FROM kv WHERE key = ?').get(key)?.value ?? null;
}
export function kvSet(key, value) {
  db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

const ERRORS_KEEP = 300;

const DEDUP_MS = 10000;
const lastLogged = new Map();
export function logError(source, scope, message, detail, opId = null) {
  try {
    const scopeStr = scope ? String(scope).slice(0, 200) : null;
    const msgStr = String(message).slice(0, 500);
    const key = `${source}${scopeStr}${msgStr}`;
    const now = Date.now();
    const seen = lastLogged.get(key);
    if (seen && now - seen.at < DEDUP_MS) {
      // ago, or on another operation's, a new failure was seen nowhere
      if (db.prepare('UPDATE app_errors SET repeats = repeats + 1 WHERE id = ? AND resolved_at IS NULL AND op_id IS ?').run(seen.id, opId ?? null).changes) return;
    }
    for (const [k, v] of lastLogged) { if (now - v.at >= DEDUP_MS) lastLogged.delete(k); }
    const info = db.prepare('INSERT INTO app_errors(source, scope, message, detail, op_id) VALUES(?, ?, ?, ?, ?)')
      .run(String(source), scopeStr, msgStr, detail ? String(detail).slice(0, 2000) : null, opId ?? null);
    lastLogged.set(key, { at: now, id: info.lastInsertRowid });
    db.prepare('DELETE FROM app_errors WHERE id NOT IN (SELECT id FROM app_errors ORDER BY id DESC LIMIT ?)').run(ERRORS_KEEP);
  } catch (e) {
    console.error('logError failed:', e?.message || e, '|', source, scope, message);
  }
}

export function clearErrors() {
  db.prepare('DELETE FROM app_errors').run();
  lastLogged.clear();
}

export function resolveErrors(opId) {
  if (!opId) return;
  try {
    db.prepare("UPDATE app_errors SET resolved_at = datetime('now') WHERE op_id = ? AND resolved_at IS NULL").run(opId);
  } catch {  }
}

export function uiLang() {
  const v = langOverride() || kvGet('ui.lang') || 'ru';
  return v === 'en' ? 'en' : 'ru';
}

export function ghOwner() { return ghOwnerEnv() || kvGet('gh.owner') || ''; }
export function ghRepo() { return ghRepoEnv() || kvGet('gh.repo') || ''; }
export function syncConfigured() { return Boolean(ghOwner() && ghRepo()); }

function backfill() {
  const used = usedPrefixes();
  for (const p of db.prepare('SELECT id, slug FROM projects WHERE prefix IS NULL').all()) {
    const prefix = genPrefix(p.slug, used);
    used.add(prefix);
    db.prepare('UPDATE projects SET prefix = ? WHERE id = ?').run(prefix, p.id);
  }
  db.exec(`
    UPDATE tasks SET task_no = (
      SELECT COUNT(*) FROM tasks t2 WHERE t2.project_id = tasks.project_id AND t2.id <= tasks.id
    ) WHERE task_no IS NULL;
  `);
  db.exec(`
    INSERT INTO task_events (task_id, status, created_at)
    SELECT id, status, done_at FROM tasks
    WHERE done_at IS NOT NULL AND status IN ('done','cancelled')
      AND NOT EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = tasks.id);
  `);
}

export function genPrefix(slug, used = new Set()) {
  const words = slug.replace(/[^a-z0-9-]/gi, '').split('-').filter(Boolean);
  let base = words.length >= 2
    ? words.map((w) => w[0]).join('').slice(0, 3).toUpperCase()
    : (words[0] || '').slice(0, 3).toUpperCase();
  if (base.length < 2) base = (base + 'XX').slice(0, 2);
  let prefix = base;
  let n = 2;
  while (used.has(prefix)) prefix = base + n++;
  return prefix;
}

export function nextPosition(projectId, status) {
  return db.prepare('SELECT COALESCE(MAX(position),0) AS mx FROM tasks WHERE project_id=? AND status=?')
    .get(projectId, status).mx + 1;
}

export function usedPrefixes() {
  return new Set(db.prepare('SELECT upper(prefix) AS p FROM projects WHERE prefix IS NOT NULL').all().map((r) => r.p));
}
export const makePrefix = (slug) => genPrefix(slug, usedPrefixes());

export function nextTaskNo(projectId) {
  db.prepare(`
    UPDATE projects SET next_task_no = COALESCE(
      next_task_no,
      -- acceptance CK-689: a key moved out (task_moves, CK-686) leads to its task — its number is taken too
      MAX((SELECT COALESCE(MAX(task_no), 0) FROM tasks WHERE project_id = ?),
          (SELECT COALESCE(MAX(task_no), 0) FROM task_moves WHERE project_id = ?)) + 1
    ) WHERE id = ?
  `).run(projectId, projectId, projectId);
  const { n } = db.prepare('SELECT next_task_no AS n FROM projects WHERE id = ?').get(projectId);
  db.prepare('UPDATE projects SET next_task_no = next_task_no + 1 WHERE id = ?').run(projectId);
  return n;
}

/** The ops a new `op` of a task replaces, as [where, ...args] over sync_queue, or null. Repeated set_* and update_issue
    of one task keep the last; a close and a reopen of one issue cancel out, only the latest still means anything. */
function replacedBy(op, taskId) {
  if (!taskId) return null;
  if (['set_status', 'set_priority', 'set_blocked', 'set_labels', 'update_issue'].includes(op)) return ['task_id = ? AND op = ?', taskId, op];
  if (op === 'close_issue' || op === 'reopen_issue') return ["task_id = ? AND op IN ('close_issue', 'reopen_issue')", taskId];
  return null;
}

export function opAnswering(row) {
  if (db.prepare('SELECT 1 FROM sync_queue WHERE id = ?').get(row.id)) return row.id;
  const slot = replacedBy(row.op, row.task_id);
  if (!slot) return row.id;
  const [where, ...args] = slot;
  return db.prepare(`SELECT id FROM sync_queue WHERE ${where} AND id > ? ORDER BY id DESC LIMIT 1`).get(...args, row.id)?.id ?? row.id;
}

export function enqueue(op, taskId, payload) {
  if (!syncConfigured()) return;
  const replaced = [];
  const slot = replacedBy(op, taskId);
  if (slot) {
    const [where, ...args] = slot;
    for (const r of db.prepare(`SELECT id FROM sync_queue WHERE ${where}`).all(...args)) replaced.push(r.id);
    db.prepare(`DELETE FROM sync_queue WHERE ${where}`).run(...args);
  }
  const info = db.prepare('INSERT INTO sync_queue (task_id, op, payload) VALUES (?, ?, ?)')
    .run(taskId, op, JSON.stringify(payload));
  if (replaced.length) {
    db.prepare(`UPDATE app_errors SET op_id = ? WHERE op_id IN (${replaced.map(() => '?').join(',')})`)
      .run(info.lastInsertRowid, ...replaced);
  }
}
