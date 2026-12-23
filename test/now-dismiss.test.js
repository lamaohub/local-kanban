// closed a terminal that was gone already (404) and the page held the column off for a minute; the server still had the
// run — it holds a task in work — and the column came back. The person's ✕ is kept on the server now: the run stays in
// /api/now with `dismissed` (the list, «Continue» on the card), «Broken terminals» leaves it, and a Claude of the session
// «Claude done» instead.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';

const SW = '11111111-1111-4111-8111-111111111111'; // holds TD-1 in work, its terminal lost
const SP = '22222222-2222-4222-8222-222222222222';
let app, tmp, claude, now, db, live;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-test-'));
  claude = mkdtempSync(join(tmpdir(), 'kb-claude-'));
  process.env.KB_DATA_DIR = tmp;
  process.env.KB_CLAUDE_DIR = claude;
  process.env.KB_TMUX_SOCKET = `kb-dismiss-none-${process.pid}`; // no server is ever started on it: tmux says «no terminal»
  mkdirSync(join(claude, 'sessions'), { recursive: true });
  ({ db } = await import('../src/db.js'));
  const { ghState } = await import('../src/sync/worker.js');
  ghState.available = false; ghState.lastCheck = Date.now() + 1e9;
  now = await import('../src/claude-now.js');
  live = await import('../src/claude-live.js');
  db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('dis','TD','Dismiss',3)").run();
  const pid = db.prepare("SELECT id FROM projects WHERE slug = 'dis'").get().id;
  for (const no of [1, 2]) db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?,?,?,'todo')").run(pid, no, `Task ${no}`);
  app = Fastify();
  await app.register((await import('../src/routes/tasks.js')).default);
  await app.ready();
  const walk = async (key, sid, steps) => {
    for (const st of steps) {
      const r = await app.inject({ method: 'PATCH', url: `/api/tasks/${key}`, headers: { 'x-claude-session': sid }, payload: { status: st } });
      assert.equal(r.statusCode, 200, r.body);
    }
  };
  await walk('TD-1', SW, ['prep', 'doing']);
  await walk('TD-2', SP, ['prep', 'doing', 'review']);
  for (const sid of [SW, SP]) {
    db.prepare('INSERT INTO board_sessions (session_id) VALUES (?)').run(sid);
    const transcript = join(claude, `${sid}.jsonl`); // a conversation on disk: «Continue» has something to go on with
    writeFileSync(transcript, '{}\n');
    db.prepare('UPDATE task_sessions SET transcript = ? WHERE session_id = ?').run(transcript, sid);
  }
});

after(async () => {
  await app?.close();
  for (const d of [tmp, claude]) if (d) rmSync(d, { recursive: true, force: true });
});

const look = (dead) => async () => ({ live: [], questions: [], background: [], over: [], limited: [], dead });
const nowAnswer = async () => JSON.parse((await app.inject({ method: 'GET', url: '/api/now' })).body);
const runIn = (d, sid) => d.runs.find((r) => r.session === sid);
const dismiss = (sid) => app.inject({ method: 'DELETE', url: `/api/now/${sid}` });

