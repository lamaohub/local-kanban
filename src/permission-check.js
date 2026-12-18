
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeDir } from './config.js';

/* The commands whose rule is worth a look: what reaches out of the folder or cannot be taken back. The first words of the
   command of a `Bash(…)` rule; `what` is the reason the page says in words. */
const RISKY = [
  [['ssh'], 'remote'], [['scp'], 'remote'], [['sftp'], 'remote'], [['rsync'], 'remote'],
  [['curl'], 'network'], [['wget'], 'network'], [['nc'], 'network'],
  [['git', 'push'], 'push'], [['gh'], 'github'], [['npm', 'publish'], 'publish'],
  [['rm'], 'delete'], [['git', 'reset'], 'delete'], [['git', 'clean'], 'delete'], [['git', 'checkout'], 'delete'], [['git', 'restore'], 'delete'], [['git', 'stash'], 'delete'],
  [['sudo'], 'sudo'], [['docker'], 'infra'], [['kubectl'], 'infra'],
  [['psql'], 'database'], [['mysql'], 'database'], [['mongosh'], 'database'], [['redis-cli'], 'database'],
  [['kill'], 'kill'], [['pkill'], 'kill'], [['killall'], 'kill'],
];
// folders of the home whose files are keys; a missing folder needs no rule
export const KEY_DIRS = ['.ssh', '.aws', '.gnupg'];
const ENV_FILE = /^\.env(\..+)?$/;
const ENV_SAMPLE = /\.(example|sample|template|dist)$/i;

/** The command of a `Bash(…)` rule: its words (`Bash(git push:*)` → ['git', 'push']) and whether it ends open (`*`, the
    old `:*`, a bare `Bash`). Not a Bash rule — null. Pure. */
export function bashRule(rule) {
  const m = /^Bash(?:\((.*)\))?$/s.exec(String(rule).trim());
  if (!m) return null;
  const inner = (m[1] ?? '').trim();
  return { words: inner.replace(/:\*$/, '').split(/\s+/).filter((w) => w && w !== '*'), open: m[1] === undefined || inner.includes('*') };
}
/** Why an allow rule is worth a look: 'all' (every command), a kind of RISKY, or null. An open rule covers what starts
    with its words — `Bash(git *)` runs `git push` too. Pure. */
export function allowRisk(rule) {
  const r = bashRule(rule);
  if (!r) return null;
  const { words, open } = r;
  if (!words.length) return open ? 'all' : null;
  const last = words.length - 1;
  for (const [head, what] of RISKY) {
    const n = Math.min(head.length, words.length);
    const same = head.slice(0, n).every((w, i) => words[i] === w || (i === last && open && words[i] === `${w}*`));
    if (same && (words.length >= head.length || open)) return what;
  }
  return null;
}
/** Whether a deny rule keeps Read away from `name` (a folder of the home, or `.env`). Pure: the text of the rule, as the
    owner would write it — `Read(~/.ssh/**)`, `Read(./.env)`, a glob of every folder. */
export const denies = (rules, name) => (rules || []).some((r) => /^Read\(/.test(String(r)) && String(r).includes(name));

/** The findings of a set of settings files, pure: [{level, rule, what}] for the allow rules and the mode that runs all. */
export function allowFindings(files) {
  const out = [];
  for (const f of files) {
    const perms = f.settings?.permissions || {};
    if (perms.defaultMode === 'bypassPermissions') out.push({ level: f.level, rule: 'defaultMode: bypassPermissions', what: 'bypass' });
    for (const rule of Array.isArray(perms.allow) ? perms.allow : []) {
      const what = allowRisk(rule);
      if (what) out.push({ level: f.level, rule: String(rule), what });
    }
  }
  return out;
}
const denyOf = (files) => files.flatMap((f) => (Array.isArray(f.settings?.permissions?.deny) ? f.settings.permissions.deny : []));

async function readSettings(path, level) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch { return { level, path, settings: null, exists: false }; }
  try { return { level, path, settings: JSON.parse(text), exists: true }; } catch { return { level, path, settings: null, exists: true, broken: true }; }
}
const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false);
const short = (p) => (p.startsWith(`${homedir()}/`) ? `~/${p.slice(homedir().length + 1)}` : p);
const shown = (f) => ({ level: f.level, path: short(f.path), exists: f.exists, ...(f.broken ? { broken: true } : {}) });

/** The person's own settings: their files and findings — the allow rules, and the folders of keys with no deny rule. */
async function userPart() {
  const files = [await readSettings(join(claudeDir(), 'settings.json'), 'user')];
  const findings = allowFindings(files);
  const deny = denyOf(files);
  for (const dir of KEY_DIRS) {
    if (await isDir(join(homedir(), dir)) && !denies(deny, dir)) findings.push({ level: 'user', what: 'keys', name: `~/${dir}`, suggest: `Read(~/${dir}/**)` });
  }
  return { files: files.map(shown), findings, deny };
}

/** One project: its two settings files, their allow rules, and its .env files no deny rule keeps Claude from reading. */
async function projectPart(p, userDeny) {
  const files = [await readSettings(join(p.path, '.claude', 'settings.json'), 'project'), await readSettings(join(p.path, '.claude', 'settings.local.json'), 'local')];
  const findings = allowFindings(files);
  let names = [];
  try { names = (await readdir(p.path, { withFileTypes: true })).filter((e) => !e.isDirectory() && ENV_FILE.test(e.name) && !ENV_SAMPLE.test(e.name)).map((e) => e.name).sort(); } catch { /* no folder — said by the files */ }
  if (names.length && !denies([...userDeny, ...denyOf(files)], '.env')) findings.push({ level: 'project', what: 'env', names, suggest: ['Read(./.env)', 'Read(./.env.*)'] });
  return { slug: p.slug, name: p.name, files: files.filter((f) => f.exists).map(shown), findings };
}

/** The whole picture for the section: {user, projects} — every project with a folder, with or without findings. */
export async function permissionsView(projects) {
  const user = await userPart();
  const out = [];
  for (const p of projects) {
    if (!p.path || !(await isDir(p.path))) continue;
    out.push(await projectPart(p, user.deny));
  }
  return { user: { files: user.files, findings: user.findings }, projects: out };
}
