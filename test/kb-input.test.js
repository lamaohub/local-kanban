import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const KB = fileURLToPath(new URL('../bin/kb', import.meta.url));
let server, base;
let seen = [];
let answer = () => ({ status: 200, body: {} });

before(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const { status, body } = answer(req);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(status === 204 ? '' : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

const run = (args, env = {}) => new Promise((resolve) => {
  const e = { ...process.env, KB_URL: base, ...env };
  delete e.CLAUDE_CODE_SESSION_ID; delete e.CLAUDE_CODE_HOST_SESSION_ID;
  if (!env.KB_DEBUG) delete e.KB_DEBUG;
  execFile(process.execPath, [KB, ...args], { env: e }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
});
const fresh = (fn) => { seen = []; answer = fn; };
const task = { id: 7, key: 'DM-7', status: 'todo', project: 'demo', title: 'a task', labels: [], checklist: [], links: [] };

test('an argument that is not a task key never reaches the address', async () => {
  fresh(() => ({ status: 200, body: task }));
  for (const args of [['note', '../backups?', 'x'], ['unlink', '../errors?', 'x'], ['unlink', 'DM-7', '../errors?'],
    ['desc', '../projects/demo?', 'overwritten'], ['rm', '../horizons/6?'], ['mv', '..', 'done'], ['show', '.'],
    ['lbl', 'DM-7/../../backups', '+bug'], ['check', '../sync/retry?', '1']]) {
    seen = [];
    const r = await run(args);
    assert.equal(r.code, 2, `kb ${args.join(' ')} -> ${r.code}: ${r.stderr}`);
    assert.match(r.stderr, /is not a task key/);
    assert.deepEqual(seen, [], `kb ${args.join(' ')} sent ${seen}`);
  }
});

// closes nothing, whatever alias names the status, and says which command does
test('kb mv closes no task: it names kb done or kb cancel and sends nothing', async () => {
  fresh((req) => ({ status: 200, body: { ...task, status: req.method === 'PATCH' ? 'review' : task.status } }));
  for (const [st, word] of [['done', 'done'], ['dn', 'done'], ['cancelled', 'cancel'], ['cancel', 'cancel'], ['c', 'cancel']]) {
    seen = [];
    const r = await run(['mv', 'DM-7', st]);
    assert.equal(r.code, 2, `kb mv DM-7 ${st} -> ${r.code}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, new RegExp(`person's word — kb ${word} DM-7`));
    assert.deepEqual(seen, [], `kb mv DM-7 ${st} reached the board`);
  }
  seen = [];
  const r = await run(['mv', 'DM-7', 'review']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'DM-7 review');
  assert.deepEqual(seen, ['PATCH /api/tasks/DM-7']);
});

test('a project name is one encoded path segment', async () => {
  fresh(() => ({ status: 200, body: { slug: 'a/b', prefix: 'AB', name: 'odd' } }));
  let r = await run(['info', '../backups?']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen, ['GET /api/projects/..%2Fbackups%3F'], 'the project went into the address as a path');
  for (const proj of ['..', '.']) {
    seen = [];
    r = await run(['svc', proj]);
    assert.equal(r.code, 2);
    assert.deepEqual(seen, [], `kb svc ${proj} reached the board as a step up the path`);
  }
});

// a status the board does not have printed «empty» with code 0 — Claude read «nothing in that column»; the value of -s
// before the project was taken for the project
test('kb ls checks -s by the short names of kb mv and sends nothing on a wrong one; the flag may stand before the project', async () => {
  const listed = [{ ...task, status: 'review' }];
  for (const args of [['ls', 'demo', '-s', 'bogus'], ['ls', 'demo', '-s'], ['ls', '-s', 'bogus', 'demo']]) {
    fresh(() => ({ status: 200, body: [] }));
    const r = await run(args);
    assert.equal(r.code, 2, `kb ${args.join(' ')}: ${r.stdout}`);
    assert.match(r.stderr, /^kb: status backlog\|todo\|prep\|doing\|ready\|deploy\|review\|done\|cancelled/);
    assert.equal(r.stdout, '');
    assert.deepEqual(seen, [], `kb ${args.join(' ')} asked the board`);
  }
  for (const args of [['ls', 'demo', '-s', 'r'], ['ls', '-s', 'r', 'demo'], ['ls', '-s', 'review', '-a', 'demo']]) {
    fresh(() => ({ status: 200, body: listed }));
    const r = await run(args);
    assert.equal(r.code, 0, `kb ${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.stdout, 'DM-7 review a task\n');
    assert.match(seen[0], /^GET \/api\/tasks\?project=demo&status=review/);
  }
  fresh(() => ({ status: 200, body: listed }));
  assert.equal((await run(['ls', 'demo'])).stdout, 'DM-7 review a task\n', 'kb ls without -s answers as it did');
  assert.deepEqual(seen, ['GET /api/tasks?project=demo']);
});

// a status named after the prototype (ST_ALIAS['constructor'] is a function) went out as no status at all: kb mv answered
// code 0 with the old status, kb add made the task in Backlog, and kb ls asked the board
test('a status from the prototype is no status: kb ls, kb mv and kb add refuse it without asking the board', async () => {
  for (const s of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    for (const args of [['ls', 'demo', '-s', s], ['mv', 'DM-7', s], ['add', 'demo', 'a title', '-s', s],
      ['pri', 'DM-7', s], ['add', 'demo', 'a title', '-p', s]]) {
      fresh(() => ({ status: 200, body: task }));
      const r = await run(args);
      assert.equal(r.code, 2, `kb ${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /^kb(:| mv| pri) /);
      assert.deepEqual(seen, [], `kb ${args.join(' ')} asked the board`);
    }
  }
});

test('a name from the prototype is an unknown command, not "the board is not responding"', async () => {
  fresh(() => ({ status: 200, body: [] }));
  for (const c of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const r = await run([c]);
    assert.equal(r.code, 2, `kb ${c} -> ${r.code}`);
    assert.match(r.stderr, /^kb p\|ls\|next\|take/, `kb ${c} printed ${r.stderr.split('\n')[0]}`);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'a raw stack again');
  }
  assert.deepEqual(seen, []);
});

test('a foreign service answering 200 {} is code 4 — never a success, and kb rm sends it no DELETE', async () => {
  fresh(() => ({ status: 200, body: {} }));
  for (const args of [['mv', 'DM-7', 'review'], ['done', 'DM-7'], ['add', 'demo', 'title'], ['p'], ['ls', 'demo'], ['next', 'demo'],
    ['take', 'demo'], ['show', 'DM-7'], ['lbl', 'DM-7', '+bug'], ['note', 'DM-7', 'hi'], ['info', 'demo'], ['svc', 'demo'],
    ['sync'], ['retry'], ['rm', 'DM-7'], ['unlink', 'DM-7', 'DM-8'], ['check', 'DM-7', '1']]) {
    const r = await run(args);
    assert.equal(r.code, 4, `kb ${args.join(' ')} -> ${r.code}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', `kb ${args.join(' ')} printed ${r.stdout}`);
    assert.match(r.stderr, /is KB_URL .* the board\?/);
  }
  assert.deepEqual(seen.filter((s) => s.startsWith('DELETE')), [], 'kb sent a DELETE to something that is not the board');
});

test('kb rm reads the task first and deletes it by the id the board gave', async () => {
  fresh((req) => (req.method === 'DELETE' ? { status: 204 } : { status: 200, body: task }));
  const r = await run(['rm', 'dm-7']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'DM-7 deleted');
  assert.deepEqual(seen, ['GET /api/tasks/dm-7', 'DELETE /api/tasks/7']);
});

test('a trailing slash in KB_URL is not part of the address', async () => {
  fresh(() => ({ status: 200, body: [] }));
  const r = await run(['p'], { KB_URL: `${base}///` });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'no projects');
  assert.deepEqual(seen, ['GET /api/projects']);
});

test('an exception inside kb is code 3 and one line; the stack only with KB_DEBUG', async () => {
  fresh(() => ({ status: 200, body: { key: 'DM-7', status: 'todo', title: 't' } }));
  let r = await run(['show', 'DM-7']);
  assert.equal(r.code, 3, `an exception inside kb exited with ${r.code} — the same code as "the board is down" when it is 1`);
  assert.match(r.stderr, /^kb: internal error — .+ \(stack trace: KB_DEBUG=1\)\n$/);
  r = await run(['show', 'DM-7'], { KB_DEBUG: '1' });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /\n\s+at /, 'KB_DEBUG=1 no longer prints the stack');
});

// words left without quotes and flags kb does not have were dropped with code 0: `kb note DM-7 all is done` saved «all»,
// `kb done DM-7 DM-8` closed the first, `--priority high` made a task without a priority
test('arguments kb would drop are refused, and nothing is written', async () => {
  fresh(() => ({ status: 200, body: task }));
  for (const args of [['note', 'DM-7', 'all', 'is', 'done'], ['desc', 'DM-7', 'new', 'text'], ['block', 'DM-7', 'waiting', 'for', 'Ann'], ['review', 'DM-7', 'it', 'works'],
    ['done', 'DM-7', 'DM-8'], ['rm', 'DM-7', 'DM-8'], ['cancel', 'DM-7', 'DM-8'], ['mv', 'DM-7', 'ready', 'please'],
    ['add', 'demo', 'Fix', 'the', 'thing'], ['add', 'demo', 'a title', '--priority', 'high'], ['add', 'demo', 'a title', '-l', 'bug']]) {
    seen = [];
    const r = await run(args);
    assert.equal(r.code, 2, `kb ${args.join(' ')} -> ${r.code}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(seen, [], `kb ${args.join(' ')} sent ${seen}`);
  }
  for (const args of [['note', 'DM-7', 'all is done'], ['add', 'demo', '- a title', '-d', '--not a flag', '-p', 'high'], ['block', 'DM-7']]) {
    fresh((req) => ({ status: 200, body: req.url.endsWith('/comments') ? { id: 1 } : task }));
    const r = await run(args);
    assert.equal(r.code, 0, `kb ${args.join(' ')}: ${r.stderr}`);
  }
});

test('kb batch finds the task it placed when the task is named by its number', async () => {
  fresh((req) => ({ status: 200, body: req.method === 'GET' ? task : { key: 'DM-1', batches: [{ n: 1, title: 'one', tasks: [{ id: 7, key: 'DM-7' }] }] } }));
  const r = await run(['batch', '7', '1', '--epic', 'DM-1']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^7 batch 1 «one» of DM-1/);
});
