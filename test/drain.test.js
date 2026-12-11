import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let db, enqueue, drain, tmp, tasks = {};

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-test-'));
  process.env.KB_DATA_DIR = tmp;
  process.env.KB_GH_OWNER = 'test-owner';
  process.env.KB_GH_REPO = 'test-owner/test-repo';

  ({ db, enqueue } = await import('../src/db.js'));
  const worker = await import('../src/sync/worker.js');
  drain = worker.drain;
  worker.ghState.available = true;
  worker.ghState.lastCheck = Date.now() + 1e9;

  db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('a','A','A',10)").run();
  db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('b','B','B',10)").run();
  for (const [slug, no] of [['a', 1], ['b', 1]]) {
    const pid = db.prepare('SELECT id FROM projects WHERE slug=?').get(slug).id;
    db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?,?,'T','todo')").run(pid, no);
    tasks[slug] = db.prepare('SELECT id FROM tasks WHERE project_id=?').get(pid).id;
  }
});

// at the top level: an `after` called inside `before` runs as soon as that hook ends, not after the tests
after(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

beforeEach(() => { db.exec('DELETE FROM sync_queue'); });

const rows = () => db.prepare('SELECT id, op, task_id, attempts FROM sync_queue ORDER BY id').all();

test('a failed create_issue does not stall the queue — other projects keep draining', async () => {
  enqueue('create_issue', tasks.a, { project: 'a' });
  enqueue('add_comment', tasks.a, { project: 'a' });
  enqueue('add_comment', tasks.b, { project: 'b' });

  const seen = [];
  await drain({
    handler: async (row) => {
      seen.push(`${row.op}:${row.task_id}`);
      if (row.op === 'create_issue') throw new Error('gh failed');
    },
  });

  assert.ok(seen.includes(`add_comment:${tasks.b}`), 'the op of another task was not processed — the queue stalled again');
  assert.ok(!seen.includes(`add_comment:${tasks.a}`), 'a dependent op must not run ahead of its create_issue');

  const left = rows();
  assert.ok(left.some((r) => r.op === 'create_issue'), 'the failed create_issue stays in the queue');
  assert.ok(left.some((r) => r.op === 'add_comment' && r.task_id === tasks.a), 'its dependent op stays too');
  assert.ok(!left.some((r) => r.task_id === tasks.b), 'a successful op of another task must leave the queue');
});

test('a successful op leaves the queue, a failed one accumulates attempts', async () => {
  enqueue('add_comment', tasks.a, { project: 'a' });
  enqueue('add_comment', tasks.b, { project: 'b' });
  await drain({ handler: async (row) => { if (row.task_id === tasks.a) throw new Error('transient'); } });

  const left = rows();
  assert.equal(left.length, 1, 'only the failed op should remain in the queue');
  assert.equal(left[0].task_id, tasks.a);
  assert.equal(left[0].attempts, 1, 'the attempt counter went up');
});

test('a permanent error is not retried — the op goes straight to failed (attempts = 15)', async () => {
  enqueue('add_comment', tasks.a, { project: 'a' });
  await drain({
    handler: async () => { const e = new Error('label not found'); e.permanent = true; throw e; },
  });
  assert.equal(rows()[0].attempts, 15, 'a permanent error is marked as out of attempts');
});

test('drain does not crash the process when a handler throws — the error stays contained', async () => {
  enqueue('add_comment', tasks.a, { project: 'a' });
  await assert.doesNotReject(() => drain({ handler: async () => { throw new Error('boom'); } }));
});

test('an op that succeeds on a retry resolves its own entries in the error log', async () => {
  db.exec('DELETE FROM app_errors');
  enqueue('close_issue', tasks.a, { project: 'a' });
  const opId = rows()[0].id;

  await drain({ handler: async () => { throw new Error('a transient GitHub failure'); } });
  const afterFail = db.prepare('SELECT id, op_id, resolved_at FROM app_errors').all();
  assert.equal(afterFail.length, 1, 'the failure was written to the log');
  assert.equal(afterFail[0].op_id, opId, 'the entry is linked to the op');
  assert.equal(afterFail[0].resolved_at, null, 'not resolved yet');

  db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now','-1 minute') WHERE id = ?").run(opId);
  await drain({ handler: async () => {} });
  assert.equal(rows().length, 0, 'the op left the queue');

  const afterOk = db.prepare('SELECT resolved_at FROM app_errors WHERE op_id = ?').all(opId);
  assert.equal(afterOk.length, 1, 'the entry is NOT deleted — the failure history is kept');
  assert.ok(afterOk[0].resolved_at, 'the entry is marked as resolved');
});

test('an op that never succeeded stays unresolved', async () => {
  db.exec('DELETE FROM app_errors');
  enqueue('close_issue', tasks.b, { project: 'b' });
  await drain({ handler: async () => { throw new Error('still failing'); } });
  const open = db.prepare('SELECT resolved_at FROM app_errors WHERE resolved_at IS NULL').all();
  assert.equal(open.length, 1, 'the entry stays unresolved — as it should, there is still something to fix');
});

// left its failure «unanswered» for good — it hung on an op that no longer exists. The newer op carries it now.
test('the failure of a replaced op is answered by the op that replaced it', async () => {
  db.exec('DELETE FROM app_errors');
  const failing = (row) => { throw new Error('Post "https://api.github.com/graphql": net/http: TLS handshake timeout'); };
  const open = () => db.prepare('SELECT op_id FROM app_errors WHERE resolved_at IS NULL').all();
  enqueue('update_issue', tasks.a, { title: 'one' });
  await drain({ handler: failing });
  assert.equal(open().length, 1);
  enqueue('update_issue', tasks.a, { title: 'two' }); // the title changed again while the first copy waited
  const [{ id }] = rows();
  assert.deepEqual(open(), [{ op_id: id }], 'the failure still hangs on the deleted op');
  // make it due and let it through
  db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now', '-1 second')").run();
  await drain({ handler: async () => {} });
  assert.equal(rows().length, 0);
  assert.equal(open().length, 0, 'the failure stayed unanswered after the newer op went through');
  // a close replaced by a reopen: the same
  enqueue('close_issue', tasks.b, {});
  await drain({ handler: failing });
  enqueue('reopen_issue', tasks.b, {});
  db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now', '-1 second')").run();
  await drain({ handler: async () => {} });
  assert.equal(open().length, 0);
  // another task's or another kind's failure stays where it was
  enqueue('set_status', tasks.a, { status: 'doing' });
  await drain({ handler: failing });
  enqueue('set_status', tasks.b, { status: 'doing' });
  const before = open();
  assert.equal(before.length, 1);
  enqueue('set_labels', tasks.a, { labels: [] });
  assert.deepEqual(open(), before, 'a failure moved to an op of another kind or task');
});

test('a failure of an op replaced while it ran goes to the op that replaced it, and that op\'s success answers it', async () => {
  const task = tasks.a;
  db.prepare('DELETE FROM app_errors').run();
  enqueue('set_status', task, { status: 'doing' });
  await drain({ handler: async () => {
    await new Promise((r) => setTimeout(r, 20));
    enqueue('set_status', task, { status: 'review' }); // the person moves the card while gh runs
    throw new Error('net/http: TLS handshake timeout (in flight)');
  } });
  const newer = db.prepare('SELECT id FROM sync_queue').get().id;
  const rec = db.prepare("SELECT op_id, resolved_at FROM app_errors WHERE message LIKE '%(in flight)%'").get();
  assert.equal(rec.op_id, newer, 'the failure hung on the deleted op');
  db.prepare("UPDATE sync_queue SET next_attempt_at = datetime('now', '-1 second')").run();
  await drain({ handler: async () => {} });
  assert.ok(db.prepare("SELECT resolved_at FROM app_errors WHERE message LIKE '%(in flight)%'").get().resolved_at, 'the failure stayed unanswered for good');
});

test('a close replaced by a reopen while it ran: its failure goes to the reopen', async () => {
  db.prepare('DELETE FROM app_errors').run();
  enqueue('close_issue', tasks.b, {});
  await drain({ handler: async () => {
    await new Promise((r) => setTimeout(r, 20));
    enqueue('reopen_issue', tasks.b, {}); // the card came back to work while the close was going out
    throw new Error('Could not close the issue (in flight)');
  } });
  const reopen = db.prepare("SELECT id FROM sync_queue WHERE op = 'reopen_issue'").get().id;
  assert.equal(db.prepare("SELECT op_id FROM app_errors WHERE message LIKE '%(in flight)%'").get().op_id, reopen, 'the failure of the close hung on the deleted op');
});
