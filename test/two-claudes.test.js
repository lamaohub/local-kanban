// the newest of them, and the newest changes with every word either says to the board: words written under the chat of
// one went to the other, and «Stop» over one's screen stopped the other. What the page sends names the Claude it shows.
// Against a real tmux on a private socket, a stand-in with an input field for each Claude.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { ownSocket } from './tmux-socket.js';

const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p));
const skip = !TMUX && 'tmux is not installed';
const SOCKET = ownSocket('kb-two-claudes');
const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const URL1 = '/api/tasks/TC-1';
let app, tmp, claude, db, queue;
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

const STAND_IN = `const fs = require('node:fs');
const log = process.argv[2];
let buf = '';
let asking = false;
const bar = '\\u2500'.repeat(32);
const draw = () => asking ? process.stdout.write('\\x1b[H\\x1b[2J' + ['Which color?', '', '\\u276f 1. Orange', '  2. Blue', '', 'Enter to select \\u00b7 \\u2191/\\u2193 to navigate \\u00b7 Esc to cancel'].join('\\r\\n')) : process.stdout.write('\\x1b[H\\x1b[2J' + ['Ready.', '', bar, '\\u276f ' + buf, bar, '  ? for shortcuts'].join('\\r\\n'));
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdout.write('\\x1b[?2004h'); draw();
process.stdin.on('data', (s) => {
  for (const ch of s.replace(/\\x1b\\[20[01]~/g, '')) {
    if (ch === '\\r') { fs.appendFileSync(log, 'GOT ' + buf + '\\n'); if (buf === 'take and leave') process.exit(0); asking = buf === 'ask me'; buf = ''; }
    else if (ch === '\\x1b') fs.appendFileSync(log, 'ESC\\n');
    else if (ch === '\\x15' || ch === '\\x0b') buf = '';
    else if (ch >= ' ') buf += ch;
  }
  draw();
});
fs.appendFileSync(log, 'UP\\n');
`;
const logOf = (sid) => join(tmp, `${sid}.log`);
const got = (sid) => (existsSync(logOf(sid)) ? readFileSync(logOf(sid), 'utf8') : '');
const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await pause(10); };
const alive = (sid) => { try { execFileSync(TMUX, ['-L', SOCKET, 'has-session', '-t', `=kb-${sid}`], { stdio: 'ignore' }); return true; } catch { return false; } };
/** The task heard from `sid` last — as `kb` of that Claude does. */
const newest = (sid) => db.prepare("UPDATE task_sessions SET last_seen = CASE session_id WHEN ? THEN '2026-12-23 12:00:00' ELSE '2026-12-23 11:00:00' END").run(sid);
const registry = (sid, status) => {
  const pid = Number(execFileSync(TMUX, ['-L', SOCKET, 'list-panes', '-t', `=kb-${sid}:`, '-F', '#{pane_pid}'], { encoding: 'utf8' }).trim());
  writeFileSync(join(claude, 'sessions', `${pid}.json`), JSON.stringify({ sessionId: sid, pid, status, updatedAt: Date.now() }));
};

