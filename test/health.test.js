// CLAUDE.md of the folder and of the folders above it, what they import with @ (not in code), rules without paths:,
// the part of the auto memory that loads; the person's own files apart, CLAUDE.md of subfolders apart.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { bin as fullPath } from '../src/bin-path.js';
import { join } from 'node:path';
import { importsOf, ruleIsScoped, everywhere, projectHealth, healthView, NORMS, WALK_AT_ONCE } from '../src/health.js';
import { fileState, healthGroups, healthCounts, startTotal, walkBarHTML, walkPct } from '../public/js/health-rules.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-health-')));
after(() => rmSync(root, { recursive: true, force: true }));
const put = (rel, text) => { const p = join(root, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); return p; };
const claude = join(root, 'claude');
process.env.KB_CLAUDE_DIR = claude;

test('imports are the @paths outside code spans and fenced blocks, with \\ for a space', () => {
  const text = 'See @docs/a.md and @~/b.md.\n`@not/this` either\n```\n@nor/this\n```\nand @Design\\ Docs/c.md\nmail a@b.c';
  assert.deepEqual(importsOf(text), ['docs/a.md', '~/b.md.', 'Design Docs/c.md']);
  assert.equal(ruleIsScoped('---\npaths:\n  - "src/**"\n---\nrule'), true);
  assert.equal(ruleIsScoped('---\ndescription: x\n---\nrule'), false);
  assert.equal(ruleIsScoped('no front matter'), false);
});

test('a project is measured as a session started in its folder reads it', async () => {
  put('claude/CLAUDE.md', 'mine\n@extra.md\n');
  put('claude/extra.md', 'x'.repeat(10));
  put('work/CLAUDE.md', 'parent\n');
  put('work/proj/CLAUDE.md', `${'line\n'.repeat(250)}@docs/more.md\n@missing.md\n`);
  put('work/proj/docs/more.md', 'm\n@../CLAUDE.md\n'); // a loop: CLAUDE.md is counted once
  put('work/proj/CLAUDE.local.md', 'local\n');
  put('work/proj/.claude/rules/always.md', 'always\n');
  put('work/proj/.claude/rules/scoped.md', '---\npaths:\n  - "src/**"\n---\nscoped\n');
  put('work/proj/src/CLAUDE.md', 'deep\n');
  put('work/proj/node_modules/x/CLAUDE.md', 'not a part of the project\n');
  put(`claude/projects/${join(root, 'work/proj').replace(/[^A-Za-z0-9-]/g, '-')}/memory/MEMORY.md`, `${'- note\n'.repeat(300)}`);

  const user = await everywhere();
  assert.deepEqual(user.files.map((f) => [f.kind, f.chars]), [['user', 15], ['import', 10]], 'the person\'s CLAUDE.md and what it imports');
  const p = await projectHealth(join(root, 'work/proj'), user.seen);
  assert.deepEqual(p.files.map((f) => f.kind), ['parent', 'main', 'import', 'local', 'rule', 'memory']);
  assert.deepEqual(p.main, { path: 'CLAUDE.md', chars: 1276, lines: 252 });
  assert.equal(p.files.find((f) => f.kind === 'memory').lines, 200, 'only the first 200 lines of the auto memory load');
  assert.deepEqual(p.nested.map((f) => [f.kind, f.path]), [['scoped', '.claude/rules/scoped.md'], ['nested', 'src/CLAUDE.md']],
    'a subfolder\'s CLAUDE.md and a rule with paths: are apart, the bigger first; node_modules is not walked');
  assert.equal(p.chars, p.files.reduce((n, f) => n + f.chars, 0));
});

