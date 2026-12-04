import { execFile } from 'node:child_process';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { claudeDir, expandPath } from './config.js';
import { bin } from './bin-path.js';

export const NORMS = { lines: 200, file_chars: 40000, total_chars: 120000 };
const SKIP_BYTES = 4 * 1024 * 1024;
const IMPORT_HOPS = 4;
const NESTED_DEPTH = 6;
const NESTED_DIRS_MAX = 4000; // a folder of a project is walked no further than this many folders
const NOT_PROJECT_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'vendor', 'target', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', 'coverage', '.claude']);

const lineCount = (text) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);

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
  out.push({ path: shown(path), kind, chars: got.text.length, lines: lineCount(got.text), ...(from ? { from: shown(from) } : {}), ...(got.skipped ? { skipped: true } : {}) });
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
   (the docs, «Auto memory»); only that part is counted. Its folder is the project's path with every other sign a `-`. */
const MEMORY_LINES = 200;
const MEMORY_BYTES = 25 * 1024;
async function memoryOf(top, files) {
  const path = join(claudeDir(), 'projects', top.replace(/[^A-Za-z0-9-]/g, '-'), 'memory', 'MEMORY.md');
  const got = await readMemory(path);
  if (!got || got.skipped) return;
  let text = got.text.split('\n').slice(0, MEMORY_LINES).join('\n');
  const bytes = Buffer.from(text);
  if (bytes.length > MEMORY_BYTES) text = bytes.subarray(0, MEMORY_BYTES).toString('utf8').replace(/\uFFFD$/, '');
  files.push({ path: shown(path), kind: 'memory', chars: text.length, lines: lineCount(text), ...(text.length < got.text.length ? { cut: got.text.length } : {}) });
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

/** What a session started in `dir` loads, apart from the person's own files (their real paths in `skip`). */
export async function projectHealth(dir, skip = new Set()) {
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
  await memoryOf(top, files);
  const main = files.find((f) => f.kind === 'main') || null;
  return {
    main: main && { path: main.name, chars: main.chars, lines: main.lines },
    files, chars: sum(files, 'chars'), lines: sum(files, 'lines'),
    nested: [...await nestedOf(top, seen), ...scoped.list].sort((a, b) => b.chars - a.chars),
  };
}

export const REVIEW_LIMITS = { files: 8, bytes: 150000 };
const REVIEW_FILE = 'REVIEW.md';
const DEFAULT_REF = 'refs/remotes/origin/HEAD';
const GIT_MS = 10_000; // a loaded machine starts git slowly; past this the line says «could not tell»
const REFS_MAX = 400; // the branches looked into for a REVIEW.md off the default branch
const REVIEW_READ_MAX = 1024 * 1024; // the root REVIEW.md is read for its includes up to this size
const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', LC_ALL: 'C' };
function git(dir, args, { input = '', buffer = false } = {}) {
  return new Promise((done) => {
    const child = execFile(bin('git'), ['-C', dir, ...args], { timeout: GIT_MS, maxBuffer: 8 * 1024 * 1024, env: gitEnv, encoding: buffer ? 'buffer' : 'utf8' },
      (err, out, errOut) => done(err ? { err, out, errOut: String(errOut || '') } : { out }));
    child.stdin?.on('error', () => { /* git left before reading it */ });
    child.stdin?.end(input);
  });
}

/** The include lines of a REVIEW.md: a line of only `@name`, outside fenced blocks; the names a review takes in. Pure. */
export function reviewIncludes(text) {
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
    const m = raw.trim().match(/^@(\S+)$/);
    if (m && (!m[1].includes('/') || /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(m[1]))) out.push(m[1]);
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
  const res = { ...out, state: 'in-default', branch, size: own.size, ...elsewhere };
  if (own.size > REVIEW_READ_MAX) return res;
  const blob = await git(top, ['cat-file', 'blob', `${def}:${REVIEW_FILE}`], { buffer: true });
  if (blob.err) return res;
  if (work) {
    try { work.same = Buffer.compare(await readFile(join(top, REVIEW_FILE)), blob.out) === 0; } catch { /* unreadable: not told */ }
  }
  const names = [...new Set(reviewIncludes(blob.out.toString('utf8')))];
  if (!names.length) return res;
  const inc = await git(top, ['cat-file', '--batch-check'], { input: names.map((n) => `${def}:${n}\n`).join('') });
  if (inc.err) return res;
  const sizes = parseBatchCheck(inc.out, names.length).filter(Boolean).map((x) => x.size);
  return { ...res, includes: { files: sizes.length, bytes: own.size + sizes.reduce((a, b) => a + b, 0) } };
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
  const [health, review] = await Promise.all([projectHealth(p.path, seen), reviewOf(p.path, repos)]);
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
