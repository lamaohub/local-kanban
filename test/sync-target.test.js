// The real routes, the real queue and the real github.js talk to a stand-in gh that writes down every call.
// Run: node --test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import Fastify from 'fastify';

let app, tmp, log, db, kvSet, worker, LABELS;
const A = { owner: 'me', repo: 'me/old' };
const B = { owner: 'me', repo: 'me/new' };

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-target-'));
  log = join(tmp, 'calls.jsonl');
  const gh = join(tmp, 'gh');
  writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
const out = (s) => { fs.writeSync(1, s); process.exit(0); };
const [a, b] = args;
if (a === 'label' && b === 'list') out(fs.readFileSync(${JSON.stringify(join(tmp, 'labels.json'))}, 'utf8'));
if (a === 'issue' && b === 'create') setTimeout(() => out('https://github.com/' + flag('-R') + '/issues/700\\n'), Number(process.env.GH_SLOW || 0));
else if (a === 'issue' && b === 'view') out(JSON.stringify({ labels: [], state: 'OPEN' }));
else if (a === 'project' && b === 'item-add') out(JSON.stringify({ id: 'item-new' }));
else out('');
`);
  chmodSync(gh, 0o755);
  Object.assign(process.env, { KB_DATA_DIR: tmp, KB_GH_BIN: gh });
  delete process.env.KB_GH_OWNER;
  delete process.env.KB_GH_REPO;
  ({ db, kvSet } = await import('../src/db.js'));
  ({ LABELS } = await import('../src/sync/github.js'));
  writeFileSync(join(tmp, 'labels.json'), JSON.stringify(Object.keys(LABELS).map((name) => ({ name }))));
  worker = await import('../src/sync/worker.js');
  worker.ghState.available = true; worker.ghState.lastCheck = Date.now() + 1e9;
  app = Fastify();
  await app.register((await import('../src/routes/tasks.js')).default);
  await app.register((await import('../src/routes/system.js')).default);
  await app.ready();
});
after(async () => {
  await app?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const STATUSES = ['backlog', 'todo', 'prep', 'doing', 'ready', 'deploy', 'review', 'done', 'cancelled'];
beforeEach(() => {
  for (const t of ['sync_queue', 'tasks', 'projects', 'app_errors']) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM kv WHERE key LIKE 'gh.%'").run();
  kvSet('sync.paused', '1'); // the queue goes only when a test drains it
  kvSet('gh.owner', A.owner); kvSet('gh.repo', A.repo);
  db.prepare("INSERT INTO projects (id, slug, prefix, name, gh_project_number, gh_project_id, gh_status_field_id, gh_status_options) VALUES (1, 'demo', 'DM', 'Demo', 3, 'P3', 'F3', ?)")
    .run(JSON.stringify(Object.fromEntries(STATUSES.map((s) => [s, `opt-${s}`]))));
  const add = db.prepare('INSERT INTO tasks (id, project_id, task_no, title, status, gh_issue_number, gh_issue_url, gh_item_id) VALUES (?, 1, ?, ?, ?, ?, ?, ?)');
  add.run(1, 1, 'open', 'todo', 5, 'https://github.com/me/old/issues/5', 'item-5');
  add.run(2, 2, 'closed', 'done', 6, 'https://github.com/me/old/issues/6', 'item-6');
  add.run(3, 3, 'not mirrored yet', 'todo', null, null, null);
  if (existsSync(log)) rmSync(log);
});
const save = (body) => app.inject({ method: 'POST', url: '/api/sync/config', payload: body });
const task = (id) => db.prepare('SELECT gh_issue_number AS n, gh_issue_url AS url, gh_item_id AS item FROM tasks WHERE id = ?').get(id);
const ops = () => db.prepare('SELECT op, task_id FROM sync_queue ORDER BY id').all().map((r) => `${r.op}:${r.task_id}`);
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const drainAll = async () => {
  kvSet('sync.paused', '0');
  for (let i = 0; i < 6; i++) { db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now', '-1 second')").run(); await worker.drain(); }
};
const edit = (id) => app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, payload: { title: `edited ${id}` } });

test('another repository is not saved until the person says what it is', async () => {
  const r = await save(B);
  assert.equal(r.statusCode, 409, r.body);
  const { reason, issues_n, boards_n, from, to } = r.json();
  assert.deepEqual({ reason, issues_n, boards_n, from, to }, { reason: 'target-changed', issues_n: 2, boards_n: 0, from: A, to: B });
  assert.equal((await app.inject('/api/sync')).json().repo, A.repo, 'the repository changed before the answer');
  assert.deepEqual(task(1), { n: 5, url: 'https://github.com/me/old/issues/5', item: 'item-5' });
  assert.equal((await save({ ...B, target: 'maybe' })).statusCode, 400);
});

test('another repository: the old numbers are forgotten, and no edit goes to them', async () => {
  await edit(1);
  await app.inject({ method: 'DELETE', url: '/api/tasks/2' }); // its issue #6 waits to be closed — in the old repository
  assert.ok(ops().includes('delete_issue:null'));
  const r = await save({ ...B, target: 'other' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().backfilled, 2);
  assert.deepEqual(ops(), ['create_issue:1', 'create_issue:3'], 'operations of the old repository stayed in the queue');
  await edit(1);
  await drainAll();
  const touched = calls().filter((a) => a[0] === 'issue');
  assert.ok(touched.length >= 3);
  assert.ok(touched.every((a) => a[a.indexOf('-R') + 1] === B.repo));
  assert.ok(!touched.some((a) => ['5', '6'].includes(a[2])), `an issue of somebody else was changed: ${JSON.stringify(touched)}`);
  assert.equal(task(1).url, 'https://github.com/me/new/issues/700');
  assert.equal(db.prepare('SELECT gh_project_id AS p FROM projects').get().p, 'P3', 'the owner is the same — so are the boards');
});

test('a closed task gets no issue of its own at the change, and forgets the old one', async () => {
  await save({ ...B, target: 'other' });
  assert.deepEqual(task(2), { n: null, url: null, item: null });
  assert.ok(!ops().includes('create_issue:2'));
});

test('the repository renamed: the numbers stay, the addresses are the new ones', async () => {
  const r = await save({ ...B, target: 'renamed' });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(task(1), { n: 5, url: 'https://github.com/me/new/issues/5', item: 'item-5' });
  assert.deepEqual(ops(), []);
  assert.equal((await save(B)).statusCode, 200, 'the same target is asked about again');
});

test('the case of a name is not another repository, and a board with no issues is not asked', async () => {
  assert.equal((await save({ owner: 'Me', repo: 'Me/Old' })).statusCode, 200);
  db.prepare('UPDATE tasks SET gh_issue_number = NULL, gh_issue_url = NULL').run();
  assert.equal((await save(B)).statusCode, 200);
});

test('switched off and pointed elsewhere later, the board still asks', async () => {
  assert.equal((await save({ owner: '', repo: '' })).statusCode, 200, 'switching off asks nothing');
  assert.equal((await save(B)).statusCode, 409);
  assert.equal((await save({ owner: 'other', repo: A.repo })).json().boards_n, 1, 'the owner of the boards changed while the sync was off');
  assert.equal((await save(A)).statusCode, 200, 'back to the same place there is nothing to ask');
  // a board switched off before the last target was kept: the addresses of its issues tell
  await save({ owner: '', repo: '' });
  db.prepare("DELETE FROM kv WHERE key LIKE 'gh.last%'").run();
  const r = await save(B);
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().from.repo, A.repo);
});

test('another owner of the boards: the issues stay, their cards go to new boards', async () => {
  const to = { owner: 'team', repo: A.repo };
  const asked = await save(to);
  assert.deepEqual([asked.statusCode, asked.json().issues_n, asked.json().boards_n], [409, 0, 1]);
  assert.equal((await save({ ...to, target: 'other' })).statusCode, 200);
  assert.deepEqual(db.prepare('SELECT gh_project_number AS n, gh_project_id AS id FROM projects').get(), { n: null, id: null });
  assert.deepEqual(task(1), { n: 5, url: 'https://github.com/me/old/issues/5', item: null });
  assert.deepEqual(ops(), ['create_issue:1', 'create_issue:3']);
  // a closed task opened again gets its card too
  db.prepare("UPDATE projects SET gh_project_number = 9, gh_project_id = 'P9', gh_status_field_id = 'F9', gh_status_options = ?").run(JSON.stringify(Object.fromEntries(STATUSES.map((s) => [s, `o-${s}`]))));
  db.prepare('DELETE FROM sync_queue').run();
  await app.inject({ method: 'PATCH', url: '/api/tasks/2', payload: { status: 'todo' } });
  await drainAll();
  assert.equal(task(2).item, 'item-new');
  assert.deepEqual(ops(), []);
});

test('an issue being made while the repository changes does not leave its number to the new one', async () => {
  db.prepare('UPDATE tasks SET gh_issue_number = NULL, gh_issue_url = NULL, gh_item_id = NULL').run();
  await edit(3);
  process.env.GH_SLOW = '400';
  try {
    kvSet('sync.paused', '0');
    const pass = worker.drain();
    while (!calls().some((a) => a[1] === 'create')) await new Promise((r) => { setTimeout(r, 20); });
    const r = await save(B);
    assert.equal(r.statusCode, 409, 'the issue made a moment ago in the old repository was not seen');
    await pass;
    assert.equal(task(3).url, 'https://github.com/me/old/issues/700');
  } finally { delete process.env.GH_SLOW; }
});

// the page: what it asks, and what it sends back
test('the page asks once and sends the answer; taken back, nothing is saved', async () => {
  const src = readFileSync(new URL('../public/js/sync-target.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const sent = [];
  let pick = true;
  let refuse = Object.assign(new Error('x'), { status: 409, body: { reason: 'target-changed', issues_n: 2, boards_n: 0, from: A, to: B } });
  const box = { tr: (s) => s, asked: [], styledConfirm: async (m, o) => { box.asked.push(`${m}\n${o.detail}`); return pick; },
    api: async (m, u, body) => { sent.push({ ...body }); if (!body.target && refuse) throw refuse; return { ok: true }; } };
  vm.runInNewContext(src, box);
  await box.saveSyncTarget('me', 'me/new');
  assert.deepEqual(sent, [B, { ...B, target: 'other' }]);
  assert.match(box.asked[0], /another repository[^]*me\/old → me\/new\nTasks with an issue in the old repository: 2\n/);
  pick = 'alt';
  await box.saveSyncTarget('me', 'me/new');
  assert.equal(sent.at(-1).target, 'renamed');
  pick = false;
  sent.length = 0;
  assert.equal(await box.saveSyncTarget('me', 'me/new'), null);
  assert.equal(sent.length, 1);
  refuse = Object.assign(new Error('repo: expected owner/name'), { status: 400, body: {} });
  await assert.rejects(box.saveSyncTarget('me', 'new'), /expected owner/);
});