test('the answer: a project without a folder, with a missing folder, and the groups of the page', async () => {
  const v = await healthView([
    { slug: 'a', name: 'A', path: join(root, 'work/proj') },
    { slug: 'b', name: 'B', path: null },
    { slug: 'c', name: 'C', path: join(root, 'gone') },
    { slug: 'd', name: 'D', path: join(root, 'work') },
  ]);
  assert.deepEqual(v.norms, NORMS);
  const [a, b, c, d] = v.projects;
  assert.equal(b.folder, null);
  assert.equal(c.missing, true);
  assert.equal(a.main.lines, 252);
  assert.equal(d.main.chars, 7);
  const g = healthGroups(v.projects, v.norms);
  assert.deepEqual(Array.from(g.own, (x) => x.slug), ['a', 'd'], 'the long one first');
  assert.deepEqual(Array.from(g.away, (x) => x.slug), ['b', 'c']);
  assert.equal(fileState({ chars: 40001, lines: 10 }, NORMS), 'heavy');
  assert.equal(fileState({ chars: 100, lines: 201 }, NORMS), 'long');
  assert.equal(fileState({ chars: 40000, lines: 200 }, NORMS), 'ok');
  assert.deepEqual(healthCounts(g.own, NORMS), { long: 1, heavy: 0 });
  assert.deepEqual(startTotal({ chars: 100000 }, { chars: 20001 }, NORMS), { chars: 120001, over: true });
});

test('CK-984: projects are measured several at a time, the answer keeps the order of the board, every step is told', async () => {
  const n = WALK_AT_ONCE * 2 + 1;
  const list = Array.from({ length: n }, (_, i) => {
    const dir = join(root, 'many', `p${i}`);
    // the first ones are the heaviest, so they finish last when measured at once
    put(`many/p${i}/CLAUDE.md`, 'x\n'.repeat((n - i) * 400));
    return { slug: `p${i}`, name: `P${i}`, path: dir };
  });
  list.splice(3, 0, { slug: 'none', name: 'None', path: null });
  const steps = [];
  const v = await healthView(list, (done, total) => steps.push([done, total]));
  assert.deepEqual(v.projects.map((p) => p.slug), list.map((p) => p.slug), 'the answer is in the order of the board');
  assert.equal(v.projects[0].main.lines, n * 400);
  assert.deepEqual(steps, Array.from({ length: list.length + 1 }, (_, i) => [i, list.length]), 'from 0 to all, one step per project');
  assert.equal((await healthView([], (d, t) => steps.push(['empty', d, t]))).projects.length, 0);
  assert.deepEqual(steps.at(-1), ['empty', 0, 0]);
});

test('CK-984: the bar of a walk — empty before the count is known, never past the end, numbers only', () => {
  assert.equal(walkPct(0, 0), 0);
  assert.equal(walkPct(5, 0), 0);
  assert.equal(walkPct(1, 3), 33);
  assert.equal(walkPct(9, 3), 100);
  assert.equal(walkPct('x', 3), 0);
  const empty = walkBarHTML('Measuring…', 0, 0, 'files');
  assert.match(empty, /data-walk="files"/);
  assert.match(empty, /class="hl-walk-n"><\/span>/, 'no «0 / 0» before the server knows the number');
  assert.match(empty, /width:0%/);
  const half = walkBarHTML('Measuring…', 31, 62);
  assert.match(half, /31 \/ 62/);
  assert.match(half, /width:50%/);
  assert.match(half, /aria-valuenow="31"/);
  assert.doesNotMatch(half, /data-walk/);
  assert.match(walkBarHTML('L', 70, 62), /62 \/ 62.*width:100%/s, 'more done than all reads as all');
  assert.doesNotMatch(walkBarHTML('L', '<b>', '<i>'), /<b>|<i>/, 'what the server sends goes in as a number');
});

