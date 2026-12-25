// for ever on a board that took the connection and said nothing.
// Run: node --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';

const BIN = fileURLToPath(new URL('../bin/', import.meta.url));
const SID = '11111111-aaaa-4aaa-8aaa-111111111111';
let app, tmp, db, base, mute;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-create-key-'));
  process.env.KB_DATA_DIR = tmp;
  ({ db } = await import('../src/db.js'));
  db.prepare("INSERT INTO projects (slug, prefix, name) VALUES ('demo','DM','Demo')").run();
  app = Fastify();
  await app.register((await import('../src/routes/tasks.js')).default);
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${app.server.address().port}`;
  mute = createServer(() => { /* takes the request and says nothing */ });
  await new Promise((r) => { mute.listen(0, '127.0.0.1', r); });
});
after(async () => {
  mute?.closeAllConnections(); mute?.close();
  await app?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const post = (body) => app.inject({ method: 'POST', url: '/api/tasks', payload: { project: 'demo', ...body } });
const count = () => db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
const kb = (args, { url = base, session = SID, ...env } = {}) => new Promise((done) => {
  execFile(process.execPath, [join(BIN, 'kb'), ...args], { timeout: 20_000, env: { ...process.env, KB_URL: url, CLAUDE_CODE_SESSION_ID: session, CLAUDE_CODE_HOST_SESSION_ID: '', ...env } },
    (err, stdout, stderr) => done({ code: err ? err.code : 0, stdout, stderr }));
});

test('a task sent again with its key is the task already made', async () => {
  const first = await post({ title: 'once', client_key: 'k-1' });
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().repeated, undefined);
  const again = await post({ title: 'once', client_key: 'k-1' });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().key, first.json().key);
  assert.equal(again.json().repeated, true);
  assert.deepEqual(again.json().labels, []);
  assert.equal(count(), 1);
  assert.equal((await post({ title: 'once', client_key: 'k-2' })).statusCode, 201, 'another key is another task');
  assert.equal((await post({ title: 'once' })).statusCode, 201, 'without a key every request is a task, as before');
  for (const bad of ['', 'x'.repeat(65), 5, null, {}]) assert.equal((await post({ title: 'bad key', client_key: bad })).statusCode, 400, JSON.stringify(bad));
});

test('a check of a project sent again is not refused by itself', async () => {
  const a = await post({ title: 'check', status: 'todo', labels: ['check'], client_key: 'k-check' });
  assert.equal(a.statusCode, 201, a.body);
  const b = await post({ title: 'check', status: 'todo', labels: ['check'], client_key: 'k-check' });
  assert.equal(b.statusCode, 200, b.body);
  assert.equal(b.json().key, a.json().key);
});

test('a deleted task takes its key along: the next send makes a new one', async () => {
  const a = (await post({ title: 'gone', client_key: 'k-gone' })).json();
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/tasks/${a.key}` })).statusCode, 204);
  const b = await post({ title: 'gone', client_key: 'k-gone' });
  assert.equal(b.statusCode, 201);
  assert.notEqual(b.json().key, a.key);
});

test('kb add repeated in one session names the task already made; at a person\'s prompt it is another task', async () => {
  const n = count();
  const a = await kb(['add', 'demo', 'from kb', '-d', 'words']);
  const b = await kb(['add', 'demo', 'from kb', '-d', 'words']);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.equal(b.stdout, a.stdout);
  assert.doesNotMatch(a.stderr, /not added twice/);
  assert.match(b.stderr, /not added twice/);
  await kb(['add', 'demo', 'from kb', '-d', 'other words']);
  assert.equal(count(), n + 2);
  await kb(['add', 'demo', 'by hand'], { session: '' });
  await kb(['add', 'demo', 'by hand'], { session: '' });
  assert.equal(count(), n + 4);
});

test('kb and kb-mcp stop waiting for a board that says nothing, and say what may have happened', async () => {
  const url = `http://127.0.0.1:${mute.address().port}`;
  const env = { url, KB_TIMEOUT_MS: '300' };
  const read = await kb(['show', 'DM-1'], env);
  assert.equal(read.code, 1, read.stderr);
  assert.match(read.stderr, /did not answer in 0\.3 s$/m);
  const write = await kb(['mv', 'DM-1', 'doing'], env);
  assert.equal(write.code, 1);
  assert.match(write.stderr, /whether it did what was asked is not known/);
  const take = await kb(['take', 'demo'], env);
  assert.equal(take.code, 1);
  assert.match(take.stderr, /kb ls <project> -s prep/);
  const mcp = await new Promise((done) => {
    const p = execFile(process.execPath, [join(BIN, 'kb-mcp')], { timeout: 20_000, env: { ...process.env, KB_URL: url, KB_TIMEOUT_MS: '300' } }, (err, stdout) => done(stdout));
    p.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_task', arguments: { project: 'demo', title: 'x' } } })}\n`);
  });
  assert.match(mcp, /did not answer in 0\.3 s — it may have done/);
});
