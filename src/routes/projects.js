import { scalarQuery, textProblem } from '../query-params.js';
import { shippedAll } from '../shipped.js';
import { gateOf, gateOfBoard } from '../ready-gate.js';
import { isGuest } from '../share.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join, basename, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { db, DATA_DIR, genPrefix, usedPrefixes, makePrefix, kvGet, kvSet, logError, enqueue } from '../db.js';
import { localRoot, panelUrl, panelInfo, pm2Home } from '../config.js';
import { bus, emit } from '../bus.js';
import { forgetRepoBase } from '../repo-base.js';
import { parsePm2Services, pm2DaemonUp, serializePm2Services } from '../pm2-services.js';
import { GENERIC_DEPLOY_SKILL, SKILL_NAME_RE, resolveSkillPath, skillInfo } from '../skills.js';
import { snapshotFile } from '../file-snapshot.js';
import { closeFinishedTerminals } from '../phantom.js';
import { snapshot } from '../task-shape.js';
import { kick } from '../sync/worker.js';
import { bin } from '../bin-path.js';
import { filesProblem } from '../worktrees.js';
import { sshHosts } from '../ssh-hosts.js';

const DEFAULT_CATEGORY = 'Other';
const LOCKED_CATEGORIES = new Set([DEFAULT_CATEGORY, 'Local']);
function extraCategories() {
  try {
    const v = JSON.parse(kvGet('ui.categories') || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return []; }
}
function setExtraCategories(list) {
  kvSet('ui.categories', JSON.stringify([...new Set(list)]));
}
function categoryNames() {
  const rows = db.prepare('SELECT DISTINCT COALESCE(NULLIF(category, \'\'), ?) AS cat FROM projects').all(DEFAULT_CATEGORY);
  return [...new Set([...rows.map((r) => r.cat), ...extraCategories()])];
}

function scanFolders() {
  let dirs;
  try {
    dirs = readdirSync(localRoot(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
  } catch { return { root: localRoot(), unregistered: [], missing: [] }; }
  const projects = db.prepare('SELECT slug, name, path, archived FROM projects').all();
  const underRoot = projects.filter((p) => p.path && p.path.startsWith(`${localRoot()}/`));
  const registered = new Set(underRoot.map((p) => basename(p.path)));
  const unregistered = dirs.filter((name) => !registered.has(name));
  const missing = underRoot
    .filter((p) => !p.archived && !existsSync(p.path))
    .map((p) => ({ slug: p.slug, name: p.name, path: p.path }));
  return { root: localRoot(), unregistered, missing };
}

function syncCategoryToPanel(project) {
  if (!panelInfo()) return;
  try {
    const services = parsePm2Services(project.pm2_services);
    if (!services.length || !existsSync(panelInfo())) return;
    const info = JSON.parse(readFileSync(panelInfo(), 'utf8'));
    let changed = false;
    for (const name of services) {
      if (info[name] && info[name].category !== project.category) {
        info[name].category = project.category;
        changed = true;
      }
    }
    if (changed) writeFileSync(panelInfo(), JSON.stringify(info, null, 2) + '\n');
  } catch {  }
}

const PATCHABLE = ['name', 'prefix', 'path', 'server_path', 'deploy_skill', 'server', 'pm2_services', 'domain', 'category', 'description', 'pinned', 'archived', 'ready_gate',
  'worktrees', 'worktree_files', 'worktree_setup', 'profile_id'];

const GUEST_GATE = { error: 'only the owner of the board says whether a project waits for the word', reason: 'guest' };
const GUEST_COPIES = { error: 'only the owner of the board says whether tasks get copies of the repository', reason: 'guest' };
const COPY_FIELDS = ['worktrees', 'worktree_files', 'worktree_setup'];
const GUEST_PROFILE = { error: 'only the owner of the board picks the launch profile of a project', reason: 'guest' };
/** What a request asks of the copies of tasks that it may not: a guest changing them, or lines that are not copy/link. */
function copiesRefusal(req, p) {
  const b = req.body || {};
  // the settings of a project send every field: only a change of these is refused
  const same = (k) => (k === 'worktrees' ? normField(k, b[k]) === (p?.worktrees || 0) : String(b[k] ?? '') === String(p?.[k] ?? ''));
  if (isGuest(req) && COPY_FIELDS.some((k) => b[k] !== undefined && !(p && same(k)))) return { code: 403, body: GUEST_COPIES };
  if (isGuest(req) && b.profile_id !== undefined && !(p && same('profile_id'))) return { code: 403, body: GUEST_PROFILE };
  if (typeof b.worktree_files === 'string') { const e = filesProblem(b.worktree_files); if (e) return { code: 400, body: { error: e, field: 'worktree_files' } }; }
  return null;
}
const FIELD_KIND = { pinned: 'flag', archived: 'flag', pm2_services: 'services', name: 'required', ready_gate: 'choice', worktrees: 'flag', profile_id: 'id' };
function badField(k, v) {
  const kind = FIELD_KIND[k] || 'text';
  if (kind === 'services') { // the names of processes: text, or a list of them
    const plain = (x) => typeof x === 'string' || typeof x === 'number';
    return v === null || plain(v) || (Array.isArray(v) && v.every(plain)) ? null : `${k}: expected a list of names`;
  }
  if (kind === 'required') return (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? null : `${k}: required, a non-empty string`;
  if (kind === 'choice') return v === null || v === 0 || v === 1 ? null : `${k}: expected null, 0 or 1`;
  if (kind === 'id') return v === null || (Number.isInteger(v) && db.prepare('SELECT 1 FROM launch_profiles WHERE id = ?').get(v)) ? null : `${k}: the id of a launch profile, or null`;
  if (kind === 'flag') {
    if (v === null || v === undefined) return `${k}: expected 0 or 1`;
    if (typeof v === 'boolean' || v === 0 || v === 1 || v === '0' || v === '1') return null;
    return `${k}: expected 0 or 1`;
  }
  if (v === null) return null;
  if (k === 'path' && String(v).includes('\0')) return `${k}: a folder has no such character in its name`; // every git call in it would throw
  if (typeof v === 'string' || typeof v === 'number') return null;
  return `${k}: expected a string`;
}
const normField = (k, v) => {
  if (FIELD_KIND[k] === 'flag') return (v === true || v === 1 || v === '1') ? 1 : 0;
  if (FIELD_KIND[k] === 'services' || FIELD_KIND[k] === 'choice' || FIELD_KIND[k] === 'id') return v;
  return v === null ? null : String(v);
};

export const SLUG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

export function projectBySlug(slug) {
  return db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug);
}

function checkPrefix(raw, selfId) {
  if (typeof raw !== 'string') return { error: 'prefix: 2-10 latin letters or digits, as a string' };
  const pref = raw.toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(pref)) return { error: 'prefix: 2-10 latin letters or digits' };
  const clash = db.prepare('SELECT id FROM projects WHERE upper(prefix) = ? AND id != COALESCE(?, -1)').get(pref, selfId ?? null);
  if (clash) return { error: 'prefix is taken by another project' };
  return { pref };
}

export function freeFolderFor(slug) {
  const base = String(slug).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'project';
  for (let i = 1; i <= 50; i++) {
    const dir = join(localRoot(), i === 1 ? base : `${base}-${i}`);
    if (!existsSync(dir)) return dir;
  }
  return null;
}

export function resolveProject(key) {
  if (!key) return null;
  return projectBySlug(key)
    || db.prepare('SELECT * FROM projects WHERE upper(prefix) = upper(?)').get(key);
}

let panelCache = { at: 0, data: null };

async function remoteStats() {
  const res = await fetch(panelUrl(), { signal: AbortSignal.timeout(8000) });
  const text = await res.text();
  const clean = text.replace(new RegExp('[\\u0000-\\u001f]', 'g'), (c) => (c === '\n' ? '\\n' : c === '\t' ? '\\t' : ''));
  const data = JSON.parse(clean);
  const list = Array.isArray(data) ? data : data.pm2 || [];
  return list.map((x) => ({
    name: x.name, status: x.status, uptime: x.uptime,
    restarts: x.restarts, memory: x.rssTotal ?? x.memory ?? 0, cpu: x.cpu ?? 0,
  }));
}

function localPm2Stats() {
  return new Promise((resolve, reject) => {
    // `pm2 jlist` with no daemon running starts one: nothing runs under pm2 here, so there is nothing to ask it
    if (!pm2DaemonUp(pm2Home())) return reject(new Error('no status source: pm2 runs no daemon on this machine and KB_PANEL_URL is not set'));
    execFile(bin('pm2'), ['jlist'], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        return reject(new Error(err.code === 'ENOENT'
          ? 'no status source configured: local pm2 was not found and KB_PANEL_URL is not set'
          : `pm2 jlist: ${String(err.message).slice(0, 120)}`));
      }
      try {
        const raw = stdout.slice(stdout.indexOf('['));
        resolve(JSON.parse(raw).map((p) => ({
          name: p.name, status: p.pm2_env?.status, uptime: p.pm2_env?.pm_uptime,
          restarts: p.pm2_env?.restart_time, memory: p.monit?.memory || 0, cpu: p.monit?.cpu || 0,
        })));
      } catch (e) { reject(new Error(`pm2 jlist: could not parse the output (${e.message})`)); }
    });
  });
}

