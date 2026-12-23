// CLI is the only channel Claude has, and `kb show`/`kb take` printed everything about the task
// except the checklist — the owner wrote three items into a card with an empty description and
// Claude got a bare title. Both commands print the items now, as `- [ ]` / `- [x]` lines.
// The real binary `bin/kb` against the real task routes on a real socket: kb speaks HTTP, so
// `app.inject` cannot stand in for it, and a copy of the printing code would stay green while the
// Run: node --test. The database is isolated through KB_DATA_DIR (see src/db.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';

const KB = fileURLToPath(new URL('../bin/kb', import.meta.url));
const ITEMS = ['Remove the rules block', 'Say property, not flat', 'No exact date, only percentages'];
let app, tmp, db, base;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-test-'));
  process.env.KB_DATA_DIR = tmp;
  ({ db } = await import('../src/db.js'));
  const { ghState } = await import('../src/sync/worker.js');
  ghState.available = false; ghState.lastCheck = Date.now() + 1e9;
  db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('demo','DM','demo',4)").run();
  const pid = db.prepare("SELECT id FROM projects WHERE slug='demo'").get().id;
  db.prepare("INSERT INTO tasks (project_id, task_no, title, description, status) VALUES (?,1,'Raffle section','Description line','todo')").run(pid);
  db.prepare("INSERT INTO tasks (project_id, task_no, title, description, status) VALUES (?,2,'Plain task','- [ ] not a checklist, just text','todo')").run(pid);
  db.prepare("INSERT INTO tasks (project_id, task_no, title, description, status) VALUES (?,3,'Bare task','just words','todo')").run(pid);
  const taskRoutes = (await import('../src/routes/tasks.js')).default;
  app = Fastify();
  await app.register(taskRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${app.server.address().port}`;
  // the items go in through the same route the drawer uses; the middle one gets ticked
  for (const text of ITEMS) await app.inject({ method: 'POST', url: '/api/tasks/DM-1/checklist', payload: { text } });
  const list = (await app.inject({ method: 'GET', url: '/api/tasks/DM-1/checklist' })).json();
  await app.inject({ method: 'PATCH', url: `/api/tasks/DM-1/checklist/${list[1].id}`, payload: { done: true } });
});

after(async () => { await app?.close(); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const run = (args) => new Promise((resolve) => {
  execFile(process.execPath, [KB, ...args], { env: { ...process.env, KB_URL: base } },
    (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
});

test('kb show prints the checklist under the description, in order, with the done state', async () => {
  const r = await run(['show', 'DM-1']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const first = lines.indexOf(`- [ ] ${ITEMS[0]}`);
  assert.ok(first > 0, `the checklist is missing from kb show:\n${r.stdout}`);
  assert.equal(lines[first + 1], `- [x] ${ITEMS[1]}`, 'the ticked item is not marked as done');
  assert.equal(lines[first + 2], `- [ ] ${ITEMS[2]}`, 'the items are not in the board order');
  assert.ok(first > lines.indexOf('Description line'), 'the checklist comes after the description, like on the board');
});

test('kb take prints the checklist too — that is the copy Claude works from', async () => {
  const r = await run(['take', 'demo']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^DM-1 prep /m, 'take did not pick the first todo task');
  assert.match(r.stdout, new RegExp(`^- \\[ \\] ${ITEMS[0]}$`, 'm'), `the checklist is missing from kb take:\n${r.stdout}`);
  assert.match(r.stdout, new RegExp(`^- \\[x\\] ${ITEMS[1]}$`, 'm'));
  assert.match(r.stdout, new RegExp(`^- \\[ \\] ${ITEMS[2]}$`, 'm'));
});

test('a task without a checklist gets no checklist lines — only the description is printed', async () => {
  const r = await run(['show', 'DM-2']);
  assert.equal(r.code, 0, r.stderr);
  const boxes = r.stdout.split('\n').filter((l) => /^- \[[ x]\] /.test(l));
  assert.deepEqual(boxes, ['- [ ] not a checklist, just text'], 'lines that are not checklist items were printed as ones');
});

// empty and could not tell what was done. `kb check|uncheck <key> <n>` addresses the item by the
// number in which show/take print it.
const itemsOf = async (key) => (await app.inject({ method: 'GET', url: `/api/tasks/${key}/checklist` })).json();

test('kb check ticks the n-th item as printed, kb uncheck clears it', async () => {
  let r = await run(['check', 'DM-1', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), `DM-1 - [x] ${ITEMS[0]} (1 open)`);
  r = await run(['uncheck', 'DM-1', '2']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), `DM-1 - [ ] ${ITEMS[1]} (2 open)`);
  assert.deepEqual((await itemsOf('DM-1')).map((c) => c.done), [true, false, false], 'the board did not get the ticks');
  r = await run(['show', 'DM-1']);
  assert.ok(r.stdout.split('\n').includes(`- [x] ${ITEMS[0]}`), 'kb show does not see the tick');
});

test('an item number that is not there is refused with code 2, nothing changes', async () => {
  const before = (await itemsOf('DM-1')).map((c) => c.done);
  for (const [args, text] of [
    [['check', 'DM-1', '4'], /only 3 checklist items/],
    [['check', 'DM-3', '1'], /no checklist/],
    [['check', 'DM-2', '2'], /only 1 checklist item\b/],
    [['check', 'DM-1', '0'], /kb check <key> <n>/],
    [['uncheck', 'DM-1', 'two'], /kb uncheck <key> <n>/],
  ]) {
    const r = await run(args);
    assert.equal(r.code, 2, `${args.join(' ')} exited with ${r.code}`);
    assert.match(r.stderr, text);
  }
  assert.deepEqual((await itemsOf('DM-1')).map((c) => c.done), before);
});

// said «no checklist». The box is ticked where it stands; everything around it stays.
const descOf = async (key) => (await app.inject({ method: 'GET', url: `/api/tasks/${key}` })).json().description;

test('kb check ticks a box of the description in place, kb uncheck clears it', async () => {
  const text = 'What to do:\n```\n- [ ] an example, not an item\n```\n- [ ] first\n  a word on it\n- [ ] same\n\n## Later\n* [x] third\n1. [ ] same\n\nthe end';
  await run(['desc', 'DM-3', text]);
  let r = await run(['check', 'DM-3', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'DM-3 - [x] first (2 open)');
  r = await run(['check', 'DM-3', '4']); // the second «same», not the first
  assert.equal(r.stdout.trim(), 'DM-3 - [x] same (1 open)');
  r = await run(['uncheck', 'DM-3', '3']);
  assert.equal(r.stdout.trim(), 'DM-3 - [ ] third (2 open)');
  assert.equal(await descOf('DM-3'), text.replace('- [ ] first', '- [x] first').replace('* [x] third', '* [ ] third').replace('1. [ ] same', '1. [x] same'));
  r = await run(['check', 'DM-3', '4']); // ticked already: said all the same, nothing written
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'DM-3 - [x] same (2 open)');
});

test('the boxes of a text: what is an item and what is not', async () => {
  const { textBoxes, tickBox } = await import('../src/text-checklist.js');
  assert.deepEqual(textBoxes('- [ ] a\r\n- [X] b\n-[ ] glued\n- [] empty\n- [ ]\ntext - [ ] inside\n+ [ ] c'), [
    { line: 0, text: 'a', done: false }, { line: 1, text: 'b', done: true }, { line: 6, text: 'c', done: false }]);
  assert.deepEqual(textBoxes('````\n```\n- [ ] x\n````\n- [ ] y').map((b) => b.text), ['y'], 'a shorter fence closed a longer one');
  assert.deepEqual(textBoxes(null), []);
  assert.equal(tickBox('- [ ] a [ ] b\r\nz', 1, true), '- [x] a [ ] b\r\nz');
  assert.equal(tickBox('- [ ] a', 5, true), '- [ ] a');
});

