// asked once per walk» — checked on a git that writes down its argv and environment, then runs the real one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bin as fullPath } from '../src/bin-path.js';

const root = mkdtempSync(join(tmpdir(), 'kb-review-guard-'));
after(() => rmSync(root, { recursive: true, force: true }));
const realGit = fullPath('git');
const wrap = join(root, 'bin');
mkdirSync(wrap);
const log = join(root, 'git.log');
writeFileSync(join(wrap, 'git'), `#!/bin/bash\nl="P=\${GIT_TERMINAL_PROMPT-unset} A=[\${GIT_ASKPASS-unset}] S=[\${SSH_ASKPASS-unset}] ::"\nfor a in "$@"; do l+=$'\\x1f'"$a"; done\nprintf '%s\\n' "$l" >> '${log}'\nexec '${realGit}' "$@"\n`);
chmodSync(join(wrap, 'git'), 0o755);
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const g = (dir, ...args) => execFileSync(realGit, ['-C', dir, ...args], { env, encoding: 'utf8' });

test('REVIEW.md: one look per repository, only local git, nothing asked; includes and the limit of eight from origin/HEAD', async () => {
  const seed = join(root, 'seed');
  g(root, 'init', '-q', '-b', 'main', seed);
  writeFileSync(join(seed, 'REVIEW.md'), `R\n${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `@f${i}.md`).join('\n')}\n`);
  for (let i = 1; i <= 9; i++) writeFileSync(join(seed, `f${i}.md`), 'x'.repeat(10));
  mkdirSync(join(seed, 'sub'));
  writeFileSync(join(seed, 'sub', 'a.txt'), 'a');
  g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'one');
  g(root, 'clone', '-q', '--bare', seed, join(root, 'one.git'));
  g(root, 'clone', '-q', join(root, 'one.git'), join(root, 'one'));
  const one = join(root, 'one');
  g(one, 'remote', 'set-url', 'origin', 'https://example.invalid/never.git');
  // the local branch moves ahead with a ninth include: code review reads origin/HEAD, not this
  writeFileSync(join(one, 'REVIEW.md'), `${readFileSync(join(one, 'REVIEW.md'), 'utf8')}@f9.md\n`);
  writeFileSync(join(one, 'f1.md'), 'y'.repeat(1000));
  g(one, 'commit', '-q', '-am', 'ninth');

  const pathBefore = process.env.PATH;
  after(() => { process.env.PATH = pathBefore; });
  process.env.PATH = `${wrap}:${process.env.PATH}`;
  writeFileSync(log, '');
  const { healthView } = await import(`../src/health.js?guard=${Date.now()}`);
  const v = await healthView([{ slug: 'a', name: 'A', path: one }, { slug: 'b', name: 'B', path: join(one, 'sub') }]);
  assert.deepEqual(v.projects[0].review.includes, { files: 8, bytes: v.projects[0].review.size + 80, skipped: [] }, 'includes are read from origin/HEAD');
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  // one argument per field: a path with a space stays one; the subcommand is the first word after `-C <dir>`
  const argsOf = (l) => l.split(' ::')[1].split('\x1f').slice(1);
  const subs = lines.map((l) => { const a = argsOf(l); return a[0] === '-C' ? a[2] : a[0]; });
  assert.ok(subs.every((s) => ['rev-parse', 'for-each-ref', 'cat-file', 'ls-tree', 'remote'].includes(s)), `git went beyond local reads: ${subs.join(', ')}`);
  assert.ok(lines.every((l) => { const a = argsOf(l); return a[a.indexOf('remote') + 1] === undefined || a.indexOf('remote') < 0; }), 'git remote with a subcommand');
  assert.equal(subs.filter((s) => s === 'for-each-ref').length, 1, 'the repository is asked once per walk');
  assert.ok(lines.every((l) => l.startsWith('P=0 A=[] S=[] ::')), `git may ask: ${lines[0]}`);

  const { reviewWords } = await import('../public/js/health-rules.js');
  const w = (skipped) => reviewWords({ state: 'in-default', branch: 'origin/main', size: 10, includes: { files: 8, bytes: 100, skipped } }, { files: 8, bytes: 150000, skill_bytes: 30000 }, { tr: (s) => s, fmtNum: String, plural: (n, a, b) => (n === 1 ? a : b) });
  assert.equal(w([]).warn.length, 0, 'eight includes are within the limit');
  assert.equal(w([{ name: 'f9.md', why: 'count' }]).warn.length, 1);
});