async function serviceStats() {
  if (Date.now() - panelCache.at < 30000) return panelCache.data;
  const data = panelUrl() ? await remoteStats() : await localPm2Stats();
  panelCache = { at: Date.now(), data };
  return data;
}

/* The audit of 14.11.2026: every tab asks the list of projects after every move of a task, and it was counted anew each time,
   the board's switch of Ready to ship read from kv once a project (64 queries an answer; under 10 tabs and 5 Claudes the
   first route by its time in SQL). The answer is kept until an event that may change it — a task moved, made, deleted, a
   project changed — and never past PROJECTS_TTL_MS, the net for a write that sends no event; the events below change no
   figure of it. */
const PROJECTS_QUIET = new Set(['task.work', 'task.live', 'task.comment', 'task.linked', 'task.attached', 'task.checklist',
  'task.plan', 'task.epic', 'session.chat', 'sync.status', 'share.updated', 'automation.updated', 'limits.updated',
  'ask.created', 'ask.removed']);
export const PROJECTS_TTL_MS = 60_000;
let projectsKept = null; // {at, list}
bus.on('event', (ev) => { if (!PROJECTS_QUIET.has(ev?.type)) projectsKept = null; });
/** A write to the projects that sends no event (their order, a launch profile deleted) forgets the kept list itself. */
export const forgetProjects = () => { projectsKept = null; };

