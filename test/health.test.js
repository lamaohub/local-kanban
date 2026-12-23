// CLAUDE.md of the folder and of the folders above it, what they import with @ (not in code), rules without paths:,
// the part of the auto memory that loads; the person's own files apart, CLAUDE.md of subfolders apart.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { bin as fullPath } from '../src/bin-path.js';
import { join } from 'node:path';
import { importsOf, ruleIsScoped, everywhere, memoryHome, memoryFile, memoryFolderName, memoryDirOf, projectHealth, healthView, NORMS, WALK_AT_ONCE } from '../src/health.js';
import { fileState, healthGroups, healthCounts, startTotal, walkBarHTML, walkPct } from '../public/js/health-rules.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-health-')));
after(() => rmSync(root, { recursive: true, force: true }));
const put = (rel, text) => { const p = join(root, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); return p; };
const claude = join(root, 'claude');
process.env.KB_CLAUDE_DIR = claude;
process.env.KB_CLAUDE_MANAGED_DIR = join(root, 'managed'); // the machine's own managed settings stay out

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
  assert.deepEqual(user.files.map((f) => [f.kind, f.chars]), [['user', 14], ['import', 10]], 'the person\'s CLAUDE.md and what it imports, each without its last line break');
  const p = await projectHealth(join(root, 'work/proj'), user.seen);
  assert.deepEqual(p.files.map((f) => f.kind), ['parent', 'main', 'import', 'local', 'rule', 'memory']);
  assert.deepEqual(p.main, { path: 'CLAUDE.md', chars: 1275, lines: 252 });
  assert.equal(p.files.find((f) => f.kind === 'memory').lines, 200, 'only the first 200 lines of the auto memory load');
  assert.deepEqual(p.nested.map((f) => [f.kind, f.path]), [['scoped', '.claude/rules/scoped.md'], ['nested', 'src/CLAUDE.md']],
    'a subfolder\'s CLAUDE.md and a rule with paths: are apart, the bigger first; node_modules is not walked');
  assert.equal(p.chars, p.files.reduce((n, f) => n + f.chars, 0));
});

test('CK-1113: the auto memory is the repository\'s — for a project in a subfolder and for a worktree of it', async () => {
  const git = (cwd, ...args) => execFileSync(fullPath('git'), args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root } });
  const repo = join(root, 'mono');
  put('mono/sub/CLAUDE.md', 'sub\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  git(repo, 'worktree', 'add', '-q', join(repo, '.claude/worktrees/k-1'), '-b', 'k-1');
  const mem = (dir) => `claude/projects/${dir.replace(/[^A-Za-z0-9-]/g, '-')}/memory/MEMORY.md`;
  put(mem(repo), '- the repository\'s note\n');
  put(mem(join(repo, 'sub')), '- a folder Claude Code never reads\n');

  assert.equal(await memoryHome(join(repo, 'sub')), repo, 'a subfolder of a repository');
  assert.equal(await memoryHome(join(repo, '.claude/worktrees/k-1/sub')), repo, 'a worktree — the repository it belongs to');
  assert.equal(await memoryHome(join(root, 'work/proj')), join(root, 'work/proj'), 'outside git — the folder itself');
  for (const dir of [join(repo, 'sub'), join(repo, '.claude/worktrees/k-1/sub')]) {
    const p = await projectHealth(dir, new Set());
    assert.equal(p.files.find((f) => f.kind === 'memory')?.chars, '- the repository\'s note'.length, dir);
  }
});

