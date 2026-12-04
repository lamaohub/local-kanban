// NODE_ENV=production, KB_PANEL_URL — and `npm run dev` run in one of its windows (a command of the chat) took the
// board's port: localhost:3100 opened another app instead of the board. Whatever the board opens for the person runs
// with the person's environment only (src/user-env.js). Checked here on the routes themselves, with stand-ins for
// osascript and x-terminal-emulator that write down the environment they were started with — no window opens.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { bin as fullPath } from '../src/bin-path.js';

const SID = 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee';
const CMD = 'cd ~/site && npm run dev';
// what the board's process carries under pm2 (the owner's personal board, 03.12.2026), and what must never leave it
const BOARD = {
  PORT: '3177', NODE_ENV: 'production', pm_id: '7', pm_out_log_path: '/x/.pm2/logs/kanban-out.log', name: 'kanban',
  PM2_HOME: '/x/.pm2', PM2_JSON_PROCESSING: 'true', NODE_APP_INSTANCE: '0', KB_PANEL_URL: 'http://localhost:9101/pm2.json',
  KB_PANEL_INFO: '/x/info.json', KB_SKILLS_EXTRA: '/x/skills', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'sk-board',
};
const leaked = (env) => Object.keys(env).filter((k) => k in BOARD || /^(pm_|PM2_|KB_)/.test(k));
const readEnv = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

let app, root, folder, fakes, saved;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'kb-launch-env-'));
  saved = { ...process.env };
  process.env.KB_DATA_DIR = join(root, 'data');
  process.env.KB_CLAUDE_DIR = join(root, 'claude');
  delete process.env.KB_LAUNCH_DRYRUN; // the real start — of the stand-ins below
  Object.assign(process.env, BOARD);
  folder = join(root, 'site');
  mkdirSync(folder);
  // the programs that open a window: each writes the environment it got and opens nothing
  fakes = join(root, 'bin');
  mkdirSync(fakes);
  for (const name of ['osascript', 'x-terminal-emulator', 'open']) {
    writeFileSync(join(fakes, name), `#!/bin/sh\n/usr/bin/env > '${join(root, `${name}.env`)}'\n`);
    chmodSync(join(fakes, name), 0o755);
  }
  process.env.PATH = `${fakes}:${process.env.PATH}`;
  mkdirSync(join(root, 'claude', 'projects', '-site'), { recursive: true });
  writeFileSync(join(root, 'claude', 'projects', '-site', `${SID}.jsonl`),
    `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-03T09:00:14.000Z', message: { content: [{ type: 'text', text: `Run it:\n\`\`\`\n${CMD}\n\`\`\`` }] } })}\n`);
  const { db } = await import('../src/db.js');
  const { ghState } = await import('../src/sync/worker.js');
  ghState.available = false; ghState.lastCheck = Date.now() + 1e9;
  db.prepare("INSERT INTO projects (slug, prefix, name, path, next_task_no) VALUES ('site','ST','Site',?,2)").run(folder);
  const pid = db.prepare("SELECT id FROM projects WHERE slug='site'").get().id;
  const task = db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?,1,'Install','review')").run(pid).lastInsertRowid;
  db.prepare("INSERT INTO task_sessions (task_id, session_id, first_seen, last_seen) VALUES (?, ?, '2026-12-03 08:52:23', '2026-12-03 09:00:14')").run(task, SID);
  app = Fastify();
  await app.register((await import('../src/routes/system.js')).default);
  await app.register((await import('../src/routes/chat.js')).default);
  await app.ready();
});

after(async () => {
  await app?.close();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  if (root) rmSync(root, { recursive: true, force: true });
});

const windowProgram = () => (process.platform === 'darwin' ? 'osascript' : 'x-terminal-emulator');

/** Start one way of opening a window and return the environment its program got. */
async function opened(request) {
  const name = windowProgram();
  // never a real Terminal window: the program the board runs must be the stand-in
  assert.equal(fullPath(name), join(fakes, name), `${name} would be the real one`);
  rmSync(join(root, `${name}.env`), { force: true });
  const r = await app.inject(request);
  assert.equal(r.statusCode, 200, r.body);
  assert.notEqual(r.json().dry, true, 'a dry run checks nothing here');
  assert.ok(existsSync(join(root, `${name}.env`)), `${name} was not run`);
  return readEnv(join(root, `${name}.env`));
}

test('the user environment keeps who and where the person is, and nothing of the board, pm2 or a Claude session', async () => {
  const { userEnv } = await import('../src/user-env.js');
  const env = userEnv({ ...BOARD, HOME: '/h', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', PATH: '/usr/bin', TMPDIR: '/t/', LANG: 'en_US.UTF-8', SSH_AUTH_SOCK: '/s', HTTPS_PROXY: 'http://p' });
  assert.deepEqual(env, { HOME: '/h', USER: 'u', LOGNAME: 'u', SHELL: '/bin/zsh', PATH: '/usr/bin', TMPDIR: '/t/', LANG: 'en_US.UTF-8', SSH_AUTH_SOCK: '/s', HTTPS_PROXY: 'http://p' });
  // the board's own Claude (inside the board) takes the same base — the board's port never reaches it either
  const { cleanEnv } = await import('../src/phantom.js');
  assert.deepEqual(leaked(cleanEnv({ ...BOARD, HOME: '/h' })), []);
});

test('▶ in Terminal opens the window with the person\'s environment, not the board\'s', async () => {
  const env = await opened({ method: 'POST', url: '/api/launch', payload: { mode: 'terminal', project: 'site', text: 'Install the site' } });
  assert.deepEqual(leaked(env), [], 'the board\'s environment went to the Terminal');
  assert.equal(env.HOME, process.env.HOME);
});

test('«Continue» in Terminal too', async () => {
  const env = await opened({ method: 'POST', url: '/api/launch', payload: { mode: 'terminal', project: 'site', resume: SID } });
  assert.deepEqual(leaked(env), []);
});

test('a command of the chat run in a Terminal window too — the window of the incident', async () => {
  const env = await opened({
    method: 'POST', url: '/api/tasks/ST-1/chat/run', payload: { session: SID, code: CMD },
    headers: { origin: 'http://127.0.0.1:3101', 'sec-fetch-site': 'same-origin' },
  });
  assert.deepEqual(leaked(env), [], 'the board\'s environment went to the Terminal');
});

test('the Claude app is opened with the person\'s environment too', async () => {
  const { runLaunch, launchSpec } = await import('../src/launch.js');
  rmSync(join(root, 'open.env'), { force: true });
  const spec = launchSpec({ mode: 'desktop', text: 'x', folder }, 'darwin');
  assert.equal(spec.cmd, join(fakes, 'open'), 'open would be the real one');
  const res = await runLaunch(spec);
  assert.equal(res.err, null, res.text);
  assert.deepEqual(leaked(readEnv(join(root, 'open.env'))), []);
});