test('a description changed while kb ticks a box is read again: neither the change nor the tick is lost', async () => {
  await run(['desc', 'DM-3', '- [ ] one\n- [ ] two']);
  // the board between kb and the real one: the person adds an item on top right after kb has read the task
  const { createServer } = await import('node:http');
  let reads = 0;
  const proxy = createServer(async (req, res) => {
    let body = '';
    for await (const x of req) body += x;
    const r = await app.inject({ method: req.method, url: req.url, headers: { 'content-type': 'application/json' }, ...(body ? { payload: body } : {}) });
    if (req.method === 'GET' && ++reads === 1) await app.inject({ method: 'PATCH', url: '/api/tasks/DM-3', payload: { description: '- [ ] zero\n- [ ] one\n- [ ] two' } });
    res.writeHead(r.statusCode, { 'content-type': 'application/json' }).end(r.body);
  });
  await new Promise((ok) => { proxy.listen(0, '127.0.0.1', ok); });
  const own = base;
  try {
    base = `http://127.0.0.1:${proxy.address().port}`;
    const r = await run(['check', 'DM-3', '2']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(await descOf('DM-3'), '- [ ] zero\n- [ ] one\n- [x] two', 'the tick went to another item, or the person\'s change was erased');
  } finally { base = own; proxy.close(); }
});
