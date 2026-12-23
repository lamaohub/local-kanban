// What a failure halfway leaves behind, on the board and on GitHub: a GitHub project per retry, a label that stays on the issue,
// issues of a deleted demo left open, a task on the board with no place in the queue. The real routes, worker and github.js talk
// to a stand-in gh (KB_GH_BIN) that fails when told to. Real GitHub is never called.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

let tmp, state, db, drain, app;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-test-'));
  state = join(tmp, 'github.json');
  const gh = join(tmp, 'gh');
  writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const S = ${JSON.stringify(state)};
const st = JSON.parse(fs.readFileSync(S, 'utf8'));
const a = process.argv.slice(2);
const what = a.slice(0, 2).join(' ');
const flag = (n) => a[a.indexOf(n) + 1];
st.calls.push([what, what === 'issue close' ? a[2] : '', a.includes('--remove-label') ? '-' + flag('--remove-label') : ''].filter(Boolean).join(' '));
const end = (out, code) => { fs.writeFileSync(S, JSON.stringify(st)); fs.writeSync(code ? 2 : 1, out); process.exit(code); };
if (st.fail[what] > 0) { st.fail[what] -= 1; end('HTTP 502: Bad Gateway', 1); }
const options = ['Backlog', 'To do', 'Prep', 'Doing', 'Ready to ship', 'Deploying', 'Review', 'Done', 'Cancelled'].map((name, i) => ({ id: 'o' + i, name }));
end({ 'label list': () => '[]', 'issue view': () => JSON.stringify({ labels: [{ name: 'bug' }], state: 'OPEN' }),
  'project create': () => JSON.stringify({ number: ++st.projects, id: 'PVT_' + st.projects }),
  'project field-list': () => JSON.stringify({ fields: [{ name: 'Status', id: 'F', options: [] }] }),
  'api graphql': () => JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { id: 'F', options } } } }),
  'issue create': () => 'https://github.com/someone/board/issues/' + (++st.issues), 'project item-add': () => '{"id":"item"}' }[what]?.() ?? '', 0);
`);
  chmodSync(gh, 0o755);
  writeFileSync(state, JSON.stringify({ calls: [], fail: {}, projects: 0, issues: 0 }));
  Object.assign(process.env, { KB_DATA_DIR: tmp, KB_LOCAL_ROOT: tmp, KB_CLAUDE_DIR: tmp, KB_GH_OWNER: 'someone', KB_GH_REPO: 'someone/board', KB_GH_BIN: gh, KB_LANG: 'en', KB_TMUX_SOCKET: `kb-test-${process.pid}` });
  ({ db } = await import('../src/db.js'));
  const worker = await import('../src/sync/worker.js');
  ({ drain } = worker);
  worker.ghState.available = true; worker.ghState.lastCheck = Date.now() + 1e9;
  app = Fastify();
  await app.register((await import('../src/routes/projects.js')).default);
  await app.register((await import('../src/routes/tasks.js')).default);
  await app.ready();
  db.prepare("INSERT INTO projects (slug, prefix, name) VALUES ('plain', 'PL', 'Plain')").run();
});

after(async () => {
  await app?.close();
  for (const k of ['KB_GH_OWNER', 'KB_GH_REPO', 'KB_GH_BIN', 'KB_LANG']) delete process.env[k];
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const req = async (method, url, payload) => { const r = await app.inject({ method, url, ...(payload ? { payload } : {}) }); return { code: r.statusCode, body: r.body ? r.json() : null }; };
const github = () => JSON.parse(readFileSync(state, 'utf8'));
const tell = (f) => { const st = github(); f(st); writeFileSync(state, JSON.stringify(st)); };
const queue = () => db.prepare('SELECT COUNT(*) AS n FROM sync_queue').get().n;
/** Drains until the queue is empty; every wait for a retry is over at once. */
async function settle() {
  for (const until = Date.now() + 120_000; Date.now() < until && queue();) { // by the clock: a loaded computer starts gh slowly (30 s were not enough at load 220)
    db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now', '-1 second')").run();
    await drain();
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(queue(), 0, JSON.stringify(db.prepare('SELECT op, last_error FROM sync_queue').all()));
}

test('a GitHub project half set up is gone on with, not made anew at every retry', async () => {
  tell((s) => { s.fail = { 'project field-list': 2, 'api graphql': 1 }; });
  assert.equal((await req('POST', '/api/projects/demo', { lang: 'en' })).code, 201);
  const t = (await req('GET', '/api/tasks?project=demo&all=1')).body.find((x) => x.status === 'todo');
  await req('PATCH', `/api/tasks/${t.id}`, { labels: ['bug'] });
  await settle();
  assert.equal(github().projects, 1, 'every failed setup left one more project on GitHub');
  assert.equal(github().issues, 1);
});

test('a label taken off on the board leaves the issue even when its labels could not be read at first', async () => {
  const t = db.prepare('SELECT id FROM tasks WHERE gh_issue_number IS NOT NULL').get();
  tell((s) => { s.calls = []; s.fail = { 'issue view': 1 }; });
  await req('PATCH', `/api/tasks/${t.id}`, { labels: [] });
  await settle();
  assert.ok(github().calls.includes('issue edit -bug'), `the label stayed on the issue: ${github().calls}`);
});

test('the demo project takes its issues with it: they are closed on GitHub', async () => {
  tell((s) => { s.calls = []; s.fail = {}; });
  assert.equal((await req('DELETE', '/api/projects/demo')).code, 200);
  await settle();
  assert.ok(github().calls.includes('issue close 1'), `the issue is still open: ${github().calls}`);
});

test('a write that fails halfway leaves nothing: no task, comment or deletion without its place in the queue', async () => {
  const kept = (await req('POST', '/api/tasks', { project: 'plain', title: 'kept' })).body;
  db.prepare('DELETE FROM sync_queue').run();
  db.prepare('UPDATE tasks SET gh_issue_number = 77 WHERE id = ?').run(kept.id);
  const count = (sql) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n;
  const nextNo = () => db.prepare("SELECT next_task_no AS n FROM projects WHERE slug = 'plain'").get().n;
  const no = nextNo();
  db.exec("CREATE TRIGGER full BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END");
  try {
    assert.equal((await req('POST', '/api/tasks', { project: 'plain', title: 'half' })).code, 500);
    assert.equal(count("tasks WHERE title = 'half'"), 0, 'a refused task is on the board');
    assert.equal(nextNo(), no, 'a number was spent on a task that was not made');
    assert.equal((await req('POST', `/api/tasks/${kept.id}/duplicate`)).code, 500);
    assert.equal(count("tasks WHERE title = 'kept (copy)'"), 0, 'a refused copy is on the board');
    assert.equal((await req('POST', `/api/tasks/${kept.id}/comments`, { body: 'half', client_key: 'k1' })).code, 500);
    assert.equal(count("task_comments WHERE body = 'half'"), 0, 'a resend would find this comment and never mirror it');
    assert.equal((await req('DELETE', `/api/tasks/${kept.id}`)).code, 500);
    assert.equal(count(`tasks WHERE id = ${kept.id}`), 1, 'the task is gone and its issue stays open');
  } finally { db.exec('DROP TRIGGER full'); }
  assert.equal((await req('POST', `/api/tasks/${kept.id}/comments`, { body: 'half', client_key: 'k1' })).code, 201, 'the resend is written');
});