test('CK-1121: the memory\'s folder in the rare layouts of git, as Claude Code 2.1.337 finds it', async () => {
  const git = (cwd, ...args) => execFileSync(fullPath('git'), ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...args],
    { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root } });
  const repo = (rel) => { put(`${rel}/f.txt`, 'f\n'); const d = join(root, rel); git(d, 'init', '-q', '-b', 'main'); git(d, 'add', '.'); git(d, 'commit', '-qm', 'one'); return d; };
  const outer = repo('rare/outer');
  const inner = repo('rare/outer/inner');
  assert.equal(await memoryHome(join(inner, 'x')), inner, 'a repository inside a repository — the nearest .git wins');

  const lib = repo('rare/lib');
  git(outer, 'submodule', 'add', '-q', lib, 'mod');
  assert.equal(await memoryHome(join(outer, 'mod')), join(outer, 'mod'), 'a submodule (its git folder has no commondir) — its own folder');
  git(join(outer, 'mod'), 'worktree', 'add', '-q', join(root, 'rare/mod-wt'), '-b', 'w');
  assert.equal(await memoryHome(join(root, 'rare/mod-wt')), join(outer, '.git/modules/mod'), 'a worktree of a submodule — the submodule\'s git folder');

  git(join(root, 'rare'), 'clone', '-q', '--bare', lib, 'lib.git');
  git(join(root, 'rare/lib.git'), 'worktree', 'add', '-q', join(root, 'rare/bare-wt'), '-b', 'w');
  assert.equal(await memoryHome(join(root, 'rare/bare-wt')), join(root, 'rare/lib.git'), 'a worktree of a bare repository — the bare repository');

  git(lib, 'worktree', 'add', '-q', join(root, 'rare/rel-wt'), '-b', 'r');
  put('rare/rel-wt/.git', 'gitdir: ../lib/.git/worktrees/rel-wt\n'); // as git 2.48+ writes it with --relative-paths
  assert.equal(await memoryHome(join(root, 'rare/rel-wt')), lib, 'a relative gitdir is read from the worktree, not from the board\'s own folder');

  git(lib, 'worktree', 'add', '-q', join(root, 'rare/old-wt'), '-b', 'm');
  renameSync(join(root, 'rare/old-wt'), join(root, 'rare/moved-wt'));
  assert.equal(await memoryHome(join(root, 'rare/moved-wt')), join(root, 'rare/moved-wt'), 'a worktree moved without git worktree repair — its own folder');

  put('rare/odd/.git', 'gitdir: ../odd-git\n'); // made by hand: its git folder is not under the repository's worktrees/
  put('rare/odd-git/commondir', `${join(lib, '.git')}\n`);
  put('rare/odd-git/gitdir', `${join(root, 'rare/odd/.git')}\n`);
  assert.equal(await memoryHome(join(root, 'rare/odd')), join(root, 'rare/odd'), 'a git folder outside the repository\'s worktrees/ — its own folder');

  symlinkSync(join(lib, 'sub'), join(root, 'rare/link'));
  put('rare/lib/sub/a.txt', 'a\n');
  assert.equal(await memoryHome(join(root, 'rare/link')), lib, 'a folder reached through a symbolic link — its real path');

  const long = join(root, 'rare', 'l'.repeat(120), 'm'.repeat(120));
  mkdirSync(long, { recursive: true });
  const name = memoryFolderName(long);
  assert.equal(name.length > 200 && name.slice(0, 200), long.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200), 'a long path is cut to 200');
  // the value Claude Code 2.1.337's own OW() gives for this path, run from its binary
  assert.equal(memoryFolderName(`/${'a'.repeat(250)}`), `-${'a'.repeat(199)}-feo44x`, 'with Claude Code\'s own hash of the whole path');
  assert.equal(memoryFolderName('/srv/my.proj_1'), '-srv-my-proj-1');
  put(`claude/projects/${name}/memory/MEMORY.md`, '- long\n');
  assert.equal((await projectHealth(long, new Set())).files.find((f) => f.kind === 'memory')?.chars, '- long'.length);
});

