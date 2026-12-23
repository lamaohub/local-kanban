import { execFile } from 'node:child_process';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, parse, posix, relative, resolve } from 'node:path';
import { claudeDir, claudeManagedDir, expandPath } from './config.js';
import { bin } from './bin-path.js';

export const NORMS = { lines: 200, file_chars: 40000, total_chars: 120000 };
const SKIP_BYTES = 4 * 1024 * 1024;
const IMPORT_HOPS = 4;
const NESTED_DEPTH = 6;
const NESTED_DIRS_MAX = 4000; // a folder of a project is walked no further than this many folders
const NOT_PROJECT_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'vendor', 'target', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', 'coverage', '.claude']);

const lineCount = (text) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);
// A file that loads at the start reaches the session without its last line break (checked against the transcripts:
// 7568 characters on the disk, 7567 in the session); a file loaded on demand keeps it.
const loaded = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text);

/** The paths a memory file imports: `@path` outside code spans and fenced blocks, `\ ` for a space (the docs). */
export function importsOf(text) {
  const out = [];
  let fence = null;
  for (const raw of String(text).split('\n')) {
    const f = raw.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const line = raw.replace(/`[^`]*`/g, ' ');
    for (const m of line.matchAll(/(?:^|\s)@((?:\\ |[^\s])+)/g)) out.push(m[1].replace(/\\ /g, ' '));
  }
  return out;
}

/** A rule of .claude/rules/ loads at the start only without `paths:` in its front matter. */
export function ruleIsScoped(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return Boolean(m && /^paths\s*:/m.test(m[1]));
}

async function readMemory(path) {
  try {
    const s = await stat(path);
    if (!s.isFile()) return null;
    if (s.size > SKIP_BYTES) return { skipped: true, text: '' };
    return { text: await readFile(path, 'utf8') };
  } catch { return null; }
}

const shown = (p) => {
  const home = homedir();
  return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
};

/** One measured file and, depth first, what it imports. `seen` — real paths already counted (a file loads once). */
async function measure(path, kind, seen, out, { from = null, hop = 0 } = {}) {
  let real;
  try { real = await realpath(path); } catch { return; }
  if (seen.has(real)) return;
  const got = await readMemory(real);
  if (!got) return;
  seen.add(real);
  out.push({ path: shown(path), kind, chars: loaded(got.text).length, lines: lineCount(got.text), ...(from ? { from: shown(from) } : {}), ...(got.skipped ? { skipped: true } : {}) });
  if (hop >= IMPORT_HOPS) return;
  for (const ref of importsOf(got.text)) {
    const target = ref.startsWith('~/') ? expandPath(ref) : isAbsolute(ref) ? ref : resolve(dirname(path), ref);
    await measure(target, 'import', seen, out, { from: path, hop: hop + 1 });
  }
}

/** The rules of `dir` that load at the start; with `scoped` (the project's folder), those with `paths:` go there. */
async function rulesIn(dir, seen, out, scoped = null) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { await rulesIn(p, seen, out, scoped); continue; }
    if (!e.name.endsWith('.md')) continue;
    const got = await readMemory(p);
    if (!got) continue;
    if (!ruleIsScoped(got.text)) await measure(p, 'rule', seen, out);
    else if (scoped) scoped.list.push({ path: relative(scoped.top, p), kind: 'scoped', chars: got.text.length, lines: lineCount(got.text) });
  }
}

/** The folders from the root down to `dir`. */
function chain(dir) {
  const dirs = [];
  for (let d = resolve(dir); ; d = dirname(d)) {
    dirs.unshift(d);
    if (d === parse(d).root) break;
  }
  return dirs;
}

async function nestedOf(root, seen) {
  const out = [];
  let walked = 0;
  const walk = async (dir, depth) => {
    if (walked++ > NESTED_DIRS_MAX) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    if (dir !== root) {
      for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
        if (!entries.some((e) => e.isFile() && e.name === name)) continue;
        const p = join(dir, name);
        let real;
        try { real = await realpath(p); } catch { continue; }
        if (seen.has(real)) continue;
        const got = await readMemory(real);
        if (got) out.push({ path: relative(root, p), kind: 'nested', chars: got.text.length, lines: lineCount(got.text) });
      }
    }
    if (depth >= NESTED_DEPTH) return;
    for (const e of entries) {
      if (e.isDirectory() && !NOT_PROJECT_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(join(dir, e.name), depth + 1);
    }
  };
  await walk(root, 0);
  return out.sort((a, b) => b.chars - a.chars);
}

/* The auto memory of the project — Claude Code loads the first 200 lines or 25 KB of its MEMORY.md, whichever is less
   (the docs, «Auto memory»); only that part is counted. Where it lives is read from Claude Code itself (2.1.337):
   - `autoMemoryEnabled: false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY` in the `env` of the settings — no memory (the variable
     set to a false value turns it on whatever the settings say);
   - `autoMemoryDirectory` of the first of the managed, local, project and user settings that sets one — that folder
     (the project's shared settings count once the folder is trusted, which a folder Claude works in is; the text of the
     setting in Claude Code's own schema says they never do, its code reads them);
     (`~/` is the home folder); a value that is not an absolute path makes Claude Code fall back to the default, not to
     the next settings file;
   - otherwise `<Claude folder>/projects/<name>/memory`, the name being `memoryHome` with every sign but a Latin letter
     or a digit a `-`, cut to 200 with a hash of the whole path after it (`memoryFolderName`). */
const MEMORY_LINES = 200;
const MEMORY_BYTES = 25 * 1024;
const NAME_MAX = 200;

/** The folder whose path names the auto memory of a session started in `dir`, found as Claude Code finds it:
    from the real path of the folder (a session's working folder never goes through a symbolic link), the nearest
    folder above with a `.git` (a folder or a file); a `.git` file of a worktree leads to its repository only when the
    worktree is the one that repository knows — `commondir` next to the `gitdir` it names, that `gitdir` under the
    repository's `worktrees/`, and its own `gitdir` file leading back to this `.git` (a worktree moved without
    `git worktree repair` keeps its own folder). The repository is the folder holding its `.git`; a repository without
    one — bare, or a submodule's under `.git/modules/` — is its git folder itself. Outside git — the folder. Read from
    the disk, git is not run. */
export async function memoryHome(dir) {
  let start;
  try { start = await realpath(dir); } catch { start = resolve(dir); }
  for (const d of chain(start).reverse()) {
    if (!await isGitEntry(join(d, '.git'))) continue;
    return (await worktreeHome(d)).normalize('NFC');
  }
  return start.normalize('NFC');
}

const isGitEntry = async (p) => { try { const s = await stat(p); return s.isDirectory() || s.isFile(); } catch { return false; } };
const firstLine = async (p) => (await readFile(p, 'utf8')).trim();

async function worktreeHome(root) {
  try {
    const dot = join(root, '.git');
    if (!(await stat(dot)).isFile()) return root;
    const text = await firstLine(dot);
    if (!text.startsWith('gitdir:')) return root;
    const own = resolve(root, text.slice(7).trim());
    const common = resolve(own, await firstLine(join(own, 'commondir')));
    if (dirname(own) !== join(common, 'worktrees')) return root;
    const back = resolve(own, await firstLine(join(own, 'gitdir')));
    if (await realpath(back) !== join(await realpath(root), '.git')) return root;
    if (basename(common) !== '.git') return await isGitEntry(join(common, '.git')) ? root : common;
    return dirname(common);
  } catch { return root; } // no commondir: a submodule or a repository of its own — its folder
}

/** The name of the memory's folder under `projects/`: Claude Code's own rule, its hash too (31 × h + code, 32 bits). */
export function memoryFolderName(path) {
  const name = path.replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length <= NAME_MAX) return name;
  let h = 0;
  for (let i = 0; i < path.length; i++) h = ((h << 5) - h + path.charCodeAt(i)) | 0;
  return `${name.slice(0, NAME_MAX)}-${Math.abs(h).toString(36)}`;
}

async function readJson(path) {
  try { const v = JSON.parse(await readFile(path, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

async function memorySettings(top, flag = null) {
  const managed = claudeManagedDir();
  let drops = [];
  try { drops = (await readdir(join(managed, 'managed-settings.d'))).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch {}
  const policy = [await readJson(join(managed, 'managed-settings.json')), ...await Promise.all(drops.map((n) => readJson(join(managed, 'managed-settings.d', n))))]
    .filter(Boolean).reverse();
  const rest = await Promise.all([join(top, '.claude', 'settings.local.json'), join(top, '.claude', 'settings.json'), join(claudeDir(), 'settings.json')].map(readJson));
  return [...policy, ...(flag ? [flag] : []), ...rest.filter(Boolean)];
}

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on']);
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off']);

/** Where a session started in `top` (with the settings `flag`) keeps its MEMORY.md, or null when the memory is off. */
export async function memoryFile(top, flag = null) {
  const sets = await memorySettings(top, flag);
  const off = sets.map((s) => s.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).find((v) => v !== undefined);
  const word = off === undefined ? '' : String(off).trim().toLowerCase();
  if (TRUE_WORDS.has(word)) return null;
  if (!FALSE_WORDS.has(word) && sets.map((s) => s.autoMemoryEnabled).find((v) => v !== undefined) === false) return null;
  const own = memoryDirOf(sets.map((s) => s.autoMemoryDirectory).find((v) => v != null));
  if (own) return join(own, 'MEMORY.md');
  return join(claudeDir(), 'projects', memoryFolderName(await memoryHome(top)), 'memory', 'MEMORY.md');
}

/** `autoMemoryDirectory` as Claude Code takes it, or undefined when it does not. */
export function memoryDirOf(value) {
  if (typeof value !== 'string' || !value) return undefined;
  let p = value;
  if (p.startsWith('~/')) {
    const rest = normalize(p.slice(2) || '.');
    if (rest === '.' || rest === '..' || rest.startsWith('../')) return undefined;
    p = join(homedir(), p.slice(2));
  }
  p = normalize(p).replace(/\/+$/, '');
  if (!isAbsolute(p) || p.length < 3 || p.includes('\0')) return undefined;
  return p.normalize('NFC');
}

async function memoryOf(top, files, flag) {
  const path = await memoryFile(top, flag);
  if (!path) return;
  const got = await readMemory(path);
  if (!got || got.skipped) return;
  let text = got.text.split('\n').slice(0, MEMORY_LINES).join('\n');
  const bytes = Buffer.from(text);
  if (bytes.length > MEMORY_BYTES) text = bytes.subarray(0, MEMORY_BYTES).toString('utf8').replace(/\uFFFD$/, '');
  text = loaded(text);
  const cut = text.length < loaded(got.text).length; // 200 lines with the last line break are whole
  files.push({ path: shown(path), kind: 'memory', chars: text.length, lines: lineCount(text), ...(cut ? { cut: got.text.length } : {}) });
}

const sum = (files, k) => files.reduce((n, f) => n + f[k], 0);

/** The files of the person — they load in every project. */
export async function everywhere() {
  const seen = new Set();
  const files = [];
  await measure(join(claudeDir(), 'CLAUDE.md'), 'user', seen, files);
  await rulesIn(join(claudeDir(), 'rules'), seen, files);
  return { files, chars: sum(files, 'chars'), lines: sum(files, 'lines'), seen };
}

/** What a session started in `dir` loads, apart from the person's own files (their real paths in `skip`); `flag` — the
    settings its start gets by `--settings`. */
export async function projectHealth(dir, skip = new Set(), flag = null) {
  const seen = new Set(skip);
  const files = [];
  const top = resolve(dir);
  for (const d of chain(top)) {
    const own = d === top;
    const before = files.length;
    for (const name of ['CLAUDE.md', '.claude/CLAUDE.md']) await measure(join(d, name), own ? 'main' : 'parent', seen, files);
    if (!files.slice(before).length) await measure(join(d, 'AGENTS.md'), own ? 'main' : 'parent', seen, files);
    for (const f of files.slice(before)) if (f.kind === 'main') f.name = relative(top, expandPath(f.path));
    await measure(join(d, 'CLAUDE.local.md'), 'local', seen, files);
  }
  const scoped = { top, list: [] };
  await rulesIn(join(top, '.claude', 'rules'), seen, files, scoped);
  await memoryOf(top, files, flag);
  const main = files.find((f) => f.kind === 'main') || null;
  return {
    main: main && { path: main.name, chars: main.chars, lines: main.lines },
    files, chars: sum(files, 'chars'), lines: sum(files, 'lines'),
    nested: [...await nestedOf(top, seen), ...scoped.list].sort((a, b) => b.chars - a.chars),
  };
}

export const REVIEW_LIMITS = { files: 8, bytes: 150000, skill_bytes: 30000 };
const REVIEW_FILE = 'REVIEW.md';
const DEFAULT_REF = 'refs/remotes/origin/HEAD';
const GIT_MS = 10_000; // a loaded machine starts git slowly; past this the line says «could not tell»
const REFS_MAX = 400; // the branches looked into for a REVIEW.md off the default branch
const REVIEW_READ_MAX = 1024 * 1024; // the root REVIEW.md is read for its includes up to this size
const LINK_HOPS = 5; // a REVIEW.md that is a symbolic link is followed inside the branch this many times
const LINK_MODE = '120000';
// literal pathspecs: an include name such as `*.md` is a file name, not a pattern
const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' };
function git(dir, args, { input = '', buffer = false } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = execFile(bin('git'), ['-C', dir, ...args], { timeout: GIT_MS, maxBuffer: 8 * 1024 * 1024, env: gitEnv, encoding: buffer ? 'buffer' : 'utf8' },
        (err, out, errOut) => done(err ? { err, out, errOut: String(errOut || '') } : { out }));
    } catch (err) {
      // spawn can throw at once (E2BIG: a REVIEW.md of 100,000 include lines) — a git that did not answer, not a dead «Health»
      done({ err, out: '', errOut: '' });
      return;
    }
    child.stdin?.on('error', () => { /* git left before reading it */ });
    child.stdin?.end(input);
  });
}

const OPENS = /<!--|<(?:pre|script|style|textarea)(?=[\s>]|$)/i;
const CLOSES = { comment: /-->/, block: /<\/(?:pre|script|style|textarea)\s*>/i };
function openAfter(line, open) {
  let rest = open ? line : line.replace(/`[^`]*`/g, ' ');
  let now = open;
  for (;;) {
    const m = rest.match(now ? CLOSES[now] : OPENS);
    if (!m) return now;
    rest = rest.slice(m.index + m[0].length);
    now = now ? null : m[0] === '<!--' ? 'comment' : 'block';
  }
}

/** The include lines of a REVIEW.md: a line of only `@name`, outside fenced blocks and open HTML ones; the names a review
    takes in. Pure. */
export function reviewIncludes(text) {
  const out = [];
  let fence = null;
  let html = null;
  for (const raw of String(text).split('\n')) {
    if (!fence) {
      const was = html;
      html = openAfter(raw, html);
      if (was) continue; // the line itself is in the comment or the block
    }
    const f = raw.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = raw.trim().match(/^@(\S+)$/);
    if (m && m[1] !== '.' && m[1] !== '..' && (!m[1].includes('/') || /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(m[1]))) out.push(m[1]);
  }
  return out;
}

/** `git cat-file --batch-check` read: one {size} or null (missing) per line asked. Pure. */
export function parseBatchCheck(text, n) {
  const lines = String(text).split('\n');
  return Array.from({ length: n }, (_, i) => {
    const m = (lines[i] || '').match(/^\S+ (\S+) (\d+)$/);
    return m && m[1] === 'blob' ? { size: Number(m[2]) } : null;
  });
}

/** `git ls-tree -l -z` read: path → {mode, sha, size} of each blob (a link is a blob of mode 120000). Pure. */
export function parseLsTree(text) {
  const out = new Map();
  for (const rec of String(text).split('\0')) {
    const m = rec.match(/^(\d+) (\S+) (\S+) +(\S+)\t([\s\S]+)$/);
    if (m && m[2] === 'blob') out.set(m[5], { mode: m[1], sha: m[3], size: Number(m[4]) });
  }
  return out;
}

/** Where a symbolic link at `from` points inside the repository, or null when it leaves it. Pure. */
export function linkTarget(from, text) {
  if (!text || posix.isAbsolute(text)) return null;
  const to = posix.normalize(posix.join(posix.dirname(from), text));
  return to === '.' || to === '..' || to.startsWith('../') ? null : to;
}

/** The folders of a skill include line `.claude/skills/<folder>/SKILL.md`: any of them may be a symbolic link. Pure. */
export const skillDirs = (name) => { const p = name.split('/'); return p.slice(0, -1).map((_, i) => p.slice(0, i + 1).join('/')); };

/** What code review takes of the include lines `names` (in order), by the docs: `entries` — path → {mode, size} on the
    default branch, `own` — the bytes of REVIEW.md. {files, bytes, skipped: [{name, why}]}, `why` one of count, bytes,
    skill-size, missing (a skill path with no file), link. Pure. */
export function includePlan(names, entries, own, limits = REVIEW_LIMITS) {
  const seen = new Set();
  const skipped = [];
  let files = 0;
  let bytes = own;
  for (const name of names) {
    const skill = name.includes('/');
    if (!skill) {
      if (seen.has(name)) continue; // «at most eight different files»: a root file once
      seen.add(name);
    }
    const e = entries.get(name);
    if (!e) {
      // a folder of the skill path that is a link hides the file from git: «a folder in its path is a symbolic link»
      if (skill) skipped.push({ name, why: skillDirs(name).some((d) => entries.get(d)?.mode === LINK_MODE) ? 'link' : 'missing' });
      continue; // a root name with no file stays plain text, unreported
    }
    if (e.mode === LINK_MODE) { skipped.push({ name, why: 'link' }); continue; }
    if (skill && e.size > limits.skill_bytes) { skipped.push({ name, why: 'skill-size' }); continue; }
    if (files >= limits.files) { skipped.push({ name, why: 'count' }); continue; }
    if (bytes + e.size >= limits.bytes) { skipped.push({ name, why: 'bytes' }); continue; }
    files++;
    bytes += e.size;
  }
  return { files, bytes, skipped };
}

/** The same text but for the ends of lines: a checkout with eol=crlf (or core.autocrlf) differs from the blob only so. */
const sameText = (a, b) => Buffer.compare(a, b) === 0 || a.toString('latin1').replace(/\r\n/g, '\n') === b.toString('latin1').replace(/\r\n/g, '\n');

/** REVIEW.md on the branch `def`, a symbolic link followed inside the branch: {path, sha, size, link} — no `sha` when
    the link leads nowhere on the branch; null when git did not answer. */
async function defaultReview(top, def) {
  let path = REVIEW_FILE;
  let link;
  for (let hop = 0; hop <= LINK_HOPS; hop++) {
    const ls = await git(top, ['ls-tree', '-l', '-z', def, '--', path]);
    if (ls.err) return null;
    const e = parseLsTree(ls.out).get(path);
    if (!e) return { link };
    if (e.mode !== LINK_MODE) return { path, sha: e.sha, size: e.size, link };
    const text = await git(top, ['cat-file', 'blob', e.sha]);
    if (text.err) return null;
    link ??= text.out;
    path = linkTarget(path, text.out);
    if (!path) return { link };
  }
  return { link };
}

const shortRef = (r) => r.replace(/^refs\/(heads|remotes)\//, '');

/** REVIEW.md of the repository whose root is `top`. */
async function reviewOfRepo(top) {
  const out = { top };
  let work = null;
  try {
    const s = await stat(join(top, REVIEW_FILE));
    if (s.isFile()) work = { size: s.size };
  } catch { /* not in the working copy */ }
  const refs = await git(top, ['for-each-ref', '--format=%(refname)%09%(symref)', 'refs/heads', 'refs/remotes']);
  if (refs.err) return { ...out, state: 'unknown', work };
  let def = null;
  const branches = [];
  for (const line of refs.out.split('\n')) {
    const [name, sym] = line.split('\t');
    if (!name) continue;
    if (name === DEFAULT_REF) { def = sym || null; continue; }
    if (!name.endsWith('/HEAD')) branches.push(name);
  }
  const asked = [...(def ? [def] : []), ...branches.slice(0, REFS_MAX)];
  const check = asked.length ? await git(top, ['cat-file', '--batch-check'], { input: asked.map((r) => `${r}:${REVIEW_FILE}\n`).join('') }) : { out: '' };
  if (check.err) return { ...out, state: 'unknown', work };
  const found = parseBatchCheck(check.out, asked.length);
  const others = asked.filter((r, i) => found[i] && r !== def).map(shortRef);
  const elsewhere = { work, others: others.slice(0, 5), others_n: others.length };
  if (!def) {
    const remotes = await git(top, ['remote']);
    const none = !remotes.err && !remotes.out.trim();
    return { ...out, state: none ? 'no-remote' : 'no-default', ...elsewhere };
  }
  const branch = shortRef(def);
  const own = found[0];
  if (!own) return { ...out, state: 'absent', branch, ...elsewhere };
  // a symbolic link: git keeps the text of the link, the size and the words are its target's on the branch
  const at = await defaultReview(top, def);
  if (!at) return { ...out, state: 'unknown', work };
  const res = { ...out, state: 'in-default', branch, ...(at.sha ? { size: at.size } : {}), ...(at.link !== undefined ? { link: at.link } : {}), ...elsewhere };
  if (!at.sha || at.size > REVIEW_READ_MAX) return res;
  const blob = await git(top, ['cat-file', 'blob', at.sha], { buffer: true });
  if (blob.err) return res;
  if (work) {
    try { work.same = sameText(await readFile(join(top, REVIEW_FILE)), blob.out); } catch { /* unreadable: not told */ }
  }
  const lines = reviewIncludes(blob.out.toString('utf8'));
  if (!lines.length) return res;
  const inc = await git(top, ['ls-tree', '-l', '-z', def, '--', ...new Set(lines.flatMap((n) => (n.includes('/') ? [...skillDirs(n), n] : [n])))]);
  if (inc.err) return res;
  return { ...res, includes: includePlan(lines, parseLsTree(inc.out), at.size) };
}

/** REVIEW.md for the project in `dir`: its repository's, asked once per repository of a walk (`repos`: root → promise). */
export async function reviewOf(dir, repos = new Map()) {
  const r = await git(dir, ['rev-parse', '--show-toplevel']);
  if (r.err) {
    if (r.err.code === 'ENOENT') return { state: 'no-git' }; // no git program on this computer
    return { state: /not a git repository/i.test(r.errOut) ? 'not-repo' : 'unknown' };
  }
  const top = r.out.trim();
  if (!repos.has(top)) repos.set(top, reviewOfRepo(top));
  const got = await repos.get(top);
  const { top: root, ...rest } = got;
  let here = resolve(dir);
  try { here = await realpath(dir); } catch { /* as given */ }
  return root === here ? rest : { ...rest, root: shown(root) }; // a project in a subfolder: whose REVIEW.md it is
}

export const WALK_AT_ONCE = 4;
async function oneProject(p, seen, repos) {
  const base = { slug: p.slug, name: p.name || p.slug, category: p.category || null };
  if (!p.path) return { ...base, folder: null };
  let isDir = false;
  try { isDir = (await stat(p.path)).isDirectory(); } catch { /* no folder here */ }
  if (!isDir) return { ...base, folder: shown(p.path), missing: true };
  const [health, review] = await Promise.all([projectHealth(p.path, seen, p.flag), reviewOf(p.path, repos)]);
  return { ...base, folder: shown(p.path), ...health, review };
}

/** The whole answer of GET /api/health: the norms, the person's files and each project that is not archived. */
export async function healthView(projects, onStep = () => {}) {
  const user = await everywhere();
  const repos = new Map();
  const out = new Array(projects.length);
  let next = 0;
  let done = 0;
  onStep(0, projects.length);
  const worker = async () => {
    while (next < projects.length) {
      const i = next++;
      out[i] = await oneProject(projects[i], user.seen, repos);
      onStep(++done, projects.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WALK_AT_ONCE, projects.length) }, worker));
  return { norms: NORMS, review_limits: REVIEW_LIMITS, everywhere: { files: user.files, chars: user.chars, lines: user.lines }, projects: out };
}
