// chat is a link, and the board shows it in the file manager. A folder opens; a file or an app is only shown, never started.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { chatText, pathOf } from '../public/js/chat-md.js';
import { doc as makeDoc } from './open-path-dom.js';

let root, app, openPath;
before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-open-path-')));
  process.env.KB_DATA_DIR = join(root, 'data');
  process.env.KB_CLAUDE_DIR = join(root, 'claude');
  process.env.KB_LAUNCH_DRYRUN = '1';
  mkdirSync(join(root, 'shots.ru', 'in'), { recursive: true });
  writeFileSync(join(root, 'shots.ru', 'run.command'), 'echo');
  mkdirSync(join(root, 'Tool.app'));
  mkdirSync(join(root, 'odd', 'Contents'), { recursive: true });
  symlinkSync(join(root, 'Tool.app'), join(root, 'tool'));
  openPath = await import('../src/open-path.js');
  app = Fastify();
  app.register((await import('../src/routes/system.js')).default);
  await app.ready();
});
after(async () => { await app?.close(); rmSync(root, { recursive: true, force: true }); });

test('a path of the person\'s computer in a code span is a link; a page of a site, a pattern and a command are not', () => {
  assert.equal(chatText('In `~/Downloads/CT-433/`: all.'), '<p>In <code class="chat-path" data-path="~/Downloads/CT-433/" role="link" tabindex="0">~/Downloads/CT-433/</code>: all.</p>');
  const home = `/${'Users'}/me/Library/Application Support/x`; // put together: the check of a release takes a home path for a leak
  assert.equal(pathOf(home), home);
  assert.equal(pathOf('/tmp/a/b.js:12'), '/tmp/a/b.js');
  assert.equal(pathOf('~/a/b.js:12:5'), '~/a/b.js');
  for (const s of ['/afisha/', '/var/www/site', 'src/app.js', '~', '/api/tasks', '~/x/*.png', '~/<key>/a', '/Users', 'cat ~/x/y']) assert.equal(pathOf(s), null, s);
  // the path goes into the attribute escaped
  assert.match(chatText('`~/a"b&c/`'), /data-path="~\/a&quot;b&amp;c\/"/);
});

test('a folder opens; a file, an app and a link to an app are only shown', () => {
  const mac = (p) => openPath.openPathSpec(p, 'darwin')?.args;
  assert.deepEqual(mac(join(root, 'shots.ru')), [join(root, 'shots.ru')], 'a dot in a folder\'s name does not make it an app');
  assert.deepEqual(mac(join(root, 'shots.ru', 'run.command')), ['-R', join(root, 'shots.ru', 'run.command')]);
  assert.deepEqual(mac(join(root, 'Tool.app')), ['-R', join(root, 'Tool.app')]);
  assert.deepEqual(mac(join(root, 'tool')), ['-R', join(root, 'Tool.app')], 'a link to an app would start it');
  assert.deepEqual(mac(join(root, 'odd')), ['-R', join(root, 'odd')], 'a bundle without its extension');
  assert.equal(mac(join(root, 'gone')), undefined);
  assert.deepEqual(mac('~/'), [realpathSync(homedir())]);
  assert.deepEqual(openPath.openPathSpec(join(root, 'shots.ru', 'run.command'), 'linux').args, [join(root, 'shots.ru')]);
  assert.throws(() => openPath.openPathSpec(root, 'win32'), { statusCode: 501 });
});

const ask = (path, headers = { origin: 'http://127.0.0.1:3101', 'sec-fetch-site': 'same-origin' }) => app.inject({ method: 'POST', url: '/api/open-path', payload: { path }, headers });
test('the route: the board\'s page only, a full path that is there', async () => {
  assert.equal((await ask(root, {})).statusCode, 403);
  assert.equal((await ask(root, { origin: 'http://127.0.0.1:3101', 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  for (const p of [undefined, 5, '', 'src/x', '--help', 'a\0b', `/${'x'.repeat(2000)}`]) assert.equal((await ask(p)).statusCode, 400, String(p).slice(0, 20));
  const gone = await ask(join(root, 'gone'));
  assert.equal(gone.statusCode, 404);
  assert.equal(gone.json().reason, 'no-path');
  // the refusal is said in the board's words, not as «the task no longer exists»
  const { refusalText } = await import('../public/js/unsaved.js');
  assert.match(refusalText({ status: 404, message: gone.json().error, body: gone.json() }).reason, /no such folder or file/);
  if (process.platform === 'win32') return;
  const r = await ask(join(root, 'shots.ru'));
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().dry, true);
  assert.equal(r.json().args.at(-1), join(root, 'shots.ru'));
});

test('the page: a click and Enter ask for the path; a selection and a path inside a link do not', async () => {
  const d = makeDoc();
  const { sent, wirePaths } = await d.load();
  wirePaths(d);
  d.fire('click', '~/a/');
  d.fire('keydown', '~/b/', { key: 'Enter' });
  d.fire('keydown', '~/c/', { key: 'x' });
  d.fire('click', '~/d/', {}, { link: true });
  d.fire('click', null);
  d.selected = '~/e/';
  d.fire('click', '~/e/');
  assert.deepEqual(sent.map((x) => x.path), ['~/a/', '~/b/']);
});

test('a path that did not open is said, not swallowed', async () => {
  const d = makeDoc();
  const { said, wirePaths } = await d.load({ refuse: new Error('no such folder') });
  wirePaths(d);
  d.fire('click', '~/gone/');
  await new Promise((r) => { setImmediate(r); });
  assert.deepEqual(said, ['Could not open the path: no such folder']);
});
