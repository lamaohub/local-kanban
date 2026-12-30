
import { basename } from 'node:path';
import { db } from './db.js';
import { boardRepos, foldersNow, git, inMainByContent, keyIn, mainRef, ownMerges, parseWorktrees, pool, repoGit, telling } from './stands.js';

export const UNPUSHED_FRESH_MS = 10 * 60_000; // an older picture is walked again on the next look
const FORCE_EVERY_MS = 15_000; // «Check again» — not more often
const COMMITS_MAX = 5; // the commits a branch lists; `n` and `lost` count them all
const LOG_MAX = 256 * 1024 * 1024;
const PIECE = 5; // commits put onto main in one go: the bar moves by it

/** `git log --format=%H%x1f%P%x1f%ct%x1f%s` read: sha → {parents, at, title}. Pure. */
export function parseLog(text) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    const [sha, parents, at, ...title] = line.split('\x1f');
    if (/^[0-9a-f]{40,64}$/.test(sha)) out.set(sha, { parents: (parents || '').split(' ').filter(Boolean), at: Number(at) * 1000 || null, title: title.join(' ').trim() });
  }
  return out;
}
/** The commits of `commits` (parseLog) reachable from `head`, the newest first. Pure. */
export function reach(head, commits) {
  const seen = new Set();
  const next = [head];
  while (next.length) {
    const sha = next.pop();
    if (seen.has(sha) || !commits.has(sha)) continue; // a commit some remote holds: everything under it is there too
    seen.add(sha);
    next.push(...commits.get(sha).parents);
  }
  return [...commits.keys()].filter((sha) => seen.has(sha)); // the order of git log
}

// what a branch shows of its commits: the newest few
const listed = (shas, commits) => shas.slice(0, COMMITS_MAX).map((sha) => ({ sha: sha.slice(0, 12), title: commits.get(sha).title }));

let picture = null; // the last walk
let flight = null;
let forcedAt = 0;
const empty = () => ({ at: Date.now(), running: true, done: 0, total: 0, repos: [], branches: [], nogit: [], folders: foldersNow() });
const shown = ({ folders, ...p }) => ({ ...p, error: p.error || null, branches: p.branches.map(({ head, shas, log, ...b }) => b) });

/** What is known now; a walk starts when there is none, the picture is old, a project was added or moved, or on `force`. */
export function unpushedView({ force = false } = {}) {
  const old = !picture || Date.now() - picture.at > UNPUSHED_FRESH_MS || picture.folders !== foldersNow();
  if (!flight && (old || (force && Date.now() - forcedAt > FORCE_EVERY_MS))) {
    if (force) forcedAt = Date.now();
    if (picture) picture.running = true;
    flight = walk().catch((e) => { picture = { ...(picture || empty()), running: false, error: e.message }; }).finally(() => { flight = null; });
  }
  return shown(picture || empty());
}
/** For a test: wait for the walk in flight; forget the last picture. */
export const unpushedSettled = () => flight || Promise.resolve();
export function forgetUnpushed() { picture = null; forcedAt = 0; }