before(async () => {
  if (skip) return;
  tmp = mkdtempSync(join(tmpdir(), 'kb-two-claudes-'));
  claude = join(tmp, 'claude');
  mkdirSync(join(claude, 'projects'), { recursive: true });
  mkdirSync(join(claude, 'sessions'));
  Object.assign(process.env, { KB_DATA_DIR: tmp, KB_TMUX_SOCKET: SOCKET, KB_CLAUDE_DIR: claude });
  ({ db } = await import('../src/db.js'));
  const { ghState } = await import('../src/sync/worker.js');
  ghState.available = false; ghState.lastCheck = Date.now() + 1e9;
  queue = await import('../src/chat-queue.js');
  queue.setQueueDeps({ timer: false });
  const { PORT } = await import('../src/config.js');
  const pid = db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('tc','TC','two claudes',2)").run().lastInsertRowid;
  const task = db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?,1,'Two attempts','doing')").run(pid).lastInsertRowid;
  const fake = join(tmp, 'fake.cjs');
  writeFileSync(fake, STAND_IN);
  for (const sid of [A, B]) {
    db.prepare('INSERT INTO task_sessions (task_id, session_id) VALUES (?,?)').run(task, sid);
    db.prepare('INSERT INTO board_sessions (session_id) VALUES (?)').run(sid);
    execFileSync(TMUX, ['-L', SOCKET, 'new-session', '-d', '-s', `kb-${sid}`, '-e', `KB_URL=http://127.0.0.1:${PORT}`, '-x', '80', '-y', '24', process.execPath, fake, logOf(sid)]);
  }
  await until(() => got(A) && got(B));
  registry(A, 'idle'); registry(B, 'idle');
  app = Fastify();
  await app.register((await import('../src/routes/chat.js')).default);
  await app.register((await import('../src/routes/terminal.js')).default);
  await app.ready();
});
after(async () => {
  if (skip) return;
  queue?.setQueueDeps(null);
  queue?.clearQueues();
  await app?.close();
  for (const k of ['KB_TMUX_SOCKET', 'KB_CLAUDE_DIR']) delete process.env[k];
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const post = (url, payload) => app.inject({ method: 'POST', url, payload });
const chat = async (sid) => (await app.inject({ method: 'GET', url: `${URL1}/chat?session=${sid}` })).json();

test('each of the two Claudes of a task has a chat that talks to it', { skip }, async () => {
  newest(B);
  for (const sid of [A, B]) {
    const d = await chat(sid);
    assert.equal(d.send, true, `the chat of ${sid[0]} says its Claude is not of the board`);
    assert.equal(d.state, 'idle');
  }
});

test('words written under the chat of one Claude go to it, though the other spoke to the board last', { skip }, async () => {
  newest(A);
  const r = await post(`${URL1}/chat`, { text: 'for B only', session: B });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().session, B);
  await until(() => got(B).includes('GOT for B only'));
  assert.match(got(B), /GOT for B only/);
  assert.doesNotMatch(got(A), /for B only/);
});

test('a key and an answer typed on one Claude\'s screen go to it', { skip }, async () => {
  newest(A);
  assert.equal((await post(`${URL1}/terminal`, { text: 'an answer to B', key: 'Enter', session: B })).statusCode, 200);
  await until(() => got(B).includes('GOT an answer to B'));
  assert.match(got(B), /GOT an answer to B/);
  assert.doesNotMatch(got(A), /an answer to B/);
});

test('words waiting for one Claude go «now» to it, not to the newest — and are not «gone»', { skip }, async () => {
  newest(A);
  const task = db.prepare('SELECT id FROM tasks').get().id;
  const { id } = queue.enqueue(B, task, 'waited for B');
  const r = await post(`${URL1}/chat/queue/${id}/now`);
  assert.equal(r.statusCode, 200, r.body);
  await until(() => got(B).includes('GOT waited for B'));
  assert.match(got(B), /GOT waited for B/);
});

test('«stop» of a chat stops the turn of its own Claude', { skip }, async () => {
  newest(A);
  registry(A, 'busy'); registry(B, 'busy');
  assert.equal((await post(`${URL1}/chat/stop`, { session: B })).statusCode, 200);
  await until(() => got(B).includes('ESC'));
  assert.match(got(B), /ESC/);
  assert.doesNotMatch(got(A), /ESC/);
});

// its state is read from the screen of the same look at tmux: the look at the second Claude has to bring one too
test('the chat of the Claude that is not the newest shows the question it asks', { skip }, async () => {
  newest(A);
  registry(A, 'idle'); registry(B, 'idle');
  const r = await post(`${URL1}/chat`, { text: 'ask me', session: B, now: true });
  assert.equal(r.statusCode, 200, r.body);
  let d;
  for (let i = 0; i < 40 && (d = await chat(B)).state !== 'question'; i++) await pause(100);
  assert.equal(d.state, 'question', 'the question of the second Claude is not seen in its chat');
  assert.deepEqual(d.choice?.options.map((o) => o.label), ['Orange', 'Blue']);
  assert.equal((await chat(A)).state, 'idle');
  registry(B, 'idle');
});

test('a session that is no id is refused; one with no terminal is told, not answered by another', { skip }, async () => {
  assert.equal((await post(`${URL1}/chat`, { text: 'x', session: 'B' })).statusCode, 400);
  assert.equal((await post(`${URL1}/chat`, { text: '\u0002\u001b[31m', session: A })).statusCode, 400, 'nothing in it can be typed');
  assert.equal((await post(`${URL1}/terminal`, { text: 'x', session: 7 })).statusCode, 400);
  const gone = 'cccccccc-3333-4333-8333-cccccccccccc';
  const r = await post(`${URL1}/chat`, { text: 'to nobody', session: gone });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().reason, 'gone');
  assert.equal((await post(`${URL1}/terminal`, { text: 'to nobody', key: 'Enter', session: gone })).statusCode, 404);
});

test('«Stop» over one Claude\'s screen closes that terminal and leaves the other at work', { skip }, async () => {
  newest(A);
  const r = await app.inject({ method: 'DELETE', url: `${URL1}/terminal?session=${B}` });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(alive(B), false);
  assert.equal(alive(A), true, 'the other Claude was stopped');
});

// «Now» of the same queue put them back at its head — and Claude got them twice
test('words sent «now» whose terminal failed after Enter do not go back to the queue, and the page is told', { skip }, async () => {
  registry(A, 'idle');
  const task = db.prepare('SELECT id FROM tasks').get().id;
  const { id } = queue.enqueue(A, task, 'take and leave');
  const r = await post(`${URL1}/chat/queue/${id}/now`);
  assert.match(got(A), /GOT take and leave/);
  assert.equal(r.statusCode, 500, r.body);
  assert.equal(r.json().reason, 'entered');
  assert.deepEqual(queue.queued(A), [], 'words Claude has are waiting to be typed again');
});