export default async function projectRoutes(app) {
  app.get('/api/projects', () => {
    if (projectsKept && Date.now() - projectsKept.at < PROJECTS_TTL_MS) return projectsKept.list;
    const board = gateOfBoard(); // once an answer, not once a project
    const list = db.prepare(`
      SELECT p.*,
        SUM(CASE WHEN t.status='backlog'   THEN 1 ELSE 0 END) AS c_backlog,
        SUM(CASE WHEN t.status='todo'      THEN 1 ELSE 0 END) AS c_todo,
        SUM(CASE WHEN t.status='prep'      THEN 1 ELSE 0 END) AS c_prep,
        SUM(CASE WHEN t.status='doing'     THEN 1 ELSE 0 END) AS c_doing,
        SUM(CASE WHEN t.status='ready'     THEN 1 ELSE 0 END) AS c_ready,
        SUM(CASE WHEN t.status='deploy'    THEN 1 ELSE 0 END) AS c_deploy,
        SUM(CASE WHEN t.status='review'    THEN 1 ELSE 0 END) AS c_review,
        -- reports of checks in Review (label check): the section Claude review does not list them, nor counts them
        SUM(CASE WHEN t.status='review' AND t.labels LIKE '%"check"%' THEN 1 ELSE 0 END) AS c_review_check,
        SUM(CASE WHEN t.status='done'      THEN 1 ELSE 0 END) AS c_done,
        SUM(CASE WHEN t.status='cancelled' THEN 1 ELSE 0 END) AS c_cancelled,
        SUM(CASE WHEN t.blocked=1 AND t.status NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS c_blocked
      FROM projects p
      LEFT JOIN tasks t ON t.project_id = p.id
      WHERE p.archived = 0
      GROUP BY p.id
      ORDER BY p.position, p.name COLLATE NOCASE
    `).all().map((p) => ({ ...p, ship_gate: gateOf(p.ready_gate, board) }));
    projectsKept = { at: Date.now(), list }; // built with no await: an event that comes later clears it
    return list;
  });

  app.get('/api/shipped', async (req, reply) => {
    const q = scalarQuery(req.query, ['project']);
    if (q.error) return reply.code(400).send({ error: q.error });
    const list = db.prepare(`SELECT DISTINCT p.id, p.slug, p.path FROM projects p JOIN tasks t ON t.project_id = p.id
      WHERE p.archived = 0 AND t.status IN ('ready', 'review')`).all().filter((p) => q.values.project === undefined || p.slug === q.values.project);
    return { tasks: await shippedAll(list) };
  });

  app.get('/api/projects/archived', () => db.prepare(`
    SELECT p.slug, p.name, p.category, p.archived,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS tasks_n
    FROM projects p WHERE p.archived = 1 ORDER BY p.name COLLATE NOCASE
  `).all());

  app.post('/api/projects/reorder', (req, reply) => {
    const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs : null;
    if (!slugs) return reply.code(400).send({ error: 'slugs[] required' });
    if (slugs.some((s) => typeof s !== 'string')) return reply.code(400).send({ error: 'slugs[]: expected strings' });
    const upd = db.prepare('UPDATE projects SET position = ? WHERE slug = ?');
    const tx = db.transaction((list) => list.forEach((s, i) => upd.run(i, s)));
    tx(slugs);
    forgetProjects();
    return { ok: true };
  });

  app.get('/api/categories', () => {
    const rows = db.prepare(`SELECT COALESCE(NULLIF(category, ''), ?) AS cat, COUNT(*) AS count
      FROM projects WHERE archived = 0
      GROUP BY COALESCE(NULLIF(category, ''), ?)
      ORDER BY MIN(position), MIN(name) COLLATE NOCASE`).all(DEFAULT_CATEGORY, DEFAULT_CATEGORY);
    const list = rows.map((r) => ({ name: r.cat, count: r.count, locked: LOCKED_CATEGORIES.has(r.cat) }));
    const have = new Set(rows.map((r) => r.cat));
    for (const name of extraCategories()) {
      if (!have.has(name)) list.push({ name, count: 0, locked: LOCKED_CATEGORIES.has(name) });
    }
    return list;
  });

  /* The type before String(): an object whose toString is not a function threw there — a 500 instead of a 400.
     A number is kept as text, as it always was. */
  const badCategory = (v) => v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number';
  app.post('/api/categories', (req, reply) => {
    if (badCategory(req.body?.name)) return reply.code(400).send({ error: 'name: the name of the category', field: 'name' });
    const name = String(req.body?.name || '').trim();
    if (!name) return reply.code(400).send({ error: 'name required' });
    if (name.length > 40) return reply.code(400).send({ error: 'category name: up to 40 characters' });
    if (categoryNames().includes(name)) return reply.code(409).send({ error: 'that category already exists' });
    setExtraCategories([...extraCategories(), name]);
    emit('category.updated', { name });
    return { ok: true, name };
  });

  app.patch('/api/categories/:name', (req, reply) => {
    const from = req.params.name;
    if (badCategory(req.body?.name)) return reply.code(400).send({ error: 'name: the name of the category', field: 'name' });
    const to = String(req.body?.name || '').trim();
    if (!to) return reply.code(400).send({ error: 'name required' });
    if (to.length > 40) return reply.code(400).send({ error: 'category name: up to 40 characters' });
    if (LOCKED_CATEGORIES.has(from)) return reply.code(400).send({ error: `the "${from}" category cannot be renamed` });
    if (!categoryNames().includes(from)) return reply.code(404).send({ error: 'category not found' });
    if (to !== from && categoryNames().includes(to)) return reply.code(409).send({ error: 'that category already exists' });
    db.prepare('UPDATE projects SET category = ?, updated_at = datetime(\'now\') WHERE category = ?').run(to, from);
    setExtraCategories(extraCategories().map((c) => (c === from ? to : c)));
    emit('category.updated', { name: to, from });
    return { ok: true, name: to };
  });

  app.delete('/api/categories/:name', (req, reply) => {
    const name = req.params.name;
    if (LOCKED_CATEGORIES.has(name)) return reply.code(400).send({ error: `the "${name}" category cannot be deleted` });
    if (!categoryNames().includes(name)) return reply.code(404).send({ error: 'category not found' });
    db.prepare('UPDATE projects SET category = NULL, updated_at = datetime(\'now\') WHERE category = ?').run(name);
    setExtraCategories(extraCategories().filter((c) => c !== name));
    emit('category.updated', { name, removed: true });
    return { ok: true };
  });

  app.get('/api/projects/folders', () => scanFolders());

  const FS_LIMIT = 500;
  app.get('/api/fs', (req, reply) => {
    const raw = req.query?.path;
    if (raw !== undefined && typeof raw !== 'string') return reply.code(400).send({ error: 'path: expected a string' });
    const dir = raw ? resolve(String(raw).replace(/^~(?=$|\/)/, homedir())) : localRoot();
    let st;
    try { st = statSync(dir); } catch { return reply.code(404).send({ error: 'no such folder' }); }
    if (!st.isDirectory()) return reply.code(400).send({ error: 'not a folder' });
    let names;
    try { names = readdirSync(dir, { withFileTypes: true }); }
    catch (e) { return reply.code(403).send({ error: `cannot read the folder: ${e.code || e.message}` }); }
    const dirs = names.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort();
    const parent = resolve(dir, '..');
    return {
      path: dir,
      parent: parent === dir ? null : parent,
      dirs: dirs.slice(0, FS_LIMIT),
      truncated: dirs.length > FS_LIMIT,
      home: homedir(),
      root: localRoot(),
    };
  });

  const PICKERS = {
    darwin: ['osascript', ['-e', 'tell application "System Events" to activate', '-e', 'POSIX path of (choose folder with prompt "Choose the project folder")']],
    linux: ['zenity', ['--file-selection', '--directory', '--title=Choose the project folder']],
  };
  app.post('/api/fs/pick', async (req, reply) => {
    const spec = PICKERS[process.platform];
    if (!spec) return reply.code(501).send({ error: `no folder dialog on ${process.platform}` });
    const [cmd, args] = spec;
    const res = await new Promise((done) => {
      execFile(bin(cmd), args, { timeout: 180000 }, (err, out, errOut) => done({ err, out: String(out || '').trim(), errOut: String(errOut || '') }));
    });
    if (res.err) {
      if (!res.out) return { path: null, cancelled: true };
      return reply.code(500).send({ error: res.errOut.trim() || res.err.message });
    }
    return { path: res.out || null, cancelled: !res.out };
  });

  app.post('/api/projects/:slug/folder', (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    if (p.path && existsSync(p.path)) return reply.code(409).send({ error: 'the project already has a folder', path: p.path });
    const dir = freeFolderFor(p.slug);
    if (!dir) return reply.code(409).send({ error: 'no free folder name for this project' });
    try { mkdirSync(dir, { recursive: true }); } catch (e) {
      logError('server', 'POST /api/projects/:slug/folder', `mkdir failed: ${e.message}`, dir);
      return reply.code(500).send({ error: `could not create the folder (${e.code || 'error'})` });
    }
    db.prepare("UPDATE projects SET path = ?, updated_at = datetime('now') WHERE id = ?").run(dir, p.id);
    forgetRepoBase(p.path);
    const fresh = resolveProject(p.slug);
    emit('project.updated', fresh);
    return reply.code(201).send(fresh);
  });

  app.post('/api/projects/folders', (req, reply) => {
    const raw = req.body?.name;
    if (raw !== undefined && raw !== null && typeof raw !== 'string' && typeof raw !== 'number') {
      return reply.code(400).send({ error: 'name: expected a string' });
    }
    const name = String(raw ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'name required' });
    if (!SLUG_RE.test(name)) {
      return reply.code(400).send({ error: 'folder name: latin letters, digits, ".", "-" and "_", up to 100 characters, no slashes, not starting with "." or "-"' });
    }
    const dir = join(localRoot(), name);
    if (db.prepare('SELECT slug FROM projects WHERE path = ?').get(dir)) {
      return reply.code(409).send({ error: 'folder is already on the board' });
    }
    if (projectBySlug(name)) return reply.code(409).send({ error: 'slug is taken' });
    const existed = existsSync(dir);
    if (!existed) {
      try { mkdirSync(dir, { recursive: true }); } catch (e) {
        logError('server', 'POST /api/projects/folders', `mkdir failed: ${e.message}`, dir);
        return reply.code(500).send({ error: `could not create the folder (${e.code || 'error'})` });
      }
    }
    db.prepare("INSERT INTO projects (slug, name, prefix, path, category) VALUES (?,?,?,?,'Local')")
      .run(name, name, makePrefix(name), dir);
    const p = projectBySlug(name);
    emit('project.updated', p);
    return reply.code(201).send({ ...p, created: !existed });
  });

  function badDeploySkill(body) {
    const ds = body?.deploy_skill;
    if (ds === undefined || ds === null || ds === '') return null;
    if ((typeof ds === 'string' || typeof ds === 'number') && SKILL_NAME_RE.test(String(ds))) return null;
    return 'deploy_skill: the skill name only (latin letters, digits, hyphen, underscore), no paths';
  }

  app.get('/api/projects/:slug', (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    return { ...p, deploy_skill_path: resolveSkillPath(p.deploy_skill), ship_gate: gateOf(p.ready_gate) };
  });

  const PROJECT_DOCS = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'README.md', 'ARCHITECTURE.md'];
  const DOC_MAX_BYTES = 512 * 1024;
  function docPath(project, name) {
    if (!project?.path || !PROJECT_DOCS.includes(name)) return null;
    const base = resolve(project.path);
    const p = resolve(base, name);
    return p.startsWith(base + sep) ? p : null;
  }

  app.get('/api/projects/:slug/docs', (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    const docs = PROJECT_DOCS.map((name) => {
      const path = docPath(p, name);
      let st = null;
      try { st = path ? statSync(path) : null; } catch {  }
      return { name, path, exists: Boolean(st?.isFile()), size: st?.size ?? null, mtime: st ? new Date(st.mtimeMs).toISOString() : null };
    })
      .filter((d) => d.exists || d.name === 'CLAUDE.md');
    const skill = p.deploy_skill ? skillInfo(p.deploy_skill) : null;
    // carries the owner's user name and folders, and a guest cannot edit these files anyway (OWNER_ONLY)
    if (isGuest(req)) {
      return {
        path: null,
        path_exists: Boolean(p.path && existsSync(p.path)),
        paths_hidden: true,
        docs: docs.map((d) => ({ ...d, path: null })),
        skill: skill && { ...skill, path: null, real_path: null, generic: p.deploy_skill === GENERIC_DEPLOY_SKILL },
      };
    }
    return {
      path: p.path || null,
      path_exists: Boolean(p.path && existsSync(p.path)),
      docs,
      skill: skill && { ...skill, generic: p.deploy_skill === GENERIC_DEPLOY_SKILL },
    };
  });

  function docRealPath(path) {
    try { return realpathSync(path); } catch {  }
    try { return join(realpathSync(join(path, '..')), path.split(sep).pop()); } catch { return path; }
  }

  app.get('/api/projects/:slug/docs/:name', (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    const path = docPath(p, req.params.name);
    if (!path) return reply.code(400).send({ error: 'unknown document' });
    let buf;
    try { buf = readFileSync(path); } catch { return reply.code(404).send({ error: 'the file is not there' }); }
    const guest = isGuest(req);
    return {
      name: req.params.name,
      path: guest ? null : path,
      real_path: guest ? null : docRealPath(path),
      text: buf.subarray(0, DOC_MAX_BYTES).toString('utf8'),
      truncated: buf.length > DOC_MAX_BYTES,
    };
  });

  app.put('/api/projects/:slug/docs/:name', (req, reply) => {
    if (process.env.KB_PREVIEW_TTL_MS) return reply.code(403).send({ error: 'this is a check board opened from a backup — it does not write files' });
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    const path = docPath(p, req.params.name);
    if (!path) return reply.code(400).send({ error: 'unknown document' });
    const text = req.body?.text;
    if (typeof text !== 'string') return reply.code(400).send({ error: 'text is required' });
    if (Buffer.byteLength(text) > DOC_MAX_BYTES) return reply.code(413).send({ error: `the file is larger than ${Math.round(DOC_MAX_BYTES / 1024)} KB` });
    if (!existsSync(p.path)) return reply.code(400).send({ error: 'the project folder is not there' });
    const real = docRealPath(path);
    if (req.body?.confirm_path !== real) {
      return reply.code(409).send({ error: 'the file on disk is not the one the page was editing', real_path: real });
    }
    const backup = snapshotFile('docs', `${encodeURIComponent(p.slug)}-${req.params.name}`, path);
    writeFileSync(path, text);
    const st = statSync(path);
    return { name: req.params.name, path, real_path: real, size: st.size, mtime: new Date(st.mtimeMs).toISOString(), backup, backup_name: backup ? backup.split(sep).pop() : null };
  });

  app.get('/api/projects/:slug/status', async (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    const services = parsePm2Services(p.pm2_services);
    if (!services.length) return reply.code(404).send({ error: 'the project has no pm2 services' });
    let stats;
    try {
      stats = await serviceStats();
    } catch (e) {
      return reply.code(502).send({ error: panelUrl() ? `status source (${panelUrl()}) is unavailable: ${e.message}` : e.message });
    }
    return services.map((name) => {
      const proc = stats.find((x) => x.name === name);
      if (!proc) return { name, status: 'not found' };
      return {
        name,
        status: proc.status,
        uptime_h: proc.uptime ? Math.round((Date.now() - proc.uptime) / 3600000) : null,
        restarts: proc.restarts,
        mem_mb: Math.round((proc.memory || 0) / 1048576),
        cpu: proc.cpu,
      };
    });
  });

  app.post('/api/projects/clone', async (req, reply) => {
    const odd = textProblem(req.body, ['url', 'name']);
    if (odd) return reply.code(400).send(odd);
    const url = String(req.body?.url || '').trim();
    let name = String(req.body?.name || '').trim();
    if (!/^(https:\/\/|git@)[\w.@:/~-]+$/.test(url)) return reply.code(400).send({ error: 'git URL: https://… or git@…' });
    if (!name) name = url.split('/').pop().replace(/\.git$/, '');
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) return reply.code(400).send({ error: 'folder name: latin letters, digits, - and _' });
    const dir = join(localRoot(), name);
    if (existsSync(dir)) return reply.code(409).send({ error: `folder ${name} already exists in ${localRoot()}` });
    try {
      await new Promise((resolve, reject) => execFile(bin('git'), ['clone', '--', url, dir], {
        timeout: 180000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' },
      }, (err, _out, serr) => (err ? reject(new Error(String(serr || err.message).slice(0, 300))) : resolve())));
    } catch (e) { return reply.code(502).send({ error: `git clone: ${e.message}` }); }
    return { path: dir, name };
  });

  app.post('/api/projects/server-git', async (req, reply) => {
    const odd = textProblem(req.body, ['server', 'path']);
    if (odd) return reply.code(400).send(odd);
    const server = String(req.body?.server || '').trim();
    const path = String(req.body?.path || '').trim();
    if (!server || !path) return reply.code(400).send({ error: 'server and path are required' });
    if (!/^[\w.@][\w.@-]*$/.test(server)) return reply.code(400).send({ error: 'server: an ssh alias or host, no options or spaces' });
    if (/["'`;|&$\\]/.test(path)) return reply.code(400).send({ error: 'path: invalid characters' });
    if (/[\x00-\x1f]/.test(path)) return reply.code(400).send({ error: 'path: control characters are not allowed' });
    const sshRun = (cmd) => new Promise((resolve) => execFile(bin('ssh'),
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', server, cmd],
      { timeout: 20000 }, (err, out, serr) => resolve({ err, out: String(out || '').trim(), serr: String(serr || '').trim() })));
    const dirCheck = await sshRun(`test -d "${path}" && echo yes`);
    if (dirCheck.out !== 'yes') {
      return reply.code(502).send({ error: `ssh/directory: ${dirCheck.serr || `no ${path} directory, or no access to ${server}`}` });
    }
    if (req.body?.init) {
      const r = await sshRun(`git -C "${path}" init`);
      if (r.err) return reply.code(502).send({ error: `git init: ${r.serr || 'failed'}` });
      return { git: true, initialized: true };
    }
    const r = await sshRun(`git -C "${path}" rev-parse --is-inside-work-tree`);
    return { git: !r.err && r.out === 'true' };
  });

  app.get('/api/projects/ssh-hosts', async () => ({
    hosts: sshHosts({ home: homedir(), projects: db.prepare("SELECT slug, name, server FROM projects WHERE archived = 0 AND server IS NOT NULL AND server <> '' ORDER BY position, id").all() }),
  }));

  app.post('/api/projects/ssh-check', async (req, reply) => {
    const odd = textProblem(req.body, ['server', 'path']);
    if (odd) return reply.code(400).send(odd);
    const server = String(req.body?.server || '').trim();
    const path = String(req.body?.path || '').trim();
    if (!server) return reply.code(400).send({ error: 'server is required' });
    if (!/^[\w.@][\w.@-]*$/.test(server)) return reply.code(400).send({ error: 'server: an ssh alias or host, no options or spaces' });
    if (path && /["'`;|&$\\]/.test(path)) return reply.code(400).send({ error: 'path: invalid characters' });
    if (/[\x00-\x1f]/.test(path)) return reply.code(400).send({ error: 'path: control characters are not allowed' });
    const cmd = path ? `test -d "${path}" && echo dir || echo nodir` : 'echo ok';
    const res = await new Promise((done) => execFile(bin('ssh'),
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', server, cmd],
      { timeout: 20000 }, (err, out, serr) => done({ err, out: String(out || '').trim(), serr: String(serr || '').trim() })));
    if (res.err) {
      const t = res.serr;
      const why = /permission denied|publickey/i.test(t) ? 'key_refused'
        : /host key verification/i.test(t) ? 'host_key'
          : /could not resolve|name or service not known|no address/i.test(t) ? 'unknown_host'
            : /connection refused|timed out|no route/i.test(t) || res.err.killed ? 'unreachable'
              : 'failed';
      return reply.code(502).send({ ok: false, reason: why, detail: t.split('\n').filter(Boolean).at(-1) || res.err.message });
    }
    return { ok: true, path_exists: path ? res.out.includes('dir') && !res.out.includes('nodir') : null };
  });

  const DEMO_TEXTS = {
    ru: {
      name: 'Демо-проект',
      about: 'Пример: как выглядит доска в работе. Удаляется в настройках проекта.',
      rows: [
        ['Идея из бэклога', 'Сюда падают все идеи. Кнопка копирования на колонке «Бэклог» копирует промпт для разбора бэклога Claude-ом.', 'backlog', 0, '[]', 0],
        ['Задача с чек-листом', 'Открой карточку — под описанием чек-лист. Пункты добавляются иконкой в правом углу описания.', 'backlog', 1, '["enhancement"]', 0],
        ['Готова к работе', 'Колонка «Сделать» — очередь для Claude: kb take возьмёт следующую отсюда. Кнопка копирования копирует готовый промпт.', 'todo', 3, '["feature"]', 0],
        ['Связанная задача', 'Связи рисуются линией на доске (меню ⋯ в карточке → «Связать»). Эта связана со следующей.', 'todo', 2, '["ui"]', 0],
        ['На проверке', 'Claude доводит задачу до «Проверяю» и останавливается — принимает или возвращает человек.', 'review', 2, '["bug"]', 1800],
        ['Уже готова', 'Принятые задачи копятся в «Готово» и считаются в метриках дашборда.', 'done', 1, '[]', 3600],
      ],
      ready: ['Ждёт твоей команды', 'С настройкой «Ждать команды перед выкаткой» Claude останавливается здесь: готово и проверено, в main ещё нет. Выкатывает по твоему слову.', 'ready', 2, '[]', 900],
      checklist: ['посмотреть колонки доски', 'открыть карточку и таймлайн', 'удалить демо, когда надоест'],
    },
    en: {
      name: 'Demo project',
      about: 'An example of the board at work. Delete it any time in the project settings.',
      rows: [
        ['An idea in the backlog', 'All ideas land here. The copy button on the Backlog column copies a grooming prompt for Claude.', 'backlog', 0, '[]', 0],
        ['Task with a checklist', 'Open the card — there is a checklist under the description. Add items with the icon in the top-right corner of the description.', 'backlog', 1, '["enhancement"]', 0],
        ['Ready to work on', 'The To do column is Claude\'s queue: kb take picks the next task from here. The copy button copies a ready-made prompt.', 'todo', 3, '["feature"]', 0],
        ['A linked task', 'Links are drawn as lines on the board (card menu ⋯ → Link). This one is linked to the next task.', 'todo', 2, '["ui"]', 0],
        ['In review', 'Claude takes a task up to Review and stops — accepting or returning it is always up to the human.', 'review', 2, '["bug"]', 1800],
        ['Already done', 'Accepted tasks pile up in Done and feed the dashboard metrics.', 'done', 1, '[]', 3600],
      ],
      ready: ['Waiting for your word', 'With «Wait for the word before shipping» on, Claude stops here: done and checked, not on main yet. It ships once you say so.', 'ready', 2, '[]', 900],
      checklist: ['look through the board columns', 'open a card and its timeline', 'delete the demo when done with it'],
    },
  };

  app.post('/api/projects/demo', (req, reply) => {
    if (projectBySlug('demo')) return reply.code(409).send({ error: 'the demo project already exists' });
    const texts = DEMO_TEXTS[req.body?.lang === 'en' ? 'en' : 'ru'];
    const T = { ...texts, rows: gateOfBoard() ? [...texts.rows, texts.ready] : texts.rows };
    const used = usedPrefixes();
    const prefix = used.has('DEMO') ? genPrefix('demo', used) : 'DEMO';
    db.prepare("INSERT INTO projects (slug, name, prefix, category, description) VALUES ('demo', ?, ?, ?, ?)")
      .run(T.name, prefix, 'Other', T.about);
    const pid = projectBySlug('demo').id;
    const ins = db.prepare(`INSERT INTO tasks (project_id, task_no, title, description, status, priority, labels, done_at, work_seconds)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const doneAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const tx = db.transaction(() => {
      const ids = T.rows.map(([title, desc, status, pri, labels, work], i) =>
        ins.run(pid, i + 1, title, desc, status, pri, labels, status === 'done' ? doneAt : null, work).lastInsertRowid);
      db.prepare('UPDATE projects SET next_task_no = ? WHERE id = ?').run(T.rows.length + 1, pid);
      db.prepare("INSERT INTO task_links (task_id, linked_task_id, kind) VALUES (?, ?, 'related')")
        .run(Math.min(ids[2], ids[3]), Math.max(ids[2], ids[3]));
      const chk = db.prepare('INSERT INTO task_checklist (task_id, text, done, position) VALUES (?, ?, ?, ?)');
      T.checklist.forEach((text, i) => chk.run(ids[1], text, i === 0 ? 1 : 0, i + 1));
      db.prepare("INSERT INTO task_events (task_id, status, created_at) VALUES (?, 'done', datetime('now'))").run(ids[5]);
      db.prepare("INSERT INTO task_events (task_id, status, created_at) VALUES (?, 'review', datetime('now'))").run(ids[4]);
    });
    tx();
    const p = projectBySlug('demo');
    emit('project.updated', p);
    return reply.code(201).send(p);
  });

  app.delete('/api/projects/demo', (req, reply) => {
    const p = projectBySlug('demo');
    if (!p) return reply.code(404).send({ error: 'there is no demo project' });
    const tasks = db.prepare(`SELECT t.*, p.slug AS project, (p.prefix || '-' || t.task_no) AS key
      FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.project_id = ?`).all(p.id);
    const withIssue = tasks.filter((t) => t.gh_issue_number);
    db.transaction(() => {
      for (const t of tasks) db.prepare('DELETE FROM sync_queue WHERE task_id = ?').run(t.id);
      db.prepare('DELETE FROM tasks WHERE project_id = ?').run(p.id);
      db.prepare('DELETE FROM projects WHERE id = ?').run(p.id);
      for (const t of withIssue) enqueue('delete_issue', null, snapshot(t));
    })();
    if (withIssue.length) kick();
    for (const t of tasks) rmSync(join(DATA_DIR, 'attachments', String(t.id)), { recursive: true, force: true });
    closeFinishedTerminals().catch(() => {});
    emit('project.updated', { slug: 'demo', deleted: true });
    return { ok: true };
  });

  app.post('/api/projects', (req, reply) => {
    const { slug, name } = req.body || {};
    if (!slug || !name) return reply.code(400).send({ error: 'slug and name required' });
    if (typeof slug !== 'string' || typeof name !== 'string') {
      return reply.code(400).send({ error: 'slug and name: expected strings' });
    }
    if (!SLUG_RE.test(slug)) {
      return reply.code(400).send({ error: 'slug: latin letters, digits, ".", "-" and "_", up to 100 characters, one path segment, not starting with "." or "-"' });
    }
    if (projectBySlug(slug)) return reply.code(409).send({ error: 'slug exists' });
    if (req.body.ready_gate !== undefined && isGuest(req)) return reply.code(403).send(GUEST_GATE);
    const copies = copiesRefusal(req, null);
    if (copies) return reply.code(copies.code).send(copies.body);
    const dsErr = badDeploySkill(req.body);
    if (dsErr) return reply.code(400).send({ error: dsErr });
    const fields = { slug, name, prefix: makePrefix(slug) };
    for (const k of PATCHABLE) {
      if (req.body[k] === undefined) continue;
      const bad = badField(k, req.body[k]);
      if (bad) return reply.code(400).send({ error: bad });
      fields[k] = normField(k, req.body[k]);
    }
    // The field is documented as "comma-separated string <-> JSON", so store the canonical
    // form instead of whatever the caller sent (readers stay tolerant for older rows).
    if (fields.pm2_services !== undefined) fields.pm2_services = serializePm2Services(fields.pm2_services);
    const pc = checkPrefix(fields.prefix, null);
    if (pc.error) return reply.code(400).send({ error: pc.error });
    fields.prefix = pc.pref;
    const cols = Object.keys(fields);
    db.prepare(`INSERT INTO projects (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      .run(...cols.map((k) => fields[k]));
    const p = projectBySlug(slug);
    emit('project.updated', p);
    return reply.code(201).send(p);
  });

  app.patch('/api/projects/:slug', (req, reply) => {
    const p = resolveProject(req.params.slug);
    if (!p) return reply.code(404).send({ error: 'project not found' });
    if (req.body?.ready_gate !== undefined && req.body.ready_gate !== p.ready_gate && isGuest(req)) return reply.code(403).send(GUEST_GATE);
    const copies = copiesRefusal(req, p);
    if (copies) return reply.code(copies.code).send(copies.body);
    const dsErr = badDeploySkill(req.body);
    if (dsErr) return reply.code(400).send({ error: dsErr });
    if (req.body?.prefix !== undefined) {
      const pc = checkPrefix(req.body.prefix, p.id);
      if (pc.error) return reply.code(400).send({ error: pc.error });
      req.body.prefix = pc.pref;
    }
    const updates = [];
    const values = [];
    for (const k of PATCHABLE) {
      if (req.body && req.body[k] !== undefined) {
        const bad = badField(k, req.body[k]);
        if (bad) return reply.code(400).send({ error: bad });
        updates.push(`${k} = ?`);
        values.push(k === 'pm2_services' ? serializePm2Services(req.body[k]) : normField(k, req.body[k]));
      }
    }
    if (updates.length) {
      values.push(p.id);
      db.prepare(`UPDATE projects SET ${updates.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...values);
    }
    // by id: the address may be the prefix this very request has changed — looked up by it again, nothing was found and the answer never came
    const fresh = db.prepare('SELECT * FROM projects WHERE id = ?').get(p.id);
    if (req.body?.path !== undefined && req.body.path !== p.path) {
      forgetRepoBase(p.path);
      forgetRepoBase(fresh.path);
    }
    if (req.body?.category !== undefined && req.body.category !== p.category) syncCategoryToPanel(fresh);
    emit('project.updated', fresh);
    return fresh;
  });
}
