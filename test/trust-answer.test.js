// under it and no numbers: the 1 the card advised did nothing and ↵ quit Claude. The board answers the question itself for
// a terminal it has just started — keys read off the screen, ↵ only while the cursor stands on «Yes». A real tmux runs a
// stand-in that draws the question and answers the keys the way Claude Code's select does; it writes what was chosen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownSocket } from './tmux-socket.js';

const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p));

const SOCKET = ownSocket('kb-trust');
let tmp, phantom;

const NEW_ASK = ['Accessing workspace:', '', '/private/tmp/some-folder', '',
  'Quick safety check: Is this a project you created or one you trust?', '',
  "Claude Code'll be able to read, edit, and execute files here.", '', 'Security guide', ''];
const OLD_ASK = ['Do you trust the files in this folder?', '', '/private/tmp/some-folder', ''];

// the stand-in: draws the question, moves its cursor on ↑/↓ (both cursor-key modes), on ↵ writes the chosen row and
// then draws the input field the way Claude Code 2.1.341 does once it is up (rule, «❯» row, rule) (or exits on «No, exit»)
const STAND_IN = `
const fs = require('fs');
const [out, kind] = process.argv.slice(2);
const opts = kind === 'old' ? ['1. Yes, proceed', '2. No, exit'] : ['No, exit', 'Yes, I trust this folder'];
const head = ${JSON.stringify({ new: NEW_ASK, old: OLD_ASK })}[kind];
let at = 0;
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + head.join('\\n') + '\\n'
  + opts.map((o, i) => (i === at ? ' \\u276f ' : '   ') + o).join('\\n') + '\\n\\n'
  + (kind === 'old' ? 'Enter to confirm · Esc to cancel' : 'enter to confirm · esc to cancel') + '\\n');
process.stdin.setRawMode(true);
process.stdin.on('data', (b) => {
  const s = b.toString('latin1');
  for (const m of s.matchAll(/\\x1b[[O]([AB])|(\\r)/g)) {
    if (m[1] === 'A') at = Math.max(0, at - 1);
    else if (m[1] === 'B') at = Math.min(opts.length - 1, at + 1);
    else {
      fs.appendFileSync(out, opts[at] + '\\n');
      if (/No, exit/.test(opts[at])) process.exit(0);
      process.stdout.write('\\x1b[2J\\x1b[H' + '─'.repeat(40) + '\\n\u276f \\n' + '─'.repeat(40) + '\\n  ? for shortcuts\\n');
      return;
    }
  }
  draw();
});
draw();
fs.appendFileSync(out, 'ready\\n');
`;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-trust-'));
  writeFileSync(join(tmp, 'ask.cjs'), STAND_IN);
  Object.assign(process.env, { KB_DATA_DIR: tmp, KB_TMUX_SOCKET: SOCKET });
  phantom = await import('../src/phantom.js');
  phantom.setLookShare?.(0);
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.KB_TMUX_SOCKET;
});