// the page's own rule of the views, from now.js
function pageRunsOf() {
  const src = readFileSync(new URL('../public/js/now.js', import.meta.url), 'utf8');
  const m = /export function runsOf\(v, runs\) \{[\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'runsOf is not in now.js');
  const box = {};
  vm.runInNewContext(`${m[0].replace('export ', '')}\nthis.runsOf = runsOf;`, box);
  return box.runsOf;
}

test('✕ takes a broken run holding a task in work off «Broken terminals» for good; it stays in the list', async () => {
  await live.refreshLive(() => false, look([]));
  const before = runIn(await nowAnswer(), SW);
  assert.ok(before?.ended?.lost, 'the run with its terminal lost is not a broken one to begin with');
  assert.equal(before.dismissed, undefined);
  const runsOf = pageRunsOf();
  assert.ok(runsOf('broken', [before]).length, 'the broken view does not show it before ✕');

  const r = await dismiss(SW);
  assert.equal(r.statusCode, 200, r.body);
  const after = runIn(await nowAnswer(), SW);
  assert.ok(after, 'the run left «Claude now» altogether — its task in work is still there');
  assert.equal(after.dismissed, true, 'the person\'s ✕ is not kept: the column comes back');
  assert.ok(after.ended?.lost, '«Continue» of the run went with ✕');
  assert.equal(runsOf('broken', [after]).length, 0, '«Broken terminals» shows the run taken off');
  assert.equal(runsOf('terms', [after]).length, 0, 'the taken-off run moved among the live terminals');
});

test('a Claude of the session alive again lifts the mark: a later break shows again', async () => {
  const file = join(claude, 'sessions', '4242.json');
  writeFileSync(file, JSON.stringify({ pid: 4242, sessionId: SW, status: 'busy', statusUpdatedAt: Date.now() }));
  try {
    const alive = await now.nowRuns((pid) => pid === 4242);
    assert.notEqual(runIn(alive, SW)?.claude, 'gone');
    assert.equal(runIn(alive, SW)?.dismissed, undefined);
  } finally { unlinkSync(file); }
  await live.refreshLive(() => false, look([]));
  const again = runIn(await nowAnswer(), SW);
  assert.ok(again?.ended, 'the run is not broken once its Claude is gone again');
  assert.equal(again.dismissed, undefined, 'a break after the Claude came back stays hidden by the old ✕');
});

test('a run stopped while waiting on the person (CK-1095) goes to «Claude done» once taken off', async () => {
  const killed = async () => ({ dead: true, exit: null, signal: 'kill' });
  await live.refreshLive(() => false, look([SP]));
  assert.ok(runIn(await now.nowRuns(() => false, killed), SP)?.ended?.interrupted, 'the parked run is not in «Claude now»');
  assert.equal((await dismiss(SP)).statusCode, 200);
  assert.equal(runIn(await now.nowRuns(() => false, killed), SP), undefined, 'the taken-off parked run held «Claude now»');
  assert.equal((await now.parkedBoardSessions(new Map(), killed)).size, 0);
  assert.ok(now.doneRuns({ active: [] }).runs.some((r) => r.session === SP), 'the run is in neither section');
});

test('not a session id — 400', async () => {
  const r = await dismiss('not-a-session');
  assert.equal(r.statusCode, 400);
  assert.equal(JSON.parse(r.body).field, 'session');
});

test('the person\'s Continue lifts the mark; a mark older than 30 days goes, a younger one stays', async () => {
  const marks = () => JSON.parse(db.prepare("SELECT value FROM kv WHERE key = 'now.dismissed'").get()?.value || '{}');
  const DAY = 24 * 3600_000;
  now.dismissRun(SW, Date.now() - 31 * DAY);
  now.dismissRun(SP, Date.now() - 29 * DAY);
  assert.deepEqual(Object.keys(marks()).sort(), [SW, SP]);
  now.dismissRun('33333333-3333-4333-8333-333333333333');
  assert.deepEqual(Object.keys(marks()).sort(), [SP, '33333333-3333-4333-8333-333333333333'], 'the old mark stays for good, or a young one went');
  await live.refreshLive(() => false, look([]));
  now.dismissRun(SW);
  assert.equal(runIn(await nowAnswer(), SW)?.dismissed, true);
  now.undismissRun(SW);
  assert.equal(runIn(await nowAnswer(), SW)?.dismissed, undefined);
  // the route of Continue, after its start went through: the stand of a real start is board-resume.test.js
  const src = readFileSync(new URL('../src/routes/system.js', import.meta.url), 'utf8');
  // found by its code alone: the public snapshot has no comments
  const at = src.indexOf('continuedByPerson(sid);');
  assert.ok(at > 0 && src.indexOf('continuedByPerson(sid);', at + 1) < 0, 'the start of Continue is not where it was');
  assert.match(src.slice(at, at + 400), /\n {4}undismissRun\(sid\);[\s\S]*?\n {4}markResumed\(sid\);/, '«Continue» leaves the run hidden from «Broken terminals» for good');
});