test('CK-1121: autoMemoryDirectory and autoMemoryEnabled of the settings decide where the memory is, or that there is none', async () => {
  const proj = join(root, 'set/proj');
  mkdirSync(proj, { recursive: true });
  const at = (rel) => join(root, rel);
  const settings = (rel, value) => put(rel, JSON.stringify(value));
  const clear = () => ['claude/settings.json', 'set/proj/.claude', 'managed'].forEach((r) => rmSync(at(r), { recursive: true, force: true }));
  try {
    assert.equal(await memoryFile(proj), join(claude, 'projects', memoryFolderName(proj), 'memory', 'MEMORY.md'), 'nothing set — the default');
    settings('claude/settings.json', { autoMemoryDirectory: at('mine') });
    assert.equal(await memoryFile(proj), join(at('mine'), 'MEMORY.md'), 'the person\'s folder');
    settings('set/proj/.claude/settings.json', { autoMemoryDirectory: at('shared') });
    assert.equal(await memoryFile(proj), join(at('shared'), 'MEMORY.md'), 'the project\'s settings over the person\'s');
    settings('set/proj/.claude/settings.local.json', { autoMemoryDirectory: 'relative/dir' });
    assert.equal(await memoryFile(proj), join(claude, 'projects', memoryFolderName(proj), 'memory', 'MEMORY.md'),
      'a value Claude Code does not take is the default, not the next file');
    settings('managed/managed-settings.json', { autoMemoryDirectory: at('policy') });
    settings('managed/managed-settings.d/20-later.json', { autoMemoryDirectory: at('drop-in') });
    assert.equal(await memoryFile(proj), join(at('drop-in'), 'MEMORY.md'), 'managed settings over all, the later drop-in over the file');
    put('drop-in/MEMORY.md', '- from the policy\n');
    assert.equal((await projectHealth(proj, new Set())).files.find((f) => f.kind === 'memory')?.chars, '- from the policy'.length);
    put('drop-in/MEMORY.md', '- n\n'.repeat(200));
    const whole = (await projectHealth(proj, new Set())).files.find((f) => f.kind === 'memory');
    assert.deepEqual([whole.lines, whole.cut], [200, undefined], '200 lines with the last line break load whole');
    put('drop-in/MEMORY.md', '- n\n'.repeat(201));
    assert.equal((await projectHealth(proj, new Set())).files.find((f) => f.kind === 'memory').cut, 201 * 4, 'the 201st line is cut');

    clear();
    settings('claude/settings.json', { autoMemoryEnabled: false });
    assert.equal(await memoryFile(proj), null, 'auto memory off');
    settings('set/proj/.claude/settings.local.json', { autoMemoryEnabled: true });
    assert.notEqual(await memoryFile(proj), null, 'the project\'s local settings turn it back on');
    settings('set/proj/.claude/settings.json', { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });
    assert.equal(await memoryFile(proj), null, 'the variable in the env of the settings turns it off');
    settings('claude/settings.json', { autoMemoryEnabled: false });
    settings('set/proj/.claude/settings.local.json', { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' } });
    assert.notEqual(await memoryFile(proj), null, 'set to a false value it turns the memory on over autoMemoryEnabled');
  } finally { clear(); }

  assert.equal(memoryDirOf('~/notes'), join(homedir(), 'notes'));
  for (const bad of ['~/', '~/..', '~/../x', 'rel/x', '/a', 7, '']) assert.equal(memoryDirOf(bad), undefined, String(bad));
  assert.equal(memoryDirOf('/srv/mem/'), '/srv/mem');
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
  assert.equal(d.main.chars, 6, 'parent\\n — the last line break does not reach the session');
  const g = healthGroups(v.projects, v.norms);
  assert.deepEqual(Array.from(g.own, (x) => x.slug), ['a', 'd'], 'the long one first');
  assert.deepEqual(Array.from(g.away, (x) => x.slug), ['b', 'c']);
  assert.equal(fileState({ chars: 40001, lines: 10 }, NORMS), 'heavy');
  assert.equal(fileState({ chars: 100, lines: 201 }, NORMS), 'long');
  assert.equal(fileState({ chars: 40000, lines: 200 }, NORMS), 'ok');
  assert.deepEqual(healthCounts(g.own, NORMS), { long: 1, heavy: 0, cut: 0 });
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
  assert.deepEqual(r.includes, { files: 2, bytes: Buffer.byteLength(review) + 100 + 50, skipped: [] }, 'rules-a.md and the skill; not a subfolder, a missing file or a fenced line');
  assert.deepEqual(r.work, { size: Buffer.byteLength(review), same: true });
  assert.equal(r.root, undefined, 'the project is the root of its repository');
  writeFileSync(join(one, 'REVIEW.md'), `${review}more\n`);
  r = await reviewOf(join(one, 'sub'), new Map());
  assert.equal(r.work.same, false, 'the working copy differs from origin/main');
  assert.equal(r.root, join(git, 'one'), 'a project in a subfolder names the root whose REVIEW.md it is');
  assert.deepEqual(reviewIncludes('@a.md\n  @b.md  \nsee @c.md\n@d/e.md\n@.claude/skills/x/SKILL.md\n@.claude/skills/x/y/SKILL.md'), ['a.md', 'b.md', '.claude/skills/x/SKILL.md']);

  assert.deepEqual(reviewIncludes('R\n<!--\n@a.md\n-->\n@b.md'), ['b.md'], 'a line inside a comment, or one after it was closed');
  assert.deepEqual(reviewIncludes('<!-- closed --> <!-- open\n@a.md\n```\n-->\n@b.md'), ['b.md'], 'a fence written inside a comment is no fence');
  for (const tag of ['pre', 'SCRIPT', 'style', 'textarea']) {
    assert.deepEqual(reviewIncludes(`<${tag} class="x">\n@a.md\n</${tag}>\n@b.md`), ['b.md'], tag);
    assert.deepEqual(reviewIncludes(`<${tag}>\n@a.md`), [], `${tag} left open`);
  }
  assert.deepEqual(reviewIncludes('Write `<!--` and `<pre>` in code\n<prefix>\n```\n<!--\n```\n@a.md'), ['a.md'], 'a tag named in code opened a block');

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
  assert.deepEqual(REVIEW_LIMITS, { files: 8, bytes: 150000, skill_bytes: 30000 });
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
  const big = w({ state: 'in-default', branch: 'origin/main', size: 100, includes: { files: 8, bytes: 149000, skipped: [{ name: 'a.md', why: 'count' }, { name: 'b.md', why: 'bytes' }] } });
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

// with eol=crlf «differs» by its line ends; the include lines against «Include a skill file» of the docs — a repeated
// skill line counts again toward the eight, a repeated root file does not, a SKILL.md over 30,000 bytes or under a link
// is skipped, a skill path with no file is skipped and counted, a root name with no file is plain text; and «0 files,
// 28 bytes» when no include line names a file. Real git, a clone with origin/HEAD.
test('REVIEW.md: a link read through to its target, line ends of the checkout, include lines by the docs of a skill file', async () => {
  const { reviewOf, includePlan, parseLsTree, linkTarget, REVIEW_LIMITS } = await import('../src/health.js');
  const { reviewWords } = await import('../public/js/health-rules.js');
  const { symlinkSync } = await import('node:fs');
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (dir, ...args) => execFileSync(fullPath('git'), ['-C', dir, ...args], { env, encoding: 'utf8' });
  const base = join(root, 'git-1106');
  mkdirSync(base, { recursive: true });
  const repo = (name, make) => {
    const seed = join(base, `${name}-seed`);
    g(base, 'init', '-q', '-b', 'main', seed);
    make(seed);
    g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', name);
    g(base, 'clone', '-q', seed, join(base, name));
    return join(base, name);
  };
  const words = (r) => reviewWords(r, REVIEW_LIMITS, { tr: (x) => x, fmtNum: (n) => String(n), plural: (n, one, many) => (n === 1 ? one : many) });

  // 1: REVIEW.md -> docs/review.md (5000 bytes): the size is the target's, the working copy is the same
  const linked = repo('linked', (d) => {
    mkdirSync(join(d, 'docs'));
    writeFileSync(join(d, 'docs', 'review.md'), `${'r'.repeat(4990)}\n@rules.md\n`);
    writeFileSync(join(d, 'rules.md'), 'x'.repeat(40));
    symlinkSync('docs/review.md', join(d, 'REVIEW.md'));
  });
  let r = await reviewOf(linked, new Map());
  assert.equal(r.state, 'in-default');
  assert.equal(r.size, 5001, 'the size of the target, not of the link text');
  assert.equal(r.link, 'docs/review.md');
  assert.equal(r.work.same, true, 'the same link in the working copy is no difference');
  assert.deepEqual(r.includes, { files: 1, bytes: 5041, skipped: [] }, 'the includes of the target');
  assert.deepEqual(words(r).warn, []);
  assert.match(words(r).state, /a link to docs\/review\.md · 5001 bytes/);
  writeFileSync(join(linked, 'docs', 'review.md'), 'changed');
  assert.equal((await reviewOf(linked, new Map())).work.same, false, 'a changed target is a difference');
  // a link out of the repository: nothing to read on the branch
  const away = repo('away', (d) => { symlinkSync('../outside.md', join(d, 'REVIEW.md')); });
  r = await reviewOf(away, new Map());
  assert.equal(r.state, 'in-default');
  assert.equal(r.size, undefined);
  assert.match(words(r).tag, /broken link/);

  // 2: * text eol=crlf — the checkout has CRLF, the blob LF: the same text
  const crlf = repo('crlf', (d) => {
    writeFileSync(join(d, '.gitattributes'), '* text eol=crlf\n');
    writeFileSync(join(d, 'REVIEW.md'), 'one\ntwo\n');
  });
  r = await reviewOf(crlf, new Map());
  assert.equal(r.size, 8);
  assert.equal(r.work.size, 10, 'the checkout has CRLF');
  assert.equal(r.work.same, true, 'only the line ends differ');
  writeFileSync(join(crlf, 'REVIEW.md'), 'one\r\nthree\r\n');
  assert.equal((await reviewOf(crlf, new Map())).work.same, false);

  // 3: the include lines by the docs
  const skill = (n) => `.claude/skills/${n}/SKILL.md`;
  const inc = repo('inc', (d) => {
    const lines = ['@a.md', '@a.md', `@${skill('s')}`, `@${skill('s')}`, `@${skill('big')}`, `@${skill('gone')}`, `@${skill('linked')}`, '@ln.md', '@nope.md',
      ...[1, 2, 3, 4, 5, 6].map((i) => `@f${i}.md`)];
    writeFileSync(join(d, 'REVIEW.md'), `R\n${lines.join('\n')}\n`);
    writeFileSync(join(d, 'a.md'), 'a'.repeat(10));
    for (let i = 1; i <= 6; i++) writeFileSync(join(d, `f${i}.md`), 'f'.repeat(10));
    for (const [n, size] of [['s', 20], ['big', 30001]]) { mkdirSync(join(d, '.claude', 'skills', n), { recursive: true }); writeFileSync(join(d, skill(n)), 's'.repeat(size)); }
    mkdirSync(join(d, 'real'));
    writeFileSync(join(d, 'real', 'SKILL.md'), 'k');
    symlinkSync('../../real', join(d, '.claude', 'skills', 'linked'));
    symlinkSync('a.md', join(d, 'ln.md'));
  });
  r = await reviewOf(inc, new Map());
  const own = r.size;
  // a.md once (8 slots: a, s, s, f1..f5), f6 past the eight
  assert.deepEqual(r.includes, {
    files: 8, bytes: own + 10 + 20 + 20 + 50,
    skipped: [{ name: skill('big'), why: 'skill-size' }, { name: skill('gone'), why: 'missing' }, { name: skill('linked'), why: 'link' }, { name: 'ln.md', why: 'link' }, { name: 'f6.md', why: 'count' }],
  });
  const w = words(r);
  assert.equal(w.tag, 'REVIEW.md past its limits');
  assert.equal(w.warn.length, 4, w.warn.join(' | '));
  assert.ok(w.warn.some((x) => /over 30000 bytes is skipped: \.claude\/skills\/big\/SKILL\.md$/.test(x)));
  assert.ok(w.warn.some((x) => /symbolic link.*\.claude\/skills\/linked\/SKILL\.md.*ln\.md$/.test(x)), 'a folder of the skill path that is a link is a link, not a missing file');
  assert.ok(w.warn.some((x) => /takes at most 8: f6\.md$/.test(x)));

  // 4: include lines that name no file: no «0 files, N bytes»
  const none = repo('none', (d) => { writeFileSync(join(d, 'REVIEW.md'), 'Rules of review here\n@nope.md\n@gone.md\n'); });
  r = await reviewOf(none, new Map());
  assert.deepEqual(r.includes, { files: 0, bytes: r.size, skipped: [] });
  assert.doesNotMatch(words(r).state, /files it includes|0 files/);
  assert.equal(words(r).tag, '');

  // exactly 30,000 bytes is taken; include names are file names, not pathspec magic or options; `@.` and `@..` are text
  const chain = repo('chain', (d) => {
    mkdirSync(join(d, 'docs'));
    writeFileSync(join(d, 'real.md'), 'chain end\n');
    symlinkSync('../real.md', join(d, 'docs', 'l2.md'));
    symlinkSync('docs/l2.md', join(d, 'l1.md'));
    symlinkSync('l1.md', join(d, 'REVIEW.md'));
  });
  r = await reviewOf(chain, new Map());
  assert.equal(r.size, 10, 'the size at the end of the chain');
  assert.equal(r.link, 'l1.md', 'the link as the repository keeps it: its first hop');
  writeFileSync(join(crlf, 'REVIEW.md'), 'o\rne\ntwo\n');
  assert.equal((await reviewOf(crlf, new Map())).work.same, false, 'a lone CR is a change of the text');
  const odd = repo('odd', (d) => {
    writeFileSync(join(d, 'REVIEW.md'), `R\n@-d.md\n@:(top)t.md\n@*.md\n@.\n@..\n@${skill('edge')}\n`);
    for (const n of ['-d.md', ':(top)t.md', '*.md', 'other.md']) writeFileSync(join(d, n), 'z'.repeat(5));
    mkdirSync(join(d, '.claude', 'skills', 'edge'), { recursive: true });
    writeFileSync(join(d, skill('edge')), 'e'.repeat(30000));
  });
  r = await reviewOf(odd, new Map());
  assert.deepEqual(r.includes, { files: 4, bytes: r.size + 15 + 30000, skipped: [] }, 'three names taken literally (not other.md by *.md), the skill at its limit');

  // a REVIEW.md whose include lines pass what one command line may carry (E2BIG on a Mac) leaves «Health» alive
  const huge = repo('huge', (d) => {
    const lines = Array.from({ length: 5100 }, (_, i) => `@${String(i).padStart(6, '0')}${'n'.repeat(194)}.md`);
    writeFileSync(join(d, 'REVIEW.md'), `${lines.join('\n')}\n`);
  });
  r = await reviewOf(huge, new Map());
  assert.equal(r.state, 'in-default', 'a git that could not start is «no includes told», not a thrown error');

  // the rules apart: the byte limit skips a file whole and goes on, a link leaving the repository has no target
  const ents = parseLsTree('100644 blob aaa     100\tbig.md\x00100644 blob bbb      10\tsmall.md\x00120000 blob ccc       4\tl.md\x00160000 commit ddd       -\tsub\x00');
  assert.deepEqual([...ents.keys()], ['big.md', 'small.md', 'l.md']);
  assert.deepEqual(includePlan(['big.md', 'small.md'], ents, 50, { files: 8, bytes: 150, skill_bytes: 30 }), { files: 1, bytes: 60, skipped: [{ name: 'big.md', why: 'bytes' }] });
  assert.equal(linkTarget('REVIEW.md', 'docs/../x.md'), 'x.md');
  for (const t of ['../x.md', '/etc/x', '..', '.', '']) assert.equal(linkTarget('REVIEW.md', t), null, t);
});

test('CK-1132: a launch profile\'s settings turn the memory off; an on-demand file keeps its last line break; a link counts once', async () => {
  const proj = join(root, 'flag/proj');
  mkdirSync(proj, { recursive: true });
  const off = { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } };
  assert.notEqual(await memoryFile(proj), null);
  assert.equal(await memoryFile(proj, off), null, 'the profile of the start is not looked at');
  put('flag/proj/.claude/settings.local.json', JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' } }));
  assert.equal(await memoryFile(proj, off), null, '--settings stand above the project\'s own files');
  put('managed/managed-settings.json', JSON.stringify({ env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' } }));
  try { assert.notEqual(await memoryFile(proj, off), null, 'and under the managed ones'); } finally { rmSync(join(root, 'managed'), { recursive: true, force: true }); }

  put('flag/proj/CLAUDE.md', 'main\n@shared.md\n');
  put('flag/proj/shared.md', 'shared\n');
  put('flag/proj/sub/CLAUDE.md', '12345\n');
  put('flag/proj/.claude/rules/when.md', '---\npaths:\n  - "x/**"\n---\nr\n');
  symlinkSync(join(proj, 'shared.md'), join(proj, 'CLAUDE.local.md'));
  const p = await projectHealth(proj, new Set());
  assert.deepEqual(Object.fromEntries(p.nested.map((f) => [f.kind, f.chars])), { nested: 6, scoped: '---\npaths:\n  - "x/**"\n---\nr\n'.length }, 'a file loaded on demand lost its last line break');
  assert.equal(p.files.filter((f) => /shared\.md|CLAUDE\.local\.md/.test(f.path)).length, 1, 'one file reached by its name and through a link was counted twice');
});

test('CK-1132: a folder named in decomposed letters gives the memory\'s name in composed ones', async () => {
  const nfd = join(root, 'nfd', 'Café Zoë'.normalize('NFD'));
  mkdirSync(nfd, { recursive: true });
  assert.equal(await memoryHome(nfd), (await memoryHome(nfd)).normalize('NFC'));
  mkdirSync(join(nfd, '.git'));
  assert.equal(await memoryHome(nfd), (await memoryHome(nfd)).normalize('NFC'), 'the same for a repository');
});

test('CK-1162: a sentence that ends in an abbreviation with its own full stop gets no second full stop', async () => {
  const { sentenceEnd } = await import('../public/js/health-rules.js');
  assert.equal(sentenceEnd('70 min.'), '70 min.');
  assert.equal(sentenceEnd('70k'), '70k.');
  const page = readFileSync(new URL('../public/js/health-start.js', import.meta.url), 'utf8');
  assert.match(page, /The norm:'\)\)\} \$\{esc\(sentenceEnd\(k\(d\.norm\)\)\)\}<\/div>/, 'Start set puts a full stop of its own after the norm');
});