let n = 0;
/** A terminal of the board (session `kb-<sid>`) running the stand-in; resolves once it has drawn its question. */
async function start(kind) {
  n += 1;
  const sid = `1128aaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const out = join(tmp, `chosen-${n}`);
  execFileSync(TMUX, ['-L', SOCKET, 'new-session', '-d', '-s', `kb-${sid}`, '-x', '60', '-y', '30', process.execPath, join(tmp, 'ask.cjs'), out, kind]);
  for (let i = 0; i < 100 && !(existsSync(out) && readFileSync(out, 'utf8').includes('ready')); i++) await new Promise((r) => { setTimeout(r, 50); });
  return { sid, chosen: () => readFileSync(out, 'utf8').split('\n').filter((l) => l && l !== 'ready') };
}

test('the rule reads the question of 2.1.341 and of the older dialog, and nothing else', () => {
  const screen = (lines, opts, at, foot) => [...lines, ...opts.map((o, i) => (i === at ? ' ❯ ' : '   ') + o), '', foot].join('\n');
  const opts = ['No, exit', 'Yes, I trust this folder'];
  assert.deepEqual(phantom.trustAsk(screen(NEW_ASK, opts, 0, 'enter to confirm · esc to cancel')), { moves: 1 });
  assert.deepEqual(phantom.trustAsk(screen(NEW_ASK, opts, 1, 'enter to confirm · esc to cancel')), { moves: 0 });
  assert.deepEqual(phantom.trustAsk(screen(OLD_ASK, ['1. Yes, proceed', '2. No, exit'], 0, 'Enter to confirm · Esc to cancel')), { moves: 0 });
  assert.deepEqual(phantom.trustAsk(screen(OLD_ASK, ['1. Yes, proceed', '2. No, exit'], 1, 'Enter to confirm · Esc to cancel')), { moves: -1 });
  // the words quoted by Claude in its answer, with no question under them, are no question
  assert.equal(phantom.trustAsk('Claude Code asks «Quick safety check» with:\n ❯ No, exit\n   Yes, I trust this folder\n\n╭──╮\n│ > │\n╰──╯'), null);
  assert.equal(phantom.trustAsk(['Quick safety check: is this a folder you trust?', '   No, exit', ' ❯ Yes, I trust this folder', '', 'Which colour?', ' ❯ 1. Red', '   2. Blue', '', 'Enter to select · Esc to cancel'].join('\n')), null);
  assert.equal(phantom.trustAsk(''), null);
  // its lower-case footer is a question for «waits for you» as well
  assert.equal(phantom.questionOpen(screen(NEW_ASK, opts, 0, 'enter to confirm · esc to cancel')), true);
});

test('the board answers «Yes, I trust this folder» of 2.1.341: down to it, then ↵ — never ↵ on «No, exit»', { skip: !TMUX }, async () => {
  const t = await start('new');
  assert.equal(await phantom.answerTrust(t.sid, { waitMs: 10000 }), 'trusted');
  assert.deepEqual(t.chosen(), ['Yes, I trust this folder']);
});

test('the older dialog, «Yes, proceed» already chosen, takes just ↵', { skip: !TMUX }, async () => {
  const t = await start('old');
  assert.equal(await phantom.answerTrust(t.sid, { waitMs: 10000 }), 'trusted');
  assert.deepEqual(t.chosen(), ['1. Yes, proceed']);
});

test('a key of the person\'s between the look and ↵ moves nothing to «No, exit»: the screen is read again before pressing', { skip: !TMUX }, async () => {
  const t = await start('new');
  let cut = false;
  const keys = async (list, still) => {
    if (list[0] === 'Enter' && !cut) { // the person presses ↑ just before the board's ↵
      cut = true;
      execFileSync(TMUX, ['-L', SOCKET, 'send-keys', '-t', `=kb-${t.sid}:`, 'Up']);
      await new Promise((r) => { setTimeout(r, 300); });
    }
    if (still && !(await still())) return false;
    execFileSync(TMUX, ['-L', SOCKET, 'send-keys', '-t', `=kb-${t.sid}:`, ...list]);
    return true;
  };
  assert.equal(await phantom.answerTrust(t.sid, { keys, waitMs: 10000 }), 'trusted');
  assert.ok(cut, 'the person\'s key never came between');
  assert.deepEqual(t.chosen(), ['Yes, I trust this folder'], 'the board\'s ↵ went on «No, exit»');
});

test('the terminal of the card says the trust question stands, and stops saying it once answered', { skip: !TMUX }, async () => {
  const { db } = await import('../src/db.js');
  const Fastify = (await import('fastify')).default;
  const app = Fastify();
  await app.register((await import('../src/routes/terminal.js')).default);
  const t = await start('new');
  db.prepare("INSERT INTO projects (id, slug, prefix, name) VALUES (1, 'tr', 'TR', 'Trust')").run();
  db.prepare("INSERT INTO tasks (id, project_id, task_no, title, status) VALUES (1, 1, 1, 'T', 'prep')").run();
  db.prepare('INSERT INTO task_sessions (task_id, session_id) VALUES (1, ?)').run(t.sid);
  db.prepare('INSERT INTO board_sessions (session_id) VALUES (?)').run(t.sid);
  const look = async () => (await app.inject('/api/tasks/TR-1/terminal')).json();
  try {
    const asked = await look();
    assert.equal(asked.session, t.sid, JSON.stringify(asked));
    assert.equal(asked.trust, true);
    assert.equal(await phantom.answerTrust(t.sid, { waitMs: 10000 }), 'trusted');
    assert.equal((await look()).trust, undefined);
  } finally { await app.close(); }
});

test('both ways the board starts a terminal answer the trust question of a folder not trusted yet', () => {
  const src = readFileSync(new URL('../src/routes/system.js', import.meta.url), 'utf8');
  assert.equal(src.match(/if \(!trusted\) trustLater\(sid\);/g)?.length, 2, 'a start of the board leaves the trust question to the person');
  assert.match(src, /typing\(sid, async \(\) => \{\s*if \(!\(await still\(\)\)\) return false;/, 'the board presses without reading the screen again under the lock');
});

test('a Claude that comes up at its prompt without asking is left alone, and a gone terminal ends the wait', { skip: !TMUX }, async () => {
  const t = await start('new');
  execFileSync(TMUX, ['-L', SOCKET, 'send-keys', '-t', `=kb-${t.sid}:`, 'Down', 'Enter']); // the person answered first
  for (let i = 0; i < 60 && !t.chosen().length; i++) await new Promise((r) => { setTimeout(r, 50); });
  assert.equal(await phantom.answerTrust(t.sid, { waitMs: 5000 }), 'no-question');
  assert.deepEqual(t.chosen(), ['Yes, I trust this folder']);
  assert.equal(await phantom.answerTrust('1128aaaa-0000-4000-8000-999999999999', { waitMs: 5000 }), 'gone');
});
