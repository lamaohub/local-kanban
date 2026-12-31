// a branch in each state, one with no remote, one never pushed to, a folder without git; the real route over a database of its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import Fastify from 'fastify';
import { bin } from '../src/bin-path.js';
import * as rules from '../public/js/health-rules.js';

let tmp; let app; let db; let U; let host; let repo; let before0;
const git = (dir, ...args) => execFileSync(bin('git'), ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
function commit(dir, file, message) {
  writeFileSync(join(dir, file), `${message}\n`);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD').trim();
}
const init = (name) => { const d = join(tmp, name); mkdirSync(d); git(d, 'init', '-q', '-b', 'main'); return d; };
const on = (name, from = 'main') => git(repo, 'checkout', '-q', '-b', name, from);

before(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'kb-unpushed-')));
  const origin = join(tmp, 'origin.git');
  git(tmp, 'init', '-q', '--bare', origin);
  repo = init('repo');
  commit(repo, 'a.txt', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  // pushed whole: never listed
  on('pushed'); commit(repo, 'p.txt', 'Pushed work'); git(repo, 'push', '-q', 'origin', 'pushed');
  // on top of a pushed branch: only its own commit counts
  on('claude/UNP-1', 'pushed'); commit(repo, 'u1.txt', 'Work on top of a pushed branch');
  // two commits, one cherry-picked into main
  on('half', 'main'); const picked = commit(repo, 'h1.txt', 'The half in main'); commit(repo, 'h2.txt', 'The half only here');
  // its change landed inside a squash: another patch, the same result
  on('squashed', 'main'); commit(repo, 'q.txt', 'Landed in a squash');
  // landed reworked: main has a commit of the same title, with other changes
  on('reworked', 'main'); commit(repo, 'r.txt', 'The same long title');
  // a merge with a change of its own — git cherry passes it over
  on('evil', 'main'); const evilBase = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'b.txt', 'main moves on');
  commit(repo, 'r-other.txt', 'The same long title');
  git(repo, 'cherry-pick', picked);
  writeFileSync(join(repo, 'q.txt'), 'Landed in a squash\n'); writeFileSync(join(repo, 'q2.txt'), 'more\n');
  git(repo, 'add', 'q.txt', 'q2.txt'); git(repo, 'commit', '-q', '-m', 'A squash');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', 'evil');
  assert.ok(evilBase);
  git(repo, 'merge', '-q', '--no-ff', '--no-commit', 'main');
  writeFileSync(join(repo, 'evil.txt'), 'made while merging\n'); git(repo, 'add', 'evil.txt'); git(repo, 'commit', '-q', '-m', 'A merge with a fix of its own');
  // main itself ahead of the remote
  git(repo, 'checkout', '-q', 'main'); commit(repo, 'm.txt', 'Main not pushed');
  before0 = git(repo, 'count-objects', '-v') + git(repo, 'for-each-ref');

  const lone = init('lone'); commit(lone, 'a', 'one'); commit(lone, 'b', 'two');
  const never = init('never'); commit(never, 'a', 'one'); git(never, 'remote', 'add', 'origin', origin);
  const nomain = init('nomain'); commit(nomain, 'a', 'Start of no main');
  const bare = join(tmp, 'nomain.git'); git(tmp, 'init', '-q', '--bare', bare); git(nomain, 'remote', 'add', 'origin', bare);
  git(nomain, 'push', '-q', 'origin', 'main:side'); commit(nomain, 'b', 'Main only here');
  // a branch whose commit is gone from the disk: git log refuses for the whole repository
  const broken = init('broken'); commit(broken, 'a', 'one'); git(broken, 'remote', 'add', 'origin', bare); git(broken, 'fetch', '-q', 'origin');
  writeFileSync(join(broken, '.git', 'refs', 'heads', 'lost'), `${'1'.repeat(40)}\n`);
  mkdirSync(join(tmp, 'plain'));

  process.env.KB_DATA_DIR = join(tmp, 'data');
  process.env.KB_CLAUDE_DIR = join(tmp, 'claude');
  ({ db } = await import('../src/db.js'));
  U = await import('../src/unpushed.js');
  const add = db.prepare('INSERT INTO projects (slug, prefix, name, path, next_task_no) VALUES (?, ?, ?, ?, 2)');
  const pid = add.run('unp', 'UNP', 'Unpushed', repo).lastInsertRowid;
  add.run('lone', 'LON', 'Lone', lone); add.run('never', 'NEV', 'Never', never); add.run('nomain', 'NOM', 'No main', nomain); add.run('broken', 'BRO', 'Broken', broken); add.run('plain', 'PLA', 'Plain', join(tmp, 'plain'));
  add.run('gone', 'GON', 'Gone', join(tmp, 'no-such-folder'));
  db.prepare("INSERT INTO tasks (project_id, task_no, title, status) VALUES (?, 1, 'One', 'review')").run(pid);
  app = Fastify();
  const { PORT } = await import('../src/config.js');
  host = `127.0.0.1:${PORT}`;
  await app.register((await import('../src/routes/health.js')).default);
  await app.ready();
});
after(async () => { await app?.close(); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const get = async (url) => app.inject({ method: 'GET', url, headers: { host } });
async function walked() {
  await get('/api/health/unpushed');
  await U.unpushedSettled();
  return (await get('/api/health/unpushed')).json();
}

test('each branch: its commits no remote holds, and how many of them main lacks too', async () => {
  assert.equal((await get('/api/health/unpushed')).json().running, true, 'the first look does not say the walk is on');
  const d = await walked();
  assert.equal(d.running, false);
  assert.equal(d.error, null);
  const by = Object.fromEntries(d.branches.filter((b) => b.top === repo).map((b) => [b.branch, b]));
  assert.deepEqual(Object.keys(by).sort(), ['claude/UNP-1', 'evil', 'half', 'main', 'reworked', 'squashed'], 'a pushed branch is listed, or an unpushed one is not');
  const of = (name) => [by[name].n, by[name].lost, by[name].commits.map((c) => c.title)];
  assert.deepEqual(of('claude/UNP-1'), [1, 1, ['Work on top of a pushed branch']], 'the commits of the pushed branch under it are counted');
  assert.deepEqual(of('half'), [2, 1, ['The half only here']], 'a commit cherry-picked into main reads as lost, or hides the other one');
  assert.deepEqual(of('squashed'), [1, 0, []], 'a change main holds inside a squash reads as lost');
  assert.deepEqual(of('evil'), [1, 1, ['A merge with a fix of its own']], 'a change made while merging reads as landed');
  assert.deepEqual(of('main'), [1, 1, ['Main not pushed']], 'main was measured against itself');
  assert.deepEqual([by.reworked.lost, by.reworked.like], [1, 1], 'a commit of a title main has is not told apart, or reads as landed');
  assert.ok(['half', 'evil', 'main', 'claude/UNP-1'].every((n) => by[n].like === 0), 'work of a title main has not reads as landed');
  assert.equal(by.main.main, true);
  assert.deepEqual([by['claude/UNP-1'].key, by['claude/UNP-1'].task.status, by['claude/UNP-1'].project.name], ['UNP-1', 'review', 'Unpushed']);
  assert.ok(d.branches.every((b) => b.read && !('shas' in b) && !('log' in b) && !('head' in b)), 'the inner lists of the walk go out with the answer');
  assert.equal(d.done, d.total);
});

test('«Check again»: a branch that has not moved keeps its answer while the walk goes; a push from here takes it off', async () => {
  const was = await walked();
  git(repo, 'push', '-q', 'origin', 'claude/UNP-1');
  U.unpushedView({ force: true });
  const seen = [];
  while (U.unpushedView().running) { seen.push(U.unpushedView().branches.filter((b) => !b.read).length); await new Promise((r) => setTimeout(r, 5)); }
  assert.ok(seen.length > 1 && seen.every((n) => n === 0), 'the rows go away while the walk runs');
  const now = await walked();
  assert.deepEqual(was.branches.map((b) => b.branch).filter((n) => !now.branches.some((b) => b.branch === n)), ['claude/UNP-1'], 'a pushed branch is still listed, or another one went');
  before0 = git(repo, 'count-objects', '-v') + git(repo, 'for-each-ref');
});

test('a repository with no remote, one never pushed to, a folder without git: each said as what it is', async () => {
  const d = await walked();
  const by = Object.fromEntries(d.repos.map((r) => [r.name, r]));
  assert.deepEqual([by.repo.remote, by.lone.remote, by.never.remote], ['ok', 'none', 'empty']);
  assert.deepEqual([by.lone.commits, by.never.commits], [2, 1]);
  assert.deepEqual(d.nogit, [{ slug: 'plain', name: 'Plain', unread: false }], 'a folder that is not on this computer, or in git, is among those without git');
});

test('CK-1185: main the remote has not is not «landed» in itself; a repository git cannot read is not «all pushed»', async () => {
  const d = await walked();
  const main = d.branches.find((b) => b.top === join(tmp, 'nomain'));
  assert.deepEqual([main?.branch, main?.n, main?.lost, main?.read], ['main', 1, null, true], 'main was measured by itself');
  assert.equal(d.repos.find((r) => r.name === 'broken').remote, null, 'git refused, and the repository reads as pushed');
  assert.deepEqual(rules.unpushedGroups(d).unread.map((r) => r.name), ['broken']);
});

test('the walk leaves the repository as it was; the route is for the owner; a doubled parameter is refused', async () => {
  await walked();
  assert.equal(git(repo, 'count-objects', '-v') + git(repo, 'for-each-ref'), before0, 'the look wrote into the repository');
  const { ownerOnly } = await import('../src/share.js');
  assert.ok(ownerOnly('GET', '/api/health/unpushed'), 'a guest of the Wi-Fi door reads the branches of the owner');
  assert.equal((await get('/api/health/unpushed?refresh=1&refresh=1')).statusCode, 400);
});

const br = (branch, extra = {}) => ({ branch, top: '/r', repo_name: 'r', project: { slug: 'p', name: 'P' }, key: null, task: null, main: false, n: 2, lost: 2, read: true, at: 1, commits: [], ...extra });
const VIEW = { at: Date.now(), running: false, done: 1, total: 1, error: null, nogit: [{ slug: 'x', name: 'Xx', unread: false }],
  repos: [{ top: '/r', name: 'r', remote: 'ok' }, { top: '/c', name: 'c', remote: 'ok' }, { top: '/n', name: 'n', remote: 'none', commits: 3 }, { top: '/b', name: 'broken', remote: null }],
  branches: [br('old', { at: 1 }), br('new', { at: 5, n: 7 }), br('main', { main: true, at: 0 }), br('in', { lost: 0 }), br('unsure', { lost: null, project: null }), br('later', { read: false }), br('like', { like: 2 }), br('part', { like: 1, at: 3 })] };

test('the section: main first, landed apart, «not known» never among the landed, a broken repository never clean', () => {
  const g = rules.unpushedGroups(VIEW);
  assert.deepEqual(g.groups.map((x) => [x.name, x.branches.map((b) => b.branch)]), [['P', ['main', 'new', 'part', 'old']], ['r', ['unsure']]]);
  assert.deepEqual(g.likely.map((b) => b.branch), ['like']);
  assert.deepEqual(g.landed.map((b) => b.branch), ['in']);
  assert.deepEqual([g.alone.map((r) => r.name), g.unread.map((r) => r.name), g.clean], [['n'], ['broken'], 1]);
  const w = (b) => rules.unpushedWords(b, { tr: (s) => `«${s}»`, plural: (n, one, many) => (n === 1 ? one : many) });
  assert.equal(w(br('a')), '2 commits');
  assert.equal(w(br('a', { lost: 1 })), '1 commit «of» 2, «the rest is in main»');
  assert.equal(w(br('a', { lost: null })), '2 commits · «not compared with main»');
});

/** The real page module on a stand-in box: what it draws. */
async function drawn(view) {
  const src = readFileSync(new URL('../public/js/health-unpushed.js', import.meta.url), 'utf8');
  const box = { innerHTML: '', querySelectorAll: () => [], querySelector(sel) { return sel === '.up-again' && this.innerHTML.includes('up-again') ? {} : null; } };
  const said = new Set();
  const stubs = { ...rules, $: () => box, HEALTH: 'health', state: { slug: 'health' }, api: async () => structuredClone(view), ic: () => '', tr: (s) => { said.add(s); return s; },
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), keepFocus: (_b, fn) => fn(), plural: (n, one, many) => (n === 1 ? one : many),
    selectProject() {}, refusalLine: (s) => s, openDrawer() {}, STATUS_LABELS: {}, day: () => 'day', hhmm: () => '10:00' };
  const imported = [...src.matchAll(/^import \{([^}]*)\} from '[^']+';$/gm)].flatMap((m) => m[1].split(',').map((n) => n.trim()));
  assert.deepEqual(imported.filter((n) => !(n in stubs)), []);
  const ctx = vm.createContext({ ...stubs, setTimeout: () => 0, clearTimeout() {}, Date, JSON, Set, Map });
  vm.runInContext(`${src.replace(/^import .*;$/gm, '').replace(/^export /gm, '')}\nthis.render = renderUnpushed;`, ctx);
  await ctx.render('<i></i>');
  return { html: box.innerHTML, said };
}
test('the page escapes what git gives, says «all is on GitHub» only when it is, and every word has its Russian', async () => {
  const bad = await drawn({ ...VIEW, branches: [...VIEW.branches, br('<img src=x>', { commits: [{ sha: 'a', title: '<b>t</b>' }] })] });
  assert.ok(!/<img|<b>t/.test(bad.html), 'a branch or a title goes to the page as markup');
  assert.match(bad.html, /&lt;img src=x>/);
  assert.ok(!bad.html.includes('Every commit of the projects is on GitHub.'));
  const clean = await drawn({ ...VIEW, nogit: [], branches: [], repos: [VIEW.repos[1]] });
  assert.match(clean.html, /Every commit of the projects is on GitHub\./);
  const broken = await drawn({ ...VIEW, nogit: [], branches: [], repos: [VIEW.repos[3]] });
  assert.ok(!broken.html.includes('Every commit of the projects is on GitHub.'), 'a repository git did not answer for reads as pushed');
  const walking = await drawn({ ...VIEW, running: true, branches: [], repos: [] });
  assert.ok(walking.html.includes('hl-walk') && !walking.html.includes('Every commit'), 'a walk that has just begun says all is pushed');
  const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const at = core.indexOf('const I18N_RU = ');
  const dict = new Function(`return (${core.slice(at + 16, core.indexOf('\n};', at) + 2)})`)();
  const said = new Set([...bad.said, ...clean.said, ...broken.said, ...walking.said]);
  assert.ok(said.size > 15);
  assert.deepEqual([...said].filter((s) => !dict[s]), [], 'a word of the section has no Russian');
});
