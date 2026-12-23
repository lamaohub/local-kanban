// fifteen terminals, some 900 processes a minute. Looks of one moment go in one call. Real tmux on a socket of its own; a
// `tmux` first on the PATH writes down every call and hands it over.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownSocket } from './tmux-socket.js';

const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => existsSync(p));
const skip = !TMUX && 'tmux is not installed';
const SOCKET = ownSocket('kb-one-call');
const sid = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`;
const SIDS = [1, 2, 3, 4, 5].map(sid);
const GONE = sid(9);
let dir, log, slow, phantom;
const tmux = (...args) => execFileSync(TMUX, ['-L', SOCKET, ...args]).toString();
const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function looks(sids) {
  await pause(450); // past the moment looks at one session share
  writeFileSync(log, '');
  return Promise.all(sids.map((s) => phantom.phantomView(s)));
}

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'kb-one-call-'));
  mkdirSync(join(dir, 'bin'));
  log = join(dir, 'calls');
  slow = join(dir, 'slow');
  Object.assign(process.env, { KB_DATA_DIR: join(dir, 'data'), KB_CLAUDE_DIR: join(dir, 'claude'), KB_TMUX_SOCKET: SOCKET });
  writeFileSync(join(dir, 'bin', 'tmux'), `#!/bin/sh\necho call >> '${log}'\n[ -f '${slow}' ] && { echo "a screen that says: can't find session: x"; echo 'something odd' >&2; exit 1; }\nexec ${TMUX} "$@"\n`);
  chmodSync(join(dir, 'bin', 'tmux'), 0o755);
  process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`;
  phantom = await import('../src/phantom.js');
  tmux('new-session', '-d', '-s', 'keep', '-x', '60', '-y', '20', 'sleep 600');
  tmux('set-option', '-g', 'remain-on-exit', 'on');
  SIDS.forEach((s, i) => tmux('new-session', '-d', '-s', `kb-${s}`, '-x', String(60 + i), '-y', '20', i === 3 ? 'echo screen 4; exit 3' : `echo screen ${i + 1}; sleep 600`));
  await pause(500);
});
after(() => {
  if (skip) return;
  try { tmux('kill-server'); } catch { /* no server left */ }
  rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCKET), { force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('looks at several terminals in one moment are one call, and each gets its own screen', { skip }, async () => {
  const got = await looks(SIDS);
  assert.deepEqual(got.map((v) => v.screen.split('\n')[0]), ['screen 1', 'screen 2', 'screen 3', 'screen 4', 'screen 5']);
  assert.deepEqual(got.map((v) => v.cols), [60, 61, 62, 63, 64]);
  assert.deepEqual(got.map((v) => v.dead), [false, false, false, true, false]);
  assert.equal(got[3].exit, 3);
  assert.equal(calls().length, 1, `calls to tmux: ${calls().length}`);
});

test('a terminal that is gone takes none of the others with it', { skip }, async () => {
  const got = await looks([SIDS[0], SIDS[1], GONE, SIDS[2], SIDS[4]]);
  assert.equal(got[2], null, 'the one that is gone');
  assert.deepEqual(got.filter(Boolean).map((v) => v.screen.split('\n')[0]), ['screen 1', 'screen 2', 'screen 3', 'screen 5']);
  assert.equal(calls().length, 2, 'the ones after it are asked once more, together');
  assert.deepEqual(await looks([GONE, SIDS[0]]).then((v) => v.map((x) => x?.screen.split('\n')[0] ?? null)), [null, 'screen 1'], 'gone first');
  assert.deepEqual(await looks([SIDS[0], GONE]).then((v) => v.map((x) => x?.screen.split('\n')[0] ?? null)), ['screen 1', null], 'gone last');
});

test('a tmux that does not answer is no word on any of them, and is not asked once for each', { skip }, async () => {
  writeFileSync(slow, '');
  const got = await looks(SIDS);
  rmSync(slow);
  assert.deepEqual(got, SIDS.map(() => ({ dead: false, unknown: true })));
  assert.equal(calls().length, 1);
});

test('the watch of every three seconds is one call, and sees a terminal that came or went', { skip }, async () => {
  const { markBoardSession } = await import('../src/claude-sessions.js');
  for (const s of [...SIDS, GONE]) markBoardSession(s);
  const look = async () => { writeFileSync(log, ''); const l = await phantom.boardLook(); return { live: [...l.live].sort(), dead: l.dead, failed: l.failed, n: calls().length }; };
  const LIVE = [SIDS[0], SIDS[1], SIDS[2], SIDS[4]];
  assert.deepEqual(await look(), { live: LIVE, dead: [SIDS[3]], failed: undefined, n: 2 }, 'the first look knows none of them yet');
  assert.deepEqual(await look(), { live: LIVE, dead: [SIDS[3]], failed: undefined, n: 1 });
  tmux('new-session', '-d', '-s', `kb-${GONE}`, 'sleep 600');
  assert.deepEqual((await look()).live, [...LIVE, GONE], 'a new terminal is seen at once');
  assert.equal((await look()).n, 1);
  tmux('kill-session', '-t', `=kb-${SIDS[1]}`);
  const after = await look();
  assert.deepEqual([after.live, after.failed], [[SIDS[0], SIDS[2], SIDS[4], GONE], undefined], 'one that closed hides none of the others');
  assert.equal((await look()).n, 1);
  writeFileSync(slow, '');
  assert.equal((await look()).failed, true, 'a tmux that does not answer is no «no terminals»');
  rmSync(slow);
  assert.deepEqual((await look()).live, [SIDS[0], SIDS[2], SIDS[4], GONE]);
});
