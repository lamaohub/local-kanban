// the state again, its screen, its screen for the spinner — and on a loaded Mac, where a start of tmux takes seconds, the
// chat answered in their sum (3–7 s on the owner's board). One call tells it all. A fake tmux first on the PATH counts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

const SID = '11111111-2222-4333-8444-5555555555c1';
const RULE = '─'.repeat(40);
const field = `${RULE}\n❯ \n${RULE}\n  ? for shortcuts\n`;
const BUSY = `● Reading\n\n✻ Flambéing… (38s · ↓ 3.2k tokens)\n\n${field}`;
const IDLE = `● Done\n\n✻ Cooked for 2m 29s · done 2:43 PM\n\n${field}`;
let dir, log, state, screen, app, phantom;
const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const registry = (status) => writeFileSync(join(dir, 'claude', 'sessions', `${process.pid}.json`),
  JSON.stringify({ sessionId: SID, pid: process.pid, status, updatedAt: Date.now() }));
/** What tmux and Claude Code say now; the looks before it are past, and the count starts over. */
async function now(status, text, pane = `0||120|${process.pid}|4141|`) {
  writeFileSync(state, `${pane}\n`);
  writeFileSync(screen, text);
  registry(status);
  (await import('../src/routes/chat.js')).forgetRegistry();
  await pause(450); // past the moment looks share
  writeFileSync(log, '');
}
const chat = async () => (await app.inject({ method: 'GET', url: '/api/tasks/ONE-1/chat' })).json();

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kb-one-look-'));
  mkdirSync(join(dir, 'claude', 'sessions'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  [log, state, screen] = ['calls', 'state', 'screen'].map((n) => join(dir, n));
  Object.assign(process.env, { KB_DATA_DIR: join(dir, 'data'), KB_CLAUDE_DIR: join(dir, 'claude'), KB_TMUX_SOCKET: `kb-one-look-${process.pid}`, PORT: '39671' });
  // a view of a session, the environment of a session, a bare state, a bare screen — each as tmux prints it
  writeFileSync(join(dir, 'bin', 'tmux'), `#!/bin/sh
echo "$*" >> '${log}'
cut=$(echo "$*" | grep -o 'kb-cut-[0-9a-f-]*' | head -1)
case "$*" in
  *show-environment*) echo "$cut"; echo "KB_URL=http://127.0.0.1:39671";;
  *kb-cut-*) cat '${state}'; echo "$cut"; cat '${screen}'; echo "$cut"; cat '${screen}';;
  *list-panes*) cat '${state}';;
  *capture-pane*) cat '${screen}';;
esac
`);
  chmodSync(join(dir, 'bin', 'tmux'), 0o755);
  process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`;
  const { db } = await import('../src/db.js');
  phantom = await import('../src/phantom.js');
  db.prepare("INSERT INTO projects (slug, prefix, name, next_task_no) VALUES ('one', 'ONE', 'One', 2)").run();
  const p = db.prepare("SELECT id FROM projects WHERE slug = 'one'").get().id;
  const id = db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?, 1, 'T', 'doing')").run(p).lastInsertRowid;
  const file = join(dir, `${SID}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'go' } })}\n`);
  db.prepare('INSERT INTO task_sessions (task_id, session_id, transcript) VALUES (?, ?, ?)').run(id, SID, file);
  db.prepare('INSERT INTO board_sessions (session_id) VALUES (?)').run(SID);
  app = Fastify();
  await app.register((await import('../src/routes/chat.js')).default);
  await app.ready();
  await now('idle', IDLE);
  await chat(); // whose terminal it is (its KB_URL) is asked once a minute, not of every look
});
after(async () => { await app?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

test('a look at the chat of a Claude at work is one call to tmux: its state, its screen, its spinner', async () => {
  await now('busy', BUSY);
  const c = await chat();
  assert.equal(c.state, 'busy');
  assert.equal(c.send, true);
  assert.deepEqual(c.pace, { tokens: 3200 });
  assert.equal(calls().length, 1, `calls to tmux: ${calls().join(' / ')}`);
  assert.ok(!('pid' in c) && !('screen' in c), 'the look itself went out to the page');
});

test('…and of one at its prompt', async () => {
  await now('idle', IDLE);
  const c = await chat();
  assert.equal(c.state, 'idle');
  assert.equal(c.pace, undefined);
  assert.equal(calls().length, 1, `calls to tmux: ${calls().join(' / ')}`);
});

test('a Claude that has exited is still said so', async () => {
  await now('idle', IDLE, `1|143|120|${process.pid}|4141|`);
  const c = await chat();
  assert.equal(c.send, false);
  assert.equal(c.state, null);
  assert.deepEqual(c.ended, { exit: 143, interrupted: true });
});

test('the question before words are typed is one call too, and a new one each time', async () => {
  await now('idle', IDLE);
  assert.equal(await phantom.claudeAtPrompt(SID), 'idle');
  assert.equal(calls().length, 1, `calls to tmux: ${calls().join(' / ')}`);
  registry('busy');
  writeFileSync(screen, BUSY);
  assert.equal(await phantom.claudeAtPrompt(SID), 'busy', 'an answer kept from a moment ago would let words into a turn');
  assert.equal(calls().length, 2);
  writeFileSync(state, `1|0|120|${process.pid}|4141|\n`);
  assert.equal(await phantom.claudeAtPrompt(SID), 'gone');
});