async function walk() {
  const prefixes = new Set(db.prepare('SELECT prefix FROM projects').all().map((r) => String(r.prefix).toUpperCase()));
  const taskOf = db.prepare(`SELECT t.status, t.title, p.slug, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE p.prefix = ? COLLATE NOCASE AND t.task_no = ?`);
  const next = empty();
  const repos = await boardRepos((p, err) => {
    // any other refusal (a folder of another owner, a broken repository) is not «no git»
    next.nogit.push({ slug: p.slug, name: p.name, unread: !/not a git repository/i.test(String(err?.message)) });
  });
  const measured = []; // the repositories to compare with the main branch of their remote: {top, ref, commits, list}
  for (const repo of repos) {
    const dir = repo.projects[0].path;
    const [wl, refs, remotes, tracked] = await Promise.all([
      git(dir, ['worktree', 'list', '--porcelain']),
      git(dir, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads']),
      git(dir, ['remote']),
      git(dir, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']),
    ]);
    const top = (wl.err ? null : parseWorktrees(wl.out)[0]?.path) || dir;
    const own = repo.projects.find((p) => p.path === top) || (repo.projects.length === 1 ? repo.projects[0] : null);
    const r = { top, name: basename(top), project: own ? { slug: own.slug, name: own.name } : null, projects: repo.projects.map(({ slug, name }) => ({ slug, name })),
      remote: remotes.err || tracked.err ? null : !remotes.out.trim() ? 'none' : !tracked.out.trim() ? 'empty' : 'ok', branches: 0, commits: null, at: null };
    next.repos.push(r);
    if (refs.err || r.remote === null) { r.remote = null; continue; } // git did not answer: said so, never «all pushed»
    const heads = refs.out.split('\n').filter(Boolean).map((l) => ({ head: l.slice(0, l.indexOf(' ')), branch: l.slice(l.indexOf(' ') + 1).replace(/^refs\/heads\//, '') }));
    r.branches = heads.length;
    if (r.remote !== 'ok') { // everything is on this computer alone: the repository is one line, not a line per branch
      const [n, last] = await Promise.all([git(dir, ['rev-list', '--count', '--branches']), git(dir, ['log', '-1', '--branches', '--format=%ct'])]);
      r.commits = n.err ? null : Number(n.out.trim());
      r.at = Number(last.out?.trim()) * 1000 || null;
      continue;
    }
    const lg = await git(dir, ['log', '--branches', '--not', '--remotes', '--format=%H%x1f%P%x1f%ct%x1f%s'], { max: LOG_MAX, timeout: 60_000 });
    if (lg.err) { r.remote = null; continue; }
    const commits = parseLog(lg.out);
    const m = commits.size ? await mainRef(top) : null;
    // the main of the remote only: measured against the local one, the unpushed commits of main itself would read as landed
    const ref = m?.ref.startsWith('refs/remotes/') ? m.ref : null;
    const list = [];
    for (const { head, branch } of heads) {
      const shas = reach(head, commits);
      if (!shas.length) continue;
      const key = keyIn([branch], prefixes);
      const t = key ? taskOf.get(key.split('-')[0], Number(key.split('-')[1])) : null;
      list.push({
        top, repo_name: r.name, branch, key: t ? key : null, task: t ? { status: t.status, title: t.title } : null,
        project: t ? { slug: t.slug, name: t.project_name } : r.project, main: branch === 'main' || branch === 'master',
        n: shas.length, lost: null, like: 0, read: false, at: commits.get(shas[0]).at,
        commits: listed(shas, commits), head, shas, log: commits,
      });
    }
    next.branches.push(...list);
    if (ref) measured.push({ top, ref, commits, list });
    else for (const b of list) b.read = true; // nothing to measure by: not pushed is all that is known (`lost` null)
  }
  // «Check again» keeps the rows: a branch that has not moved stands by its last answer until the new one comes
  const before = new Map((picture?.branches || []).filter((b) => b.read).map((b) => [`${b.top}\n${b.branch}\n${b.head}`, b]));
  for (const b of next.branches) {
    const was = before.get(`${b.top}\n${b.branch}\n${b.head}`);
    if (was) Object.assign(b, { lost: was.lost, like: was.like, commits: was.commits, read: true });
  }
  picture = next;
  const left = []; // the commits not in main as the same patch, in pieces: {repo, shas}
  for (const m of measured) {
    m.lost = await notPicked(m);
    if (!m.lost) continue;
    m.main = await repoGit(m.top, m.ref);
    const shas = [...m.lost];
    for (let i = 0; i < shas.length; i += PIECE) left.push({ m, shas: shas.slice(i, i + PIECE) });
    next.total += shas.length;
  }
  await pool(left, async ({ m, shas }) => {
    for (const sha of await inMainByContent(m.top, m.ref, shas, m.main)) m.lost.delete(sha);
  }, ({ shas }) => { next.done += shas.length; });
  for (const m of measured) {
    if (m.lost) {
      const tl = m.lost.size ? await git(m.top, ['log', '--format=%s', m.ref], { max: LOG_MAX, timeout: 60_000 }) : { out: '' };
      const titles = new Set(tl.err ? [] : tl.out.split('\n').map((t) => t.trim()));
      // cherry-mark passes merges over, as git cherry does: a merge with changes of its own is work too
      await pool(m.list.filter((b) => b.shas.some((sha) => m.commits.get(sha).parents.length > 1)), async (b) => {
        const own = await ownMerges(m.top, m.ref, b.head, m.main);
        b.unsure = !own;
        for (const x of own || []) if (m.commits.has(x.sha)) m.lost.add(x.sha);
      });
      for (const b of m.list) {
        if (b.unsure) { b.lost = null; continue; } // more merges than are looked at: not known, never «landed»
        const lost = b.shas.filter((sha) => m.lost.has(sha));
        b.lost = lost.length;
        b.like = lost.filter((sha) => { const c = m.commits.get(sha); return c.parents.length < 2 && telling(c.title) && titles.has(c.title); }).length;
        b.commits = listed(lost, m.commits);
      }
    }
    else for (const b of m.list) b.lost = null; // git did not answer this time: the last answer is not passed for a new one
    for (const b of m.list) { b.read = true; delete b.unsure; }
  }
  next.running = false;
  next.at = Date.now();
}

/** The unpushed commits of a repository that its remote's main does not hold as the same patch; null when git cannot say. */
async function notPicked({ top, ref, commits, list }) {
  const heads = [...new Set(list.map((b) => b.head))];
  // main from the oldest fork on; branches of unrelated histories have no such point — then from its very first commit
  let base = (await git(top, ['merge-base', '--octopus', ref, ...heads])).out.trim();
  if (!base) base = (await git(top, ['rev-list', '--max-parents=0', ref])).out.trim().split('\n').pop();
  if (!base) return null;
  const r = await git(top, ['rev-list', '--cherry-mark', '--right-only', '--no-merges', `${ref}...${base}`, ...heads], { max: LOG_MAX, timeout: 120_000 });
  if (r.err) return null;
  return new Set(r.out.split('\n').filter((l) => l && !l.startsWith('=')).map((l) => l.replace(/^[+>]/, '')).filter((sha) => commits.has(sha)));
}