// fallback — the route awaited the whole walk, and the boot of the page (bootDone) waits for the route, the skeleton
// hiding the bar meanwhile. The route draws the bar and goes on; the walk paints when it ends.
test('the route of «Health» does not wait for the walk: the boot of the page shows its bar at once', async () => {
  const { readFileSync } = await import('node:fs');
  const side = readFileSync(new URL('../public/js/sidebar.js', import.meta.url), 'utf8');
  const line = side.split('\n').find((l) => /state\.slug === HEALTH\)/.test(l) && /renderHealth\(/.test(l));
  assert.ok(line, 'the route of «Health» is gone from sidebar.js');
  assert.doesNotMatch(line, /await\s+renderHealth\(/, line);
  // and the bar is drawn before the first await of renderHealth
  const health = readFileSync(new URL('../public/js/health.js', import.meta.url), 'utf8');
  const body = health.slice(health.indexOf('export async function renderHealth'));
  const firstAwait = body.search(/\n[^\n]*await [^\n]*api\('GET', '\/api\/health'/);
  assert.ok(firstAwait > 0 && body.slice(0, firstAwait).includes('walkBar()'), 'the bar is not drawn before the walk is awaited');
});

// only local refs: a clone with REVIEW.md on origin/main and a changed working copy, a repository where REVIEW.md is only
// in another branch and the working copy, one without origin/HEAD, one without a remote, a folder outside git.
test('CK-1097: REVIEW.md of the default branch, its size and includes; only in the working copy or another branch — said', async () => {
  const { reviewOf, reviewIncludes, REVIEW_LIMITS } = await import('../src/health.js');
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' };
  const g = (dir, ...args) => execFileSync(fullPath('git'), ['-C', dir, ...args], { env, encoding: 'utf8' });
  const commit = (dir, files, msg) => {
    for (const [name, text] of Object.entries(files)) put(join(dir, name).slice(root.length + 1), text);
    g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', msg);
  };
  const git = join(root, 'git');
  mkdirSync(git, { recursive: true });

  // 1: REVIEW.md on main with two includes (a subfolder path and a missing name are no includes), a changed working copy
  const seed = join(git, 'seed');
  g(git, 'init', '-q', '-b', 'main', seed);
  const review = 'Rules\n@rules-a.md\n@docs/deep.md\n@nope.md\n```\n@rules-b.md\n```\n@.claude/skills/api/SKILL.md\n';
  commit(seed, { 'REVIEW.md': review, 'rules-a.md': 'a'.repeat(100), 'rules-b.md': 'b', 'docs/deep.md': 'd', '.claude/skills/api/SKILL.md': 's'.repeat(50), 'sub/x.txt': 'x' }, 'one');
  g(seed, 'branch', 'feature');
  g(git, 'clone', '-q', '--bare', seed, join(git, 'one.git'));
  g(git, 'clone', '-q', join(git, 'one.git'), join(git, 'one'));
  const one = join(git, 'one');
  const repos = new Map();
  let r = await reviewOf(one, repos);
  assert.equal(r.state, 'in-default');
  assert.equal(r.branch, 'origin/main');
  assert.equal(r.size, Buffer.byteLength(review));
  assert.deepEqual(r.includes, { files: 2, bytes: Buffer.byteLength(review) + 100 + 50 }, 'rules-a.md and the skill; not a subfolder, a missing file or a fenced line');
  assert.deepEqual(r.work, { size: Buffer.byteLength(review), same: true });
  assert.equal(r.root, undefined, 'the project is the root of its repository');
  writeFileSync(join(one, 'REVIEW.md'), `${review}more\n`);
  r = await reviewOf(join(one, 'sub'), new Map());
  assert.equal(r.work.same, false, 'the working copy differs from origin/main');
  assert.equal(r.root, join(git, 'one'), 'a project in a subfolder names the root whose REVIEW.md it is');
  assert.deepEqual(reviewIncludes('@a.md\n  @b.md  \nsee @c.md\n@d/e.md\n@.claude/skills/x/SKILL.md\n@.claude/skills/x/y/SKILL.md'), ['a.md', 'b.md', '.claude/skills/x/SKILL.md']);

  // 2: not on main — only in another branch and in the working copy
  const two = join(git, 'two-seed');
  g(git, 'init', '-q', '-b', 'main', two);
  commit(two, { 'a.txt': 'a' }, 'one');
  g(two, 'checkout', '-q', '-b', 'docs');
  commit(two, { 'REVIEW.md': 'x' }, 'review');
  g(two, 'checkout', '-q', 'main');
  g(git, 'clone', '-q', two, join(git, 'two'));
  writeFileSync(join(git, 'two', 'REVIEW.md'), 'local');
  r = await reviewOf(join(git, 'two'), repos);
  assert.equal(r.state, 'absent');
  assert.equal(r.branch, 'origin/main');
  assert.deepEqual(r.others, ['origin/docs']);
  assert.equal(r.work.size, 5);

  // 3: a remote without origin/HEAD; 4: no remote at all; 5: a folder outside git
  g(join(git, 'two'), 'remote', 'set-head', 'origin', '-d');
  assert.equal((await reviewOf(join(git, 'two'), new Map())).state, 'no-default');
  assert.equal((await reviewOf(two, new Map())).state, 'no-remote');
  assert.deepEqual((await reviewOf(two, new Map())).others, ['docs'], 'a local branch too');
  put('plain/a.txt', 'a');
  assert.equal((await reviewOf(join(root, 'plain'), new Map())).state, 'not-repo');

  // the answer of GET /api/health carries it per project and the limits of the docs
  const v = await healthView([{ slug: 'one', name: 'One', path: one }, { slug: 'away', name: 'Away', path: null }]);
  assert.deepEqual(v.review_limits, REVIEW_LIMITS);
  assert.deepEqual(REVIEW_LIMITS, { files: 8, bytes: 150000 });
  assert.equal(v.projects[0].review.state, 'in-default');
  assert.equal(v.projects[1].review, undefined, 'no folder — nothing asked');
});

test('CK-1097: the words of the REVIEW.md line — a warning only when code review will not see it as it is, every word translated', async () => {
  const { reviewWords } = await import('../public/js/health-rules.js');
  const { readFileSync } = await import('node:fs');
  const dict = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const keys = new Set();
  const tr = (s) => { keys.add(s); return `<${s}>`; };
  const w = (r) => reviewWords(r, { files: 8, bytes: 150000 }, { tr, fmtNum: (n) => String(n), plural: (n, one, many) => (n === 1 ? one : many) });

  const fine = w({ state: 'in-default', branch: 'origin/main', size: 1200, work: { size: 1200, same: true }, others: ['feature'], others_n: 1 });
  assert.equal(fine.tag, '', 'in the default branch and the same in the working copy — nothing to warn of');
  assert.deepEqual(fine.warn, []);
  assert.match(fine.state, /1200 bytes/);
  assert.match(w({ state: 'in-default', branch: 'origin/main', size: 10, work: { size: 11, same: false } }).tag, /differs/);
  const big = w({ state: 'in-default', branch: 'origin/main', size: 100, includes: { files: 9, bytes: 150000 } });
  assert.equal(big.warn.length, 2, 'more than eight files and the byte limit reached');
  assert.equal(w({ state: 'in-default', branch: 'origin/main', size: 149999 }).warn.length, 0);
  assert.equal(w({ state: 'in-default', branch: 'origin/main', size: 150000 }).warn.length, 1, 'a file that reaches the limit is skipped');

  const onlyWork = w({ state: 'absent', branch: 'origin/main', work: { size: 5 }, others: [], others_n: 0 });
  assert.match(onlyWork.tag, /only in the working copy/);
  assert.equal(onlyWork.warn.length, 1);
  const onlyBranch = w({ state: 'absent', branch: 'origin/main', work: null, others: ['a', 'b', 'c', 'd', 'e'], others_n: 7 });
  assert.match(onlyBranch.tag, /not in the default branch/);
  assert.match(onlyBranch.warn[0], /a, b, c, d, e \(\+2\)$/);
  const none = w({ state: 'absent', branch: 'origin/main', work: null, others: [], others_n: 0 });
  assert.equal(none.tag, '', 'no REVIEW.md anywhere — said, not warned of');
  assert.match(none.state, /not in \{branch\}|not in origin\/main/);
  const noDefault = w({ state: 'no-default', work: { size: 1 }, others: [], others_n: 0 });
  assert.match(noDefault.state, /no origin\/HEAD/);
  assert.match(noDefault.tag, /no default branch/, 'a REVIEW.md with no default branch to read it from — warned of');
  assert.match(w({ state: 'no-remote', work: null, others: [], others_n: 0 }).state, /no remote/);
  assert.equal(w({ state: 'no-remote', work: null, others: [], others_n: 0 }).tag, '', 'no remote and no REVIEW.md — said, not warned of');
  assert.equal(w({ state: 'no-remote', work: null, others: ['main'], others_n: 1 }).warn.length, 1);
  for (const state of ['not-repo', 'no-git', 'unknown']) assert.equal(w({ state }).tag, '');
  assert.equal(reviewWords(undefined, null, { tr, fmtNum: String, plural: (n, a) => a }), null);
  for (const k of keys) assert.ok(dict.includes(`'${k}':`), `no Russian for «${k}»`);
});
